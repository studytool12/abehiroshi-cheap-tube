"""v2.59 回帰テスト：再生経路から Cloudflare を除外。

owner要望「cloudflareがずっと入ってくる」「invが神じゃ」への対応。
- auto チェーンに cloudflare なし（v2.60で acethinker/freemake が instance の次に入った）
- route=cloudflare 単一指定は Worker ではなくインスタンスへ寄せる
- ヘッジは instance → acethinker（v2.60）
- 検索・認証・チャット等の Worker 利用は対象外（残す）
"""
import ast
import pathlib

ROOT = pathlib.Path(__file__).resolve().parent.parent
SRC = (ROOT / "routers/videos/watch.py").read_text(encoding="utf-8")


def test_auto_order_no_cloudflare():
    tree = ast.parse(SRC)
    for node in ast.walk(tree):
        if isinstance(node, ast.Assign) and getattr(node.targets[0], "id", "") == "routes":
            names = [elt.elts[0].value for elt in node.value.elts]
            assert names == ["self", "cobalt", "instance", "freemake", "prince", "acethinker", "piped", "typetype", "gas", "vercel", "davidcyril"], names  # v2.73 自前優先
            assert "cloudflare" not in names
            return
    raise AssertionError("routes list not found")


def test_route_cloudflare_maps_to_instance():
    tree = ast.parse(SRC)
    for node in ast.walk(tree):
        if isinstance(node, ast.AsyncFunctionDef) and node.name == "_fetch_self_innertube_once":
            body = ast.get_source_segment(SRC, node)
            assert 'route == "cloudflare"' in body
            # cloudflare 指定で Worker を呼ばない
            assert "_fetch_via_worker" not in body
            return
    raise AssertionError("_fetch_self_innertube_once not found")


def test_hedge_instance_gas():
    # v2.73: 自前優先（self即時、cobalt/instanceは0.8秒予備開始）
    assert '"self": 0.0' in SRC and '"cobalt": 0.8' in SRC and '"instance": 0.8' in SRC
    assert '["instance", "cloudflare"]' not in SRC


if __name__ == "__main__":
    test_auto_order_no_cloudflare()
    test_route_cloudflare_maps_to_instance()
    test_hedge_instance_gas()
    print("PASS")
