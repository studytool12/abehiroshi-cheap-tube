"""Bare v3 サーバー（proxy-service/bare.py）の単体テスト。

検証すること:
- ヘッダー往復（X-Bare-URL / X-Bare-Headers / X-Bare-Status /
  X-Bare-Headers、分割ヘッダーの結合と分割）
- SSRF遮断（プライベート/ループバック宛先、非httpスキーム、
  認証情報付きURL、特権ポート）
- 認証ゲート（未認証は /bare/v3/ 拒否）
- ストリーミング（chunked、Content-Length、gzip素通し、Range）
- リダイレクト素通し、複数Set-Cookie、POSTボディ転送
- ヘッダーインジェクション（CR/LF混入）の拒否

宛先はローカルに立てたテスト用HTTPサーバー。プライベート宛先許可は
テスト専用環境変数 BARE_ALLOW_PRIVATE_FOR_TESTS=1 で有効化し、
SSRF遮断の検証時は外す。

実行: python3 test/test_bare_proxy.py
"""

import json
import os
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

passed = 0
failed = 0


def check(name, cond):
    global passed, failed
    if cond:
        passed += 1
        print(f"PASS {name}")
    else:
        failed += 1
        print(f"FAIL {name}")


SECRET = "test-secret-for-bare-proxy-0123456789"
os.environ["PROXY_TOKEN_SECRET"] = SECRET
os.environ["BARE_ALLOW_PRIVATE_FOR_TESTS"] = "1"
os.environ["BARE_BANDWIDTH_KBPS"] = "0"  # テストでは速度制限を切る

PROXY_DIR = os.path.join(os.path.dirname(__file__), "..", "proxy-service")
sys.path.insert(0, PROXY_DIR)
import importlib.util  # noqa: E402

import token_auth  # noqa: E402

spec = importlib.util.spec_from_file_location(
    "proxy_service_app_bare", os.path.join(PROXY_DIR, "app.py"))
proxy_app_module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(proxy_app_module)

# ── テスト用上流サーバー ─────────────────────────────────────────────

class UpstreamHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass

    def _send(self, status, body, headers=None, chunked=False):
        self.send_response(status)
        for name, value in (headers or {}).items():
            if isinstance(value, list):
                for item in value:
                    self.send_header(name, item)
            else:
                self.send_header(name, value)
        if chunked:
            self.send_header("Transfer-Encoding", "chunked")
            self.end_headers()
            for i in range(0, len(body), 5):
                part = body[i:i + 5]
                self.wfile.write(b"%x\r\n%s\r\n" % (len(part), part))
            self.wfile.write(b"0\r\n\r\n")
        else:
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)

    def do_GET(self):
        if self.path == "/hello":
            self._send(200, b"hello bare",
                       {"Content-Type": "text/plain", "X-Custom": "yes"})
        elif self.path == "/echo-headers":
            body = json.dumps(dict(self.headers)).encode()
            self._send(200, body, {"Content-Type": "application/json"})
        elif self.path == "/chunked":
            self._send(200, b"chunked-body-content",
                       {"Content-Type": "text/plain"}, chunked=True)
        elif self.path == "/gzip":
            import gzip
            body = gzip.compress(b"gzip-content")
            self._send(200, body, {"Content-Type": "text/plain",
                                   "Content-Encoding": "gzip"})
        elif self.path == "/redirect":
            self._send(302, b"", {"Location": "/hello"})
        elif self.path == "/cookies":
            self._send(200, b"ok",
                       {"Set-Cookie": ["a=1; Path=/", "b=2; Path=/"]})
        elif self.path == "/range":
            data = b"0123456789abcdef"
            range_header = self.headers.get("Range", "")
            if range_header == "bytes=4-7":
                self._send(206, data[4:8],
                           {"Content-Range": "bytes 4-7/16",
                            "Content-Type": "text/plain"})
            else:
                self._send(200, data, {"Content-Type": "text/plain"})
        elif self.path == "/notfound":
            self._send(404, b"nope", {"Content-Type": "text/plain"})
        elif self.path == "/notmod":
            self._send(304, b"", {"ETag": '"abc"'})
        elif self.path == "/big-headers":
            self._send(200, b"ok", {"X-Big": "x" * 5000})
        else:
            self._send(200, b"root", {"Content-Type": "text/plain"})

    do_HEAD = do_GET

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length) if length else b""
        self._send(200, b"echo:" + body, {"Content-Type": "text/plain"})


upstream = ThreadingHTTPServer(("127.0.0.1", 0), UpstreamHandler)
UPSTREAM_PORT = upstream.server_address[1]
threading.Thread(target=upstream.serve_forever, daemon=True).start()
UPSTREAM = f"http://127.0.0.1:{UPSTREAM_PORT}"

# ── クライアント準備 ─────────────────────────────────────────────────
from fastapi.testclient import TestClient  # noqa: E402

client = TestClient(proxy_app_module.app, raise_server_exceptions=False)
entry = token_auth.issue_token(SECRET, "entry", 2, 300)
resp = client.get("/auth", params={"token": entry}, follow_redirects=False)
check("認証してセッション取得", resp.status_code == 302)


def bare_get(path, headers=None, method="GET", body=None, extra=None):
    bare_headers = {"User-Agent": "TestBrowser/1.0", "Accept": "text/html"}
    if headers:
        bare_headers.update(headers)
    request_headers = {
        "X-Bare-URL": UPSTREAM + path,
        "X-Bare-Headers": json.dumps(bare_headers),
    }
    if extra:
        request_headers.update(extra)
    return client.request(method, "/bare/v3/?cache=test",
                          headers=request_headers, content=body)


# ── ヘッダー往復 ─────────────────────────────────────────────────────
resp = bare_get("/hello")
check("Bare経由GET成功（200＋ボディ）",
      resp.status_code == 200 and resp.content == b"hello bare")
check("X-Bare-Statusが返る", resp.headers.get("x-bare-status") == "200")
bare_resp_headers = json.loads(resp.headers.get("x-bare-headers", "{}"))
check("X-Bare-Headersに上流ヘッダーが入る",
      bare_resp_headers.get("X-Custom") == "yes"
      and "text/plain" in bare_resp_headers.get("Content-Type", ""))
check("Content-Lengthがパススルーされる",
      resp.headers.get("content-length") == str(len(b"hello bare")))

resp = bare_get("/echo-headers", headers={"X-Test-Header": "abc"})
echoed = json.loads(resp.content)
check("X-Bare-Headersのヘッダーが上流へ届く",
      echoed.get("X-Test-Header") == "abc"
      and echoed.get("User-Agent") == "TestBrowser/1.0")
check("Hostは宛先authorityになる",
      echoed.get("Host") == f"127.0.0.1:{UPSTREAM_PORT}")
check("hop-by-hop（Connection）は上流へ素通ししない",
      echoed.get("Connection") == "close")

# 分割リクエストヘッダーの結合
long_value = "y" * 4000
joined = json.dumps({"User-Agent": "TestBrowser/1.0", "X-Long": long_value})
split_headers = {"X-Bare-URL": UPSTREAM + "/echo-headers"}
for i in range(0, len(joined), 3072):
    split_headers[f"X-Bare-Headers-{i // 3072}"] = ";" + joined[i:i + 3072]
resp = client.get("/bare/v3/?cache=test", headers=split_headers)
check("分割X-Bare-Headersを結合できる",
      resp.status_code == 200
      and json.loads(resp.content).get("X-Long") == long_value)

# 分割レスポンスヘッダー
resp = bare_get("/big-headers")
check("長いX-Bare-Headersは分割して返る",
      resp.headers.get("x-bare-headers-0", "").startswith(";")
      and resp.headers.get("x-bare-headers-1", "").startswith(";"))

# ── ストリーミング・圧縮・Range・リダイレクト ────────────────────────
resp = bare_get("/chunked")
check("chunked応答をストリーミングできる",
      resp.status_code == 200 and resp.content == b"chunked-body-content")

resp = bare_get("/gzip", extra={"Accept-Encoding": "gzip"})
# TestClient（httpx）が自動解凍するため、ヘッダー維持と
# 解凍後コンテンツの一致で素通しを確認する。
check("gzipは解凍せず素通し（Content-Encoding維持）",
      resp.headers.get("content-encoding") == "gzip"
      and resp.content == b"gzip-content")

resp = bare_get("/range", headers={"Range": "bytes=4-7"})
check("Rangeリクエストが通る（206）",
      resp.headers.get("x-bare-status") == "206" and resp.content == b"4567")

resp = bare_get("/redirect")
check("リダイレクトは追従せず素通し",
      resp.headers.get("x-bare-status") == "302"
      and json.loads(resp.headers["x-bare-headers"]).get("Location") == "/hello")

resp = bare_get("/cookies")
cookies = json.loads(resp.headers["x-bare-headers"]).get("Set-Cookie")
check("複数Set-Cookieがリストで返る",
      isinstance(cookies, list) and len(cookies) == 2)

resp = bare_get("/notfound")
check("上流404はX-Bare-Status=404で200返却",
      resp.status_code == 200 and resp.headers.get("x-bare-status") == "404")

resp = bare_get("/echo", method="POST", body=b"post-body-data")
check("POSTボディが転送される", resp.content == b"echo:post-body-data")

# ── 認証ゲート ───────────────────────────────────────────────────────
anon = TestClient(proxy_app_module.app, raise_server_exceptions=False)
resp = anon.get("/bare/v3/", headers={
    "X-Bare-URL": UPSTREAM + "/hello", "X-Bare-Headers": "{}"})
check("未認証のBareは401拒否", resp.status_code == 401)

# ── SSRF遮断（テスト許可を外して検証） ───────────────────────────────
os.environ.pop("BARE_ALLOW_PRIVATE_FOR_TESTS", None)
for name, url in [
    ("ループバック宛先を遮断", "http://127.0.0.1:9/"),
    ("プライベートIP宛先を遮断", "http://192.168.1.1/"),
    ("リンクローカル宛先を遮断", "http://169.254.169.254/latest/meta-data/"),
    ("CGNAT宛先を遮断", "http://100.64.0.1/"),
    ("IPv6ループバックを遮断", "http://[::1]/"),
    ("localhost名を遮断", "http://localhost:9/"),
]:
    resp = client.get("/bare/v3/", headers={
        "X-Bare-URL": url, "X-Bare-Headers": "{}"})
    check(name, resp.status_code == 403)

for name, url in [
    ("非httpスキームを拒否", "file:///etc/passwd"),
    ("認証情報付きURLを拒否", "http://user:pass@example.com/"),
    ("特権ポートを拒否", "http://example.com:22/"),
]:
    resp = client.get("/bare/v3/", headers={
        "X-Bare-URL": url, "X-Bare-Headers": "{}"})
    check(name, resp.status_code in (400, 403))

# ヘッダーインジェクション
os.environ["BARE_ALLOW_PRIVATE_FOR_TESTS"] = "1"
resp = client.get("/bare/v3/", headers={
    "X-Bare-URL": UPSTREAM + "/hello",
    "X-Bare-Headers": json.dumps({"X-Evil": "a\r\nInjected: 1"})})
check("CR/LF混入ヘッダーを拒否", resp.status_code == 400)

resp = client.get("/bare/v3/", headers={"X-Bare-Headers": "{}"})
check("X-Bare-URLなしは400", resp.status_code == 400)

# ── v1.66 バグチェック回帰テスト ─────────────────────────────────────
# 304はHTTPステータス200で返し x-bare-status で伝える
# （bare-transport は !response.ok で例外を投げるため）
resp = client.get("/bare/v3/?cache=abc", headers={
    "X-Bare-URL": UPSTREAM + "/notmod", "X-Bare-Headers": "{}"})
check("304はHTTP200＋x-bare-status:304で返す",
      resp.status_code == 200 and resp.headers.get("x-bare-status") == "304")

# セッション延命エンドポイント
resp = client.get("/session/keepalive")
check("セッション延命が新しいクッキーを発行する",
      resp.status_code == 200 and "web_proxy_session=" in resp.headers.get("set-cookie", ""))
resp = TestClient(proxy_app_module.app, raise_server_exceptions=False).get("/session/keepalive")
check("未認証のセッション延命は401", resp.status_code == 401)

# 静的vendorは再検証必須（古いvendorが残らない）
resp = client.get("/static/vendor/bare/index.mjs")
check("vendor静的ファイルはprivate短時間キャッシュ＋再検証",
      resp.status_code == 200
      and "private" in resp.headers.get("cache-control", "")
      and "max-age=300" in resp.headers.get("cache-control", ""))

# 同梱bare-transportの改変点（分割ヘッダー戻り値・duplex条件・credentials）
with open(os.path.join(PROXY_DIR, "static/vendor/bare/index.mjs"), encoding="utf-8") as f:
    bare_js = f.read()
check("bare-transportが分割ヘッダーの結果を返す",
      "return splitHeaders(headers);" in bare_js)
check("bare-transportのduplexはストリーミング時のみ",
      "body instanceof ReadableStream" in bare_js)
check("bare-transportがセッションCookieを送る",
      'credentials: "same-origin"' in bare_js)

print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
