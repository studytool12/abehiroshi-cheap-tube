"""v2.53 お問い合わせ整理: Googleフォームと付随リンク・ボタンの削除確認。"""
import json, os, pathlib, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
ROOT = pathlib.Path(__file__).resolve().parent.parent
passed = failed = 0
def check(name, cond):
    global passed, failed
    if cond: passed += 1
    else: failed += 1; print("FAIL", name)
def read(p): return (ROOT / p).read_text(encoding="utf-8")

contact = read("templates/contact.html")
check("google form url gone", "docs.google.com/forms" not in contact)
check("external details gone", "contact-external" not in contact)
check("direct button gone", "contact-direct-btn" not in contact and "外部フォームを開く" not in contact)
check("iframe gone", "<iframe" not in contact)
check("feedback form kept", 'id="feedbackText"' in contact and "要望を送信" in contact)

import core
from routers.pages import CURRENT_VERSION
check("version sync", json.loads(read("version.json"))["ver"] == core.APP_VERSION == CURRENT_VERSION == "2.53")
check("readme badge", "version-2.53" in read("README.md"))
check("about changelog", "v2.53" in read("templates/about.html"))

# 配布リンク186件維持
from routers.links_data import DISTRIBUTION_LINKS
check("links 186", len(DISTRIBUTION_LINKS) == 186)

print(f"{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
