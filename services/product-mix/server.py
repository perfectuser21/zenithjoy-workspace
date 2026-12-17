"""Office workbench. One process serves one product over loopback."""
import argparse
import json
import os
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import re
from urllib.parse import urlsplit

from studio import Studio


class Handler(BaseHTTPRequestHandler):
    def check_request(self):
        host = f"127.0.0.1:{self.server.server_port}"
        return (self.headers.get("Host") == host
                and self.headers.get("Origin", "http://" + host) == "http://" + host
                and self.headers.get("Sec-Fetch-Site", "none") in ("same-origin", "none"))

    def headers_for(self, code, kind, size):
        self.send_response(code)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(size))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("Content-Security-Policy", "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'")

    def reply(self, data, code=200):
        raw = json.dumps(data, ensure_ascii=False, allow_nan=False).encode()
        self.headers_for(code, "application/json", len(raw))
        self.end_headers()
        self.wfile.write(raw)

    def send_file(self, file):
        with file.open("rb") as stream:
            length = os.fstat(stream.fileno()).st_size
            start, end = 0, length - 1
            partial = self.headers.get("Range")
            if partial:
                parts = re.fullmatch(r"bytes=(\d+)-(\d*)", partial)
                if not parts:
                    return self.send_error(416)
                start = int(parts[1])
                end = min(end, int(parts[2] or end))
                if start > end:
                    return self.send_error(416)
            kinds = {".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".mp4": "video/mp4"}
            self.headers_for(206 if partial else 200, kinds[file.suffix], end - start + 1)
            self.send_header("Accept-Ranges", "bytes")
            if partial:
                self.send_header("Content-Range", f"bytes {start}-{end}/{length}")
            self.end_headers()
            stream.seek(start)
            while start <= end:
                block = stream.read(min(262144, end - start + 1))
                if not block:
                    break
                self.wfile.write(block)
                start += len(block)

    def do_GET(self):
        if not self.check_request():
            return self.send_error(403)
        route = urlsplit(self.path).path
        app = self.server.studio
        try:
            if route == "/api/state":
                return self.reply(app.state())
            if route in ("/", "/style.css", "/app.js"):
                return self.send_file(Path(__file__).with_name(route[1:] or "index.html"))
            if match := re.fullmatch(r"/media/([a-f0-9]{64})", route):
                return self.send_file(app.clip(match[1]))
            if match := re.fullmatch(r"/output/([a-f0-9]{16})/(\d{1,3})", route):
                return self.send_file(app.output(match[1], int(match[2])))
        except (BrokenPipeError, ConnectionResetError):
            return
        except (OSError, ValueError):
            pass
        self.send_error(404)

    def do_POST(self):
        if not self.check_request() or self.headers.get_content_type() != "application/json":
            return self.send_error(403)
        app = self.server.studio
        try:
            size = int(self.headers.get("Content-Length", 0))
            if not 0 < size <= 2**20:
                return self.reply({"error": "请求大小无效"}, 413)
            data = json.loads(self.rfile.read(size))
            if not isinstance(data, dict):
                raise ValueError("清单格式错误")
            if self.path == "/api/plan":
                return self.reply(app.plan(data["limit"]))
            if self.path == "/api/review":
                return self.reply(app.review(data))
            if self.path == "/api/edit":
                app.edit(data)
            elif self.path == "/api/scan":
                self.server.scan()
            elif self.path in ("/api/confirm", "/api/retry"):
                key = app.confirm(data) if self.path == "/api/confirm" else app.retry(data["id"])
                self.server.renders.submit(app.render, key)
                return self.reply({"id": key})
            else:
                return self.send_error(404)
            self.reply({"ok": True})
        except (ValueError, OSError, KeyError, TypeError, AttributeError) as err:
            self.reply({"error": str(err)[:350]}, 400)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--product", required=True)
    for opt in ("source", "work", "delivery"):
        parser.add_argument("--" + opt, required=True, type=Path)
    parser.add_argument("--model", type=Path, help="本机 Whisper .pt 或 whisper.cpp 多语言模型路径")
    parser.add_argument("--ai-model", help="可选，本机 Ollama 已安装的离线模型名")
    parser.add_argument("--open", action="store_true", help="启动后打开浏览器")
    parser.add_argument("--port", type=int, default=9176)
    args = parser.parse_args()
    os.umask(0o077)
    with ThreadingHTTPServer(("127.0.0.1", args.port), Handler) as server:
        app = Studio(args.product, args.source, args.work, args.delivery, args.model, args.ai_model)
        server.studio = app
        try:
            with ThreadPoolExecutor(1) as scans, ThreadPoolExecutor(1) as renders:
                server.renders = renders
                server.scan = lambda: scans.submit(app.scan) if not app.scan_lock.locked() else None
                print(f"http://127.0.0.1:{server.server_port}", flush=True)
                if args.open:
                    import webbrowser
                    webbrowser.open(f"http://127.0.0.1:{server.server_port}")
                server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            app.close()


if __name__ == "__main__":
    main()
