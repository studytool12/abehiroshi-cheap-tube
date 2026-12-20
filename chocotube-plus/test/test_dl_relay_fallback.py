"""DavidCyrilダウンロード文字化け／download.json 修正の回帰テスト。

owner報告（2026-12-20）：「デイビッドCyrilの再生は一番いいけど
ダウンロードが死んでる サイト先開いたら文字化けしたやつが出てくる」
「ダウンロードしたらdownload.jsonみたいなのしか出ない」

原因：DavidCyril等のgooglevideo URLを本番Renderから中継すると
上流に拒否されて502のJSONエラーが返り、ブラウザ遷移ではそれが
文字化けページ／download.json保存になっていた。
対策：中継失敗時はWorkerプロキシへ領収書付きで逃がし、エラーは
charset付きHTML頁で返す。上流のHTML/JSONも動画として保存させない。
バージョンは上げない指示のため v2.70 のまま。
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


from routers.videos import download as dl  # noqa: E402


class FakeRequest:
    def __init__(self, headers=None):
        self.headers = headers or {}
        self.cookies = {}
        self.query_params = {}
        self.client = None
        self.method = "GET"


# エラー頁はcharset付きHTMLで日本語がそのまま読める
page = dl._dl_error_page("ダウンロード元に接続できませんでした。", 502)
check("エラー頁はHTML+charset",
      page.status_code == 502
      and "text/html; charset=utf-8" in page.headers["content-type"])
check("エラー頁に理由が入る",
      "ダウンロード元に接続できませんでした" in page.body.decode("utf-8"))


async def fallback_checks():
    consumed = []

    async def fake_consume(request, role, url, filename, want_receipt=False):
        consumed.append((url, want_receipt))
        return None, "receipt-abc"

    orig = dl._consume_download
    dl._consume_download = fake_consume
    try:
        # googlevideoはWorkerプロキシを裏側取得して同一ドメインで流す
        # （workers.devへ302誘導すると学校フィルタで開けない）。
        # 無効URLではWorkerがエラー頁を返すため、こちらも502 HTML頁。
        resp = await dl._dl_worker_fallback(
            FakeRequest(), "vip",
            "https://redirector.googlevideo.com/videoplayback?expire=9999999999&id=x",
            "動画_360p.mp4")
        loc = resp.headers.get("location", "")
        check("googlevideo失敗時もworkers.devへ302しない",
              resp.status_code != 302 and "workers.dev" not in loc)
        check("フォールバックは領収書付きで消費",
              consumed and consumed[0][1] is True)

        # googlevideo以外はHTMLエラー頁で、回数は消費しない
        consumed.clear()
        resp = await dl._dl_worker_fallback(
            FakeRequest(), "vip",
            "https://rue-cobalt.xenon.zone/tunnel?id=expired", "a.mp3")
        check("非googlevideo失敗はHTMLエラー頁・回数未消費",
              resp.status_code == 502 and consumed == []
              and "text/html" in resp.headers["content-type"])

        # 中継の上流失敗（無効URL）でもJSONでなく302/HTMLが返る
        resp = await dl._relay_download(
            FakeRequest(), "vip",
            "https://rr1---sn.googlevideo.com/videoplayback?x=invalid",
            "t.mp4")
        check("中継失敗がJSONエラーにならない",
              resp.status_code in (200, 206, 502)
              and "application/json" not in resp.headers.get("content-type", ""))
        check("Content-DispositionにASCII filename併記",
              'filename="' in dl._content_disposition("動画_360p.mp4")
              and "filename*=UTF-8''" in dl._content_disposition("動画_360p.mp4"))
    finally:
        dl._consume_download = orig


asyncio.run(fallback_checks())

# /download のエラー応答にJSONが残っていない
src = (ROOT / "routers/videos/download.py").read_text()
check("/downloadにJSONエラーが残っていない", "JSONResponse(" not in src)
worker = (ROOT / "cloudflare-worker/src/index.js").read_text()
check("WorkerのDLエラーもHTML頁", "function dlErrorPage" in worker
      and "upstream_error" not in worker.split("handleDlProxy")[1].split("handleDlConsume")[0])


# 2026-12-20追加: Cobalt tunnelが200・0バイト／502で返る動画があり、
# 自動取得のダウンロードが保存できなかった。vid付きで別取得元へ
# 取り直すフォールバックと、空ボディを失敗扱いにすることを固定する。
_dl_src = (ROOT / "routers/videos/download.py").read_text()
check("空ボディは失敗扱い", 'empty_body' in _dl_src)
check("別取得元へ取り直す", "_dl_refetch_fallback" in _dl_src
      and '"typetype", "prince", "freemake", "davidcyril"' in _dl_src)
check("downloadにvidを受ける", 'vid: str = Query(default="")' in _dl_src)
check("page-dlがvidを付ける",
      "&vid=${encodeURIComponent(videoId)}" in
      (ROOT / "templates/static/js/pages/page-dl.js").read_text())
check("watch-playerがvidを付ける",
      "&vid=${encodeURIComponent(currentVideoId)}" in
      (ROOT / "templates/static/js/watch/watch-player.js").read_text())
print("FAILURES2:", failures if failures else "none")
sys.exit(1 if failures else 0)
