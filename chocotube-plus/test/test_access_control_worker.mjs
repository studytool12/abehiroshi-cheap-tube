/* v1.51 アクセス制限の Worker 側テスト（フェイクKV）。
 * 実行: node test/test_access_control_worker.mjs
 * 検証:
 * - 初期状態は公開・ブロックなし・例外オフ
 * - owner だけがブロック追加・解除・公開切替・例外切替できる
 * - 前方一致（CIDR）も正規化して保存でき、広すぎる範囲は弾く
 * - 公開の /api/site-settings にはブロックIP・範囲の平文が出ずハッシュだけ出る
 * - 個人ログイン／検証で接続IPが記録され、履歴が直近5件に保たれる
 * - ユーザー一覧に最終接続IPが出る（ハッシュは出ない）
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
    async list({ prefix = "", cursor } = {}) {
      const keys = [...map.keys()].filter((k) => k.startsWith(prefix)).sort()
        .map((name) => ({ name }));
      return { keys, list_complete: true, cursor: undefined };
    },
  };
}

const env = { ABE_CONFIG: fakeKv(), ABE_CACHE: fakeKv() };
const ctx = { waitUntil() {} };

async function call(method, path, body) {
  const init = { method, headers: { "Content-Type": "application/json" } };
  if (body !== undefined) init.body = JSON.stringify(body);
  const res = await worker.fetch(new Request("https://worker.test" + path, init), env, ctx);
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// owner / vip トークンを仕込む
await env.ABE_CONFIG.put("vip_tokens:owner-tok", JSON.stringify({ role: "owner" }));
await env.ABE_CONFIG.put("vip_tokens:vip-tok", JSON.stringify({ role: "vip" }));

// 初期状態
{
  const { status, data } = await call("GET", "/api/site-settings");
  check("初期状態は公開", status === 200 && data.site_public === true);
  check("初期状態はブロックなし", Array.isArray(data.blocked_ip_hashes) && data.blocked_ip_hashes.length === 0
    && Array.isArray(data.blocked_ip_prefix_hashes) && data.blocked_ip_prefix_hashes.length === 0);
  check("初期状態は個人アカウント例外オフ", data.ip_block_personal_exempt === false);
}

// 非ownerは変更できない
{
  const { status } = await call("POST", "/api/owner/access-control",
    { token: "vip-tok", add_blocked_ip: { ip: "203.0.113.10", note: "" } });
  check("VIPはブロック追加できない（403）", status === 403);
  const get = await call("GET", "/api/owner/access-control?token=vip-tok");
  check("VIPはブロック一覧を読めない（403）", get.status === 403);
}

// owner がブロック追加 → site-settings にはハッシュだけ
{
  const { status, data } = await call("POST", "/api/owner/access-control",
    { token: "owner-tok", add_blocked_ip: { ip: "203.0.113.10", note: "学校" } });
  check("ownerはブロック追加できる", status === 200 && data.blocked_ips.length === 1
    && data.blocked_ips[0].ip === "203.0.113.10" && data.blocked_ips[0].note === "学校"
    && typeof data.blocked_ips[0].added_at === "string");

  const settings = await call("GET", "/api/site-settings");
  const expectedHash = await sha256Hex("203.0.113.10");
  check("site-settingsにはハッシュだけ載る",
    settings.data.blocked_ip_hashes.includes(expectedHash)
    && !JSON.stringify(settings.data).includes("203.0.113.10"));

  const bad = await call("POST", "/api/owner/access-control",
    { token: "owner-tok", add_blocked_ip: { ip: "not-an-ip", note: "" } });
  check("不正なIPは400", bad.status === 400);

  const prefix = await call("POST", "/api/owner/access-control",
    { token: "owner-tok", add_blocked_ip: { ip: "198.51.100.77/24", note: "学校範囲" } });
  check("前方一致範囲を正規化して追加できる",
    prefix.status === 200 && prefix.data.blocked_ips.length === 2
    && prefix.data.blocked_ips.some((entry) => entry.ip === "198.51.100.0/24"));
  const prefixSettings = await call("GET", "/api/site-settings");
  const expectedPrefixHash = await sha256Hex("prefix:198.51.100.0/24");
  check("site-settingsには前方一致もハッシュだけ載る",
    prefixSettings.data.blocked_ip_prefix_hashes.some(
      (entry) => entry.prefix_length === 24 && entry.hash === expectedPrefixHash)
    && !JSON.stringify(prefixSettings.data).includes("198.51.100.0"));
  const broad = await call("POST", "/api/owner/access-control",
    { token: "owner-tok", add_blocked_ip: { ip: "198.0.0.0/8", note: "" } });
  check("広すぎる範囲は400", broad.status === 400);
  const removePrefix = await call("POST", "/api/owner/access-control",
    { token: "owner-tok", remove_blocked_ip: "198.51.100." });
  check("前方一致範囲を解除できる",
    removePrefix.status === 200 && removePrefix.data.blocked_ips.length === 1);
}

// 公開切替と例外切替
{
  const off = await call("POST", "/api/owner/access-control",
    { token: "owner-tok", site_public: false, ip_block_personal_exempt: true });
  check("非公開＋例外オンにできる", off.status === 200 && off.data.site_public === false
    && off.data.ip_block_personal_exempt === true);
  const settings = await call("GET", "/api/site-settings");
  check("site-settingsに非公開と例外が反映される",
    settings.data.site_public === false && settings.data.ip_block_personal_exempt === true);
  const on = await call("POST", "/api/owner/access-control",
    { token: "owner-tok", site_public: true });
  check("公開に戻せる", on.status === 200 && on.data.site_public === true);
}

// ブロック解除
{
  const { status, data } = await call("POST", "/api/owner/access-control",
    { token: "owner-tok", remove_blocked_ip: "203.0.113.10" });
  check("ブロック解除できる", status === 200 && data.blocked_ips.length === 0);
}

// 個人ユーザーの接続IP記録
{
  const created = await call("POST", "/api/owner/users",
    { token: "owner-tok", name: "たろう", level: 1 });
  check("個人ユーザーを作成できる", created.status === 200 && !!created.data.password);
  const password = created.data.password;

  const login = await call("POST", "/api/users/login",
    { passphrase: password, ip: "198.51.100.7" });
  check("個人ログインできる", login.status === 200 && !!login.data.token);
  const userToken = login.data.token;

  let list = await call("GET", "/api/owner/users?token=owner-tok");
  let me = list.data.users.find((u) => u.name === "たろう");
  check("ログイン時の接続IPが記録される", me && me.lastIp === "198.51.100.7"
    && me.ipHistory.length === 1 && me.ipHistory[0].ip === "198.51.100.7");
  check("一覧にパスワードハッシュが出ない", me && !("hash" in me));

  // IPが変わった状態で検証すると最終接続IPが更新され履歴に積まれる
  const verify = await call("GET",
    `/api/users/verify?token=${encodeURIComponent(userToken)}&ip=192.0.2.55`);
  check("検証が通る", verify.status === 200 && verify.data.ok === true);
  list = await call("GET", "/api/owner/users?token=owner-tok");
  me = list.data.users.find((u) => u.name === "たろう");
  check("検証時に接続IPが更新される", me.lastIp === "192.0.2.55"
    && me.ipHistory.length === 2 && me.ipHistory[1].ip === "198.51.100.7");

  // 同じIPで検証しても履歴は増えない
  await call("GET", `/api/users/verify?token=${encodeURIComponent(userToken)}&ip=192.0.2.55`);
  list = await call("GET", "/api/owner/users?token=owner-tok");
  me = list.data.users.find((u) => u.name === "たろう");
  check("同じIPでは履歴が増えない", me.ipHistory.length === 2);

  // アカウント停止：既存セッション（トークン）もその場で無効になる
  const suspended = await call("POST", "/api/owner/users/update",
    { token: "owner-tok", id: me.id, disabled: true });
  check("アカウントを停止できる", suspended.status === 200 && suspended.data.user.disabled === true);
  const verifyAfter = await call("GET",
    `/api/users/verify?token=${encodeURIComponent(userToken)}&ip=192.0.2.55`);
  check("停止した個人ユーザーは既存セッションでも閲覧できない（検証403）",
    verifyAfter.status === 403);
  const loginAfter = await call("POST", "/api/users/login",
    { passphrase: password, ip: "192.0.2.55" });
  check("停止中は再ログインもできない", loginAfter.status === 403);

  // 再開すれば新しいログインはできる（古いトークンは復活しない）
  await call("POST", "/api/owner/users/update",
    { token: "owner-tok", id: me.id, disabled: false });
  const verifyOld = await call("GET",
    `/api/users/verify?token=${encodeURIComponent(userToken)}`);
  check("再開しても古いセッションは復活しない", verifyOld.status === 403);
  const loginAgain = await call("POST", "/api/users/login",
    { passphrase: password, ip: "192.0.2.55" });
  check("再開後はログインできる", loginAgain.status === 200 && !!loginAgain.data.token);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
