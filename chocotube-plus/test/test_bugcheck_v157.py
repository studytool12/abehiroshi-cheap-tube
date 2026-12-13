"""v1.57 全機能バグチェックで直した項目の回帰テスト。

検証すること:
- /api/videoinfo 公開応答から formatStreams / adaptiveFormats が除かれる
- _limit_formats_for_role が type 不明の adaptive 形式を残さない
- 検索の playlist 項目が正規化で落ちない
- plan_name が共有VIP＋個人一般で「VIP」になる
- ブラウジングの HTML 書き換えでエスケープ済みテキストが実タグ化しない
- ブラウジングのレート制限がナビゲーションと素材で別枠
- owner の _str_field が非文字列で落ちない
- VIP トークン検証が Worker 一時障害を「無効」としてキャッシュしない
- チャンネルID検証が ../ 等を弾く

実行: python3 test/test_bugcheck_v157.py （fastapi / httpx が必要）
"""

import asyncio
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import core
import routers.vip as vip
from routers.browse import _BrowseRewriter, _browse_rate, _rate_limited
from routers.owner import _str_field
from routers.users import plan_name
from routers.videos.channel import api_channel_home
from routers.videos.search import _normalize_self_item
from routers.videos.watch import _limit_formats_for_role, _public_videoinfo


def main():
    passed = 0

    # videoinfo: 形式URLを公開応答に出さない（元データは壊さない）
    data = {"title": "t", "formatStreams": [{"url": "u"}], "adaptiveFormats": [{"url": "v"}]}
    pub = _public_videoinfo(data)
    assert "formatStreams" not in pub and "adaptiveFormats" not in pub
    assert pub["title"] == "t"
    assert "formatStreams" in data
    passed += 3

    # 形式制限: type 不明の adaptive は上限レベル・緊急モードで残らない
    data = {
        "formatStreams": [{"url": "a", "type": "video/mp4", "qualityLabel": "144p"}],
        "adaptiveFormats": [
            {"url": "b", "type": "video/mp4", "qualityLabel": "144p"},
            {"url": "c", "qualityLabel": "1080p"},  # type なし
            {"url": "d", "type": "audio/mp4", "bitrate": "64000"},
        ],
    }
    for tier, emergency in ((None, False), ("vip", False), ("premium", True)):
        out = _limit_formats_for_role(data, tier, emergency=emergency)
        urls = [f["url"] for f in out["adaptiveFormats"]]
        assert "c" not in urls, (tier, emergency, urls)
        passed += 1
    # プレミアム通常時は素通し
    out = _limit_formats_for_role(data, "premium")
    assert len(out["adaptiveFormats"]) == 3
    passed += 1

    # 検索 playlist 正規化
    item = _normalize_self_item(
        {"type": "playlist", "playlistId": "PL123", "title": "list", "videoCount": 12}
    )
    assert item and item["type"] == "playlist" and item["playlistId"] == "PL123"
    assert item["videoCount"] == 12
    assert _normalize_self_item({"type": "playlist", "title": "no id"}) is None
    passed += 3

    # plan_name: 共有VIP＋個人一般 → VIP、個人プレミアム → プレミアム
    assert plan_name("vip", {"level": 0}) == "VIP"
    assert plan_name("vip", {"level": 2}) == "プレミアム"
    assert plan_name("vip", None) == "VIP"
    assert plan_name(None, {"level": 0}) == "一般"
    assert plan_name("owner", {"level": 0}) == "owner"
    passed += 5

    # ブラウジング書き換え: &lt;script&gt; が実タグにならない
    rw = _BrowseRewriter("https://example.com/")
    rw.feed("<html><body><p>&lt;script&gt;alert(1)&lt;/script&gt;</p>"
            "<script>if (a < b) { go(); }</script></body></html>")
    out = rw.result()
    assert "&lt;script&gt;alert(1)&lt;/script&gt;" in out
    assert "<p><script>" not in out
    assert "if (a < b)" in out  # script 本体は壊さない
    passed += 3

    # レート制限: 素材はナビゲーション枠を消費しない
    _browse_rate.clear()
    # v1.69: 学校NAT共有IP前提で上限は40件/10分に緩和
    for _ in range(40):
        assert not _rate_limited("1.2.3.4", "nav")
    assert _rate_limited("1.2.3.4", "nav")
    assert not _rate_limited("1.2.3.4", "asset")
    _browse_rate.clear()
    passed += 3

    # owner 入力: 非文字列でも落ちない
    assert _str_field({"name": 123}, "name") == ""
    assert _str_field({"name": ["x"]}, "name") == ""
    assert _str_field(["not", "dict"], "name") == ""
    assert _str_field({"name": "  abc "}, "name") == "abc"
    passed += 4

    # VIP検証: Worker 5xx を無効としてキャッシュしない
    class FakeResp:
        def __init__(self, status, payload=None):
            self.status_code = status
            self._payload = payload or {}

        def json(self):
            return self._payload

    class FakeClient:
        def __init__(self):
            self.calls = 0
            self.status = 503

        async def get(self, url, params=None, timeout=None):
            self.calls += 1
            if self.status == 200:
                return FakeResp(200, {"ok": True, "role": "vip"})
            return FakeResp(self.status, {"ok": False})

    fake = FakeClient()

    async def fake_get_client():
        return fake

    orig_get_client = core.get_client
    core.get_client = fake_get_client
    vip._verify_cache.clear()
    try:
        async def run_verify():
            assert await vip._worker_verify("tok1") is None  # 503
            fake.status = 200
            # キャッシュされていなければ次で有効になる
            assert await vip._worker_verify("tok1") == "vip"
            fake.status = 403
            vip.clear_verify_cache()
            assert await vip._worker_verify("tok1") is None

        asyncio.run(run_verify())
    finally:
        core.get_client = orig_get_client
        vip._verify_cache.clear()
    passed += 3

    # チャンネルID検証
    async def run_channel():
        resp = await api_channel_home("..%2f..%2fetc")
        assert resp.status_code == 400
        resp = await api_channel_home("../secret")
        assert resp.status_code == 400

    asyncio.run(run_channel())
    passed += 2

    print(f"test_bugcheck_v157: {passed} passed")


if __name__ == "__main__":
    main()
