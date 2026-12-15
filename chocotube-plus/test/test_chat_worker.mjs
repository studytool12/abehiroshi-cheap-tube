/* 独自チャット（Worker /api/chat）のテスト（フェイクKV）。
 * 実行: node test/test_chat_worker.mjs
 * 検証:
 * - proof だけの free 投稿・取得、未認証は CORS つき 401
 * - 期限切れトークン＋有効 proof は free として受け付ける（401で締め出さない）
 * - 個人トークン（レベル1以上）は VIP、レベル0は free、共有VIPは VIP
 * - KV 照合が例外を投げても 500 で落とさず proof で受け付ける
 *   （proof も無ければ CORS つき 401。素の500にはしない）
 * - 壊れた保存エントリが混ざっても一覧が落ちない／after で絞れる
 * - 名前の改行・制御文字除去と20文字切り捨て（絵文字を割らない）
 * - 本文500文字は可・501文字は400、制御文字除去
 * - 連投制限（同一IP 3秒未満は429）と KV TTL が60秒以上
 * - proof2（chat2.トークン）の introspect 照合：有効なら free 投稿・取得可、
 *   無効応答は401、結果はキャッシュされ、世代が上がるとキャッシュ済みでも401
 * - 旧 proof は第1段階では移行互換として受理する
 */
import worker from "../cloudflare-worker/src/index.js";

let passed = 0;
let failed = 0;
function check(name, cond) {
  if (cond) { passed++; console.log("PASS", name); }
  else { failed++; console.log("FAIL", name); }
}

function fakeKv(throwOnGetPrefix = "") {
  const map = new Map();
  const puts = [];
  return {
    map,
    puts,
    async get(key) {
      if (throwOnGetPrefix && key.startsWith(throwOnGetPrefix)) throw new Error("kv down");
      return map.has(key) ? map.get(key) : null;
    },
    async put(key, value, options) {
      puts.push({ key, options });
      map.set(key, String(value));
    },
    async delete(key) { map.delete(key); },
    async list({ prefix = "", limit = 1000 } = {}) {
      const names = [...map.keys()].filter((k) => k.startsWith(prefix)).sort();
      return { keys: names.slice(0, limit).map((name) => ({ name })),
               list_complete: names.length <= limit, cursor: undefined };
    },
  };
}

const ctx = { waitUntil() {} };

async function call(env, method, path, body, ip = "203.0.113.1") {
  const init = { method, headers: { "Content-Type": "application/json", "CF-Connecting-IP": ip } };
  if (body !== undefined) init.body = JSON.stringify(body);
  const res = await worker.fetch(new Request("https://worker.test" + path, init), env, ctx);
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data, cors: res.headers.get("Access-Control-Allow-Origin") };
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// 世代0の free proof（公開マーカーから計算できるテスト用値）
const proof = await sha256Hex("chatproof:choco_session_ok:0");

const env = { ABE_CONFIG: fakeKv(), ABE_CACHE: fakeKv() };
await env.ABE_CONFIG.put("vip_tokens:shared-vip", JSON.stringify({ role: "vip" }));
await env.ABE_CONFIG.put("user_tokens:personal-vip", JSON.stringify({ userId: "u1" }));
await env.ABE_CONFIG.put("users:u1", JSON.stringify({ id: "u1", name: "p", level: 2 }));
await env.ABE_CONFIG.put("user_tokens:personal-free", JSON.stringify({ userId: "u2" }));
await env.ABE_CONFIG.put("users:u2", JSON.stringify({ id: "u2", name: "g", level: 0 }));

let ipSeq = 10;
const nextIp = () => `203.0.113.${ipSeq++}`;

// proof だけの free 投稿・取得
{
  const post = await call(env, "POST", "/api/chat", { name: "a", text: "hello", proof }, nextIp());
  check("proofでfree投稿できる", post.status === 200 && post.data.message.role === "free");
  const list = await call(env, "GET", `/api/chat?proof=${proof}`);
  check("proofで取得できる", list.status === 200 && list.data.messages.length === 1);
}

// 未認証は CORS つき 401
{
  const res = await call(env, "GET", "/api/chat");
  check("未認証はCORSつき401", res.status === 401 && res.cors === "*");
}

// 期限切れトークン＋有効 proof は free で受け付ける
{
  const post = await call(env, "POST", "/api/chat",
    { name: "b", text: "stale token", token: "expired-token", proof }, nextIp());
  check("失効トークン+proofはfree投稿", post.status === 200 && post.data.message.role === "free");
  const list = await call(env, "GET", `/api/chat?token=expired-token&proof=${proof}`);
  check("失効トークン+proofは取得可", list.status === 200 && list.data.role === "free");
}

// 個人トークン／共有VIPのバッジ
{
  const vip = await call(env, "POST", "/api/chat",
    { name: "c", text: "personal", token: "personal-vip", proof }, nextIp());
  check("個人レベル2はVIPバッジ", vip.status === 200 && vip.data.message.role === "vip");
  const free = await call(env, "POST", "/api/chat",
    { name: "d", text: "general", token: "personal-free", proof }, nextIp());
  check("個人レベル0はfreeバッジ", free.status === 200 && free.data.message.role === "free");
  const shared = await call(env, "POST", "/api/chat",
    { name: "e", text: "shared", token: "shared-vip", proof }, nextIp());
  check("共有VIPはVIPバッジ", shared.status === 200 && shared.data.message.role === "vip");
}

// KV 照合の例外でも 500 で落とさない（proof があれば free で受け付ける）
{
  const badEnv = { ABE_CONFIG: fakeKv("vip_tokens:"), ABE_CACHE: fakeKv() };
  const res = await call(badEnv, "GET", "/api/chat?token=whatever");
  check("KV例外+proofなしはCORSつき401", res.status === 401 && res.cors === "*" && res.data.ok === false);
  const withProof = await call(badEnv, "GET", `/api/chat?token=whatever&proof=${proof}`);
  check("KV例外でもproofで取得できる", withProof.status === 200 && withProof.data.role === "free");
  const post = await call(badEnv, "POST", "/api/chat",
    { name: "x", text: "y", token: "whatever", proof }, nextIp());
  check("投稿時KV例外でもproofで投稿できる", post.status === 200 && post.data.message.role === "free");
}

// 壊れた保存エントリと after
{
  const env2 = { ABE_CONFIG: fakeKv(), ABE_CACHE: fakeKv() };
  await env2.ABE_CONFIG.put("chat:messages", JSON.stringify([
    null, "junk", { id: "100:a", name: "n", role: "owner", text: "one", ts: 100 },
    { id: "200:b", name: 5, text: "bad", ts: 200 },
    { id: "300:c", name: "m", role: "hacker", text: "two", ts: 300 },
  ]));
  const list = await call(env2, "GET", `/api/chat?proof=${proof}`);
  check("壊れたエントリを除いて返す", list.status === 200 && list.data.messages.length === 2
    && list.data.messages[1].role === "free");
  const after = await call(env2, "GET", `/api/chat?proof=${proof}&after=100:a`);
  check("afterで絞れる", after.status === 200 && after.data.messages.length === 1
    && after.data.messages[0].text === "two");
}

// 名前・本文の整形と文字数境界
{
  const named = await call(env, "POST", "/api/chat",
    { name: "ab\ncd\u0007" + "x".repeat(30), text: "hi\u0000there", proof }, nextIp());
  check("名前の改行・制御文字除去と20文字切り捨て",
    named.status === 200 && named.data.message.name.length === 20
    && !/[\u0000-\u001f]/.test(named.data.message.name)
    && named.data.message.text === "hithere");
  const emoji = await call(env, "POST", "/api/chat",
    { name: "😀".repeat(21), text: "emoji name", proof }, nextIp());
  check("絵文字の名前を割らずに20文字",
    emoji.status === 200 && [...emoji.data.message.name].length === 20);
  const max = await call(env, "POST", "/api/chat",
    { name: "f", text: "あ".repeat(500), proof }, nextIp());
  check("本文500文字は可", max.status === 200);
  const over = await call(env, "POST", "/api/chat",
    { name: "f", text: "あ".repeat(501), proof }, nextIp());
  check("本文501文字は400", over.status === 400);
  const empty = await call(env, "POST", "/api/chat",
    { name: "f", text: "   ", proof }, nextIp());
  check("空白だけの本文は400", empty.status === 400);
}

// 連投制限と KV TTL
{
  const ip = nextIp();
  const first = await call(env, "POST", "/api/chat", { name: "g", text: "one", proof }, ip);
  const second = await call(env, "POST", "/api/chat", { name: "g", text: "two", proof }, ip);
  check("同一IPの連投は429", first.status === 200 && second.status === 429);
  const ratePut = env.ABE_CONFIG.puts.find((p) => p.key.startsWith("chat_rate:"));
  check("レート記録のTTLは60秒以上",
    !!ratePut && ratePut.options && ratePut.options.expirationTtl >= 60);
}

// id の単調性: 保存済み id が未来時刻でも、新規投稿の id はそれより
// 大きくなる（同ミリ秒・時計ずれで after ポーリングに飛ばされない）
{
  const env3 = { ABE_CONFIG: fakeKv(), ABE_CACHE: fakeKv() };
  const futureId = `${Date.now() + 60000}:ffff`;
  await env3.ABE_CONFIG.put("chat:messages", JSON.stringify([
    { id: futureId, name: "n", role: "free", text: "old", ts: Date.now() },
  ]));
  const post = await call(env3, "POST", "/api/chat",
    { name: "z", text: "new", proof }, nextIp());
  check("未来idがあっても新規idはそれより大きい",
    post.status === 200 && post.data.message.id > futureId);
  const after = await call(env3, "GET",
    `/api/chat?proof=${proof}&after=${encodeURIComponent(futureId)}`);
  check("after=未来idでも新規投稿が取れる",
    after.status === 200 && after.data.messages.length === 1
    && after.data.messages[0].text === "new");
}

// proof2（chat2.トークン）の introspect 照合（fetch スタブ）
{
  const realFetch = globalThis.fetch;
  const introspectCalls = [];
  // ハッシュごとに introspect 応答を切り替えるスタブ。
  const validHash = await sha256Hex("chat2." + "A".repeat(43));
  const expiredHash = await sha256Hex("chat2." + "C".repeat(43));
  globalThis.fetch = async (url, init) => {
    introspectCalls.push({ url: String(url), init });
    const body = JSON.parse(init.body);
    if (body.proof_hash === validHash) {
      return Response.json({
        ok: true, generation: 0,
        exp: Math.floor(Date.now() / 1000) + 3600,
      });
    }
    if (body.proof_hash === expiredHash) {
      return Response.json({
        ok: true, generation: 0,
        exp: Math.floor(Date.now() / 1000) - 10,
      });
    }
    return Response.json({ ok: false });
  };
  try {
    const proof2 = "chat2." + "A".repeat(43);
    const post = await call(env, "POST", "/api/chat",
      { name: "p2", text: "via proof2", proof: proof2 }, nextIp());
    check("chat2.トークンでfree投稿できる",
      post.status === 200 && post.data.message.role === "free");
    const list = await call(env, "GET", `/api/chat?proof=${proof2}`);
    check("chat2.トークンで取得できる",
      list.status === 200 && list.data.role === "free");
    check("introspectはハッシュだけをRenderへ送り結果をキャッシュする",
      introspectCalls.length === 1
      && introspectCalls[0].url.endsWith("/api/chat/introspect")
      && introspectCalls[0].init.method === "POST"
      && JSON.parse(introspectCalls[0].init.body).proof_hash === validHash);

    // introspect 無効応答なら 401
    const invalid = await call(env, "GET",
      `/api/chat?proof=${"chat2." + "B".repeat(43)}`);
    check("introspect無効応答は401", invalid.status === 401);
    // 期限切れ exp の応答も 401
    const expired = await call(env, "GET",
      `/api/chat?proof=${"chat2." + "C".repeat(43)}`);
    check("introspect期限切れ応答は401", expired.status === 401);
    // 形式不正な chat2. は照会せず 401
    const callsBefore = introspectCalls.length;
    const malformed = await call(env, "GET", "/api/chat?proof=chat2.short");
    check("形式不正なchat2.は照会せず401",
      malformed.status === 401 && introspectCalls.length === callsBefore);

    // 旧 proof は第1段階では移行互換として受理する
    const legacy = await call(env, "GET", `/api/chat?proof=${proof}`);
    check("旧proofも第1段階では受理（移行互換）", legacy.status === 200);

    // 世代が上がると、キャッシュ済み proof2 でも 401（再照会もしない）
    await env.ABE_CONFIG.put("session_generation", "1");
    const bumped = await call(env, "GET", `/api/chat?proof=${proof2}`);
    check("世代が上がるとキャッシュ済みでも401",
      bumped.status === 401 && introspectCalls.length === callsBefore);
    const bumpedPost = await call(env, "POST", "/api/chat",
      { name: "p2", text: "after bump", proof: proof2 }, nextIp());
    check("世代上げ後はproof2投稿も401", bumpedPost.status === 401);
    env.ABE_CONFIG.map.delete("session_generation");
  } finally {
    globalThis.fetch = realFetch;
  }
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
