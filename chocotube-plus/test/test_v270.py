"""v2.70 回帰テスト。

owner要望（2026-12-20）「個別パスワード欄のip取得など、最終ログイン
などが動いていない。そこの修正と、ダウンロードするときの取得元を
選べるようにしつつ、遷移先のリンクがブロックされるのでそこの修正。」
"""
import asyncio
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

failures = []


def check(name, cond):
    print(("PASS" if cond else "FAIL"), name)
    if not cond:
        failures.append(name)


import core  # noqa: E402
from routers.videos import download as dl  # noqa: E402
from routers.videos import watch as w  # noqa: E402


class FakeClient:
    def __init__(self, host):
        self.host = host


class FakeRequest:
    def __init__(self, peer, headers=None, cookies=None, query=None):
        self.client = FakeClient(peer) if peer else None
        self.headers = headers or {}
        self.cookies = cookies or {}
        self.query_params = query or {}


# 1. IP取得：接続元がCloudflareエッジIPでも実クライアントIPを取る
req = FakeRequest("172.70.1.1", {"cf-connecting-ip": "203.0.113.9"})
check("CFエッジ接続元でもCF-Connecting-IPを使う",
      core.client_ip_from(req) == "203.0.113.9")
req = FakeRequest("104.22.17.40", {
    "x-forwarded-for": "1.2.3.4, 203.0.113.9, 104.22.17.40"})
check("CFエッジ接続元でXFF先頭（偽装）を使わない",
      core.client_ip_from(req) == "203.0.113.9")
req = FakeRequest("198.51.100.7", {"cf-connecting-ip": "1.2.3.4"})
check("直接接続では転送ヘッダーを信用しない",
      core.client_ip_from(req) == "198.51.100.7")

# 2. ダウンロード取得元選択
check("source既定はauto", w._dl_source_of(FakeRequest("10.0.0.1")) == "auto")
check("source個別指定",
      w._dl_source_of(FakeRequest("10.0.0.1", query={"source": "prince"})) == "prince")
check("source不正値はauto",
      w._dl_source_of(FakeRequest("10.0.0.1", query={"source": "evil"})) == "auto")
check("取得元ラベル一式",
      set(w._DL_SOURCE_LABELS) == {"cobalt", "instance", "freemake", "prince",
                                   "acethinker", "davidcyril", "prexzy", "piped", "typetype"})


async def source_checks():
    async def fake_fetch(video_id, cache_key, deadline=None):
        return {"formatStreams": [{"url": "https://gv.example/v",
                                   "qualityLabel": "360p"}],
                "adaptiveFormats": [], "_source": "x"}

    orig = w._fetch_via_prince
    w._fetch_via_prince = fake_fetch
    try:
        out = await w._fetch_dl_source("abcdefghijk", "prince")
    finally:
        w._fetch_via_prince = orig
    check("個別取得元の結果にdlSourceが付く",
          out is not None and out["_source"] == "prince"
          and out["formatStreams"][0]["dlSource"] == "Prince"
          and out["formatStreams"][0]["dlDirect"] is True)


asyncio.run(source_checks())

# 3. 同一ドメイン中継：許可ホスト判定
check("googlevideo許可",
      dl._host_allowed("https://rr1---sn.googlevideo.com/videoplayback?x=1"))
check("cobalt tunnel許可",
      dl._host_allowed("https://rue-cobalt.xenon.zone/tunnel?id=1"))
check("prince許可",
      dl._host_allowed("https://api.princetechn.com/dl/abc"))
check("piped proxy許可",
      dl._host_allowed("https://pipedproxy.ducks.party/videoplayback?x=1"))
check("無関係ホスト拒否", not dl._host_allowed("https://example.com/file.mp4"))
check("http拒否",
      not dl._host_allowed("http://rr1.googlevideo.com/videoplayback"))


async def relay_checks():
    # 上流失敗時は回数を消費せず502（同一ドメイン中継の前提）
    consumed = []

    async def fake_consume(request, role, url, filename, want_receipt=False):
        consumed.append(url)
        return None, None

    orig = dl._consume_download
    dl._consume_download = fake_consume
    try:
        req = FakeRequest("10.0.0.1")
        resp = await dl._relay_download(
            req, "vip", "https://rr1---sn.googlevideo.com/videoplayback?x=invalid",
            "t.mp4")
        # 2026-12-20修正：googlevideo中継が上流に拒否されたら
        # Workerプロキシへ領収書付きで逃がす（失敗時は返金）。
        check("上流エラーはWorkerプロキシへ302",
              resp.status_code == 302
              and "/api/dl/proxy" in resp.headers.get("location", ""))
    finally:
        dl._consume_download = orig


asyncio.run(relay_checks())

# フロント：視聴モーダルの行が素のURLへ遷移しない／取得元セレクトがある
watch_js = (ROOT / "templates/static/js/watch/watch-player.js").read_text()
check("視聴モーダルは/download経由",
      "makeDlRow(quality, sub, fmt.url)" not in watch_js
      and "makeDlRow(kbps, sub, fmt.url)" not in watch_js)
check("視聴モーダルに取得元選択", "dl-variations" in watch_js
      and "source=" in watch_js)
dl_html = (ROOT / "templates/dl.html").read_text()
check("ダウンロード画面に取得元選択", 'id="dlSourceSelect"' in dl_html)
settings_js = (ROOT / "templates/static/js/pages/page-settings.js").read_text()
check("個別パスワード欄に最終アクセス表示", "lastSeenAt" in settings_js)
worker_js = (ROOT / "cloudflare-worker/src/index.js").read_text()
check("Workerが最終アクセスを記録", "rec.lastSeenAt" in worker_js)

print("FAILURES:", failures if failures else "none")
sys.exit(1 if failures else 0)
