/* チャット強化 v2.54（表示名固定・写真投稿・閉鎖・owner管理）の Worker テスト。
 * 実行: node test/test_chat_v254.mjs
 * 検証:
 * - 表示名固定：owner は "owner"、個人アカウントはアカウント名で固定され
 *   入力名は無視される。共有VIP・free は入力名を使う
 * - 写真投稿：data URL を保存し一覧には image:true だけ、写真取得は
 *   ログイン必須でバイナリ返却、不正形式・過大は400、本文なし写真のみ可
 * - 閉鎖：owner 以外は閲覧・投稿・写真取得が403 chat_closed、owner は可
 * - 写真禁止設定：一般は403 images_disabled、owner は投稿可
 * - owner管理：設定取得・変更、個別削除（配列・個別キー・写真）、全削除、
 *   非ownerは403
 * - 連投間隔・保持件数の設定が効く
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

async function call(env, method, path, body, ip = "198.51.100.1") {
  const init = { method, headers: { "Content-Type": "application/json", "CF-Connecting-IP": ip } };
  if (body !== undefined) init.body = JSON.stringify(body);
  const res = await worker.fetch(new Request("https://worker.test" + path, init), env, ctx);
  const data = await res.clone().json().catch(() => ({}));
  return { status: res.status, data, headers: res.headers, res };
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const proof = await sha256Hex("chatproof:choco_session_ok:0");
// 1x1 JPEG 相当の小さな data URL（中身はダミーバイト列でよい）
const tinyJpeg = "data:image/jpeg;base64," + Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).toString("base64");

const env = { ABE_CONFIG: fakeKv(), ABE_CACHE: fakeKv() };
await env.ABE_CONFIG.put("vip_tokens:owner-token", JSON.stringify({ role: "owner" }));
await env.ABE_CONFIG.put("vip_tokens:shared-vip", JSON.stringify({ role: "vip" }));
await env.ABE_CONFIG.put("user_tokens:personal-vip", JSON.stringify({ userId: "u1" }));
await env.ABE_CONFIG.put("users:u1", JSON.stringify({ id: "u1", name: "たろう", level: 2 }));
await env.ABE_CONFIG.put("user_tokens:personal-free", JSON.stringify({ userId: "u2" }));
await env.ABE_CONFIG.put("users:u2", JSON.stringify({ id: "u2", name: "はなこ", level: 0 }));

let ipSeq = 10;
const nextIp = () => `198.51.100.${ipSeq++}`;

// 表示名固定
{
  const ownerPost = await call(env, "POST", "/api/chat",
    { name: "なりすまし", text: "owner post", token: "owner-token" }, nextIp());
  check("ownerの表示名はowner固定",
    ownerPost.status === 200 && ownerPost.data.message.name === "owner");
  const personal = await call(env, "POST", "/api/chat",
    { name: "別人", text: "personal", token: "personal-vip" }, nextIp());
  check("個人アカウントはアカウント名固定",
    personal.status === 200 && personal.data.message.name === "たろう");
  const personalFree = await call(env, "POST", "/api/chat",
    { name: "別人2", text: "personal free", token: "personal-free" }, nextIp());
  check("一般レベル個人もアカウント名固定",
    personalFree.status === 200 && personalFree.data.message.name === "はなこ"
    && personalFree.data.message.role === "free");
  const shared = await call(env, "POST", "/api/chat",
    { name: "共有名", text: "shared", token: "shared-vip" }, nextIp());
  check("共有VIPは入力名を使う",
    shared.status === 200 && shared.data.message.name === "共有名");
  const free = await call(env, "POST", "/api/chat",
    { name: "自由名", text: "free", proof }, nextIp());
  check("freeは入力名を使う",
    free.status === 200 && free.data.message.name === "自由名");
}

// 写真投稿と取得
let photoMessageId = "";
{
  const post = await call(env, "POST", "/api/chat",
    { name: "写真家", text: "", image: tinyJpeg, proof }, nextIp());
  check("写真のみ投稿できる",
    post.status === 200 && post.data.message.image === true && post.data.message.text === "");
  photoMessageId = post.data.message.id;
  const list = await call(env, "GET", `/api/chat?proof=${proof}`);
  const found = list.data.messages.find((m) => m.id === photoMessageId);
  check("一覧にはimageフラグだけ（本体なし）",
    !!found && found.image === true && !("imageData" in found)
    && JSON.stringify(found).length < 300);
  check("一覧に設定状態が含まれる",
    list.data.closed === false && list.data.imagesAllowed === true);

  const img = await call(env, "GET",
    `/api/chat/image?id=${encodeURIComponent(photoMessageId)}&proof=${proof}`);
  const bytes = new Uint8Array(await img.res.arrayBuffer());
  check("写真を取得できる（バイナリ・privateキャッシュ）",
    img.status === 200 && bytes[0] === 0xff && bytes[1] === 0xd8
    && (img.headers.get("Cache-Control") || "").includes("private")
    && (img.headers.get("Content-Type") || "") === "image/jpeg");
  const noAuth = await call(env, "GET",
    `/api/chat/image?id=${encodeURIComponent(photoMessageId)}`);
  check("写真取得は未認証401", noAuth.status === 401);
  const badId = await call(env, "GET", `/api/chat/image?id=..%2Fsecret&proof=${proof}`);
  check("不正な写真idは404", badId.status === 404);

  const badFormat = await call(env, "POST", "/api/chat",
    { name: "x", text: "hi", image: "data:text/html;base64,PHNjcmlwdD4=", proof }, nextIp());
  check("画像以外のdata URLは400", badFormat.status === 400);
  const tooBig = await call(env, "POST", "/api/chat",
    { name: "x", text: "hi", image: "data:image/jpeg;base64," + "A".repeat(560 * 1024 + 4), proof }, nextIp());
  check("過大な写真は400", tooBig.status === 400);
  const emptyBoth = await call(env, "POST", "/api/chat",
    { name: "x", text: "", proof }, nextIp());
  check("本文も写真も無ければ400", emptyBoth.status === 400);
}

// owner管理：設定・閉鎖・写真禁止
{
  const noOwner = await call(env, "GET", "/api/owner/chat?token=shared-vip");
  check("非ownerはチャット管理403", noOwner.status === 403);
  const state = await call(env, "GET", "/api/owner/chat?token=owner-token");
  check("ownerは状態と直近メッセージを取得できる",
    state.status === 200 && state.data.config.closed === false
    && state.data.count >= 6 && Array.isArray(state.data.messages));

  const close = await call(env, "POST", "/api/owner/chat/config",
    { token: "owner-token", closed: true, notice: "メンテ中" });
  check("閉鎖設定を保存できる", close.status === 200 && close.data.config.closed === true);

  const freeList = await call(env, "GET", `/api/chat?proof=${proof}`);
  check("閉鎖中は一般の閲覧403 chat_closed",
    freeList.status === 403 && freeList.data.error === "chat_closed"
    && freeList.data.notice === "メンテ中");
  const freePost = await call(env, "POST", "/api/chat",
    { name: "x", text: "hi", proof }, nextIp());
  check("閉鎖中は一般の投稿403", freePost.status === 403 && freePost.data.error === "chat_closed");
  const freeImg = await call(env, "GET",
    `/api/chat/image?id=${encodeURIComponent(photoMessageId)}&proof=${proof}`);
  check("閉鎖中は一般の写真取得403", freeImg.status === 403);
  const ownerList = await call(env, "GET", "/api/chat?token=owner-token");
  check("閉鎖中もownerは閲覧可（closed表示つき）",
    ownerList.status === 200 && ownerList.data.closed === true);
  const ownerPost = await call(env, "POST", "/api/chat",
    { name: "x", text: "閉鎖中のお知らせ", token: "owner-token" }, nextIp());
  check("閉鎖中もownerは投稿可", ownerPost.status === 200);

  const reopen = await call(env, "POST", "/api/owner/chat/config",
    { token: "owner-token", closed: false, imagesAllowed: false, notice: "" });
  check("再開と写真禁止を保存できる",
    reopen.status === 200 && reopen.data.config.imagesAllowed === false);
  const freePhoto = await call(env, "POST", "/api/chat",
    { name: "x", text: "", image: tinyJpeg, proof }, nextIp());
  check("写真禁止中は一般の写真投稿403",
    freePhoto.status === 403 && freePhoto.data.error === "images_disabled");
  const ownerPhoto = await call(env, "POST", "/api/chat",
    { name: "x", text: "", image: tinyJpeg, token: "owner-token" }, nextIp());
  check("写真禁止中もownerは写真投稿可", ownerPhoto.status === 200);
  const freeText = await call(env, "POST", "/api/chat",
    { name: "x", text: "文字は可", proof }, nextIp());
  check("写真禁止中も文字投稿は可", freeText.status === 200);
}

// 連投間隔・保持件数の設定
{
  await call(env, "POST", "/api/owner/chat/config",
    { token: "owner-token", imagesAllowed: true, rateSeconds: 0, keepMessages: 10 });
  const ip = nextIp();
  const first = await call(env, "POST", "/api/chat", { name: "r", text: "1", proof }, ip);
  const second = await call(env, "POST", "/api/chat", { name: "r", text: "2", proof }, ip);
  check("連投間隔0秒なら連続投稿可", first.status === 200 && second.status === 200);
  const list = await call(env, "GET", `/api/chat?proof=${proof}`);
  check("保持件数10件に絞られる", list.data.messages.length <= 10);
  await call(env, "POST", "/api/owner/chat/config",
    { token: "owner-token", rateSeconds: 3, keepMessages: 200 });
}

// 個別削除と全削除
{
  const target = await call(env, "POST", "/api/chat",
    { name: "消す人", text: "", image: tinyJpeg, proof }, nextIp());
  const targetId = target.data.message.id;
  const del = await call(env, "POST", "/api/owner/chat/delete",
    { token: "owner-token", id: targetId });
  check("個別削除できる", del.status === 200 && del.data.deleted === true);
  const list = await call(env, "GET", `/api/chat?proof=${proof}`);
  check("削除したメッセージは一覧に無い",
    !list.data.messages.some((m) => m.id === targetId));
  const img = await call(env, "GET",
    `/api/chat/image?id=${encodeURIComponent(targetId)}&proof=${proof}`);
  check("削除した写真は取得できない", img.status === 404);
  check("個別キーも消えている",
    ![...env.ABE_CONFIG.map.keys()].some((k) => k.startsWith("chat:msg:") && k.endsWith(targetId)));

  const clear = await call(env, "POST", "/api/owner/chat/clear", { token: "owner-token" });
  check("全削除できる", clear.status === 200);
  const after = await call(env, "GET", `/api/chat?proof=${proof}`);
  check("全削除後は空", after.status === 200 && after.data.messages.length === 0);
  check("全削除で個別キー・写真キーも消える",
    ![...env.ABE_CONFIG.map.keys()].some(
      (k) => k.startsWith("chat:msg:") || k.startsWith("chat:img:")));
  // 全削除直後の投稿で古い投稿が復活しない
  const post = await call(env, "POST", "/api/chat",
    { name: "再開", text: "after clear", proof }, nextIp());
  const list2 = await call(env, "GET", `/api/chat?proof=${proof}`);
  check("全削除後の投稿で復活しない",
    post.status === 200 && list2.data.messages.length === 1);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
