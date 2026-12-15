"""v2.45 コメント・チャット強化パックの配線テスト（バージョン同期確認）。"""
import json, os, pathlib, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
ROOT = pathlib.Path(__file__).resolve().parent.parent
passed = failed = 0
def check(name, cond):
    global passed, failed
    if cond: passed += 1
    else: failed += 1; print("FAIL", name)
def read(p): return (ROOT / p).read_text(encoding="utf-8")

js = read("templates/static/js/core/comment-tools.js")
for needle in ["ABE_COMMENT_LOCAL_SORTS", "ABE_COMMENT_SORT_KEY",
               "ABE_COMMENT_MUTE_KEY", "ABE_COMMENT_MUTE_MAX",
               "function abeCommentNormalizeText", "function abeTextMatchesQuery",
               "function abeCommentPublishedTs", "function abeCommentSort",
               "function abeCommentNormalizeSort",
               "function abeCommentMuteNormalize", "function abeCommentMuteAdd",
               "function abeCommentMuteRemove", "function abeCommentMuteMatch",
               "function abeCommentFormatHtml", "function abeChatMentionMatch",
               "function abeChatMatchesQuery",
               'rel="noopener noreferrer nofollow"', 'target="_blank"',
               "comment-ts-link", "comment-mention", "comment-ext-link"]:
    check("tools " + needle, needle in js)
# 純粋関数のみ: 通信・保存・DOMなし
check("pure no fetch", "fetch(" not in js)
check("pure no localStorage", "localStorage" not in js)
check("pure no document", "document." not in js)

base = read("templates/base.html")
check("base loads comment-tools before components",
      base.index("comment-tools.js") < base.index("components.js"))

watch = read("templates/watch.html")
for needle in ['id="commentLocalSortSelect"', 'value="default"', 'value="likes"',
               'value="newest"', 'value="replies"', "既定順（取得順）", "いいね順",
               "投稿が新しい順", "返信が多い順",
               'id="commentMuteDetails"', 'id="commentMuteInput"',
               'id="commentMuteAddBtn"', 'id="commentMuteChips"',
               'id="commentMuteCount"', 'id="commentMuteMsg"',
               "ミュートワード", "シークレットモード中は新規追加・削除を記録しません",
               'id="commentSearchInput"', 'data-sort="top"', 'data-sort="new"']:
    check("watch.html " + needle, needle in watch)

info = read("templates/static/js/watch/watch-info.js")
for needle in ["abeCommentFormatHtml(text)", "function applyCommentLocalSort()",
               "function applyCommentMute()", "function loadCommentMuteWords()",
               "function renderCommentMuteChips()",
               "localStorage.setItem(ABE_COMMENT_SORT_KEY",
               "localStorage.getItem(ABE_COMMENT_SORT_KEY",
               "abeCommentMuteAdd(loadCommentMuteWords(), _muteInput.value, _commentSecret())",
               "abeCommentMuteRemove(loadCommentMuteWords(), word, _commentSecret())",
               "if (!recorded) return;",
               "ミュートワードを含むため非表示", "表示する",
               "dataset.likeCount", "dataset.replyCount", "dataset.publishedTs",
               "dataset.origIndex", "applyCommentLocalSort();", "applyCommentMute();",
               "closest('.comment-ts-link')", "abeTextMatchesQuery(searchText, query)"]:
    check("watch-info " + needle, needle in info)
# 並び替え・ミュートは再取得しない（fetchはloadComments経由のみ）
check("local sort no fetch", "fetch" not in
      info.split("function applyCommentLocalSort()")[1].split("function tsStringToSeconds")[0])
check("mute apply no fetch", "fetch" not in
      info.split("function applyCommentMute()")[1].split("function applyCommentLocalSort()")[0])

comp = read("templates/static/js/core/components.js")
check("shorts format no ts buttons",
      "abeCommentFormatHtml(c.content || '', { timestamps: false, br: false })" in comp)
check("shorts searchText", "div.dataset.searchText" in comp)

css = read("templates/static/css/default/watch.css")
for needle in [".comments-tools", ".comments-local-sort", ".comment-mute-panel",
               ".comment-mute-chip", ".comment-item.is-muted .comment-body",
               ".comment-muted-note", ".comment-ext-link", ".comment-mention"]:
    check("watch css " + needle, needle in css)
scss = read("templates/static/css/default/shorts.css")
check("shorts css link/mention",
      ".comment-ext-link" in scss and ".comment-mention" in scss)

chat = read("templates/chat.html")
for needle in ['id="chat-search-input"', 'id="chat-search-count"',
               "チャット内を検索（空白でAND）",
               '<script src="/static/js/core/comment-tools.js"></script>',
               "function applyChatSearch()", "function refreshMentions()",
               "abeChatMentionMatch(m.text, myName || nameEl.value, m.name)",
               "abeTextMatchesQuery(el.dataset.searchText || '', q)",
               "あなた宛て", "mention-badge", ".msg.mention",
               "読み込み済みのメッセージに一致するものはありません",
               "nameEl.addEventListener('input', refreshMentions)"]:
    check("chat " + needle, needle in chat)
# 既存のチャット接続・警告は維持
for needle in ["/api/chat/relay", "hasAdultLink", "成人向けサイトへのリンク",
               "refreshCreds", "proof2"]:
    check("chat kept " + needle, needle in chat)

lib = read("templates/static/js/core/library.js")
check("backup pref local sort", "'abeCommentLocalSort'" in lib)
tools = read("templates/static/js/core/settings-tools.js")
check("storage category keys",
      "abeCommentLocalSort" in tools and "abeCommentMuteWords" in tools)

about = read("templates/about.html")
check("about v2.45 comment/chat", "v2.45 — コメント・チャット強化パック" in about)
check("about before v2.44", about.index("コメント・チャット強化パック") < about.index("v2.44"))

ver = json.loads(read("version.json"))["ver"]
check("version at least 2.45",
      tuple(map(int, ver.split("."))) >= (2, 45))
check("version sync", f'APP_VERSION = "{ver}"' in read("core.py")
      and f'CURRENT_VERSION = "{ver}"' in read("routers/pages.py"))
check("readme badge", f"badge/version-{ver}-blue" in read("README.md"))

print(f"test_comment_chat_v245.py: {passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
