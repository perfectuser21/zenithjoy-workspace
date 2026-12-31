import hashlib
import json
import secrets
import subprocess
import sys
import threading
import time
import unittest
import xml.etree.ElementTree as ET
from http.client import HTTPConnection
from pathlib import Path
from unittest.mock import Mock
from urllib.parse import urlencode

from server import FALLBACK, make_server


class LocalServer(unittest.TestCase):
    mode = 'rehearsal'
    @staticmethod
    def answer(text):
        if text == "timeout":
            raise TimeoutError
        return "您好 & 欢迎"

    @classmethod
    def setUpClass(cls):
        cls.token = secrets.token_hex(16)
        cls.server = make_server(cls.token, mode=cls.mode, answer=cls.answer)
        cls.worker = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.worker.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.worker.join()
        cls.server.server_close()

    def request(self, path, data=None):
        connection = HTTPConnection(*self.server.server_address, timeout=3)
        try:
            connection.request("GET" if data is None else "POST", path, data)
            response = connection.getresponse()
            return response.status, response.read()
        finally:
            connection.close()

    def callback(self, age=0, **extra):
        timestamp, nonce = str(int(time.time()) - age), secrets.token_hex(8)
        raw = "".join(sorted([self.token, timestamp, nonce])).encode()
        fields = dict(timestamp=timestamp, nonce=nonce, signature=hashlib.sha1(raw).hexdigest())
        return "/wechat?" + urlencode(fields | extra)

    def message(self, message_id, text="hello"):
        return (f"<xml><ToUserName>account</ToUserName><FromUserName>visitor</FromUserName>"
                f"<MsgType>text</MsgType><Content>{text}</Content>"
                f"<MsgId>{message_id}</MsgId></xml>").encode()


class CallbackTest(LocalServer):
    def test_local_only(self):
        self.assertEqual(self.server.server_address[0], "127.0.0.1")
        status, body = self.request("/healthz")
        self.assertEqual(status, 200)
        self.assertIn("rehearsal", json.loads(body).values())
        self.assertEqual(self.request("/")[0], 404)

    def test_challenge(self):
        echo = "0789+a&b"
        self.assertEqual(self.request(self.callback(echostr=echo)), (200, echo.encode()))

    def test_authentication(self):
        self.assertEqual(self.request("/wechat")[0], 400)
        self.assertEqual(self.request(self.callback(echostr="x") + "&nonce=x")[0], 400)
        bad = self.callback(signature="0" * 40, echostr="x")
        self.assertEqual(self.request(bad)[0], 403)
        self.assertEqual(self.request(bad, b"<xml/>")[0], 403)

    def test_reply(self):
        body = b"<xml><ToUserName>account</ToUserName><FromUserName>visitor</FromUserName><MsgType>text</MsgType><Content>private</Content><MsgId>123</MsgId></xml>"
        status, reply = self.request(self.callback(), body)
        self.assertEqual(status, 200)
        root = ET.fromstring(reply)
        self.assertEqual(root.findtext("FromUserName"), "account")
        self.assertEqual(root.findtext("ToUserName"), "visitor")
        self.assertEqual(root.findtext("MsgType"), "text")
        self.assertTrue(root.findtext("Content"))
        self.assertNotIn(b"private", reply)
        self.assertEqual(self.request(self.callback(), body.replace(b"text", b"image")), (200, b"success"))

    def test_invalid_input(self):
        for payload in (b"<xml>", b"<!DOCTYPE xml><xml/>",
                        b'<!DOCTYPE xml [<!ENTITY a "bad">]><xml>&a;</xml>', b"<xml><Encrypt>x</Encrypt></xml>", b"x" * 65537):
            with self.subTest(size=len(payload)):
                self.assertIn(self.request(self.callback(), payload)[0], (400, 403, 413, 415, 422))

    def test_no_default_token(self):
        result = subprocess.run([sys.executable, str(Path(__file__).with_name("server.py"))],
                                env={}, capture_output=True, timeout=3)
        self.assertNotEqual(result.returncode, 0)


class VerifyTest(LocalServer):
    mode = "verify"

    def test_verify_only(self):
        self.assertEqual(self.request(self.callback(echostr="yes")), (200, b"yes"))
        self.assertEqual(self.request(self.callback(), self.message(1))[0], 405)


class LiveTest(LocalServer):
    mode = "live"

    def test_retry_and_replay(self):
        model = Mock(side_effect=self.answer)
        self.server.live.answer = model
        self.addCleanup(setattr, self.server.live, "answer", self.answer)
        path = self.callback()
        status, body = self.request(path, self.message(42))
        self.assertEqual(status, 200)
        self.assertEqual(ET.fromstring(body).findtext("Content"), "您好 & 欢迎")
        self.assertEqual(self.request(path, self.message(43))[0], 403)
        self.assertEqual(self.request(self.callback(), self.message(42)), (200, body))
        self.assertEqual(self.request(self.callback(), self.message(42, "changed"))[0], 403)
        model.assert_called_once_with("hello")

    def test_expired(self):
        self.assertEqual(self.request(self.callback(age=400), self.message(44))[0], 403)

    def test_unavailable(self):
        status, body = self.request(self.callback(), self.message(45, "timeout"))
        self.assertEqual(status, 200)
        self.assertEqual(ET.fromstring(body).findtext("Content"), FALLBACK)

    def test_missing_id(self):
        payload = self.message(46).replace(b"<MsgId>46</MsgId>", b"")
        self.assertEqual(self.request(self.callback(), payload)[0], 400)


if __name__ == "__main__":
    unittest.main()
