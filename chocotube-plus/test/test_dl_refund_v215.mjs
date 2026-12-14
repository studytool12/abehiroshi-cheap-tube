/* v2.15 DL領収書返金（Worker）のテスト。
 * 実行: node test/test_dl_refund_v215.mjs
 * - consume が対象URLハッシュ束縛の領収書を発行する
 * - プロキシ上流失敗で1回だけ返金、リプレイでは返金しない
 * - 上流成功で領収書が消え、成功後の失敗リプレイでも返金しない
 * - URLハッシュ不一致では返金せず領収書も残る
 * - targetHash 無し/不正では領収書を発行しない
 */
import worker from "../cloudflare-worker/src/index.js";
import { createHash } from "node:crypto";

let passed = 0, failed = 0;
function check(name, cond, detail = "") {
  if (cond) { passed++; console.log("PASS", name); }
  else { failed++; console.log("FAIL", name, detail); }
}
function fakeKv() {
  const map = new Map();
  return { map,
    async get(k) { return map.has(k) ? map.get(k) : null; },
    async put(k, v) { map.set(k, String(v)); },
    async delete(k) { map.delete(k); },
    async list() { return { keys: [], list_complete: true, cursor: undefined }; } };
}
const ctx = { waitUntil() {} };
const sha = (s) => createHash("sha256").update(s).digest("hex");
const GV = "https://rr1---sn-test.googlevideo.com/videoplayback?expire=1&itag=22&id=abc";
const GV2 = "https://rr1---sn-test.googlevideo.com/videoplayback?expire=2&itag=18&id=xyz";

let upstreamStatus = 403;
globalThis.fetch = async () => new Response(
  upstreamStatus === 200 ? "bytes" : "err", { status: upstreamStatus });

function env() {
  const e = { ABE_CONFIG: fakeKv(), ABE_CACHE: fakeKv() };
  e.ABE_CONFIG.map.set("vip_tokens:tok-vip", JSON.stringify({ role: "vip" }));
  return e;
}
async function consume(e, body) {
  const res = await worker.fetch(new Request("https://worker.test/api/dl/consume", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify(body) }), e, ctx);
  return { status: res.status, data: await res.json() };
}
async function proxy(e, u, r) {
  const q = new URLSearchParams({ u, f: "m.mp4" });
  if (r) q.set("r", r);
  const res = await worker.fetch(
    new Request("https://worker.test/api/dl/proxy?" + q), e, ctx);
  let data = {};
  try { data = await res.clone().json(); } catch (_e) {}
  return { status: res.status, data };
}
const usedOf = (e) => {
  for (const [k, v] of e.ABE_CONFIG.map) if (k.startsWith("dl:tok-vip:")) return Number(v);
  return null;
};

// 上流失敗で返金、リプレイ不可
{
  const e = env();
  const c = await consume(e, { token: "tok-vip", targetHash: sha(GV) });
  check("consume issues receipt", c.data.allowed && /^[0-9a-f-]{36}$/.test(c.data.receipt || ""), JSON.stringify(c.data));
  check("used=1 after consume", usedOf(e) === 1);
  upstreamStatus = 403;
  const p1 = await proxy(e, GV, c.data.receipt);
  check("upstream 403 refunded", p1.status === 502 && p1.data.refunded === true, JSON.stringify(p1));
  check("used=0 after refund", usedOf(e) === 0);
  const c2 = await consume(e, { token: "tok-vip", targetHash: sha(GV) });
  const p2 = await proxy(e, GV, c.data.receipt);
  check("receipt replay no refund", p2.data.refunded === false && usedOf(e) === 1, JSON.stringify(p2));
  check("second consume receipt differs", c2.data.receipt !== c.data.receipt);
}

// 成功で領収書消滅、成功後リプレイ不可
{
  const e = env();
  const c = await consume(e, { token: "tok-vip", targetHash: sha(GV) });
  upstreamStatus = 200;
  const p1 = await proxy(e, GV, c.data.receipt);
  check("upstream 200 ok", p1.status === 200);
  upstreamStatus = 403;
  const p2 = await proxy(e, GV, c.data.receipt);
  check("no refund after success", p2.data.refunded === false && usedOf(e) === 1, JSON.stringify(p2));
}

// ハッシュ不一致は返金せず領収書残存、正しいURLで返金
{
  const e = env();
  const c = await consume(e, { token: "tok-vip", targetHash: sha(GV) });
  upstreamStatus = 403;
  const p1 = await proxy(e, GV2, c.data.receipt);
  check("hash mismatch no refund", p1.data.refunded === false && usedOf(e) === 1);
  const p2 = await proxy(e, GV, c.data.receipt);
  check("correct url refunds after mismatch", p2.data.refunded === true && usedOf(e) === 0);
}

// targetHash 無し/不正は領収書なし
{
  const e = env();
  const c1 = await consume(e, { token: "tok-vip" });
  check("no targetHash no receipt", c1.data.allowed && !c1.data.receipt);
  const c2 = await consume(e, { token: "tok-vip", targetHash: "zz" });
  check("bad targetHash no receipt", c2.data.allowed && !c2.data.receipt);
  upstreamStatus = 403;
  const p = await proxy(e, GV, "00000000-0000-0000-0000-000000000000");
  check("unknown receipt no refund", p.data.refunded === false && usedOf(e) === 2);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
