/* NASバックアップ用エクスポート（Worker POST /api/owner/backup/export）のテスト（フェイクKV）。
 * 実行: node test/test_backup_export_worker.mjs
 * 検証:
 * - 認証なし・誤ったsecret・secret未設定時のsecretヘッダーだけは403（休眠）
 * - 正しいsecretで200、重要キー（完全一致＋users:/feedback:/bandwidth_usage:）だけ含まれる
 * - user_tokens:/vip_tokens:/dl:/view:/レート制限系などは含まれない
 * - ownerトークン（Authorization: Bearer）でも200、VIPトークン・ボディのtokenは403
 * - GET等POST以外は405、応答は Cache-Control: no-store
 * - KV list の cursor ページネーションと、キー件数・合計サイズ上限での truncated
 */
import worker from "../cloudflare-worker/src/index.js";

let passed = 0;
let failed = 0;
function check(name, cond) {
  if (cond) { passed++; console.log("PASS", name); }
  else { failed++; console.log("FAIL", name); }
}

// list は prefix / cursor / limit に対応する。pageSize を渡すと
// 1ページの件数をその値に抑え、cursor の続き取得を実際に踏ませる。
function fakeKv(pageSize = Infinity) {
  const map = new Map();
  const kv = {
    map,
    listCalls: 0,
    async get(key) { return map.has(key) ? map.get(key) : null; },
    async put(key, value) { map.set(key, String(value)); },
    async delete(key) { map.delete(key); },
    async list({ prefix = "", cursor, limit = 1000 } = {}) {
      kv.listCalls++;
      const all = [...map.keys()].filter((k) => k.startsWith(prefix)).sort();
      const start = cursor ? Number(cursor) : 0;
      const size = Math.min(limit, pageSize);
      const page = all.slice(start, start + size);
      const next = start + page.length;
      const complete = next >= all.length;
      return {
        keys: page.map((name) => ({ name })),
        list_complete: complete,
        cursor: complete ? undefined : String(next),
      };
    },
  };
  return kv;
}

const ctx = { waitUntil() {} };
const TEST_SECRET = "test-backup-secret-0123456789";

async function call(env, method, headers = {}, body) {
  const init = { method, headers: { "Content-Type": "application/json", ...headers } };
  if (body !== undefined) init.body = JSON.stringify(body);
  const res = await worker.fetch(
    new Request("https://worker.test/api/owner/backup/export", init), env, ctx);
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data, cacheControl: res.headers.get("Cache-Control") };
}

// 重要キーと、絶対に含まれてはいけないキーを混ぜて仕込む。
// pageSize=2 で前方一致の取得が複数ページに分かれるようにする。
const configKv = fakeKv(2);
const included = {
  "site_config": JSON.stringify({ bandwidth_mode: "normal" }),
  "session_generation": "3",
  "total_access": "12345",
  "login_password_hash": "a".repeat(64),
  "vip_passphrase_hash": "b".repeat(64),
  "owner_passphrase_hash": "c".repeat(64),
  "chat:messages": JSON.stringify([{ id: "1:x", name: "n", role: "free", text: "hi", ts: 1 }]),
  "users:u1": JSON.stringify({ id: "u1", name: "たろう", level: 1, hash: "d".repeat(64) }),
  "users:u2": JSON.stringify({ id: "u2", name: "はなこ", level: 2, hash: "e".repeat(64) }),
  "users:u3": JSON.stringify({ id: "u3", name: "じろう", level: 0, hash: "f".repeat(64) }),
  "feedback:f1": JSON.stringify({ text: "要望1" }),
  "feedback:f2": JSON.stringify({ text: "要望2" }),
  "feedback:f3": JSON.stringify({ text: "要望3" }),
  "bandwidth_usage:2026-11": JSON.stringify({ total: 100 }),
  "bandwidth_usage:2026-12": JSON.stringify({ total: 200 }),
};
for (const [key, value] of Object.entries(included)) await configKv.put(key, value);

const excludedKeys = [
  "user_tokens:personal-tok",
  "vip_tokens:owner-tok",
  "vip_tokens:vip-tok",
  "dl:shared:2026-12-13",
  "view:203.0.113.1:2026-12-13",
  "vip_rate:203.0.113.1",
  "user_rate:203.0.113.1",
  "login_rate:203.0.113.1",
  "chat_rate:203.0.113.1",
  "site_config_backup",
  "usersX:u9",
  "feedback",
  "random_key",
];
await configKv.put("vip_tokens:owner-tok", JSON.stringify({ role: "owner" }));
await configKv.put("vip_tokens:vip-tok", JSON.stringify({ role: "vip" }));
for (const key of excludedKeys) {
  if (!configKv.map.has(key)) await configKv.put(key, "must-not-export");
}

const envWithSecret = {
  ABE_CONFIG: configKv, ABE_CACHE: fakeKv(), BACKUP_EXPORT_SECRET: TEST_SECRET,
};
const envNoSecret = { ABE_CONFIG: configKv, ABE_CACHE: fakeKv() };
const envEmptySecret = {
  ABE_CONFIG: configKv, ABE_CACHE: fakeKv(), BACKUP_EXPORT_SECRET: "",
};

// 認証なし・誤ったsecretは403で、何も公開されない
{
  const none = await call(envWithSecret, "POST");
  check("認証なしは403", none.status === 403 && none.data.ok === false && !none.data.entries);
  const wrong = await call(envWithSecret, "POST",
    { "X-Backup-Secret": "test-backup-secret-9876543210" });
  check("誤ったsecret（同長）は403", wrong.status === 403 && !wrong.data.entries);
  const wrongShort = await call(envWithSecret, "POST", { "X-Backup-Secret": "short" });
  check("誤ったsecret（短い）は403", wrongShort.status === 403 && !wrongShort.data.entries);
}

// secret未設定（休眠）ではsecretヘッダーだけでは通らない
{
  const dormant = await call(envNoSecret, "POST", { "X-Backup-Secret": TEST_SECRET });
  check("secret未設定時はsecretヘッダーだけでは403",
    dormant.status === 403 && !dormant.data.entries);
  const empty = await call(envEmptySecret, "POST", { "X-Backup-Secret": "" });
  check("secretが空文字設定でも403", empty.status === 403 && !empty.data.entries);
}

// 正しいsecretで200、重要キーだけがページネーション越しに全部取れる
{
  const res = await call(envWithSecret, "POST", { "X-Backup-Secret": TEST_SECRET });
  check("正しいsecretで200", res.status === 200 && res.data.ok === true);
  check("truncatedはfalse", res.data.truncated === false);
  check("countが重要キーの件数と一致",
    res.data.count === Object.keys(included).length
    && Object.keys(res.data.entries).length === res.data.count);
  check("exported_atがISO文字列",
    typeof res.data.exported_at === "string"
    && !Number.isNaN(Date.parse(res.data.exported_at)));
  check("値はKVの生文字列のまま",
    Object.entries(included).every(([key, value]) => res.data.entries[key] === value));
  check("トークン・カウンタ・レート制限系は含まれない",
    excludedKeys.every((key) => !(key in res.data.entries))
    && !Object.keys(res.data.entries).some((key) =>
      key.startsWith("user_tokens:") || key.startsWith("vip_tokens:")
      || key.startsWith("dl:") || key.startsWith("view:")));
  check("Cache-Control: no-storeが付く", res.cacheControl === "no-store");
  check("listがcursorで複数ページ取得されている", configKv.listCalls > 3);
}

// ownerトークン経路（secret未設定でもBearerで通る／VIPやボディtokenは不可）
{
  const owner = await call(envNoSecret, "POST",
    { Authorization: "Bearer owner-tok" });
  check("ownerトークン（Bearer）で200",
    owner.status === 200 && owner.data.count === Object.keys(included).length
    && owner.cacheControl === "no-store");
  const wrongSecretOwner = await call(envWithSecret, "POST",
    { "X-Backup-Secret": "wrong", Authorization: "Bearer owner-tok" });
  check("secretが違ってもownerトークンが正しければ200", wrongSecretOwner.status === 200);
  const vip = await call(envNoSecret, "POST", { Authorization: "Bearer vip-tok" });
  check("VIPトークンは403", vip.status === 403 && !vip.data.entries);
  const bodyToken = await call(envNoSecret, "POST", {}, { token: "owner-tok" });
  check("ボディのtokenでは通らない（Bearerのみ）", bodyToken.status === 403);
}

// POST以外は405（認証が正しくても）
{
  const get = await call(envWithSecret, "GET", { "X-Backup-Secret": TEST_SECRET });
  check("GETは405", get.status === 405 && get.data.ok === false && !get.data.entries);
  const put = await call(envWithSecret, "PUT", { "X-Backup-Secret": TEST_SECRET });
  check("PUTは405", put.status === 405);
}

// 合計サイズ上限（16MB）を超える値は入れずに truncated で打ち切る（500にしない）
{
  const kv = fakeKv();
  await kv.put("site_config", "{}");
  await kv.put("feedback:big", "x".repeat(17 * 1024 * 1024));
  const env = { ABE_CONFIG: kv, ABE_CACHE: fakeKv(), BACKUP_EXPORT_SECRET: TEST_SECRET };
  const res = await call(env, "POST", { "X-Backup-Secret": TEST_SECRET });
  check("サイズ上限超過は200＋truncated:true",
    res.status === 200 && res.data.truncated === true);
  check("上限を超える値は含まれず手前までは含まれる",
    res.data.entries["site_config"] === "{}" && !("feedback:big" in res.data.entries));
}

// キー件数上限（10000件）で truncated になる
{
  const kv = fakeKv();
  for (let i = 0; i < 10001; i++) {
    await kv.put(`users:u${String(i).padStart(5, "0")}`, "{}");
  }
  const env = { ABE_CONFIG: kv, ABE_CACHE: fakeKv(), BACKUP_EXPORT_SECRET: TEST_SECRET };
  const res = await call(env, "POST", { "X-Backup-Secret": TEST_SECRET });
  check("件数上限超過は200＋truncated:true＋10000件",
    res.status === 200 && res.data.truncated === true && res.data.count === 10000);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
