/* v2.00 大改造・バグ安定化担当（Worker）の回帰テスト。
 * 実行: node test/test_worker_stability_v200.mjs
 * 検証:
 * - レート制限はキャッシュ判定の後（HIT/STALE は制限中でも返す）
 * - 検索/player/videoinfo/thumb の4経路で共有IPの全員429を防ぐ
 * - 劣化キャッシュ（URL無しplayer・タイトル無しvideoinfo）をHITにしない
 * - サムネの非画像200を immutable キャッシュしない
 * - チャット同時投稿で片方が消えない（isolate内直列化）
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
    async list() { return { keys: [], list_complete: true, cursor: undefined }; },
  };
}

const ctx = { waitUntil() {} };
const nowSec = () => Math.floor(Date.now() / 1000);

async function call(env, path, ip = "203.0.113.9") {
  const res = await worker.fetch(
    new Request("https://worker.test" + path,
      { headers: { "CF-Connecting-IP": ip } }), env, ctx);
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch (_e) { /* 画像等 */ }
  return { status: res.status, data, cache: res.headers.get("X-Cache") };
}

function rateOver(env, key) {
  env.ABE_CONFIG.map.set(key,
    JSON.stringify({ count: 999, firstAt: nowSec() }));
}

// 上流 fetch は原則禁止（HIT/STALE/429 で完結するはず）。thumb の
// 非画像ケースだけ差し替える。
const realFetch = globalThis.fetch;
let fetchCalls = 0;
globalThis.fetch = async () => {
  fetchCalls++;
  throw new Error("upstream must not be called");
};

// ── 検索: HIT/STALE は制限中でも返る、MISS は429 ──
{
  const env = { ABE_CONFIG: fakeKv(), ABE_CACHE: fakeKv() };
  rateOver(env, "ytsearch_rate:203.0.113.9");
  env.ABE_CACHE.map.set("ytsearch:hello", JSON.stringify({
    data: { results: [{ videoId: "v1" }], nextpage: null },
    cachedAt: nowSec(),
  }));
  let r = await call(env, "/api/yt/search?q=hello");
  check("search HIT bypasses rate limit",
    r.status === 200 && r.cache === "HIT");

  env.ABE_CACHE.map.set("ytsearch:hello", JSON.stringify({
    data: { results: [{ videoId: "v1" }], nextpage: null },
    cachedAt: nowSec() - 99999,
  }));
  r = await call(env, "/api/yt/search?q=hello");
  check("search STALE bypasses rate limit",
    r.status === 200 && r.cache === "STALE");

  r = await call(env, "/api/yt/search?q=nocache");
  check("search MISS still rate limited", r.status === 429);
}

// ── player: HIT/STALE は制限中でも返る、劣化キャッシュはHITにしない ──
{
  const env = { ABE_CONFIG: fakeKv(), ABE_CACHE: fakeKv() };
  rateOver(env, "ytplayer_rate:203.0.113.9");
  const usable = {
    streamingData: {
      formats: [{ url: "https://example.com/v" }],
      adaptiveFormats: [], expiresInSeconds: 21600,
    },
    videoDetails: { title: "T" },
  };
  env.ABE_CACHE.map.set("ytplayer:dQw4w9WgXcQ", JSON.stringify({
    data: usable, cachedAt: nowSec(),
  }));
  let r = await call(env, "/api/yt/player/dQw4w9WgXcQ");
  check("player HIT bypasses rate limit",
    r.status === 200 && r.cache === "HIT");

  env.ABE_CACHE.map.set("ytplayer:dQw4w9WgXcQ", JSON.stringify({
    data: usable, cachedAt: nowSec() - 99999,
  }));
  // 99999秒前はURL期限（21600-600）も過ぎているため STALE にならない。
  // 鮮度（3時間）だけ過ぎたケースで STALE を確認する。
  env.ABE_CACHE.map.set("ytplayer:dQw4w9WgXcQ", JSON.stringify({
    data: usable, cachedAt: nowSec() - 4 * 3600,
  }));
  r = await call(env, "/api/yt/player/dQw4w9WgXcQ");
  check("player STALE bypasses rate limit",
    r.status === 200 && r.cache === "STALE");

  env.ABE_CACHE.map.set("ytplayer:dQw4w9WgXcQ", JSON.stringify({
    data: { streamingData: { formats: [], adaptiveFormats: [] },
            videoDetails: { title: "T" } },
    cachedAt: nowSec(),
  }));
  r = await call(env, "/api/yt/player/dQw4w9WgXcQ");
  check("player degraded cache is not HIT", r.status === 429);
}

// ── videoinfo: HIT は制限中でも返る、空メタデータはHITにしない ──
{
  const env = { ABE_CONFIG: fakeKv(), ABE_CACHE: fakeKv() };
  rateOver(env, "cache_rate:203.0.113.9");
  env.ABE_CACHE.map.set("api_cache:videoinfo:dQw4w9WgXcQ", JSON.stringify({
    data: { title: "T", author: "A", lengthSeconds: 10 },
    cachedAt: nowSec(),
  }));
  let r = await call(env, "/api/cache/videoinfo/dQw4w9WgXcQ");
  check("videoinfo HIT bypasses rate limit",
    r.status === 200 && r.cache === "HIT" && r.data.title === "T");

  env.ABE_CACHE.map.set("api_cache:videoinfo:dQw4w9WgXcQ", JSON.stringify({
    data: { title: "", author: "", lengthSeconds: 0 },
    cachedAt: nowSec(),
  }));
  r = await call(env, "/api/cache/videoinfo/dQw4w9WgXcQ");
  check("videoinfo empty cache is not HIT/STALE", r.status === 429);
}

// ── thumb: HIT は制限中でも返る、MISS は429、非画像は保存しない ──
{
  const env = { ABE_CONFIG: fakeKv(), ABE_CACHE: fakeKv() };
  rateOver(env, "thumb_rate:203.0.113.9");
  let putCalls = 0;
  globalThis.caches = {
    default: {
      async match() {
        return new Response(new Uint8Array([1, 2, 3]),
          { headers: { "content-type": "image/jpeg" } });
      },
      async put() { putCalls++; },
    },
  };
  let r = await call(env, "/api/thumb/dQw4w9WgXcQ");
  check("thumb HIT bypasses rate limit",
    r.status === 200 && r.cache === "HIT");

  globalThis.caches = {
    default: {
      async match() { return undefined; },
      async put() { putCalls++; },
    },
  };
  r = await call(env, "/api/thumb/dQw4w9WgXcQ");
  check("thumb MISS still rate limited", r.status === 429);

  // 制限なし・非画像200 → 404 でキャッシュ保存なし
  const env2 = { ABE_CONFIG: fakeKv(), ABE_CACHE: fakeKv() };
  globalThis.fetch = async () => new Response("<html>error</html>",
    { status: 200, headers: { "content-type": "text/html" } });
  r = await call(env2, "/api/thumb/dQw4w9WgXcQ", "203.0.113.10");
  check("thumb non-image upstream is 404 and not cached",
    r.status === 404 && putCalls === 0);
}

check("no upstream fetch for HIT/STALE/429 paths", fetchCalls === 0);
globalThis.fetch = realFetch;

// ── チャット同時投稿で片方が消えない ──
{
  const env = { ABE_CONFIG: fakeKv(), ABE_CACHE: fakeKv() };
  async function sha256Hex(text) {
    const digest = await crypto.subtle.digest(
      "SHA-256", new TextEncoder().encode(text));
    return [...new Uint8Array(digest)]
      .map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  const proof = await sha256Hex("chatproof:choco_session_ok:0");
  const post = (text, ip) => worker.fetch(
    new Request("https://worker.test/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": ip },
      body: JSON.stringify({ name: "a", text, proof }),
    }), env, ctx);
  const [r1, r2] = await Promise.all([
    post("first", "203.0.113.21"), post("second", "203.0.113.22")]);
  check("chat concurrent posts both accepted",
    r1.status === 200 && r2.status === 200);
  const list = await call(env,
    `/api/chat?proof=${proof}`, "203.0.113.23");
  const texts = (list.data.messages || []).map((m) => m.text);
  check("chat concurrent posts both kept",
    texts.includes("first") && texts.includes("second"));
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
