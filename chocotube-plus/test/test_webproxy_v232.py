"""v2.32 Webプロキシ緩和・高速化・分散のテスト。

- 資格: VIP（個人/共有）以上が対象、一般・アノンは対象外
- TTLは従来通り（入口5分・セッション60分・延命上限12時間）
- Bare二段制限: 通常は緩和、メディア・大容量は従来級
- DNSキャッシュ（検証済みグローバルIPのみ）、ヘッジド接続、共有SSL
- 内部補助API: 認証必須、正規化、キャッシュ、エラー伝播
- 本体側 fetch_aux: 未設定・失敗時は None（ローカルへフォールバック）

実行: /tmp/abe-venv/bin/python test/test_webproxy_v232.py
"""

import asyncio
import importlib.util
import os
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
PROXY_DIR = os.path.join(os.path.dirname(__file__), "..", "proxy-service")
sys.path.insert(0, PROXY_DIR)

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


SECRET = "test-secret-v232-only"
os.environ["WEB_PROXY_TOKEN_SECRET"] = SECRET
os.environ["WEB_PROXY_SERVICE_URL"] = "https://proxy.example.com"
os.environ["PROXY_TOKEN_SECRET"] = SECRET
for key in ("BARE_BANDWIDTH_KBPS", "BARE_HEAVY_BANDWIDTH_KBPS",
            "BARE_CONCURRENCY", "BARE_MAX_RESPONSE_MB",
            "BARE_HEAVY_MAX_RESPONSE_MB", "BARE_HEAVY_THRESHOLD_MB",
            "BARE_MONTHLY_MAX_MB", "BARE_ALLOW_PRIVATE_FOR_TESTS"):
    os.environ.pop(key, None)

import aux_api  # noqa: E402
import bare  # noqa: E402
import token_auth  # noqa: E402
from routers import aux_offload, users, vip, web_proxy  # noqa: E402

# ── TTLは従来通り ────────────────────────────────────────────────────
check("入口TTL 300秒のまま", web_proxy.ENTRY_TTL_SECONDS == 300
      and token_auth.ENTRY_TTL_SECONDS == 300)
check("セッションTTL 3600秒のまま", token_auth.SESSION_TTL_SECONDS == 3600)
check("延命上限 12時間のまま", token_auth.SESSION_MAX_SECONDS == 12 * 3600)

# ── 資格判定 ─────────────────────────────────────────────────────────
class FakeRequest:
    cookies = {}
    headers = {}
    client = None


def run_eligible(owner=False, user=None, role=None):
    async def fake_is_owner(request):
        return owner

    async def fake_current_user(request):
        return user

    async def fake_role(request):
        return role

    orig = (vip.is_owner, users.current_user, vip._role_of)
    vip.is_owner, users.current_user, vip._role_of = (
        fake_is_owner, fake_current_user, fake_role)
    try:
        return asyncio.run(web_proxy._eligible_level(FakeRequest()))
    finally:
        vip.is_owner, users.current_user, vip._role_of = orig


check("ownerは対象", run_eligible(owner=True) == "owner")
check("個人VIPは対象", run_eligible(user={"level": 1}) == 1)
check("個人SVIPは対象", run_eligible(user={"level": 2}) == 2)
check("共有VIPは対象", run_eligible(role="vip") == 1)
check("共有VIP＋個人一般でも対象",
      run_eligible(user={"level": 0}, role="vip") == 1)
check("共有VIP＋個人SVIPは2",
      run_eligible(user={"level": 2}, role="vip") == 2)
check("個人一般は対象外", run_eligible(user={"level": 0}) is None)
check("アノンは対象外", run_eligible() is None)
check("不正レベルは対象外", run_eligible(user={"level": "1"}) is None)

vip_entry = web_proxy.issue_entry_token(1)
check("VIPトークンを別サービスが検証できる",
      token_auth.verify_token(SECRET, vip_entry, "entry") is not None)
general_entry = token_auth.issue_token(SECRET, "entry", 0, 300)
check("一般トークンは拒否",
      token_auth.verify_token(SECRET, general_entry, "entry") is None)

# ── Bare既定値と二段制限 ─────────────────────────────────────────────
with open(os.path.join(PROXY_DIR, "bare.py"), encoding="utf-8") as f:
    bare_py = f.read()
check("通常速度の既定8192KB/s", '"BARE_BANDWIDTH_KBPS", 8192' in bare_py)
check("heavy速度の既定1024KB/s",
      '"BARE_HEAVY_BANDWIDTH_KBPS", 1024' in bare_py)
check("同時接続の既定256", '"BARE_CONCURRENCY", 256' in bare_py)
check("通常上限の既定512MB", '"BARE_MAX_RESPONSE_MB", 512' in bare_py)
check("メディア上限の既定100MB",
      '"BARE_HEAVY_MAX_RESPONSE_MB", 100' in bare_py)
check("大容量閾値の既定20MB", '"BARE_HEAVY_THRESHOLD_MB", 20' in bare_py)
check("月間上限の既定4500MB", '"BARE_MONTHLY_MAX_MB", 4500' in bare_py)
check("リクエストボディ上限128MB",
      "_MAX_REQUEST_BODY = 128 * 1024 * 1024" in bare_py)
check("ストリームチャンク64KB", "_STREAM_CHUNK = 65536" in bare_py)
check("月間上限は無制限でない", bare.limiter.usage()["limit_bytes"]
      == 4500 * 1024 * 1024)


async def limiter_buckets():
    os.environ["BARE_BANDWIDTH_KBPS"] = "100000"
    os.environ["BARE_HEAVY_BANDWIDTH_KBPS"] = "100000"
    try:
        limiter = bare._Limiter()
        await limiter.throttle(2048, heavy=True)
        heavy_moved = limiter._heavy_tokens != 0
        normal_untouched = limiter._tokens == 0
        await limiter.throttle(1024)
        return (heavy_moved and normal_untouched
                and limiter._month_bytes == 3072)
    finally:
        del os.environ["BARE_BANDWIDTH_KBPS"]
        del os.environ["BARE_HEAVY_BANDWIDTH_KBPS"]


check("heavyと通常でバケット分離・月間は合算",
      asyncio.run(limiter_buckets()))


async def body_cap(content_type, size):
    os.environ["BARE_BANDWIDTH_KBPS"] = "1000000"
    os.environ["BARE_HEAVY_BANDWIDTH_KBPS"] = "1000000"
    os.environ["BARE_HEAVY_MAX_RESPONSE_MB"] = "1"
    try:
        reader = asyncio.StreamReader(limit=4 * 1024 * 1024)
        reader.feed_data(b"x" * size)
        reader.feed_eof()
        upstream = bare._Upstream(reader, writer=None)
        total = 0
        try:
            async for chunk in upstream.body_chunks(
                    "GET", 200,
                    [("Content-Type", content_type),
                     ("Content-Length", str(size))]):
                total += len(chunk)
            return total
        except bare.BareError:
            return -1
    finally:
        for key in ("BARE_BANDWIDTH_KBPS", "BARE_HEAVY_BANDWIDTH_KBPS",
                    "BARE_HEAVY_MAX_RESPONSE_MB"):
            os.environ.pop(key, None)


check("メディアは100MB級上限（テストでは1MB）で切れる",
      asyncio.run(body_cap("video/mp4", 1100 * 1024)) == -1)
check("通常レスポンスは同じサイズでも通る",
      asyncio.run(body_cap("text/html", 1100 * 1024)) == 1100 * 1024)

# ── DNSキャッシュ ────────────────────────────────────────────────────
bare._dns_cache.clear()
bare._dns_cache["example.com"] = (time.monotonic() + 60, ["93.184.216.34"])
check("検証済みグローバルIPのキャッシュを使う",
      asyncio.run(bare._resolve_and_validate("example.com", 443))
      == ["93.184.216.34"])


async def private_cache_rejected():
    bare._dns_cache["evil.example"] = (time.monotonic() + 60, ["127.0.0.1"])
    orig = bare._resolve_uncached

    async def fake_uncached(host, port):
        raise bare.BareError(502, "DNS_ERROR", "x")

    bare._resolve_uncached = fake_uncached
    try:
        await bare._resolve_and_validate("evil.example", 443)
        return False
    except bare.BareError:
        return "evil.example" not in bare._dns_cache
    finally:
        bare._resolve_uncached = orig


check("プライベートIPのキャッシュは使わず破棄",
      asyncio.run(private_cache_rejected()))
async def resolve_private_literal():
    try:
        await bare._resolve_and_validate("127.0.0.1", 80)
        return False
    except bare.BareError as exc:
        return exc.status == 403


check("プライベートIPリテラルは403",
      asyncio.run(resolve_private_literal()))

# ── ヘッジド接続・共有SSL ────────────────────────────────────────────
check("SSLコンテキストは共有", bare._shared_ssl_context()
      is bare._shared_ssl_context())


async def hedged():
    orig = bare._connect_one

    async def fake_connect(ip, port, host, use_tls):
        if ip == "1.1.1.1":
            await asyncio.sleep(2)
            raise OSError("slow")
        return bare._Upstream(reader=None, writer=None)

    bare._connect_one = fake_connect
    try:
        start = time.monotonic()
        winner = await bare._connect(
            ["1.1.1.1", "2.2.2.2"], 443, "example.com", True)
        return winner is not None and time.monotonic() - start < 1.0
    finally:
        bare._connect_one = orig


check("無応答候補を待たず次候補で繋がる（ヘッジ）", asyncio.run(hedged()))


async def hedged_all_fail():
    orig = bare._connect_one

    async def fake_connect(ip, port, host, use_tls):
        raise OSError("down")

    bare._connect_one = fake_connect
    try:
        await bare._connect(["1.1.1.1", "2.2.2.2"], 443, "example.com", True)
        return False
    except bare.BareError as exc:
        return exc.code == "CONNECT_ERROR"
    finally:
        bare._connect_one = orig


check("全滅時はCONNECT_ERROR", asyncio.run(hedged_all_fail()))

# ── 内部補助API（aux_api） ───────────────────────────────────────────
aux_api._cache.clear()
aux_api._stats.clear()
fetch_calls = []


async def fake_fetch_json(url, kind):
    fetch_calls.append((url, kind))
    if kind == "sponsorblock":
        return 200, [{"videoID": "dQw4w9WgXcQ", "segments": [
            {"category": "sponsor", "actionType": "skip",
             "segment": [1, 5], "UUID": "u1"},
            {"category": "bogus", "actionType": "skip",
             "segment": [6, 7], "UUID": "u2"}]}]
    if kind == "ryd":
        return 200, {"likes": 10, "dislikes": 2, "viewCount": 100,
                     "rating": 4.5}
    if kind == "dearrow":
        return 404, None
    return 200, ["q", ["候補1", "候補2"]]


orig_fetch = aux_api._fetch_json
aux_api._fetch_json = fake_fetch_json
try:
    sb = asyncio.run(aux_api.sponsorblock("dQw4w9WgXcQ"))
    check("SponsorBlock正規化（不正カテゴリ除外）",
          len(sb["segments"]) == 1 and sb["segments"][0]["start"] == 1)
    check("SponsorBlockはハッシュ照会（動画IDを上流に送らない）",
          "dQw4w9WgXcQ" not in fetch_calls[0][0])
    calls_before = len(fetch_calls)
    sb2 = asyncio.run(aux_api.sponsorblock("dQw4w9WgXcQ"))
    check("2回目はキャッシュヒット",
          sb2 == sb and len(fetch_calls) == calls_before
          and aux_api.stats()["sponsorblock"]["hits"] == 1)
    ryd = asyncio.run(aux_api.ryd("dQw4w9WgXcQ"))
    check("RYD正規化", ryd["available"] is True and ryd["dislikes"] == 2)
    dearrow = asyncio.run(aux_api.dearrow("dQw4w9WgXcQ"))
    check("DeArrow 404は空の成功", dearrow["available"] is False)
    suggest = asyncio.run(aux_api.suggestions("テスト"))
    check("サジェスト正規化", suggest["suggestions"] == ["候補1", "候補2"])
finally:
    aux_api._fetch_json = orig_fetch


async def aux_error_propagates():
    aux_api._cache.clear()
    calls = []

    async def failing(url, kind):
        calls.append(kind)
        raise aux_api.AuxError("down")

    orig = aux_api._fetch_json
    aux_api._fetch_json = failing
    try:
        for _ in range(2):
            try:
                await aux_api.ryd("dQw4w9WgXcQ")
                return False
            except aux_api.AuxError:
                pass
        return len(calls) == 1  # ネガティブキャッシュで上流を叩き直さない
    finally:
        aux_api._fetch_json = orig
        aux_api._cache.clear()


check("上流エラーは伝播＋短時間ネガティブキャッシュ",
      asyncio.run(aux_error_propagates()))

# ── 内部APIの認証ゲート ──────────────────────────────────────────────
spec = importlib.util.spec_from_file_location(
    "proxy_service_app_v232", os.path.join(PROXY_DIR, "app.py"))
proxy_app_module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(proxy_app_module)
from fastapi.testclient import TestClient  # noqa: E402

client = TestClient(proxy_app_module.app, raise_server_exceptions=False)
resp = client.get("/internal/aux/sponsorblock/dQw4w9WgXcQ")
check("内部APIはシークレットなし401", resp.status_code == 401)
resp = client.get("/internal/aux/stats",
                  headers={"X-Internal-Secret": "wrong"})
check("内部APIはシークレット違い401", resp.status_code == 401)
resp = client.get("/internal/aux/stats",
                  headers={"X-Internal-Secret": SECRET})
check("内部API統計はシークレットありで200",
      resp.status_code == 200 and "aux" in resp.json())
resp = client.get("/internal/aux/sponsorblock/bad!!id",
                  headers={"X-Internal-Secret": SECRET})
check("不正な動画IDは400", resp.status_code == 400)
resp = client.get("/internal/aux/suggestions",
                  headers={"X-Internal-Secret": SECRET})
check("空クエリは400", resp.status_code == 400)
resp = client.get("/healthz")
check("healthzにaux統計（秘密なし）",
      resp.status_code == 200 and "aux" in resp.json()
      and SECRET not in resp.text)
resp = client.get("/auth", params={"token": vip_entry},
                  follow_redirects=False)
check("VIPトークンで入場できる", resp.status_code == 302)
resp = client.get("/")
check("VIPセッションで閲覧ページ200", resp.status_code == 200)

# ── 本体側 fetch_aux フォールバック ──────────────────────────────────
saved = (os.environ.pop("WEB_PROXY_SERVICE_URL", None),
         os.environ.pop("WEB_PROXY_TOKEN_SECRET", None))
try:
    check("未設定時はNone（従来挙動）",
          asyncio.run(aux_offload.fetch_aux(
              "/internal/aux/ryd/dQw4w9WgXcQ")) is None)
finally:
    os.environ["WEB_PROXY_SERVICE_URL"], os.environ["WEB_PROXY_TOKEN_SECRET"] = saved
check("許可リスト外パスはNone",
      asyncio.run(aux_offload.fetch_aux("/internal/other")) is None)

# ── 動画配信ブロックリスト ───────────────────────────────────────────
import blocklist as proxy_blocklist  # noqa: E402
from routers import blocklist as main_blocklist  # noqa: E402

check("既定リストが本体・プロキシで一致",
      main_blocklist.DEFAULT_BLOCKED_DOMAINS
      == proxy_blocklist.DEFAULT_BLOCKED_DOMAINS)
for domain in ("youtube.com", "youtu.be", "googlevideo.com", "twitch.tv",
               "nicovideo.jp", "netflix.com", "tiktok.com",
               "video.dmm.co.jp", "pornhub.com", "xvideos.com",
               "chaturbate.com"):
    check(f"既定に {domain} を含む",
          domain in main_blocklist.DEFAULT_BLOCKED_DOMAINS)
check("画像CDNは既定に含めない",
      "ytimg.com" not in main_blocklist.DEFAULT_BLOCKED_DOMAINS
      and "twimg.com" not in main_blocklist.DEFAULT_BLOCKED_DOMAINS)
defaults = list(main_blocklist.DEFAULT_BLOCKED_DOMAINS)
check("完全一致でブロック",
      main_blocklist.is_blocked_host("youtube.com", defaults))
check("サブドメインでブロック",
      main_blocklist.is_blocked_host("www.youtube.com", defaults)
      and main_blocklist.is_blocked_host("rr1.googlevideo.com", defaults))
check("類似ドメインは誤爆しない",
      not main_blocklist.is_blocked_host("notyoutube.com", defaults)
      and not main_blocklist.is_blocked_host(
          "youtube.com.evil.example", defaults)
      and not main_blocklist.is_blocked_host("dmm.co.jp", defaults))
check("画像CDNホストは通る",
      not main_blocklist.is_blocked_host("i.ytimg.com", defaults))
check("ドメイン正規化（スキーム・パス・ワイルドカード）",
      main_blocklist.normalize_domain("https://*.Example.COM/path?q=1")
      == "example.com")
check("不正ドメインは拒否",
      main_blocklist.normalize_domain("not a domain") is None
      and main_blocklist.normalize_domain("localhost") is None
      and main_blocklist.normalize_domain("127.0.0.1") is None)
cleaned, error = main_blocklist.clean_blocklist(
    ["Example.com", "example.com", "https://foo.example.jp/x"])
check("owner保存の検証・重複排除",
      error is None and cleaned == ["example.com", "foo.example.jp"])
cleaned, error = main_blocklist.clean_blocklist(["bad domain"])
check("owner保存の不正値はエラー", cleaned is None and error is not None)
cleaned, error = main_blocklist.clean_blocklist(
    [f"d{i}.example.com" for i in range(201)])
check("owner保存は200件上限", cleaned is None and error is not None)
cleaned, error = main_blocklist.clean_blocklist(None)
check("Noneは既定に戻す", cleaned is None and error is None)
check("未設定時は既定が有効",
      main_blocklist.effective_domains({})
      == list(main_blocklist.DEFAULT_BLOCKED_DOMAINS))
check("owner設定が有効（空リストも可）",
      main_blocklist.effective_domains(
          {"web_proxy_blocked_domains": []}) == [])


async def blocklist_fetch_fallback():
    proxy_blocklist._cache.update({"domains": None, "at": 0.0})
    proxy_blocklist._inflight = None
    orig = proxy_blocklist._fetch_sync
    proxy_blocklist._fetch_sync = lambda url: None
    try:
        domains = await proxy_blocklist.current_domains(
            "https://main.example.com")
        return domains == list(proxy_blocklist.DEFAULT_BLOCKED_DOMAINS)
    finally:
        proxy_blocklist._fetch_sync = orig
        proxy_blocklist._cache.update({"domains": None, "at": 0.0})
        proxy_blocklist._inflight = None


check("リスト取得失敗時は既定で継続（開通しない）",
      asyncio.run(blocklist_fetch_fallback()))


async def blocklist_fetch_owner():
    proxy_blocklist._cache.update({"domains": None, "at": 0.0})
    proxy_blocklist._inflight = None
    orig = proxy_blocklist._fetch_sync
    proxy_blocklist._fetch_sync = lambda url: ["example.com"]
    try:
        domains = await proxy_blocklist.current_domains(
            "https://main.example.com")
        return domains == ["example.com"]
    finally:
        proxy_blocklist._fetch_sync = orig
        proxy_blocklist._cache.update({"domains": None, "at": 0.0})
        proxy_blocklist._inflight = None


check("owner設定リストを取得して反映", asyncio.run(blocklist_fetch_owner()))

# Bare経由の動画サイト接続は403（取得失敗時も既定でブロック）
proxy_blocklist._cache.update({"domains": None, "at": 0.0})
proxy_blocklist._inflight = None
_orig_fetch_sync = proxy_blocklist._fetch_sync
proxy_blocklist._fetch_sync = lambda url: None
try:
    resp = client.get("/bare/v3/", headers={
        "X-Bare-URL": "https://www.youtube.com/watch?v=x",
        "X-Bare-Headers": "{}"})
    check("BareでYouTubeは403ブロック",
          resp.status_code == 403
          and "動画配信サイトはブロック" in resp.text)
finally:
    proxy_blocklist._fetch_sync = _orig_fetch_sync
    proxy_blocklist._cache.update({"domains": None, "at": 0.0})
    proxy_blocklist._inflight = None

print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
