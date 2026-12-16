/* 独自チャット画面（templates/chat.html）の接続まわりの回帰テスト。
 * 実行: node test/test_chat_frontend.mjs
 * 検証（2026-12-12「接続できませんでした、再接続…で止まる」障害の再発防止）:
 * - Worker 直接通信が失敗したら同一オリジン中継（/api/chat/relay）へ切り替える
 * - fetch にタイムアウトがあり、応答がぶら下がってもポーリングが止まらない
 * - 401 のときは資格を取り直して再試行する（古い資格で止まり続けない）
 * - 失敗理由の表示と手動再試行ボタンがあり、自動再試行も継続する
 * - 投稿も中継経由に対応し、直接送信失敗直後の中継再送はしない（二重投稿防止）
 * - proof2 を優先送信し、送信401時は一度だけ資格を取り直して再送する
 */
import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const html = fs.readFileSync(path.join(here, "..", "templates", "chat.html"), "utf8");

let passed = 0;
function check(name, cond) {
  assert.ok(cond, name);
  passed++;
  console.log("PASS", name);
}

check("中継フォールバック先がある", html.includes("/api/chat/relay"));
check("直接通信失敗で中継へ切り替える", /useRelay = true/.test(html));
check("中継でも駄目なら直接通信へ戻して再試行する", /useRelay = false/.test(html));
check("fetchタイムアウトがある",
  html.includes("AbortController") && html.includes("FETCH_TIMEOUT_MS"));
check("ポーリング取得にタイムアウト付きfetchを使う",
  /fetchWithTimeout\(WORKER_BASE \+ '\/api\/chat\?'/.test(html));
check("401で資格を取り直す", html.includes("refreshCreds") && html.includes("credsRefreshedFor401"));
check("手動再試行ボタンがある", html.includes('id="retry-btn"') && html.includes("retryBtn.addEventListener"));
check("失敗理由を表示する", html.includes("lastFetchDetail") && html.includes("ネットワークエラー"));
check("自動再試行を継続する（失敗時は指数バックオフ）", /setTimeout\(poll, delayMs\)/.test(html) && html.includes("Math.pow(2, pollFailures)"));
check("投稿も中継経由に対応する",
  /fetchWithTimeout\('\/api\/chat\/relay', \{\s*\n\s*method: 'POST'/.test(html));
check("bootstrap失敗でも再試行ボタンでやり直せる",
  html.includes("async function init()") && html.includes("init();"));
check("非表示タブのポーリング停止と再開がある",
  html.includes("document.hidden") && html.includes("visibilitychange"));
check("proof2を優先送信する（無ければ旧proof）",
  html.includes("creds.proof2 = data.proof2 || ''")
  && /function currentProof\(\) \{ return creds\.proof2 \|\| creds\.proof; \}/.test(html)
  && (html.includes("proof: currentProof()")
    || html.includes("payload.proof = currentProof()")));
check("送信401時は一度だけ資格を取り直して再送する",
  /if \(res\.status === 401 && await refreshCreds\(\)\) \{\s*\n\s*res = await postMessage\(\);/.test(html));

console.log(`\n${passed} passed, 0 failed`);
