/* チャット既読機能 v2.55 の Worker テスト。
 * 実行: node test/test_chat_v255.mjs
 * 検証:
 * - POST /api/chat/read で既読位置が記録され、一覧取得の reads に出る
 * - 既読位置が進まない再送では KV に書かない（updated:false）
 * - 位置が進めば更新される／名前なしは記録せず成功
 * - 未ログインは401、不正な upTo は400
 * - owner・個人アカウントはサーバー確定名で記録される
 * - 閉鎖中は一般の既読記録も403、owner は可
 * - owner の全削除で既読記録も消える
 */
import worker from "../cloudflare-worker/src/index.js";

let passed = 0;
let failed = 0;
function check(name, cond) {
  if (cond) { passed++; console.log("PASS", name); }
  else { failed++; console.log("FAIL", name); }
}

function fakeKv() {
  const map = new Map();
  let puts = 0;
  return {
    map,
    get puts() { return puts; },
    async get(key) { return map.has(key) ? map.get(key) : null; },
    async put(key, value) { puts++; map.set(key, String(value)); },
    async delete(key) { map.delete(key); },
    async list({ prefix = "", limit = 1000 } = {}) {
      const names = [...map.keys()].filter((k) => k.startsWith(prefix)).sort();
      return { keys: names.slice(0, limit).map((name) => ({ name })),
               list_complete: names.length <= limit, cursor: undefined };
    },
  };
}

const ctx = { waitUntil() {} };

async function call(env, method, path, body, ip = "198.51.100.1") {
  const init = { method, headers: { "Content-Type": "application/json", "CF-Connecting-IP": ip } };
  if (body !== undefined) init.body = JSON.stringify(body);
  const res = await worker.fetch(new Request("https://worker.test" + path, init), env, ctx);
  const data = await res.clone().json().catch(() => ({}));
  return { status: res.status, data, headers: res.headers };
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const proof = await sha256Hex("chatproof:choco_session_ok:0");
const env = { ABE_CONFIG: fakeKv(), ABE_CACHE: fakeKv() };
await env.ABE_CONFIG.put("vip_tokens:owner-token", JSON.stringify({ role: "owner" }));
await env.ABE_CONFIG.put("user_tokens:personal", JSON.stringify({ userId: "u1" }));
await env.ABE_CONFIG.put("users:u1", JSON.stringify({ name: "たろう", level: 1 }));

// 投稿を2件作る（別IPで連投制限を避ける）
const p1 = await call(env, "POST", "/api/chat",
  { name: "はなこ", text: "こんにちは", proof }, "198.51.100.2");
const p2 = await call(env, "POST", "/api/chat",
  { name: "はなこ", text: "げんき？", proof }, "198.51.100.3");
check("投稿できる", p1.status === 200 && p2.status === 200);
const id1 = p1.data.message.id;
const id2 = p2.data.message.id;

// 既読記録 → 一覧の reads に出る
const r1 = await call(env, "POST", "/api/chat/read",
  { name: "じろう", upTo: id1, proof });
check("既読記録が成功する", r1.status === 200 && r1.data.updated === true);
const list1 = await call(env, "GET", "/api/chat?proof=" + proof);
check("一覧に reads が含まれる",
  Array.isArray(list1.data.reads)
  && list1.data.reads.some((r) => r.name === "じろう" && r.upTo === id1));

// 同じ位置の再送では書かない
const putsBefore = env.ABE_CONFIG.puts;
const r2 = await call(env, "POST", "/api/chat/read",
  { name: "じろう", upTo: id1, proof });
check("同じ位置の再送は updated:false", r2.status === 200 && r2.data.updated === false);
check("同じ位置の再送では KV に書かない", env.ABE_CONFIG.puts === putsBefore);

// 古い位置への巻き戻しも書かない
const rBack = await call(env, "POST", "/api/chat/read",
  { name: "じろう", upTo: id1, proof });
check("巻き戻しも updated:false", rBack.data.updated === false);

// 位置が進めば更新される
const r3 = await call(env, "POST", "/api/chat/read",
  { name: "じろう", upTo: id2, proof });
check("進んだ位置は更新される", r3.data.updated === true);
const list2 = await call(env, "GET", "/api/chat?after=" + encodeURIComponent(id2) + "&proof=" + proof);
check("差分取得でも reads が返る（新着なしでも既読が分かる）",
  list2.data.messages.length === 0
  && list2.data.reads.some((r) => r.name === "じろう" && r.upTo === id2));

// 名前なしは記録せず成功
const r4 = await call(env, "POST", "/api/chat/read", { name: "", upTo: id2, proof });
check("名前なしは skipped で成功", r4.status === 200 && r4.data.skipped === true);

// 未ログイン・不正 upTo
const r5 = await call(env, "POST", "/api/chat/read", { name: "じろう", upTo: id2 });
check("未ログインは401", r5.status === 401);
const r6 = await call(env, "POST", "/api/chat/read",
  { name: "じろう", upTo: "not-an-id", proof });
check("不正な upTo は400", r6.status === 400);

// owner はサーバー確定名 "owner" で記録される（入力名は無視）
const r7 = await call(env, "POST", "/api/chat/read",
  { name: "なりすまし", upTo: id2, token: "owner-token" });
check("owner の既読記録が成功する", r7.data.updated === true);
const list3 = await call(env, "GET", "/api/chat?proof=" + proof);
check("owner は owner 名で記録される",
  list3.data.reads.some((r) => r.name === "owner")
  && !list3.data.reads.some((r) => r.name === "なりすまし"));

// 閉鎖中は一般の既読記録も403、owner は可
await call(env, "POST", "/api/owner/chat/config",
  { token: "owner-token", closed: true });
const r8 = await call(env, "POST", "/api/chat/read",
  { name: "さぶろう", upTo: id2, proof });
check("閉鎖中は一般の既読記録が403", r8.status === 403);
const r9 = await call(env, "POST", "/api/chat/read",
  { name: "", upTo: id2, token: "owner-token" });
check("閉鎖中でも owner は既読記録できる", r9.status === 200);
await call(env, "POST", "/api/owner/chat/config",
  { token: "owner-token", closed: false });

// 全削除で既読も消える
await call(env, "POST", "/api/owner/chat/clear", { token: "owner-token" });
const list4 = await call(env, "GET", "/api/chat?proof=" + proof);
check("全削除で既読記録も消える",
  list4.data.messages.length === 0 && list4.data.reads.length === 0);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
