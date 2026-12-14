/**
 * v1.89 Innertube安定化（Workerプレイヤー）の単体テスト。
 *
 * 検証すること:
 * - ANDROID が no_streaming_data でも IOS フォールバックで取得できる
 * - URL の無い劣化応答（cipherのみ）は成功扱い・キャッシュしない
 * - 再取得失敗時は KV の前回応答（URL期限内）を STALE で返す
 * - 存在しない動画は従来通り 404
 * - IOS 経由のキャッシュは鮮度30分で保存される
 *
 * 実行: node test/test_player_stability_v189.mjs
 */
import assert from 'node:assert';
import worker from '../cloudflare-worker/src/index.js';

const okPlayer = (title = 't') => ({
  playabilityStatus: { status: 'OK' },
  streamingData: {
    expiresInSeconds: 21540,
    formats: [{ url: 'https://example.com/v', itag: 18, mimeType: 'video/mp4' }],
    adaptiveFormats: [],
  },
  videoDetails: { title },
});
const botPlayer = () => ({
  playabilityStatus: { status: 'LOGIN_REQUIRED' },
  videoDetails: { title: 't' },
});
const cipherOnly = () => ({
  playabilityStatus: { status: 'OK' },
  streamingData: {
    expiresInSeconds: 21540,
    formats: [{ signatureCipher: 's=abc', itag: 18 }],
    adaptiveFormats: [],
  },
  videoDetails: { title: 't' },
});
const notFound = () => ({
  playabilityStatus: { status: 'ERROR' },
  videoDetails: {},
});

function makeEnv(seed = {}) {
  const store = new Map(Object.entries(seed));
  const puts = [];
  return {
    store, puts,
    ABE_CACHE: {
      get: async (k) => (store.has(k) ? store.get(k) : null),
      put: async (k, v) => { puts.push([k, v]); store.set(k, v); },
      delete: async (k) => store.delete(k),
      list: async () => ({ keys: [] }),
    },
    ABE_CONFIG: {
      get: async () => null,
      put: async () => {},
      delete: async () => {},
      list: async () => ({ keys: [] }),
    },
  };
}

const ctx = { waitUntil: (p) => { p.catch(() => {}); } };
let fetchImpl = null;
globalThis.fetch = (...args) => fetchImpl(...args);

async function callPlayer(env, vid) {
  const req = new Request(`https://abe.example/api/yt/player/${vid}`, {
    headers: { 'CF-Connecting-IP': '203.0.113.1' },
  });
  const resp = await worker.fetch(req, env, ctx);
  return { status: resp.status, headers: resp.headers, body: await resp.json() };
}

const clientOf = (opts) => JSON.parse(opts.body).context.client.clientName;

// 1) ANDROID bot判定 → IOS で成功
{
  const env = makeEnv();
  fetchImpl = async (url, opts) => ({
    ok: true,
    json: async () => (clientOf(opts) === 'IOS' ? okPlayer() : botPlayer()),
  });
  const r = await callPlayer(env, 'aaaaaaaaaaa');
  assert.equal(r.status, 200);
  assert.equal(r.body._source, 'self-worker-ios');
  assert.equal(r.body._cache, 'MISS');
  await new Promise((res) => setTimeout(res, 50));
  const put = env.puts.find(([k]) => k === 'ytplayer:aaaaaaaaaaa');
  assert.ok(put, 'IOS結果がキャッシュされる');
  assert.equal(JSON.parse(put[1]).freshSeconds, 30 * 60);
  console.log('ok 1: ANDROID失敗→IOS成功・鮮度30分キャッシュ');
}

// 2) cipherのみ劣化応答は成功扱いしない（両クライアントとも）→ 502・キャッシュなし
{
  const env = makeEnv();
  fetchImpl = async () => ({ ok: true, json: async () => cipherOnly() });
  const r = await callPlayer(env, 'bbbbbbbbbbb');
  assert.equal(r.status, 502);
  assert.equal(r.body.error, 'upstream_failed');
  await new Promise((res) => setTimeout(res, 50));
  assert.ok(!env.puts.some(([k]) => k === 'ytplayer:bbbbbbbbbbb'), '劣化応答をキャッシュしない');
  console.log('ok 2: cipherのみは502・キャッシュしない');
}

// 3) 再取得失敗 + 前回応答（4時間前・URL期限内）→ STALE 200
{
  const now = Math.floor(Date.now() / 1000);
  const staleData = {
    playabilityStatus: { status: 'OK' },
    streamingData: {
      expiresInSeconds: 21540,
      formats: [{ url: 'https://example.com/old', itag: 18 }],
      adaptiveFormats: [], hlsManifestUrl: '', dashManifestUrl: '',
    },
    videoDetails: { title: 'old', isLiveContent: false },
    _source: 'self-worker', _cache: 'MISS',
  };
  const env = makeEnv({
    'ytplayer:ccccccccccc': JSON.stringify({ data: staleData, cachedAt: now - 4 * 3600 }),
  });
  fetchImpl = async () => ({ ok: true, json: async () => botPlayer() });
  const r = await callPlayer(env, 'ccccccccccc');
  assert.equal(r.status, 200);
  assert.equal(r.body._cache, 'STALE');
  assert.equal(r.headers.get('X-Cache'), 'STALE');
  console.log('ok 3: 再取得失敗時はSTALEを返す');
}

// 4) 存在しない動画 → 404（IOSでも試さず即404系）
{
  const env = makeEnv();
  let iosTried = false;
  fetchImpl = async (url, opts) => {
    if (clientOf(opts) === 'IOS') iosTried = true;
    return { ok: true, json: async () => notFound() };
  };
  const r = await callPlayer(env, 'ddddddddddd');
  assert.equal(r.status, 404);
  assert.equal(r.body.error, 'not_found');
  assert.equal(iosTried, false);
  console.log('ok 4: 存在しない動画は404・IOS試行なし');
}

// 5) ANDROID 成功は従来通り（鮮度3時間・freshSecondsなし）
{
  const env = makeEnv();
  fetchImpl = async () => ({ ok: true, json: async () => okPlayer() });
  const r = await callPlayer(env, 'eeeeeeeeeee');
  assert.equal(r.status, 200);
  assert.equal(r.body._source, 'self-worker');
  await new Promise((res) => setTimeout(res, 50));
  const put = env.puts.find(([k]) => k === 'ytplayer:eeeeeeeeeee');
  assert.ok(put);
  assert.equal(JSON.parse(put[1]).freshSeconds, undefined);
  console.log('ok 5: ANDROID成功は従来通り');
}

console.log('ALL PASS');
