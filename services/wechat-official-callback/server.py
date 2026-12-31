"""Local rehearsal for plaintext WeChat official account callbacks."""

import argparse
import hashlib
import hmac
import os
import time
import xml.etree.ElementTree as ET
from http.server import BaseHTTPRequestHandler, HTTPServer
from typing import NamedTuple
from urllib.parse import parse_qsl


class Message(NamedTuple):
    sender: str
    recipient: str
    kind: str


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
        field("Content")
    elif message.kind not in {"image", "voice", "video", "shortvideo", "location", "link", "event"}:
        raise ValueError
    return message


def reply(message: Message) -> bytes:
    root = ET.Element("xml")
    ET.SubElement(root, "ToUserName").text = message.sender
    ET.SubElement(root, "FromUserName").text = message.recipient
    ET.SubElement(root, "CreateTime").text = str(int(time.time()))
    ET.SubElement(root, "MsgType").text = "text"
    ET.SubElement(root, "Content").text = "本地演练已收到消息，尚未接入 AI 客服。"
    return ET.tostring(root, encoding="utf-8")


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
        path, _, query = self.path.partition("?")
        if path == "/healthz" and self.command == "GET":
            return self.respond(200, b'{"mode":"rehearsal"}', "application/json")
        if path != "/wechat":
            return self.respond(404)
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
            if self.command == "GET":
                return self.respond(200, args["echostr"].encode())

            lengths = self.headers.get_all("Content-Length", [])
            if "Transfer-Encoding" in self.headers or len(lengths) != 1 or not lengths[0].isdecimal():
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
        self.respond(200, reply(message), "application/xml")

    do_GET = do_POST = handle_callback


def make_server(token, port=0):
    if not token or not token.strip():
        raise ValueError("需要设置 WECHAT_TOKEN")
    server = HTTPServer(("127.0.0.1", port), Callback)
    server.token = token
    return server


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=18765)
    options = parser.parse_args()
    token = os.environ.get("WECHAT_TOKEN", "")
    if not token.strip():
        parser.error("需要设置 WECHAT_TOKEN")
    with make_server(token, options.port) as server:
        server.serve_forever()
