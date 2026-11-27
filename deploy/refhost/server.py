#!/usr/bin/env python3
"""hfsy-studio 参考素材图床（自建版）。

中转只认公网 URL，本地参考图 / 参考视频得先有个地方放。这个服务干两件事：

  POST /upload   multipart 上传（字段名 file），存盘后返回 {"success":true,"data":{"url":...}}
  GET  /f/<name> 把存下来的文件按原样吐回去（就是公网链接本身）

只用标准库，跑在 127.0.0.1 上，由 nginx 反代到 /hfsy-refs/，所以对外是 80/443，
不用额外开端口。插件那边的「设置 → 参考图图床」填：

  上传地址  http://<你的域名或 IP>/hfsy-refs/upload
  访问令牌  HFSY_REFS_TOKEN 的值
  用户 ID   随便填（比如 0），填了就不会去问中转 /api/user/self

环境变量：
  HFSY_REFS_TOKEN  必填，上传要带 Authorization: Bearer <token>
  HFSY_REFS_DIR    存储目录，默认 /srv/hfsy-refs
  HFSY_REFS_PORT   监听端口，默认 8791
  HFSY_REFS_TTL    文件保留秒数，默认 259200（3 天）
  HFSY_REFS_MAX    单文件上限字节，默认 220MB
"""

import hashlib
import json
import os
import re
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.environ.get("HFSY_REFS_DIR", "/srv/hfsy-refs")
TOKEN = os.environ.get("HFSY_REFS_TOKEN", "").strip()
PORT = int(os.environ.get("HFSY_REFS_PORT", "8791"))
TTL = int(os.environ.get("HFSY_REFS_TTL", str(3 * 24 * 3600)))
MAX_BYTES = int(os.environ.get("HFSY_REFS_MAX", str(220 * 1024 * 1024)))

FILES = os.path.join(ROOT, "f")
# 只认这几种，别的地方传来的乱七八糟的东西一律拒掉
EXT_BY_TYPE = {
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/webp": ".webp",
    "image/gif": ".gif",
    "video/mp4": ".mp4",
    "video/quicktime": ".mov",
    "video/webm": ".webm",
}
MIME_BY_EXT = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".mp4": "video/mp4",
    ".mov": "video/quicktime",
    ".webm": "video/webm",
}
_clean_lock = threading.Lock()


def log(message):
    print(time.strftime("%Y-%m-%d %H:%M:%S"), message, flush=True)


def clean_old():
    """上传时顺手清掉过期的文件，免得磁盘越用越满。"""
    if not _clean_lock.acquire(blocking=False):
        return
    try:
        cutoff = time.time() - TTL
        for name in os.listdir(FILES):
            path = os.path.join(FILES, name)
            try:
                if os.path.isfile(path) and os.path.getmtime(path) < cutoff:
                    os.remove(path)
            except OSError:
                pass
    finally:
        _clean_lock.release()


def parse_multipart(body, content_type):
    """从 multipart 里挑出第一个文件字段，返回 (bytes, content_type)。"""
    match = re.search(r'boundary="?([^";]+)"?', content_type or "", re.I)
    if match is None:
        return None
    boundary = b"--" + match.group(1).encode("latin-1")
    for chunk in body.split(boundary):
        if chunk in (b"", b"--", b"--\r\n", b"\r\n"):
            continue
        chunk = chunk.lstrip(b"\r\n")
        head, sep, data = chunk.partition(b"\r\n\r\n")
        if sep == b"":
            continue
        headers = head.decode("utf-8", "replace")
        if 'name="file"' not in headers:
            continue
        if data.endswith(b"\r\n"):
            data = data[:-2]
        kind = "application/octet-stream"
        found = re.search(r"content-type:\s*([^\r\n;]+)", headers, re.I)
        if found is not None:
            kind = found.group(1).strip().lower()
        return data, kind
    return None


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "hfsy-refs/1"

    def log_message(self, fmt, *args):  # 默认会往 stderr 打一行行日志，太吵
        return

    def send_json(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def authorized(self):
        if TOKEN == "":
            self.send_json(500, {"success": False, "message": "服务端没配 HFSY_REFS_TOKEN，拒绝接收上传"})
            return False
        header = self.headers.get("Authorization", "")
        bearer = header[7:].strip() if header.lower().startswith("bearer ") else ""
        if bearer != TOKEN:
            self.send_json(401, {"success": False, "message": "访问令牌不对"})
            return False
        return True

    def public_base(self):
        host = self.headers.get("Host", "").strip()
        scheme = self.headers.get("X-Forwarded-Proto", "http").split(",")[0].strip() or "http"
        if host == "":
            return ""
        return f"{scheme}://{host}"

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path == "/healthz":
            self.send_json(200, {"ok": True, "files": len(os.listdir(FILES)) if os.path.isdir(FILES) else 0})
            return
        if not path.startswith("/f/"):
            self.send_json(404, {"success": False, "message": "只有 /f/<name> 可以下载"})
            return
        name = os.path.basename(path[3:])
        target = os.path.join(FILES, name)
        if name == "" or not os.path.isfile(target):
            self.send_json(404, {"success": False, "message": "没有这个文件"})
            return
        ext = os.path.splitext(name)[1].lower()
        size = os.path.getsize(target)
        self.send_response(200)
        self.send_header("Content-Type", MIME_BY_EXT.get(ext, "application/octet-stream"))
        self.send_header("Content-Length", str(size))
        self.send_header("Cache-Control", "public, max-age=604800")
        self.end_headers()
        with open(target, "rb") as handle:
            while True:
                block = handle.read(256 * 1024)
                if block == b"":
                    break
                self.wfile.write(block)

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or "0")
        if length <= 0:
            self.send_json(411, {"success": False, "message": "没有请求体"})
            return
        if length > MAX_BYTES:
            self.send_json(413, {"success": False, "message": f"文件太大（上限 {MAX_BYTES // 1024 // 1024}MB）"})
            return
        if not self.authorized():
            return
        body = self.rfile.read(length)
        parsed = parse_multipart(body, self.headers.get("Content-Type", ""))
        if parsed is None:
            self.send_json(400, {"success": False, "message": "没找到 file 字段（要 multipart/form-data）"})
            return
        data, kind = parsed
        if len(data) == 0:
            self.send_json(400, {"success": False, "message": "文件是空的"})
            return
        ext = EXT_BY_TYPE.get(kind)
        if ext is None:
            self.send_json(415, {"success": False, "message": f"不支持的格式：{kind}"})
            return
        os.makedirs(FILES, exist_ok=True)
        digest = hashlib.sha1(data).hexdigest()[:24]
        name = digest + ext
        target = os.path.join(FILES, name)
        with open(target, "wb") as handle:
            handle.write(data)
        log(f"upload {name} {len(data)}B {kind}")
        threading.Thread(target=clean_old, daemon=True).start()
        self.send_json(200, {
            "success": True,
            "data": {
                "url": f"{self.public_base()}/hfsy-refs/f/{name}",
                "name": name,
                "bytes": len(data),
            },
        })


def main():
    if TOKEN == "":
        raise SystemExit("必须先设置 HFSY_REFS_TOKEN，否则等于开了个公开上传点")
    os.makedirs(FILES, exist_ok=True)
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    log(f"hfsy-refs 监听 127.0.0.1:{PORT}，目录 {FILES}，保留 {TTL}s")
    server.serve_forever()


if __name__ == "__main__":
    main()