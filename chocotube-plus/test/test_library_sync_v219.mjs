/** v2.19 ライブラリ同期: Worker pull/push + フロント統合ロジック */
import worker from "../cloudflare-worker/src/index.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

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
function env() {
  const e = { ABE_CONFIG: fakeKv(), ABE_CACHE: fakeKv() };
  e.ABE_CONFIG.map.set("vip_tokens:tok-owner", JSON.stringify({ role: "owner" }));
  e.ABE_CONFIG.map.set("vip_tokens:tok-vip", JSON.stringify({ role: "vip" }));
  e.ABE_CONFIG.map.set("users:u1", JSON.stringify({ id: "u1", name: "A", level: 1 }));
  e.ABE_CONFIG.map.set("user_tokens:tok-u1", JSON.stringify({ userId: "u1" }));
  return e;
}
async function post(e, pathName, body) {
  const res = await worker.fetch(new Request("https://worker.test" + pathName, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify(body) }), e, ctx);
  return { status: res.status, data: await res.json() };
}

const e = env();
// 未認証・共有VIPは対象外
check("pull no token 403", (await post(e, "/api/library/pull", {})).status === 403);
check("pull vip shared 403", (await post(e, "/api/library/pull", { token: "tok-vip" })).status === 403);
check("push vip shared 403", (await post(e, "/api/library/push",
  { token: "tok-vip", data: {}, updatedAt: 1, baseUpdatedAt: 0 })).status === 403);
// owner: 空→push→pull
let r = await post(e, "/api/library/pull", { token: "tok-owner" });
check("owner pull empty", r.status === 200 && r.data.exists === false);
r = await post(e, "/api/library/push",
  { token: "tok-owner", data: { favorites: [{ videoId: "v1" }] }, updatedAt: 100, baseUpdatedAt: 0 });
check("owner push ok", r.status === 200 && r.data.ok === true);
r = await post(e, "/api/library/pull", { token: "tok-owner" });
check("owner pull data", r.data.exists === true && r.data.updatedAt === 100
  && r.data.data.favorites[0].videoId === "v1");
// 楽観ロック: 古い base は 409 + 現在の中身
r = await post(e, "/api/library/push",
  { token: "tok-owner", data: { favorites: [] }, updatedAt: 200, baseUpdatedAt: 0 });
check("stale push 409 with data", r.status === 409 && r.data.updatedAt === 100
  && r.data.data.favorites.length === 1);
r = await post(e, "/api/library/push",
  { token: "tok-owner", data: { favorites: [] }, updatedAt: 200, baseUpdatedAt: 100 });
check("push with correct base ok", r.status === 200);
// 個人ユーザーは別棚
r = await post(e, "/api/library/pull", { userToken: "tok-u1" });
check("personal pull separate empty", r.status === 200 && r.data.exists === false);
r = await post(e, "/api/library/push",
  { userToken: "tok-u1", data: { subs: [{ authorId: "UCx" }] }, updatedAt: 50, baseUpdatedAt: 0 });
check("personal push ok", r.status === 200);
check("personal stored under user key", e.ABE_CONFIG.map.has("library:user:u1"));
check("owner stored under owner key", e.ABE_CONFIG.map.has("library:owner"));
// 不正データ・巨大データ
check("push array data 400", (await post(e, "/api/library/push",
  { token: "tok-owner", data: [], updatedAt: 300, baseUpdatedAt: 200 })).status === 400);
check("push bad updatedAt 400", (await post(e, "/api/library/push",
  { token: "tok-owner", data: {}, updatedAt: 0, baseUpdatedAt: 200 })).status === 400);
check("push too large 413", (await post(e, "/api/library/push",
  { token: "tok-owner", data: { blob: "x".repeat(600 * 1024) }, updatedAt: 300,
    baseUpdatedAt: 200 })).status === 413);
check("unknown user token 403", (await post(e, "/api/library/pull",
  { userToken: "nope" })).status === 403);

// ---- フロント統合ロジック（library.js から切り出して評価） ----
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = fs.readFileSync(path.join(root, "templates/static/js/core/library.js"), "utf8");
const a = src.indexOf("const LIB_SYNC_TOMB_KEY");
const b = src.indexOf("function _libApply");
check("merge code present", a >= 0 && b > a);
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};
const { mergeLibraryData } = eval(
  "const LIB_HIST_MAX=1000, LIB_SHORTS_HIST_MAX=500, SEARCH_HIST_MAX=20, LIB_WL_MAX=500;"
  + "const LIB_POSITIONS_KEY='p';"
  + "function getSubscriptions(){return[]} function getHistory(){return[]}"
  + "function getShortsHistory(){return[]} function getFavorites(){return[]}"
  + "function getFavoritePlaylists(){return[]} function getFavoriteMixes(){return[]}"
  + "function getPlaylists(){return[]} function getSearchHistory(){return[]}"
  + "function isSecretMode(){return false}"
  + src.slice(a, b) + "; ({ mergeLibraryData })");

const now = Date.now();
const local = {
  subs: [{ authorId: "UC1", subscribedAt: now - 1000 }],
  history: [{ videoId: "v1", watchedAt: now - 1000 }],
  shortsHistory: [], favorites: [{ videoId: "f1", favoritedAt: now - 5000 }],
  favPlaylists: [], favMixes: [],
  playlists: [{ id: "pl_1", name: "new", createdAt: 1, updatedAt: now, videos: [] }],
  positions: { v1: { t: 30, ts: now } },
  searchHistory: ["local"],
  tombstones: { favorites: { f2: now - 100 } },
};
const remote = {
  subs: [{ authorId: "UC2", subscribedAt: now - 2000 }],
  history: [{ videoId: "v2", watchedAt: now - 500 },
            { videoId: "v1", watchedAt: now - 9000 }],
  shortsHistory: [], favorites: [{ videoId: "f2", favoritedAt: now - 5000 },
                                 { videoId: "f3", favoritedAt: now - 4000 }],
  favPlaylists: [], favMixes: [],
  playlists: [{ id: "pl_1", name: "old", createdAt: 1, updatedAt: now - 9999, videos: [] },
              { id: "pl_2", name: "remote", createdAt: 2, updatedAt: now - 10, videos: [] }],
  positions: { v1: { t: 10, ts: now - 9999 }, v9: { t: 5, ts: now } },
  searchHistory: ["remote", "local"],
  tombstones: {},
};
const m = mergeLibraryData(local, remote);
check("merge subs union", m.subs.length === 2);
check("merge history union newest first",
  m.history.length === 2 && m.history[0].videoId === "v2"
  && m.history.find(h => h.videoId === "v1").watchedAt === now - 1000);
check("tombstone blocks resurrection",
  !m.favorites.some(f => f.videoId === "f2") && m.favorites.length === 2);
check("playlist newer wins + union",
  m.playlists.length === 2 && m.playlists.find(p => p.id === "pl_1").name === "new");
check("positions newer ts wins", m.positions.v1.t === 30 && m.positions.v9.t === 5);
check("search union dedupe", m.searchHistory.join(",") === "local,remote");
// 履歴クリア墓標: クリア前の remote 履歴は戻らない、クリア後の新規は残る
const cleared = mergeLibraryData(
  { ...local, history: [{ videoId: "vnew", watchedAt: now }],
    tombstones: { historyClearedAt: now - 100 } },
  { ...remote, history: [{ videoId: "vold", watchedAt: now - 5000 }] });
check("history clear tombstone",
  cleared.history.length === 1 && cleared.history[0].videoId === "vnew");
// 再追加（墓標より新しい favoritedAt）は生きる
const readded = mergeLibraryData(
  { ...local, favorites: [{ videoId: "f2", favoritedAt: now }] },
  { ...remote, favorites: [] });
check("re-add after delete survives", readded.favorites.some(f => f.videoId === "f2"));
// remote null 安全
check("merge null remote", mergeLibraryData(local, null).subs.length === 1);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
