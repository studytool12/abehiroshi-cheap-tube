"""v1.61 玄関プロキシ（自動フォールバック）の単体テスト。

検証すること:
- 環境変数未設定ではミドルウェアを組み込まず従来挙動（mode=disabled）
- プロキシ正常転送（クエリ・ヘッダー・XFF作り直し・シークレット付与・
  リダイレクト素通し・Set-Cookie複数保持・ストリーミング）
- 接続失敗（届いていないことが確実）では本体へフォールバックし、
  POSTボディも正確に再送される
- 読み取りタイムアウト（送信済みかもしれない）では本体で再処理しない
- 転送先の500はそのまま返し、本体で処理し直さない
- サーキットブレーカーが開いて本体応答になり、プローブ成功で自動復旧する
- ボディ上限超過はストリーミング転送され、失敗してもフォールバックしない
- シークレット検証（不一致403・一致で通過しヘッダーは下流に残らない・
  /version と /healthz は例外）
- /api/health/proxy はプロキシ中でもこのサーバー自身が応答する

実行: python3 test/test_gateway_proxy.py
"""

import asyncio
import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import httpx

import gateway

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


# ── テスト用 ASGI 呼び出し ─────────────────────────────────────────
async def call_asgi(app, method="GET", path="/", query=b"", headers=None,
                    body=b"", client=("203.0.113.9", 5555)):
    raw_headers = [(k.lower().encode(), v.encode()) for k, v in (headers or {}).items()]
    scope = {
        "type": "http",
        "http_version": "1.1",
        "method": method,
        "scheme": "https",
        "path": path,
        "raw_path": path.encode(),
        "query_string": query,
        "headers": raw_headers,
        "client": client,
        "server": ("abehiroshi-cheap.onrender.com", 443),
    }
    messages = []
    sent_body = False

    async def receive():
        nonlocal sent_body
        if not sent_body:
            sent_body = True
            return {"type": "http.request", "body": body, "more_body": False}
        await asyncio.Event().wait()
        return {"type": "http.disconnect"}  # pragma: no cover

    async def send(message):
        messages.append(message)

    await app(scope, receive, send)
    start = next(m for m in messages if m["type"] == "http.response.start")
    resp_body = b"".join(
        m.get("body", b"") for m in messages if m["type"] == "http.response.body"
    )
    return start["status"], start.get("headers", []), resp_body


def header_values(raw_headers, name):
    return [
        v.decode("latin-1")
        for k, v in raw_headers
        if k.decode("latin-1").lower() == name
    ]


class DummyApp:
    """本体アプリの代わり。呼ばれた内容を記録して JSON で返す。"""

    def __init__(self):
        self.calls = []

    async def __call__(self, scope, receive, send):
        body = b""
        while True:
            message = await receive()
            if message["type"] == "http.disconnect":
                break
            body += message.get("body", b"")
            if not message.get("more_body", False):
                break
        headers = {
            k.decode("latin-1"): v.decode("latin-1") for k, v in scope.get("headers", [])
        }
        self.calls.append(
            {"method": scope["method"], "path": scope["path"], "body": body,
             "headers": headers}
        )
        payload = json.dumps(
            {"local": True, "method": scope["method"], "path": scope["path"],
             "body": body.decode("utf-8", "replace")}
        ).encode()
        await send({
            "type": "http.response.start",
            "status": 200,
            "headers": [
                (b"content-type", b"application/json"),
                (b"content-length", str(len(payload)).encode()),
                (b"set-cookie", b"local_a=1; Path=/"),
                (b"set-cookie", b"local_b=2; Path=/"),
            ],
        })
        await send({"type": "http.response.body", "body": payload, "more_body": False})


class Upstream:
    """転送先（Pi）の代わり。mode で挙動を切り替える。"""

    def __init__(self):
        self.mode = "ok"
        self.requests = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if self.mode == "connect_error":
            raise httpx.ConnectError("refused", request=request)
        if self.mode == "read_timeout":
            raise httpx.ReadTimeout("slow", request=request)
        if self.mode == "flaky_version":
            # /version の初回だけ接続失敗、2回目から正常（Funnel瞬断の再現）
            if request.url.path == "/version" and len(self.requests) == 1:
                raise httpx.ConnectError("flaky", request=request)
            return httpx.Response(200, json={"ver": "9.99"})
        if request.url.path == "/version":
            if self.mode == "version_500":
                return httpx.Response(500, json={"error": "boom"})
            return httpx.Response(200, json={"ver": "9.99"})
        if self.mode == "status500":
            return httpx.Response(500, json={"upstream_error": True})
        if self.mode == "status403":
            return httpx.Response(403, json={"error": "forbidden"})
        if self.mode == "redirect":
            return httpx.Response(302, headers={"location": "/login?next=/"})
        payload = json.dumps({
            "upstream": True,
            "method": request.method,
            "path": request.url.path,
            "query": request.url.query.decode(),
            "body": request.content.decode("utf-8", "replace"),
            "xff": request.headers.get("x-forwarded-for"),
            "xfproto": request.headers.get("x-forwarded-proto"),
            "xfhost": request.headers.get("x-forwarded-host"),
            "secret": request.headers.get(gateway.SECRET_HEADER),
        }).encode()
        return httpx.Response(
            200,
            content=payload,
            headers=[
                ("content-type", "application/json"),
                ("set-cookie", "up_a=1; Path=/"),
                ("set-cookie", "up_b=2; Path=/"),
            ],
        )


def make_gateway(upstream, dummy, **kwargs):
    kwargs.setdefault("health_interval", 0)
    kwargs.setdefault("probe_interval", 0)
    controller = gateway.GatewayController(
        "https://pi.example.ts.net",
        shared_secret=kwargs.pop("shared_secret", "test-secret"),
        transport=httpx.MockTransport(upstream.handler),
        **kwargs,
    )
    return controller, gateway.GatewayProxyMiddleware(dummy, controller)


async def main():
    # ── 未設定では組み込まない ──────────────────────────────────
    for key in ("PROXY_TARGET_URL", "PROXY_SHARED_SECRET", "PROXY_REQUIRE_SECRET"):
        os.environ.pop(key, None)
    gateway._active_controller = None
    from fastapi import FastAPI

    app = FastAPI()
    before = len(app.user_middleware)
    result = gateway.install(app)
    check("未設定では install が None を返す", result is None)
    check("未設定ではミドルウェアが増えない", len(app.user_middleware) == before)
    check("未設定では mode=disabled", gateway.status()["mode"] == "disabled")

    os.environ["PROXY_TARGET_URL"] = "not-a-url"
    result = gateway.install(app)
    check("不正なURLでは組み込まない（本体応答のまま）",
          result is None and len(app.user_middleware) == before)
    os.environ.pop("PROXY_TARGET_URL", None)

    # ── 正常転送 ────────────────────────────────────────────────
    upstream, dummy = Upstream(), DummyApp()
    controller, mw = make_gateway(upstream, dummy)
    status, headers, body = await call_asgi(
        mw, "POST", "/api/echo", query=b"a=1&b=2",
        headers={"host": "abehiroshi-cheap.onrender.com",
                 "content-type": "application/json",
                 "x-forwarded-for": "198.51.100.99",
                 "x-proxy-secret": "client-forged"},
        body=b'{"hello":"world"}',
    )
    data = json.loads(body)
    check("正常転送: 200で転送先の応答", status == 200 and data["upstream"] is True)
    check("正常転送: クエリとボディが正確", data["query"] == "a=1&b=2"
          and data["body"] == '{"hello":"world"}')
    check("正常転送: XFFは実クライアントIP1件に作り直し",
          data["xff"] == "203.0.113.9")
    check("正常転送: X-Forwarded-Proto/Host 付与",
          data["xfproto"] == "https" and data["xfhost"] == "abehiroshi-cheap.onrender.com")
    check("正常転送: シークレットは設定値で上書き（偽装不可）",
          data["secret"] == "test-secret")
    check("正常転送: Set-Cookie複数を保持",
          header_values(headers, "set-cookie") == ["up_a=1; Path=/", "up_b=2; Path=/"])
    check("正常転送: 本体は呼ばれない", dummy.calls == [])
    check("正常転送: mode=proxy", controller.status()["mode"] == "proxy")

    upstream.mode = "redirect"
    status, headers, _ = await call_asgi(mw, "GET", "/old")
    check("リダイレクトは追従せずそのまま返す",
          status == 302 and header_values(headers, "location") == ["/login?next=/"])
    upstream.mode = "ok"

    status, _, body = await call_asgi(mw, "GET", "/api/health/proxy")
    check("/api/health/proxy は転送せず本体が応答",
          status == 200 and json.loads(body)["local"] is True)
    await controller.stop()

    # ── 接続失敗 → フォールバック（POSTボディ再送） ─────────────
    upstream, dummy = Upstream(), DummyApp()
    upstream.mode = "connect_error"
    controller, mw = make_gateway(upstream, dummy, failure_threshold=100)
    status, _, body = await call_asgi(
        mw, "POST", "/api/login", body=b'{"pass":"x"}',
        headers={"content-type": "application/json"},
    )
    data = json.loads(body)
    check("接続失敗: 本体で応答する", status == 200 and data["local"] is True)
    check("接続失敗: POSTボディが正確に再送される",
          dummy.calls and dummy.calls[0]["body"] == b'{"pass":"x"}')
    await controller.stop()

    # ── 読み取りタイムアウト → 再処理しない ─────────────────────
    upstream, dummy = Upstream(), DummyApp()
    upstream.mode = "read_timeout"
    controller, mw = make_gateway(upstream, dummy, failure_threshold=100)
    status, _, _ = await call_asgi(mw, "POST", "/api/feedback", body=b"{}")
    check("読み取りタイムアウト: 502を返す", status == 502)
    check("読み取りタイムアウト: 本体で再処理しない（二重処理回避）",
          dummy.calls == [])
    await controller.stop()

    # ── GET転送失敗（Funnel空応答等）→ 本体フォールバック（v2.72） ──
    upstream, dummy = Upstream(), DummyApp()
    upstream.mode = "read_timeout"
    controller, mw = make_gateway(upstream, dummy, failure_threshold=100)
    status, _, body = await call_asgi(mw, "GET", "/login")
    check("GET転送失敗: 502ではなく本体で応答する",
          status == 200 and json.loads(body)["local"] is True)
    await controller.stop()

    # ── 転送先403は成功扱いにしない（v2.72） ───────────────────
    upstream, dummy = Upstream(), DummyApp()
    upstream.mode = "status403"
    controller, mw = make_gateway(upstream, dummy, failure_threshold=2)
    controller.consecutive_failures = 1
    status, _, _ = await call_asgi(mw, "GET", "/")
    check("転送先403: そのまま返す", status == 403)
    check("転送先403: 失敗カウントを消さない（ブレーカー判定は探知に委ねる）",
          controller.consecutive_failures == 1)
    await controller.stop()

    # ── 探知の瞬断は1回取り直す（v2.72） ───────────────────────
    upstream, dummy = Upstream(), DummyApp()
    upstream.mode = "flaky_version"
    controller, mw = make_gateway(upstream, dummy)
    ok = await controller.probe_once()
    check("探知: 初回接続失敗でも取り直して成功する", ok
          and controller.status()["mode"] == "proxy"
          and controller.consecutive_failures == 0)
    await controller.stop()

    # ── 転送先500はそのまま ─────────────────────────────────────
    upstream, dummy = Upstream(), DummyApp()
    upstream.mode = "status500"
    controller, mw = make_gateway(upstream, dummy, failure_threshold=2)
    status, _, body = await call_asgi(mw, "GET", "/api/search")
    check("転送先500: そのまま返す", status == 500
          and json.loads(body)["upstream_error"] is True)
    check("転送先500: 本体で処理し直さない", dummy.calls == [])
    check("転送先500: ブレーカーは開かない（生きている証拠）",
          controller.status()["mode"] == "proxy")
    await controller.stop()

    # ── サーキットブレーカー開閉と自動復旧 ──────────────────────
    upstream, dummy = Upstream(), DummyApp()
    upstream.mode = "connect_error"
    controller, mw = make_gateway(upstream, dummy, failure_threshold=2)
    await call_asgi(mw, "GET", "/")
    check("ブレーカー: 閾値未満では開かない",
          controller.status()["mode"] == "proxy")
    await call_asgi(mw, "GET", "/")
    check("ブレーカー: 連続失敗で開き fallback になる",
          controller.status()["mode"] == "fallback")
    upstream_calls_before = len(upstream.requests)
    status, _, body = await call_asgi(mw, "GET", "/")
    check("ブレーカー開放中: 転送を試みず本体で応答",
          status == 200 and json.loads(body)["local"] is True
          and len(upstream.requests) <= upstream_calls_before + 1)  # 裏プローブ分のみ許容
    upstream.mode = "ok"
    ok = await controller.probe_once()
    check("ブレーカー: プローブ成功で自動復旧", ok
          and controller.status()["mode"] == "proxy")
    status, _, body = await call_asgi(mw, "GET", "/api/echo")
    check("復旧後: 再びプロキシ転送される",
          status == 200 and json.loads(body)["upstream"] is True)
    await controller.stop()

    # ── ボディ上限超過 ──────────────────────────────────────────
    upstream, dummy = Upstream(), DummyApp()
    controller, mw = make_gateway(upstream, dummy, body_buffer_limit=8,
                                  failure_threshold=100)
    big = b"x" * 100
    status, _, body = await call_asgi(mw, "POST", "/api/echo", body=big)
    check("上限超過: ストリーミング転送される",
          status == 200 and json.loads(body)["body"] == "x" * 100)
    upstream.mode = "connect_error"
    status, _, _ = await call_asgi(mw, "POST", "/api/echo", body=big)
    check("上限超過+接続失敗: フォールバックせず502",
          status == 502 and dummy.calls == [])
    await controller.stop()

    # ── シークレット検証（Pi側） ────────────────────────────────
    dummy = DummyApp()
    gate = gateway.SecretGateMiddleware(dummy, "pi-secret")
    status, _, _ = await call_asgi(gate, "GET", "/")
    check("シークレット無し: 403", status == 403 and dummy.calls == [])
    status, _, _ = await call_asgi(
        gate, "GET", "/", headers={"x-proxy-secret": "wrong"})
    check("シークレット不一致: 403", status == 403 and dummy.calls == [])
    status, _, _ = await call_asgi(
        gate, "GET", "/", headers={"x-proxy-secret": "pi-secret"})
    check("シークレット一致: 通過", status == 200 and len(dummy.calls) == 1)
    check("シークレットは下流に残らない",
          "x-proxy-secret" not in dummy.calls[0]["headers"])
    dummy.calls.clear()
    status, _, _ = await call_asgi(gate, "GET", "/version")
    check("/version は例外で通る", status == 200 and len(dummy.calls) == 1)
    status, _, _ = await call_asgi(gate, "GET", "/healthz")
    check("/healthz は例外で通る", status == 200)
    status, _, _ = await call_asgi(gate, "GET", "/api/health/deep")
    check("/api/health/deep は例外にしない", status == 403)

    # ── 本体アプリへの組み込み確認（未設定） ────────────────────
    gateway._active_controller = None
    import main as main_module

    names = [m.cls.__name__ for m in main_module.app.user_middleware]
    check("本体: 未設定では玄関プロキシが組み込まれていない",
          "GatewayProxyMiddleware" not in names
          and "SecretGateMiddleware" not in names)
    check("本体: mode=disabled", gateway.status()["mode"] == "disabled")

    print(f"\n{passed} passed, {failed} failed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
