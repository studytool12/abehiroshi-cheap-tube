"""v2.57 回帰テスト：予備インスタンス実測に基づく再生チェーン順序。

- _ALT_INVIDIOUS_INSTANCES は chocolatemoo 先頭・ducks 予備の2件
- darkness.services は対象外（alt にも VIDEO_ONLY にも無い）
- auto チェーンは instance → gas → vercel → self（v2.59でcloudflare除外）
"""
import ast
import pathlib

ROOT = pathlib.Path(__file__).resolve().parent.parent


def _assign_list(path, name):
    tree = ast.parse((ROOT / path).read_text(encoding="utf-8"))
    for node in ast.walk(tree):
        if isinstance(node, ast.Assign) and getattr(node.targets[0], "id", "") == name:
            return [elt.value for elt in node.value.elts]
    raise AssertionError(f"{name} not found in {path}")


def test_alt_instances():
    alt = _assign_list("routers/videos/watch.py", "_ALT_INVIDIOUS_INSTANCES")
    assert alt == ["https://yt.chocolatemoo53.com",
                   "https://inv.nadeko.net",
                   "https://invidious.tiekoetter.com"], alt  # v2.71
    assert not any("darkness" in b for b in alt)


def test_video_only_empty():
    # v2.71: 予備2件（現在403・失敗が速い）
    assert _assign_list("core.py", "VIDEO_ONLY_INSTANCES") == [
        "https://inv.nadeko.net", "https://invidious.tiekoetter.com"]


def test_auto_order():
    tree = ast.parse((ROOT / "routers/videos/watch.py").read_text(encoding="utf-8"))
    for node in ast.walk(tree):
        if isinstance(node, ast.Assign) and getattr(node.targets[0], "id", "") == "routes":
            names = [elt.elts[0].value for elt in node.value.elts]
            assert names == ["self", "cobalt", "instance", "freemake", "prince", "acethinker", "piped", "typetype", "gas", "vercel", "davidcyril"], names  # v2.73 自前優先
            return
    raise AssertionError("routes list not found")


if __name__ == "__main__":
    test_alt_instances()
    test_video_only_empty()
    test_auto_order()
    print("PASS")
