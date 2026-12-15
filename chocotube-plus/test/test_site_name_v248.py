"""v2.48 SITE_NAME / SITE_VERSION（移転先だけ表示名・表示バージョン切替）のテスト。

検証すること:
- 環境変数未設定・不正値では従来名 abehiroshi-cheap / コード版数に戻る
  （旧サイトの表示は完全に従来通り）
- SITE_NAME=妄想学園 / SITE_VERSION=1.00 相当の描画で、タイトル・ロゴ・
  About 先頭エントリ・バージョン表示が切り替わる
- 過去の更新履歴の歴史的記述と Worker URL は書き換わらない
- 静的HTML（chat 等）の __SITE_NAME__ 置換
- 版数3か所一致、links_data 186件

実行: python3 test/test_site_name_v248.py
"""

import json
import os
import pathlib
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import core

PASSED = []
FAILED = []


def check(name, cond):
    (PASSED if cond else FAILED).append(name)
    print(("PASS" if cond else "FAIL"), name)


ROOT = pathlib.Path(__file__).resolve().parent.parent

# ── 環境変数の解釈 ──────────────────────────────────────────────
_saved = {k: os.environ.get(k) for k in ("SITE_NAME", "SITE_VERSION")}
try:
    os.environ.pop("SITE_NAME", None)
    os.environ.pop("SITE_VERSION", None)
    check("未設定: 従来名", core._site_name_from_env() == "abehiroshi-cheap")
    check("未設定: コード版数", core._site_version_from_env() == core.APP_VERSION)

    os.environ["SITE_NAME"] = "妄想学園"
    os.environ["SITE_VERSION"] = "1.00"
    check("設定: 妄想学園", core._site_name_from_env() == "妄想学園")
    check("設定: 1.00", core._site_version_from_env() == "1.00")

    for bad in ("", "  ", "x" * 41, "<script>", 'a"b', "a'b", "a/b", "a\\b"):
        os.environ["SITE_NAME"] = bad
        check(f"不正な名前は従来名: {bad!r}", core._site_name_from_env() == "abehiroshi-cheap")
    for bad in ("", "v1.00", "1", "1.0.0", "abc", "1.00 "):
        os.environ["SITE_VERSION"] = bad
        expected = "1.00" if bad == "1.00 " else core.APP_VERSION
        check(f"版数の解釈: {bad!r}", core._site_version_from_env() == expected)
finally:
    for k, v in _saved.items():
        if v is None:
            os.environ.pop(k, None)
        else:
            os.environ[k] = v

check("既定の DISPLAY_NAME は従来名（テスト環境）",
      core.DISPLAY_NAME == "abehiroshi-cheap")
check("既定の DISPLAY_VERSION はコード版数",
      core.DISPLAY_VERSION == core.APP_VERSION)

# ── 版数3か所一致 ───────────────────────────────────────────────
ver_json = json.loads((ROOT / "version.json").read_text(encoding="utf-8"))["ver"]
pages_src = (ROOT / "routers/pages.py").read_text(encoding="utf-8")
check("version.json == APP_VERSION", ver_json == core.APP_VERSION)
check("CURRENT_VERSION == APP_VERSION",
      f'CURRENT_VERSION = "{core.APP_VERSION}"' in pages_src)

# ── テンプレート描画 ────────────────────────────────────────────
env = core.templates.env


def render(name, **ctx):
    base = {"request": None}
    base.update(ctx)
    return env.get_template(name).render(**base)


old_index = render("index.html", site_name="abehiroshi-cheap", site_version=core.APP_VERSION,
                   access_count=0, announcement={"text": "", "enabled": False})
check("旧表示: ホームに abehiroshi-cheap", "abehiroshi-cheap" in old_index)
check("旧表示: ホームに妄想学園なし", "妄想学園" not in old_index)

new_index = render("index.html", site_name="妄想学園", site_version="1.00",
                   access_count=0, announcement={"text": "", "enabled": False})
check("新表示: ホームタイトル/ロゴが妄想学園", new_index.count("妄想学園") >= 2)
check("新表示: window.__SITE_NAME__ 注入",
      'window.__SITE_NAME__ = "妄想学園"' in new_index
      or 'window.__SITE_NAME__ = "\\u5984\\u60f3\\u5b66\\u5712"' in new_index)
check("新表示: Worker URL は不変", "abe.abehiroshi-cheap.workers.dev" in new_index
      or "workers.dev" not in new_index)

old_about = render("about.html", site_name="abehiroshi-cheap", site_version=core.APP_VERSION,
                   current_version=core.APP_VERSION, is_first_visit=False)
check("旧表示: About に再出発エントリなし", "として再出発しました。バージョンは" not in old_about)
check("旧表示: About バージョンはコード版数", f"v{core.APP_VERSION}" in old_about)

new_about = render("about.html", site_name="妄想学園", site_version="1.00",
                   current_version="1.00", is_first_visit=False)
check("新表示: About 先頭に v1.00 再出発", "v1.00 — 妄想学園として再出発" in new_about)
check("新表示: About バージョンバッジ v1.00", "<strong id=\"verCurrent\">v1.00</strong>" in new_about)
check("新表示: 過去履歴の歴史的記述は不変",
      "v1.0 — abehiroshi-cheap として再出発" in new_about)
check("新表示: 過去の版数履歴が残る", "v2.47 — 検索強化パック" in new_about)
check("新表示: v2.48 共通エントリ", "v2.48 — 移転先サイトの表示名・バージョン切替の準備" in new_about)
# 再出発エントリが v2.48 より前に来る
check("新表示: 再出発が更新履歴の先頭",
      new_about.index("v1.00 — 妄想学園として再出発") < new_about.index("v2.48 —"))

# ── 静的HTML placeholder ────────────────────────────────────────
for rel in ("templates/chat.html", "templates/chat-room.html",
            "templates/tool/youtube/light.html"):
    src = (ROOT / rel).read_text(encoding="utf-8")
    check(f"{rel}: placeholder あり", "__SITE_NAME__" in src)
    check(f"{rel}: 表示名の直書きなし",
          "abehiroshi-cheap" not in src.replace("abe.abehiroshi-cheap.workers.dev", ""))
    out = core.render_static_html(ROOT / rel)
    check(f"{rel}: 既定では従来名に置換", "__SITE_NAME__" not in out
          and "abehiroshi-cheap" in out)

# ── links_data ──────────────────────────────────────────────────
from routers.links_data import DISTRIBUTION_LINKS
check("links_data 186件", len(DISTRIBUTION_LINKS) == 186)

print(f"\n{len(PASSED)} passed, {len(FAILED)} failed")
sys.exit(1 if FAILED else 0)
