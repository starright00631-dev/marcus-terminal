"""Loopback-only HTTP boundary. No credentials, public listeners or proxy endpoints."""

import gzip
import json
import logging
import mimetypes
import shutil
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qsl, urlsplit

from . import __version__
from .checkpoints import Checkpoints
from .export import csv_bytes, make_book
from .net import Invalid, Unavailable, is_offline, set_offline
from .screen_history import ScreenHistory
from .store import Conflict, encode
from .validation import validate

LOG = logging.getLogger("marcus")


class Server(ThreadingHTTPServer):
    request_queue_size = 32
    allow_reuse_address = False

    def __init__(self, port, service, assets):
        self.service = service
        self.checkpoints = Checkpoints(service.store)
        self.screen_history = ScreenHistory(service.store)
        self.assets = Path(assets).resolve()
        super().__init__(("127.0.0.1", port), Handler)


class Handler(BaseHTTPRequestHandler):
    server_version = "Marcus/" + __version__
    sys_version = ""
    timeout = 30

    def log_message(self, *args):
        # URLs can contain research questions; keep access logs off.
        pass

    def send(self, content, mime, status=200, cache=False):
        zipped = (
            len(content) > 2048
            and "gzip" in self.headers.get("Accept-Encoding", "")
            and (mime.startswith("text/") or mime.startswith("application/json"))
        )
        if zipped:
            content = gzip.compress(content, compresslevel=3)
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "public, max-age=86400" if cache else "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; object-src 'none'; base-uri 'none'; "
            "frame-ancestors 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; "
            "form-action 'self'; connect-src 'self'",
        )
        if zipped:
            self.send_header("Content-Encoding", "gzip")
        self.end_headers()
        self.wfile.write(content)

    def reply(self, obj, status=200):
        self.send(encode(obj), "application/json; charset=utf-8", status)

    def allowed(self):
        hosts = {f"{name}:{self.server.server_port}" for name in ("127.0.0.1", "localhost")}
        origin = self.headers.get("Origin")
        if self.headers.get("Host") not in hosts:
            return False
        if self.headers.get("Sec-Fetch-Site") == "cross-site" and self.path.startswith("/api/"):
            return False
        return not origin or origin in {"http://" + host for host in hosts}

    def body(self, limit):
        if self.headers.get_content_type() != "application/json":
            raise Invalid("请发送 JSON")
        length = self.headers.get("Content-Length", "")
        if not length.isdigit() or len(length) > 9 or not 0 < int(length) <= limit:
            raise Invalid("请求体过大或长度无效")
        try:
            obj = json.loads(self.rfile.read(int(length)), parse_constant=lambda x: None)
        except (ValueError, RecursionError) as e:
            raise Invalid("JSON 格式错误") from e
        if not isinstance(obj, dict):
            raise Invalid("请求体必须是对象")
        return obj

    def dispatch(self):
        if not self.allowed():
            return self.reply({"error": "仅允许本机同源请求"}, 403)
        if len(self.path) > 5000:
            raise Invalid("请求地址过长")
        uri = urlsplit(self.path)
        query = dict(parse_qsl(uri.query, keep_blank_values=True))
        path = uri.path
        svc = self.server.service
        if self.command == "POST":
            if path == "/api/network":
                body = self.body(100)
                if set(body) != {"offline"}:
                    raise Invalid("请提供离线模式设置")
                set_offline(body["offline"])
                self.reply({"offline": is_offline()})
            elif path == "/api/workspace":
                body = self.body(2100000)
                self.reply(svc.store.save(body.get("version"), body.get("data")))
            elif path == "/api/validate":
                data = self.body(2100000)
                validate(data)
                if len(encode(data)) > 2_000_000:
                    raise Invalid("工作区超过 2 MB")
                self.reply({"valid": True})
            elif path == "/api/checkpoints":
                self.reply(self.server.checkpoints.add(self.body(500000)))
            elif path == "/api/daily":
                self.reply(self.server.checkpoints.observe(self.body(500000)))
            elif path == "/api/screen-history":
                self.reply(self.server.screen_history.observe(self.body(4_000_000)))
            elif path == "/api/archive":
                from .archive import workspace_archive

                if self.body(100) != {"action": "export-private"}:
                    raise Invalid("无效的备份请求")
                with workspace_archive(svc.store) as file, file.open("rb") as stream:
                    self.send_response(200)
                    self.send_header("Content-Type", "application/zip")
                    self.send_header("Content-Length", str(file.stat().st_size))
                    self.send_header("Content-Disposition", 'attachment; filename="Marcus.zip"')
                    self.send_header("Cache-Control", "no-store")
                    self.send_header(
                        "Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'"
                    )
                    self.send_header("Cross-Origin-Resource-Policy", "same-origin")
                    self.send_header("X-Content-Type-Options", "nosniff")
                    self.end_headers()
                    shutil.copyfileobj(stream, self.wfile, length=65536)
            elif path in ("/api/library", "/api/library/delete"):
                from .library import Library

                library = Library(svc.store.root)
                if path.endswith("/delete"):
                    self.reply(library.remove(self.body(500).get("id", "")))
                else:
                    self.reply(library.ingest(self.body(24 * 1024 * 1024)))
            elif path == "/api/export":
                body = self.body(32_000_000)
                self.send(
                    make_book(body.get("sheets")),
                    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                )
            elif path == "/api/quit":
                if self.body(100).get("action") != "quit":
                    raise Invalid("无效操作")
                self.reply({"stopping": True})
                threading.Thread(target=self.server.shutdown, daemon=True).start()
            else:
                self.reply({"error": "未知接口"}, 404)
        elif path == "/api/health":
            self.reply({"app": "marcus-terminal", "version": __version__})
        elif path == "/api/network":
            self.reply({"offline": is_offline()})
        elif path == "/api/workspace":
            self.reply(svc.store.workspace())
        elif path == "/api/checkpoints":
            self.reply(self.server.checkpoints.get(query.get("group", "")))
        elif path == "/api/library":
            from .library import Library

            library = Library(svc.store.root)
            self.reply(
                library.get(query["id"])
                if "id" in query
                else library.list(query.get("code", ""), query.get("q", ""))
            )
        elif path.startswith("/api/csv/"):
            self.send(csv_bytes(svc.table(path[9:], query)), "text/csv; charset=utf-8")
        elif path.startswith("/api/"):
            self.reply(svc.get(path[5:], query))
        else:
            name = path[1:] if path != "/" else "index.html"
            file = (self.server.assets / name).resolve()
            if not file.is_relative_to(self.server.assets) or not file.is_file():
                return self.reply({"error": "页面不存在"}, 404)
            mime = {
                ".js": "text/javascript",
                ".css": "text/css",
                ".svg": "image/svg+xml",
                ".html": "text/html",
            }.get(file.suffix, mimetypes.guess_type(name)[0] or "application/octet-stream")
            self.send(file.read_bytes(), mime, cache=name.startswith("assets/"))

    def do_GET(self):
        try:
            self.dispatch()
        except (ConnectionError, TimeoutError):
            pass
        except Invalid as exc:
            self.reply({"error": str(exc)}, 400)
        except Conflict as exc:
            self.reply({"error": str(exc)}, 409)
        except Unavailable as exc:
            self.reply({"error": str(exc)}, 503)
        except Exception:
            LOG.exception("Local service error")
            self.reply({"error": "本地处理失败，请检查终端日志"}, 500)

    do_POST = do_GET
