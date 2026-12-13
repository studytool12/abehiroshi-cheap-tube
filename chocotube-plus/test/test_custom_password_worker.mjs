/* v1.76追記 個人パスワード任意指定の Worker 側テスト（フェイクKV）。
 * 実行: node test/test_custom_password_worker.mjs
 * 検証:
 * - 作成時に任意指定パスワードで発行でき、そのパスワードでログインできる
 * - 空欄・未指定・空白のみは従来通り自動生成（12文字）
 * - 4文字未満は 400 password_too_short、65文字以上は 400 password_too_long
 * - 共有合言葉（VIP / owner）・ログインパスワード・他ユーザーの
 *   パスワードと衝突する指定は 409 password_conflict
 * - 再発行時も任意指定でき、旧パスワードは無効・既存トークンも無効
 * - 再発行で自分自身の現在のパスワードを指定しても衝突にならない
 * - 前後空白は取り除かれる（ログイン側の照合と一致）
 * - 保存されるのはハッシュだけで平文が KV に残らない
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
    async list({ prefix = "" } = {}) {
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

await env.ABE_CONFIG.put("vip_tokens:owner-tok", JSON.stringify({ role: "owner" }));
await env.ABE_CONFIG.put("vip_passphrase_hash", await sha256Hex("shared-vip-word"));
await env.ABE_CONFIG.put("owner_passphrase_hash", await sha256Hex("shared-owner-word"));
await env.ABE_CONFIG.put("login_password_hash", await sha256Hex("site-login-word"));

// 任意指定で作成 → そのパスワードでログインできる
let taroId;
{
  const created = await call("POST", "/api/owner/users",
    { token: "owner-tok", name: "たろう", level: 1, password: "oboeyasui-1" });
  check("任意指定で作成できる", created.status === 200 && created.data.password === "oboeyasui-1");
  taroId = created.data.user.id;
  const login = await call("POST", "/api/users/login", { passphrase: "oboeyasui-1" });
  check("指定パスワードでログインできる", login.status === 200 && !!login.data.token
    && login.data.user.level === 1);
  const stored = [...env.ABE_CONFIG.map.values()].join("\n");
  check("平文がKVに残らない", !stored.includes("oboeyasui-1"));
}

// 前後空白は取り除かれる
{
  const created = await call("POST", "/api/owner/users",
    { token: "owner-tok", name: "はなこ", level: 0, password: "  hana-pass  " });
  check("前後空白を取り除いて発行する", created.status === 200 && created.data.password === "hana-pass");
  const login = await call("POST", "/api/users/login", { passphrase: "hana-pass" });
  check("空白なしでログインできる", login.status === 200);
}

// 空欄・未指定・空白のみは自動生成
for (const [label, extra] of [["未指定", {}], ["空欄", { password: "" }], ["空白のみ", { password: "   " }]]) {
  const created = await call("POST", "/api/owner/users",
    { token: "owner-tok", name: `自動${label}`, level: 1, ...extra });
  check(`${label}は自動生成（12文字）`, created.status === 200
    && typeof created.data.password === "string" && created.data.password.length === 12);
  const login = await call("POST", "/api/users/login", { passphrase: created.data.password });
  check(`${label}の自動生成パスワードでログインできる`, login.status === 200);
}

// 短すぎる・長すぎる・型不正は拒否
{
  const short = await call("POST", "/api/owner/users",
    { token: "owner-tok", name: "短い", level: 1, password: "abc" });
  check("3文字は400 password_too_short", short.status === 400 && short.data.error === "password_too_short");
  const long = await call("POST", "/api/owner/users",
    { token: "owner-tok", name: "長い", level: 1, password: "a".repeat(65) });
  check("65文字は400 password_too_long", long.status === 400 && long.data.error === "password_too_long");
  const badType = await call("POST", "/api/owner/users",
    { token: "owner-tok", name: "型不正", level: 1, password: 12345 });
  check("数値は400 invalid_password", badType.status === 400 && badType.data.error === "invalid_password");
  const four = await call("POST", "/api/owner/users",
    { token: "owner-tok", name: "四文字", level: 1, password: "abcd" });
  check("4文字は可", four.status === 200 && four.data.password === "abcd");
}

// 衝突は拒否（共有合言葉・ログイン・他ユーザー）
for (const [label, password] of [
  ["VIP合言葉", "shared-vip-word"],
  ["owner合言葉", "shared-owner-word"],
  ["ログインパスワード", "site-login-word"],
  ["他ユーザーのパスワード", "oboeyasui-1"],
]) {
  const created = await call("POST", "/api/owner/users",
    { token: "owner-tok", name: `衝突${label}`, level: 1, password });
  check(`${label}との衝突は409`, created.status === 409 && created.data.error === "password_conflict");
}

// 再発行: 任意指定・旧パスワード無効・トークン無効
{
  const login = await call("POST", "/api/users/login", { passphrase: "oboeyasui-1" });
  const oldToken = login.data.token;
  const reset = await call("POST", "/api/owner/users/reset-password",
    { token: "owner-tok", id: taroId, password: "atarashii-2" });
  check("再発行で任意指定できる", reset.status === 200 && reset.data.password === "atarashii-2");
  const oldLogin = await call("POST", "/api/users/login", { passphrase: "oboeyasui-1" });
  check("旧パスワードではログインできない", oldLogin.status === 403);
  const newLogin = await call("POST", "/api/users/login", { passphrase: "atarashii-2" });
  check("新パスワードでログインできる", newLogin.status === 200);
  const verify = await call("GET", `/api/users/verify?token=${oldToken}`);
  check("再発行で既存トークンが無効になる", verify.status === 403);
}

// 再発行: 自分自身の現在のパスワードは衝突にならない／他人のものは衝突
{
  const same = await call("POST", "/api/owner/users/reset-password",
    { token: "owner-tok", id: taroId, password: "atarashii-2" });
  check("自分の現在のパスワード再指定は可", same.status === 200);
  const conflict = await call("POST", "/api/owner/users/reset-password",
    { token: "owner-tok", id: taroId, password: "hana-pass" });
  check("他ユーザーのパスワードへの再発行は409", conflict.status === 409
    && conflict.data.error === "password_conflict");
  const short = await call("POST", "/api/owner/users/reset-password",
    { token: "owner-tok", id: taroId, password: "ab" });
  check("再発行の短すぎる指定は400", short.status === 400 && short.data.error === "password_too_short");
  const auto = await call("POST", "/api/owner/users/reset-password",
    { token: "owner-tok", id: taroId });
  check("再発行の未指定は自動生成", auto.status === 200 && auto.data.password.length === 12);
}

// 非ownerは指定パスワードでも作成できない
{
  const created = await call("POST", "/api/owner/users",
    { token: "nope", name: "不正", level: 2, password: "whatever-1" });
  check("非ownerは403", created.status === 403);
}

// 削除: ログイン拒否・セッション無効・関連データ掃除・非owner拒否
{
  const created = await call("POST", "/api/owner/users",
    { token: "owner-tok", name: "さくじょ", level: 1, password: "sakujo-pass" });
  const id = created.data.user.id;
  const login = await call("POST", "/api/users/login", { passphrase: "sakujo-pass" });
  check("削除前はログインできる", login.status === 200 && !!login.data.token);
  const userToken = login.data.token;
  // 回数カウンタの孤児データを作る
  await env.ABE_CONFIG.put(`view:u:${id}:2026-12-13`, "3");
  await env.ABE_CONFIG.put(`dl:u:${id}:2026-12-13`, "2");

  const byVip = await call("POST", "/api/owner/users/delete", { token: "nope", id });
  check("非ownerの削除は403", byVip.status === 403);
  const noToken = await call("POST", "/api/owner/users/delete", { id });
  check("未認証の削除は403", noToken.status === 403);

  const deleted = await call("POST", "/api/owner/users/delete", { token: "owner-tok", id });
  check("ownerは削除できる", deleted.status === 200 && deleted.data.deleted === true
    && deleted.data.revoked >= 1);
  const relogin = await call("POST", "/api/users/login", { passphrase: "sakujo-pass" });
  check("削除後はログインできない", relogin.status === 403);
  const verify = await call("GET", `/api/users/verify?token=${userToken}`);
  check("削除後は既存セッションも無効", verify.status === 403);
  const keys = [...env.ABE_CONFIG.map.keys()];
  check("レコードと回数カウンタが残らない",
    !keys.includes(`users:${id}`)
    && !keys.some((k) => k.startsWith(`view:u:${id}:`) || k.startsWith(`dl:u:${id}:`)));
  const list = await call("GET", "/api/owner/users?token=owner-tok");
  check("一覧から消える", list.status === 200
    && !list.data.users.some((u) => u.id === id));
  const again = await call("POST", "/api/owner/users/delete", { token: "owner-tok", id });
  check("削除済みユーザーの再削除は404", again.status === 404);
  // 共有合言葉・他ユーザーは無事
  const other = await call("POST", "/api/users/login", { passphrase: "hana-pass" });
  check("他ユーザーは削除の影響を受けない", other.status === 200);
  const vip = await call("POST", "/api/vip/upgrade", { passphrase: "shared-vip-word" });
  check("共有合言葉は削除の影響を受けない", vip.status === 200 && vip.data.role === "vip");
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
