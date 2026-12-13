"""v1.69 ブラウザ／404徹底チェック回帰テスト。

検証すること:
- 本体: 不明パスが真っ白404でなく日本語案内、/api/ はJSON 404
- 本体: 末尾スラッシュ違い（/browse/）は正しいパスへリダイレクト
- 本体: 未ログインのAPIはログイン画面HTMLでなく401 JSON
- 本体: /docs・/openapi.json を出さない
- 簡易ブラウジング: 認証情報付きURL・特権ポート拒否、formmethod書き換え、
  CSSのcharset、エラー画面のviewport、空応答で真っ白にしない
- 別サービス: favicon/robots、POSTのSW受け皿、healthz no-store
- Bare: 日本語ヘッダー値が壊れない、コロン無しヘッダー行で落ちない、
  負のchunkサイズ拒否、Content-Length重複結合、IDNホスト
- トークン: iat/orig の型検証・未来iat拒否
- 閲覧ページ: URL正規化の検証、JSONページ誤検知防止等の静的確認

実行: python3 test/test_browser_bugcheck_v169.py
"""

import asyncio
import importlib.util
import json
import os
import socket
import sys
import threading
import time

ROOT = os.path.join(os.path.dirname(__file__), "..")
sys.path.insert(0, ROOT)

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


# ── 本体 ─────────────────────────────────────────────────────────────
import core  # noqa: E402
import main  # noqa: E402


async def _fake_settings():
    return {"site_public": True, "blocked_ip_hashes": [],
            "blocked_ip_prefix_hashes": [], "bandwidth_mode": "normal",
            "emergency": False, "web_proxy_enabled": False}


async def _fake_generation():
    return None


core.get_site_settings = _fake_settings
core.get_session_generation = _fake_generation
main.core.get_site_settings = _fake_settings

from fastapi.testclient import TestClient  # noqa: E402

client = TestClient(main.app, raise_server_exceptions=False)
client.cookies.set("choco_auth", core.make_session_cookie(0))

resp = client.get("/nonexistent-page", follow_redirects=False)
check("不明パスは日本語案内404（真っ白でない）",
      resp.status_code == 404 and "ページが見つかりません" in resp.text
      and 'href="/"' in resp.text)
resp = client.get("/api/nonexistent", follow_redirects=False)
check("/api/不明パスはJSON 404",
      resp.status_code == 404 and resp.json().get("error") == "not_found")
resp = client.get("/browse/", follow_redirects=False)
check("/browse/ は /browse へリダイレクト",
      resp.status_code == 302 and resp.headers.get("location") == "/browse")
resp = client.get("/about/?x=1", follow_redirects=False)
check("末尾スラッシュ+クエリも保持してリダイレクト",
      resp.status_code == 302
      and resp.headers.get("location") == "/about?x=1")
resp = client.post("/nonexistent-page", follow_redirects=False)
check("POST不明パスも生detailでない",
      resp.status_code == 405 and "detail" not in resp.text)
resp = client.get("/static/nonexistent.js", follow_redirects=False)
check("静的ファイル404も生detailでない",
      resp.status_code == 404 and "detail" not in resp.text)
for path in ("/docs", "/openapi.json", "/redoc"):
    resp = client.get(path, follow_redirects=False)
    check(f"{path} を出さない", resp.status_code == 404)

anon = TestClient(main.app, raise_server_exceptions=False)
resp = anon.get("/api/web-proxy/status", follow_redirects=False)
check("未ログインAPIは401 JSON（ログイン画面HTMLでない）",
      resp.status_code == 401 and resp.json().get("error") == "unauthorized")
resp = anon.get("/browse", follow_redirects=False)
check("未ログイン画面は従来通りログインへ",
      resp.status_code in (302, 307)
      and resp.headers.get("location") == "/login")

# ── 簡易ブラウジング ─────────────────────────────────────────────────
from routers import browse  # noqa: E402

target, err = browse._normalize_target(
    "https://user:pass@example.com/", None)
check("認証情報付きURLを拒否", target is None and err)
target, err = browse._normalize_target("https://example.com:22/", None)
check("特権ポートを拒否", target is None and err)
target, err = browse._normalize_target("https://example.com:8443/", None)
check("通常の非標準ポートは許可", target is not None and err is None)
target, err = browse._normalize_target("https://example.com:bad/", None)
check("不正ポートで落ちない", target is None and err)


def rw(html, base="https://example.com/dir/page.html"):
    r = browse._BrowseRewriter(base)
    r.feed(html)
    return r.result()


out = rw('<form method="post" action="/s">'
         '<button formmethod="post">go</button></form>')
check("formmethod=postもGETに寄る",
      'formmethod="get"' in out and 'method="get"' in out)
check("エラー画面にviewportがある",
      'name="viewport"' in browse._error_page("x"))
check("共有IP前提でレート上限が緩和されている",
      browse._BROWSE_RATE_MAX >= 40
      and browse._BROWSE_ASSET_RATE_MAX >= 600)

with open(os.path.join(ROOT, "routers", "browse.py"), encoding="utf-8") as f:
    browse_src = f.read()
check("CSS応答にcharset=utf-8が付く",
      browse_src.count('media_type="text/css; charset=utf-8"') == 2)
check("空応答・1xx応答で真っ白にしない",
      "status < 200" in browse_src and "or not body" in browse_src)

with open(os.path.join(ROOT, "templates", "browse.html"),
          encoding="utf-8") as f:
    browse_html = f.read()
check("ブラウジング入力欄が16px（iPad自動ズーム防止）",
      "font-size: 16px" in browse_html)
check("無効ボタンの見た目がある", ".browse-url-btn:disabled" in browse_html)

# ── 別サービス / Bare / トークン ─────────────────────────────────────
SECRET = "v169-test-secret"
os.environ["PROXY_TOKEN_SECRET"] = SECRET
os.environ["BARE_ALLOW_PRIVATE_FOR_TESTS"] = "1"
os.environ["BARE_BANDWIDTH_KBPS"] = "0"
PROXY_DIR = os.path.join(ROOT, "proxy-service")
sys.path.insert(0, PROXY_DIR)
import bare  # noqa: E402
import token_auth  # noqa: E402

spec = importlib.util.spec_from_file_location(
    "proxy_service_app_v169", os.path.join(PROXY_DIR, "app.py"))
proxy_app = importlib.util.module_from_spec(spec)
spec.loader.exec_module(proxy_app)
pclient = TestClient(proxy_app.app, raise_server_exceptions=False)

resp = pclient.get("/favicon.ico")
check("別サービスfaviconが200", resp.status_code == 200
      and "svg" in resp.headers.get("content-type", ""))
resp = pclient.get("/robots.txt")
check("別サービスrobots.txtが200", resp.status_code == 200
      and "Disallow: /" in resp.text)
resp = pclient.get("/healthz")
check("healthzにno-storeが付く",
      resp.headers.get("cache-control") == "no-store")

session = token_auth.issue_token(SECRET, "session", 2, 3600)
pclient.cookies.set("web_proxy_session", session)
resp = pclient.post("/~/sj/https://example.com/submit",
                    follow_redirects=False)
check("POSTがSWに拾われなくても案内ページ（405でない）",
      resp.status_code == 200 and "ページを準備しています" in resp.text)


def _raw_upstream():
    server = socket.socket()
    server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    server.bind(("127.0.0.1", 0))
    server.listen(5)
    port = server.getsockname()[1]

    def serve():
        while True:
            try:
                conn, _ = server.accept()
            except OSError:
                return
            data = b""
            while b"\r\n\r\n" not in data:
                chunk = conn.recv(4096)
                if not chunk:
                    break
                data += chunk
            if b"/jp-header" in data:
                body = b"ok"
                conn.sendall(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\n"
                    "Content-Disposition: attachment; "
                    "filename*=UTF-8''%E6%97%A5%E6%9C%AC.txt\r\n"
                    "X-Jp: ".encode()
                    + "日本語".encode("utf-8")
                    + b"\r\nContent-Length: 2\r\n\r\n" + body)
            elif b"/no-colon" in data:
                conn.sendall(b"HTTP/1.1 200 OK\r\nGarbageLine\r\n"
                             b"Content-Type: text/plain\r\n"
                             b"Content-Length: 2\r\n\r\nok")
            elif b"/neg-chunk" in data:
                conn.sendall(b"HTTP/1.1 200 OK\r\n"
                             b"Transfer-Encoding: chunked\r\n\r\n"
                             b"-1\r\nok\r\n0\r\n\r\n")
            elif b"/dup-cl" in data:
                conn.sendall(b"HTTP/1.1 200 OK\r\n"
                             b"Content-Type: text/plain\r\n"
                             b"Content-Length: 2, 2\r\n\r\nok")
            else:
                conn.sendall(b"HTTP/1.1 200 OK\r\n"
                             b"Content-Length: 2\r\n\r\nok")
            conn.close()

    threading.Thread(target=serve, daemon=True).start()
    return port


UPSTREAM_PORT = _raw_upstream()


def bare_get(path):
    return pclient.get(
        "/bare/v3/?cache=test",
        headers={"X-Bare-URL": f"http://127.0.0.1:{UPSTREAM_PORT}{path}",
                 "X-Bare-Headers": json.dumps({"User-Agent": "Test/1.0"})})


resp = bare_get("/jp-header")
headers_obj = json.loads(resp.headers.get("x-bare-headers", "{}"))
check("日本語ヘッダー値が壊れずに届く",
      resp.status_code == 200 and headers_obj.get("X-Jp") == "日本語")
resp = bare_get("/no-colon")
check("コロン無しヘッダー行で応答全体が落ちない",
      resp.status_code == 200 and resp.content == b"ok")
resp = bare_get("/dup-cl")
check("Content-Length重複結合（2, 2）でも表示できる",
      resp.status_code == 200 and resp.content == b"ok")


async def _neg_chunk():
    reader = asyncio.StreamReader()
    reader.feed_data(b"-1\r\nok\r\n0\r\n\r\n")
    reader.feed_eof()

    class _Writer:
        def close(self):
            pass

    upstream = bare._Upstream(reader, _Writer())
    try:
        async for _ in upstream.body_chunks(
                "GET", 200, [("Transfer-Encoding", "chunked")]):
            pass
        return False
    except bare.BareError:
        return True


check("負のchunkサイズを拒否", asyncio.run(_neg_chunk()))
check("ボディ無通信タイムアウトが120秒",
      bare._BODY_READ_TIMEOUT == 120.0)

with open(os.path.join(PROXY_DIR, "bare.py"), encoding="utf-8") as f:
    bare_src = f.read()
check("IDNホストをpunycode化する", 'encode("idna")' in bare_src)
check("x-bare-headersはASCIIエスケープで送る",
      "ensure_ascii=True" in bare_src)

# トークン検証の型チェック
import base64  # noqa: E402
import hashlib  # noqa: E402
import hmac  # noqa: E402


def forge(payload):
    body = base64.urlsafe_b64encode(
        json.dumps(payload).encode()).rstrip(b"=").decode()
    sig = hmac.new(SECRET.encode(), body.encode(),
                   hashlib.sha256).digest()
    return body + "." + base64.urlsafe_b64encode(sig).rstrip(b"=").decode()


now = int(time.time())
bad_orig = forge({"v": 1, "kind": "session", "level": 2,
                  "iat": now, "exp": now + 3600, "orig": "abc"})
check("origが文字列のトークンを拒否（500防止）",
      token_auth.verify_token(SECRET, bad_orig, "session") is None)
future = forge({"v": 1, "kind": "session", "level": 2,
                "iat": now + 100000, "exp": now + 200000})
check("未来iatのトークンを拒否",
      token_auth.verify_token(SECRET, future, "session") is None)
check("長すぎるトークンを拒否",
      token_auth.verify_token(SECRET, "a" * 5000 + ".b", "session") is None)
good = token_auth.issue_token(SECRET, "session", 2, 3600, orig_iat=now)
check("正常なトークンは通る",
      token_auth.verify_token(SECRET, good, "session") is not None)

# ── 閲覧ページ（静的確認） ───────────────────────────────────────────
with open(os.path.join(PROXY_DIR, "static", "page.html"),
          encoding="utf-8") as f:
    page = f.read()
check("URL正規化がURLコンストラクタで検証する",
      "new URL(candidate" in page)
check("JSONページをセッション切れと誤検知しない",
      'doc.contentType === "application/json"' in page)
check("転送量表示がNaNにならない",
      'typeof d.used_bytes !== "number"' in page)
check("iPadで新規タブ時にキーボードを開かない",
      'matchMedia("(pointer:fine)")' in page)
check("Escでパネル・エラー表示を閉じられる",
      'e.key === "Escape"' in page)
check("セッション切れ案内は1回だけ出す",
      "sessionExpiredShown" in page)

print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
