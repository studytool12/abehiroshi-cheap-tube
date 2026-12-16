/* チャット機能追加とowner専用制限 v2.58 の Worker テスト。
 * 実行: node test/test_chat_v258.mjs
 * 検証:
 * - 返信（引用）はサーバー側で実在確認して名前・抜粋を写す
 * - 投稿の一時停止（readOnly）は一般・VIPを止め、ownerは投稿できる
 * - 最低ロール（postRole）未満は投稿できない
 * - 投稿禁止（mutedNames）は対象名だけ止め、解除で戻る
 * - 固定（pin）は一覧に出て、解除・削除・全削除で外れる
 * - 制限の変更は owner トークン以外（VIP・一般・無し）ではできない
 * - 投稿禁止の一覧は一般の一覧応答に含まれない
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
  return {
    map,
    async get(key) { return map.has(key) ? map.get(key) : null; },
    async put(key, value) { map.set(key, String(value)); },
    async delete(key) { map.delete(key); },
    async list({ prefix = "", limit = 1000 } = {}) {
      const names = [...map.keys()].filter((k) => k.startsWith(prefix)).sort();
      return { keys: names.slice(0, limit).map((name) => ({ name })),
               list_complete: names.length <= limit, cursor: undefined };
    },
  };
}

const ctx = { waitUntil() {} };
let ipSeq = 10;
async function call(env, method, path, body) {
  const ip = "198.51.100." + (ipSeq++);
  const init = { method, headers: { "Content-Type": "application/json", "CF-Connecting-IP": ip } };
  if (body !== undefined) init.body = JSON.stringify(body);
  const res = await worker.fetch(new Request("https://worker.test" + path, init), env, ctx);
  const data = await res.clone().json().catch(() => ({}));
  return { status: res.status, data };
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const proof = await sha256Hex("chatproof:choco_session_ok:0");
const env = { ABE_CONFIG: fakeKv(), ABE_CACHE: fakeKv() };
await env.ABE_CONFIG.put("vip_tokens:owner-token", JSON.stringify({ role: "owner" }));
await env.ABE_CONFIG.put("vip_tokens:vip-token", JSON.stringify({ role: "vip" }));

const ownerCfg = (body) =>
  call(env, "POST", "/api/owner/chat/config", { token: "owner-token", ...body });

// ── 返信（引用） ──
const p1 = await call(env, "POST", "/api/chat", { name: "はなこ", text: "元の投稿です", proof });
check("通常投稿できる", p1.status === 200);
const id1 = p1.data.message.id;
const p2 = await call(env, "POST", "/api/chat",
  { name: "じろう", text: "返信です", replyToId: id1, proof });
check("返信投稿できる", p2.status === 200);
check("引用元がサーバー側で写される",
  p2.data.message.replyTo && p2.data.message.replyTo.id === id1
  && p2.data.message.replyTo.name === "はなこ"
  && p2.data.message.replyTo.text === "元の投稿です");
const p3 = await call(env, "POST", "/api/chat",
  { name: "じろう", text: "存在しない引用", replyToId: "1:xxxx", proof });
check("存在しない引用元は引用なしで投稿される",
  p3.status === 200 && !p3.data.message.replyTo);

// ── 制限変更は owner 以外できない ──
for (const [label, body] of [
  ["VIP", { token: "vip-token", readOnly: true }],
  ["一般(proofのみ)", { proof, readOnly: true }],
  ["トークン無し", { readOnly: true }],
]) {
  const r = await call(env, "POST", "/api/owner/chat/config", body);
  check(`設定変更は${label}では403`, r.status === 403);
  const pin = await call(env, "POST", "/api/owner/chat/pin",
    { ...body, id: id1 });
  check(`固定は${label}では403`, pin.status === 403);
  const mute = await call(env, "POST", "/api/owner/chat/mute",
    { ...body, name: "はなこ", muted: true });
  check(`投稿禁止は${label}では403`, mute.status === 403);
}

// ── 投稿の一時停止（readOnly） ──
let r = await ownerCfg({ readOnly: true });
check("ownerが一時停止を設定できる", r.status === 200 && r.data.config.readOnly === true);
r = await call(env, "POST", "/api/chat", { name: "はなこ", text: "止まるはず", proof });
check("一時停止中は一般が投稿できない", r.status === 403 && r.data.error === "chat_readonly");
r = await call(env, "POST", "/api/chat", { name: "VIPさん", text: "止まるはず", token: "vip-token" });
check("一時停止中はVIPも投稿できない", r.status === 403 && r.data.error === "chat_readonly");
r = await call(env, "POST", "/api/chat", { text: "ownerは投稿できる", token: "owner-token" });
check("一時停止中もownerは投稿できる", r.status === 200);
r = await call(env, "GET", "/api/chat?proof=" + proof);
check("一時停止中も閲覧はできる", r.status === 200 && r.data.readOnly === true);
await ownerCfg({ readOnly: false });

// ── 最低ロール（postRole） ──
await ownerCfg({ postRole: "vip" });
r = await call(env, "POST", "/api/chat", { name: "はなこ", text: "一般は不可", proof });
check("postRole=vipで一般は投稿できない",
  r.status === 403 && r.data.error === "chat_post_restricted");
r = await call(env, "POST", "/api/chat", { name: "VIPさん", text: "VIPは可", token: "vip-token" });
check("postRole=vipでVIPは投稿できる", r.status === 200);
await ownerCfg({ postRole: "owner" });
r = await call(env, "POST", "/api/chat", { name: "VIPさん", text: "VIPも不可", token: "vip-token" });
check("postRole=ownerでVIPも投稿できない", r.status === 403);
r = await call(env, "POST", "/api/chat", { text: "ownerだけ", token: "owner-token" });
check("postRole=ownerでownerは投稿できる", r.status === 200);
await ownerCfg({ postRole: "free" });

// ── 投稿禁止（mute） ──
r = await call(env, "POST", "/api/owner/chat/mute",
  { token: "owner-token", name: "はなこ", muted: true });
check("ownerが投稿禁止にできる",
  r.status === 200 && r.data.config.mutedNames.includes("はなこ"));
r = await call(env, "POST", "/api/chat", { name: "はなこ", text: "禁止中", proof });
check("禁止された名前は投稿できない", r.status === 403 && r.data.error === "chat_muted");
r = await call(env, "POST", "/api/chat", { name: "じろう", text: "他の人は可", proof });
check("禁止されていない人は投稿できる", r.status === 200);
r = await call(env, "GET", "/api/chat?proof=" + proof + "&name=" + encodeURIComponent("はなこ"));
check("本人には youMuted が返る", r.data.youMuted === true);
check("一般の一覧に投稿禁止一覧は含まれない", !("mutedNames" in r.data)
  && !(r.data.config && r.data.config.mutedNames));
r = await call(env, "POST", "/api/owner/chat/mute",
  { token: "owner-token", name: "owner", muted: true });
check("owner自身は禁止できない", r.status === 400);
r = await call(env, "POST", "/api/owner/chat/mute",
  { token: "owner-token", name: "はなこ", muted: false });
check("投稿禁止を解除できる", r.status === 200 && !r.data.config.mutedNames.includes("はなこ"));
r = await call(env, "POST", "/api/chat", { name: "はなこ", text: "解除後は可", proof });
check("解除後は投稿できる", r.status === 200);

// ── 固定（pin） ──
r = await call(env, "POST", "/api/owner/chat/pin", { token: "owner-token", id: id1 });
check("ownerが固定できる", r.status === 200 && r.data.config.pinned.id === id1);
r = await call(env, "GET", "/api/chat?proof=" + proof);
check("固定が一覧に出る", r.data.pinned && r.data.pinned.text === "元の投稿です");
r = await call(env, "POST", "/api/owner/chat/pin", { token: "owner-token", id: "1:xxxx" });
check("存在しない投稿は固定できない", r.status === 404);
r = await call(env, "POST", "/api/owner/chat/delete", { token: "owner-token", id: id1 });
check("固定中の投稿を削除できる", r.status === 200 && r.data.deleted === true);
r = await call(env, "GET", "/api/chat?proof=" + proof);
check("削除で固定も外れる", r.data.pinned === null);
const p4 = await call(env, "POST", "/api/chat", { name: "はなこ", text: "固定候補", proof });
await call(env, "POST", "/api/owner/chat/pin",
  { token: "owner-token", id: p4.data.message.id });
r = await call(env, "POST", "/api/owner/chat/pin", { token: "owner-token", id: null });
check("固定を解除できる", r.status === 200 && r.data.config.pinned === null);
await call(env, "POST", "/api/owner/chat/pin",
  { token: "owner-token", id: p4.data.message.id });
r = await call(env, "POST", "/api/owner/chat/clear", { token: "owner-token" });
check("全削除できる", r.status === 200);
r = await call(env, "GET", "/api/chat?proof=" + proof);
check("全削除で固定も外れ、メッセージも空",
  r.data.pinned === null && r.data.messages.length === 0);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
