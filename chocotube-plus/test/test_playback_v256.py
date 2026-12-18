"""v2.56/v2.57 再生修理の回帰テスト：auto チェーン先頭が instance（v2.59でcloudflare除外、次はgas）。"""
import ast
import pathlib

SRC = pathlib.Path(__file__).resolve().parent.parent / "routers" / "videos" / "watch.py"


def test_worker_route_exists_and_is_first():
    src = SRC.read_text(encoding="utf-8")
    assert "async def _fetch_via_worker" in src
    tree = ast.parse(src)
    for node in ast.walk(tree):
        if isinstance(node, ast.Assign) and getattr(node.targets[0], "id", "") == "routes":
            names = [elt.elts[0].value for elt in node.value.elts]
            assert names[0] == "instance", names
            assert names[1] == "acethinker", names  # v2.60でacethinker追加
            assert "gas" in names
            return
    raise AssertionError("routes list not found")


if __name__ == "__main__":
    test_worker_route_exists_and_is_first()
    print("PASS")
