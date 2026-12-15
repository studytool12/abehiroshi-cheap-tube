"""v1.68 ブラウザ／簡易ブラウジングのバグチェック回帰テスト。

検証すること:
- 簡易ブラウジング: <base href> を相対参照の基準にする
- 簡易ブラウジング: 自己終了形式の meta refresh もプロキシ内に留める
- 簡易ブラウジング: formaction 書き換え・ping 除去・@import 文字列形式
- 簡易ブラウジング: 遅延読み込み画像（data-src）の差し替え
- 簡易ブラウジング: 取得先スクリプトが本体オリジンで実行されないCSP
- 簡易ブラウジング: 中身のない上流応答で真っ白にしない
- Bare: 分割ヘッダー境界が空白で終わらない（JSON破壊防止）
- Bare: 不正ステータス・不正ヘッダーで応答全体が落ちない
- 別サービス: セッション延命の絶対上限（12時間）とReferrer-Policy
- 閲覧ページ: 保存データ破損耐性・エラー表示を閉じられる・初期化タイムアウト

実行: python3 test/test_browser_bugcheck_v168.py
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


# ── 簡易ブラウジング ────────────────────────────────────────────────
from routers import browse  # noqa: E402


def rw(html, base="https://example.com/dir/page.html"):
    r = browse._BrowseRewriter(base)
    r.feed(html)
    return r.result()


out = rw('<head><base href="https://cdn.example.org/assets/"></head>'
         '<body><img src="a.png"><a href="b.html">x</a>')
check("<base href>が相対参照の基準になる",
      "cdn.example.org%2Fassets%2Fa.png" in out
      and "cdn.example.org%2Fassets%2Fb.html" in out)

out = rw('<meta http-equiv="refresh" content="0; url=https://evil.example/x" />')
check("自己終了meta refreshもプロキシ内に留まる",
      "/browse/go?u=https%3A%2F%2Fevil.example%2Fx" in out
      and 'url=https://evil.example' not in out)

out = rw('<form action="/s"><button formaction="https://evil.example/post">go'
         '</button></form>')
check("formactionがプロキシ経由に書き換わる",
      'formaction="/browse/go?u=https%3A%2F%2Fevil.example%2Fpost"' in out)

out = rw('<a href="/x" ping="https://tracker.example/p">x</a>')
check("ping属性（追跡送信）が除去される", "ping=" not in out)

out = browse._rewrite_css_urls('@import "theme.css";',
                               "https://example.com/css/main.css")
check('@import "文字列"形式もプロキシ経由になる',
      "/browse/res?u=https%3A%2F%2Fexample.com%2Fcss%2Ftheme.css" in out)

out = rw('<img src="data:image/gif;base64,R0" data-src="/real.jpg">')
check("遅延読み込み画像が本来のURLに差し替わる",
      'src="/browse/res?u=https%3A%2F%2Fexample.com%2Freal.jpg"' in out)

out = rw('<iframe src="/f.html" srcdoc="<p>hi</p>"></iframe>')
check("srcと併記のsrcdocは除去される（src優先）", "srcdoc" not in out)

out = rw('<link rel="preload" as="image" imagesrcset="/a.png 1x">')
check("imagesrcsetが書き換わる", "/browse/res?u=" in out)

out = rw('<svg><image href="/i.png"/><use href="#local"/></svg>')
check("SVG imageのhrefが書き換わり、ローカル参照はそのまま",
      "/browse/res?u=https%3A%2F%2Fexample.com%2Fi.png" in out
      and 'href="#local"' in out)

check("簡易表示CSPで取得先スクリプトを止める",
      "script-src 'none'" in browse._BROWSE_CSP
      and "form-action 'self'" in browse._BROWSE_CSP)

with open(os.path.join(ROOT, "main.py"), encoding="utf-8") as f:
    main_src = f.read()
check("ミドルウェアがルート側CSPを上書きしない",
      'if "frame-ancestors" not in csp' in main_src)

# 中身のない上流応答（204）で真っ白にしない
async def _fake_vip(request):
    return True


async def _fake_safe(host):
    return True


async def _fake_fetch(url, own_host=None, range_header=None):
    return 204, "text/html", b"", url, ""


browse.is_vip = _fake_vip
browse._host_is_safe = _fake_safe
browse._fetch_capped_range = _fake_fetch
browse._browse_rate.clear()

from starlette.requests import Request  # noqa: E402

scope = {"type": "http", "method": "GET", "path": "/browse/go",
         "query_string": b"u=https%3A%2F%2Fexample.com%2F",
         "headers": [], "client": ("203.0.113.1", 12345),
         "server": ("abehiroshi-cheap.onrender.com", 443),
         "scheme": "https"}
resp = asyncio.run(browse.browse_go(
    Request(scope), u="https://example.com/"))
check("204応答は案内ページになる（真っ白にしない）",
      resp.status_code == 502
      and "中身のない応答" in resp.body.decode("utf-8"))
check("案内ページにもCSPが付く",
      "script-src 'none'" in resp.headers.get("content-security-policy", ""))

check("CSSの@charsetで文字化けしない",
      "日本語" in browse._decode_text(
          '@charset "Shift_JIS"; /* 日本語 */'.encode("cp932"), "text/css"))

# ── Bare ─────────────────────────────────────────────────────────────
SECRET = "test-only-secret-for-browser-bugcheck-v168"
os.environ["PROXY_TOKEN_SECRET"] = SECRET
os.environ["BARE_ALLOW_PRIVATE_FOR_TESTS"] = "1"
os.environ["BARE_BANDWIDTH_KBPS"] = "0"
PROXY_DIR = os.path.join(ROOT, "proxy-service")
sys.path.insert(0, PROXY_DIR)
import bare  # noqa: E402
import token_auth  # noqa: E402

value = "x" * 3071 + " " + "y" * 100
split = bare._split_response_headers({"x-bare-headers": value})
joined = "".join(split[f"x-bare-headers-{i}"][1:]
                 for i in range(len(split)))
check("分割ヘッダーの境界が空白で終わらず往復できる",
      joined == value
      and not split["x-bare-headers-0"].endswith(" "))

spec = importlib.util.spec_from_file_location(
    "proxy_service_app_v168", os.path.join(PROXY_DIR, "app.py"))
proxy_app = importlib.util.module_from_spec(spec)
spec.loader.exec_module(proxy_app)


def _raw_upstream():
    """不正ステータス／不正ヘッダーを返す生ソケット上流。"""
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
            if b"/bad-status" in data:
                conn.sendall(b"HTTP/1.1 999 Weird\r\n"
                             b"Content-Length: 2\r\n\r\nok")
            else:
                conn.sendall(b"HTTP/1.1 200 OK\r\n"
                             b"Bad Header: nope\r\n"
                             b"Content-Type: text/plain\r\n"
                             b"Content-Type: text/html\r\n"
                             b"Content-Length: 2\r\n"
                             b"Content-Length: 2\r\n"
                             b"X-Good: yes\r\n\r\nok")
            conn.close()

    threading.Thread(target=serve, daemon=True).start()
    return port


UPSTREAM_PORT = _raw_upstream()

from fastapi.testclient import TestClient  # noqa: E402

client = TestClient(proxy_app.app, raise_server_exceptions=False)
entry = token_auth.issue_token(SECRET, "entry", 2, 300)
resp = client.get("/auth", params={"token": entry}, follow_redirects=False)
check("認証してセッション取得", resp.status_code == 302)
check("/auth応答にReferrer-Policyが付く",
      resp.headers.get("referrer-policy") == "no-referrer")


def bare_get(path):
    return client.get(
        "/bare/v3/?cache=test",
        headers={"X-Bare-URL": f"http://127.0.0.1:{UPSTREAM_PORT}{path}",
                 "X-Bare-Headers": json.dumps({"User-Agent": "Test/1.0"})})


resp = bare_get("/bad-status")
check("不正ステータス（999）は502で案内する",
      resp.status_code == 502
      and resp.json().get("code") == "UPSTREAM_INVALID")

resp = bare_get("/bad-header")
headers_obj = json.loads(resp.headers.get("x-bare-headers", "{}"))
check("不正ヘッダーは落とし、正常分は表示できる",
      resp.status_code == 200 and resp.content == b"ok"
      and headers_obj.get("X-Good") == "yes"
      and "Bad Header" not in headers_obj
      and headers_obj.get("Content-Type") == "text/plain")

# セッション延命の絶対上限
old_session = token_auth.issue_token(
    SECRET, "session", 2, 3600,
    orig_iat=int(time.time()) - token_auth.SESSION_MAX_SECONDS - 60)
client.cookies.set("web_proxy_session", old_session)
resp = client.get("/session/keepalive")
check("12時間を超えたセッションは延命できず入り直しになる",
      resp.status_code == 401)

fresh_session = token_auth.issue_token(
    SECRET, "session", 2, 3600, orig_iat=int(time.time()))
client.cookies.set("web_proxy_session", fresh_session)
resp = client.get("/session/keepalive")
check("新しいセッションは延命できる", resp.status_code == 200)

# ── 閲覧ページ ───────────────────────────────────────────────────────
with open(os.path.join(PROXY_DIR, "static", "page.html"),
          encoding="utf-8") as f:
    page = f.read()
check("保存データ破損でも初期化が落ちない形になっている",
      "function sanitizeList" in page)
check("エラー表示を閉じられる", 'id="errCloseBtn"' in page)
check("初期化失敗時の再試行は再読み込みになる",
      "if (!ready) { location.reload(); return; }" in page)
check("スクリプト読み込みにタイムアウトがある",
      'withTimeout(loadScript("/static/vendor/scramjet/scramjet.js")' in page)
check("タブを閉じた先が復元待ちなら読み込む",
      "now.pendingRestore && ready" in page)

with open(os.path.join(PROXY_DIR, "static", "vendor", "bare", "index.mjs"),
          encoding="utf-8") as f:
    bare_js = f.read()
check("bare-transport分割境界も空白で終わらない",
      'value[end - 1] === " "' in bare_js)

print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
