/** v2.28 保存した検索・視聴統計・検索履歴管理ロジック */
import assert from 'node:assert'; import fs from 'node:fs'; import path from 'node:path'; import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = fs.readFileSync(path.join(root, 'templates/static/js/core/library.js'), 'utf8');
let passed = 0; const ok = (c, m) => { assert.ok(c, m); passed++; };

const store = new Map();
const ctx = {
  console, setTimeout, clearTimeout, URLSearchParams, CustomEvent: class {},
  localStorage: {
    getItem: k => store.has(k) ? store.get(k) : null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k),
  },
};
ctx.window = ctx; ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(src, ctx);
const L = ctx;

// 保存・重複・解除
const e1 = L.saveSearch('  猫 動画 ', { sort_by: 'upload_date', date: 'week', duration: 'short', type: 'video', features: 'hd,evil', region: 'us' });
ok(e1 && e1.q === '猫 動画', 'save trims');
ok(e1.filters.features === 'hd', 'features whitelist');
ok(e1.filters.region === 'US', 'region normalized');
ok(L.getSavedSearches().length === 1, 'stored 1');
L.saveSearch('猫 動画', { sort_by: 'upload_date', date: 'week', duration: 'short', type: 'video', features: 'hd', region: 'US' });
ok(L.getSavedSearches().length === 1, 'dedupe same signature');
L.saveSearch('猫 動画', {});
ok(L.getSavedSearches().length === 2, 'different filters separate');
ok(L.isSavedSearch('猫 動画', {}), 'isSaved');
ok(L.saveSearch('   ', {}) === null, 'empty q rejected');
ok(L.removeSavedSearch({ q: '猫 動画', filters: {} }) === true, 'remove');
ok(L.getSavedSearches().length === 1, 'removed 1');
ok(L.removeSavedSearch({ q: 'ない', filters: {} }) === false, 'remove missing false');

// 不正値の正規化
const bad = L.normalizeSavedSearch({ q: 'x', filters: { sort_by: 'hack', date: 'eon', type: 'nope', region: 'JPN!' } });
ok(bad.filters.sort_by === 'relevance' && bad.filters.date === '' && bad.filters.type === 'all' && bad.filters.region === 'JP', 'invalid filters fall back');
ok(L.normalizeSavedSearch(null) === null && L.normalizeSavedSearch({ q: '' }) === null, 'invalid entry null');
store.set('abe_saved_searches_v1', 'not json');
ok(L.getSavedSearches().length === 0, 'broken storage safe');
store.set('abe_saved_searches_v1', JSON.stringify([{ q: 'a' }, { q: 'a' }, { nope: 1 }, 'str']));
ok(L.getSavedSearches().length === 1, 'stored dedupe + junk dropped');

// URL とラベル
const url = L.savedSearchUrl({ q: 'a b&c', filters: { sort_by: 'view_count', date: 'today', type: 'channel', region: 'US' } });
ok(url.startsWith('/search?q=a+b%26c'), 'url encodes q: ' + url);
ok(url.includes('sort_by=view_count') && url.includes('date=today') && url.includes('type=channel') && url.includes('region=US'), 'url filters');
ok(L.savedSearchUrl({ q: 'x', filters: {} }) === '/search?q=x', 'url defaults omitted');
const label = L.savedSearchFilterLabel({ q: 'x', filters: { sort_by: 'rating', duration: 'long', features: 'hd,4k' } });
ok(label === '評価順 / 長い / hd・4k', 'label: ' + label);
ok(L.savedSearchFilterLabel({ q: 'x', filters: {} }) === '', 'label empty for defaults');

// 上限30件
store.delete('abe_saved_searches_v1');
for (let i = 0; i < 35; i++) L.saveSearch('q' + i, {});
ok(L.getSavedSearches().length === 30, 'cap 30');
ok(L.getSavedSearches()[0].q === 'q34', 'newest first');

// バックアップ統合
store.delete('abe_saved_searches_v1');
L.saveSearch('keep', {});
const merged = L.mergeSavedSearches([{ q: 'keep', savedAt: 1 }, { q: 'new', savedAt: Date.now() + 1000 }, { q: '' }, null]);
ok(merged === 2, 'merge dedupe');
ok(L.getSavedSearches()[0].q === 'new', 'merge newest first');
ok(L.mergeSavedSearches('nope') === 0, 'merge invalid safe');

// 検索履歴の個別削除
store.set('chocotube_search_history', JSON.stringify(['a', 'b', 'c']));
ok(L.removeSearchHistoryTerm('b') === true, 'history term remove');
ok(L.getSearchHistory().join() === 'a,c', 'history term gone');
ok(L.removeSearchHistoryTerm('zzz') === false, 'history term missing false');

// 統計
const now = Date.now(); const day = 86400000;
store.set('chocotube_history', JSON.stringify([
  { videoId: 'v1', author: 'ChanA', watchedAt: now - day, lengthSeconds: 600 },
  { videoId: 'v2', author: 'ChanA', watchedAt: now - 10 * day, lengthSeconds: 1200 },
  { videoId: 'v3', author: 'ChanB', watchedAt: now - 40 * day, lengthSeconds: 999999 },
  { videoId: 'v4', author: '', watchedAt: now + day, lengthSeconds: -5 },
]));
store.set('chocotube_shorts_history', JSON.stringify([{ videoId: 's1' }]));
const st = L.computeLibraryStats(now);
ok(st.history === 4 && st.shorts === 1, 'stats counts');
ok(st.last7d === 1 && st.last30d === 2, 'stats windows (future excluded)');
ok(st.totalLengthSec === 1800, 'stats length (absurd/negative excluded): ' + st.totalLengthSec);
ok(st.topChannels[0].author === 'ChanA' && st.topChannels[0].count === 2, 'stats top channel');
ok(st.savedSearches === 2 && st.searchHistory === 2, 'stats saved/history counts');

console.log(passed + ' passed');
