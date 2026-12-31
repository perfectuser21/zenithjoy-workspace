"""微信公众平台明文回调服务。"""

import argparse
import hashlib
import hmac
import json
import os
import re
import threading
import time
import xml.etree.ElementTree as ET
from collections import deque
from concurrent.futures import Future, TimeoutError as FutureTimeout
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import NamedTuple
from urllib.parse import parse_qsl

from bailian import make_answer

MODES = ("rehearsal", "verify", "live")
FALLBACK = "抱歉，暂时无法回答，请稍后再试或联系人工客服。"
REHEARSAL = "本地演练已收到消息，尚未接入 AI 客服。"


class Message(NamedTuple):
    sender: str
    recipient: str
    kind: str
    content: str = ""
    message_id: str = ""


def parse_message(body: bytes) -> Message:
    text = body.decode("utf-8")
    if "<!DOCTYPE" in text or "\x00" in text:
        raise ValueError
    root = ET.fromstring(text)
    if root.tag != "xml" or root.find("Encrypt") is not None:
        raise ValueError

    def field(name):
        node, = root.findall(name)
        if len(node) or not (node.text or "").strip():
            raise ValueError
        return node.text

    message = Message(field("FromUserName"), field("ToUserName"), field("MsgType"))
    if message.kind == "text":
        content = field("Content")
        message_id = field("MsgId") if root.find("MsgId") is not None else ""
        if len(content) > 2048 or len(message_id) > 64:
            raise ValueError
        return message._replace(content=content, message_id=message_id)
    if message.kind not in {"image", "voice", "video", "shortvideo", "location", "link", "event"}:
        raise ValueError
    return message


def reply(message: Message, content: str) -> bytes:
    root = ET.Element("xml")
    ET.SubElement(root, "ToUserName").text = message.sender
    ET.SubElement(root, "FromUserName").text = message.recipient
    ET.SubElement(root, "CreateTime").text = str(int(time.time()))
    ET.SubElement(root, "MsgType").text = "text"
    ET.SubElement(root, "Content").text = content
    return ET.tostring(root, encoding="utf-8")


class LiveReplies:
    def __init__(self, answer):
        self.answer = answer
        self.lock = threading.Lock()
        self.slots = threading.BoundedSemaphore(4)
        self.recent = deque()
        self.signatures = {}
        self.messages = {}

    def reserve(self, signature, message_id):
        with self.lock:
            now = time.monotonic()
            for seen in (self.signatures, self.messages):
                while seen and next(iter(seen.values())) <= now:
                    del seen[next(iter(seen))]
            while self.recent and self.recent[0] <= now - 60:
                self.recent.popleft()
            if signature in self.signatures:
                return 200 if message_id in self.messages else 403
            if len(self.signatures) >= 2048:
                return 429
            self.signatures[signature] = now + 601
            if message_id in self.messages:
                return 200
            if len(self.recent) >= 60:
                return 429
            self.recent.append(now)
            self.messages[message_id] = now + 601
            return None

    def respond(self, content, deadline):
        if time.monotonic() >= deadline or not self.slots.acquire(blocking=False):
            return FALLBACK
        result = Future()

        def generate():
            try:
                text = self.answer(content).strip()
                if not text or len(text) > 500 or re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]", text):
                    text = FALLBACK
            except Exception:
                text = FALLBACK
            finally:
                self.slots.release()
            result.set_result(text)

        threading.Thread(target=generate, daemon=True).start()
        try:
            return result.result(timeout=max(0, deadline - time.monotonic()))
        except FutureTimeout:
            return FALLBACK


class CallbackServer(ThreadingHTTPServer):
    def __init__(self, port, token, mode, live):
        self.token = token
        self.mode = mode
        self.live = live
        self.capacity = threading.BoundedSemaphore(16)
        super().__init__(("127.0.0.1", port), Callback)

    def process_request(self, request, client_address):
        if not self.capacity.acquire(blocking=False):
            self.shutdown_request(request)
            return
        super().process_request(request, client_address)

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.capacity.release()


class Callback(BaseHTTPRequestHandler):
    timeout = 3

    def log_message(self, *args):
        pass

    def respond(self, status, body=b"", mime="text/plain"):
        self.send_response(status)
        self.send_header("Content-Type", mime + "; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def handle_callback(self):
        deadline = time.monotonic() + 3.4
        path, _, query = self.path.partition("?")
        if path == "/healthz" and self.command == "GET":
            return self.respond(200, json.dumps({"mode": self.server.mode}).encode(), "application/json")
        if path != "/wechat":
            return self.respond(404)
        if self.command == "POST" and self.server.mode == "verify":
            return self.respond(405)
        live = self.server.live
        try:
            pairs = parse_qsl(query, keep_blank_values=True, strict_parsing=True,
                              errors="strict", max_num_fields=12)
            args = dict(pairs)
            if len(args) != len(pairs) or not all(args.values()):
                return self.respond(400)
            if "msg_signature" in args or args.get("encrypt_type", "raw") != "raw":
                return self.respond(400)
            if self.command == "GET" and "echostr" not in args:
                return self.respond(400)
            parts = sorted((self.server.token, args["timestamp"], args["nonce"]))
            expected = hashlib.sha1("".join(parts).encode()).hexdigest()
            if not hmac.compare_digest(expected.encode(), args["signature"].encode()):
                return self.respond(403)
            if live and (
                not re.fullmatch(r"[0-9]{1,11}", args["timestamp"])
                or abs(time.time() - int(args["timestamp"])) > 300
            ):
                return self.respond(403)
            if self.command == "GET":
                return self.respond(200, args["echostr"].encode())
            if "echostr" in args:
                return self.respond(400)
            lengths = self.headers.get_all("Content-Length", [])
            if "Transfer-Encoding" in self.headers or len(lengths) != 1 or not re.fullmatch(r"[0-9]{1,10}", lengths[0]):
                return self.respond(400)
            length = int(lengths[0])
            if length > 65536:
                return self.respond(413)
            body = self.rfile.read(length)
            if len(body) != length:
                return self.respond(400)
            message = parse_message(body)
        except (KeyError, ValueError, ET.ParseError):
            return self.respond(400)
        if message.kind != "text":
            return self.respond(200, b"success")
        content = REHEARSAL
        if live:
            if not message.message_id:
                return self.respond(400)
            status = live.reserve(expected, message.message_id)
            if status:
                return self.respond(status, b"success" if status == 200 else b"")
            content = live.respond(message.content, deadline)
        self.respond(200, reply(message, content), "application/xml")

    do_GET = do_POST = handle_callback


def make_server(token, port=0, mode="rehearsal", answer=None):
    if not token or not token.strip():
        raise ValueError("需要设置 WECHAT_TOKEN")
    if mode not in MODES:
        raise ValueError("未知模式")
    live = LiveReplies(answer or make_answer()) if mode == "live" else None
    return CallbackServer(port, token, mode, live)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=18765)
    parser.add_argument("--mode", choices=MODES, default="rehearsal")
    options = parser.parse_args()
    token = os.environ.get("WECHAT_TOKEN", "")
    try:
        server = make_server(token, options.port, options.mode)
    except ValueError as error:
        parser.error(str(error))
    with server:
        server.serve_forever()
