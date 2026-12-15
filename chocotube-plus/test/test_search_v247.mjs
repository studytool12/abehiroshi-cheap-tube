/** v2.47 検索強化パック ロジック */
import assert from 'node:assert'; import fs from 'node:fs'; import path from 'node:path'; import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = fs.readFileSync(path.join(root, 'templates/static/js/core/search-tools.js'), 'utf8');
let passed = 0; const ok = (c, m) => { assert.ok(c, m); passed++; };

const ctx = { console };
ctx.window = ctx; ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(src, ctx);
const A = ctx;
const NOW = Date.UTC(2026, 11, 16);

const V = [
  { videoId: 'aaaaaaaaaaa', title: '古い人気', author: '甲', authorId: 'UCaaa',
    lengthSeconds: 1800, viewCount: 500000, publishedText: '2 years ago' },
  { videoId: 'bbbbbbbbbbb', title: '新しい短い', author: '乙', authorId: 'UCbbb',
    lengthSeconds: 180, viewCount: '1.2万', publishedText: '3時間前' },
  { videoId: 'ccccccccccc', title: '普通の長さ', author: '甲', authorId: 'UCaaa',
    lengthSeconds: 600, viewCount: 3000, published: (NOW - 86400000) / 1000 },
  { videoId: 'ddddddddddd', title: '不明だらけ', author: '丙', authorId: '',
    lengthSeconds: 0, viewCount: null, publishedText: '' },
  { type: 'channel', authorId: 'UCddd', author: 'チャンネル丁' },
  { videoId: 'eeeeeeeeeee', title: '同点', author: '乙', authorId: 'UCbbb',
    lengthSeconds: 600, viewCount: 3000, publishedText: '1日前' },
];
const ids = l => l.map(v => v.videoId || v.authorId).join(',');

/* 正規化・設定 */
ok(A.abeSearchNormalizeText('ＡＢＣ　テスト') === 'abc てすと', 'normalize');
ok(A.abeSearchNormalizePrefs(null).sort === 'relevance', 'prefs default');
ok(A.abeSearchNormalizePrefs({ sort: 'evil', length: 'x' }).length === 'all',
   'prefs whitelist');
ok(A.abeSearchNormalizePrefs({ sort: 'views', hideWatched: 1 }).hideWatched,
   'prefs flags');

/* 長さ・再生回数・投稿時刻の解釈 */
ok(A.abeSearchLengthBucket({ lengthSeconds: 239 }) === 'short', 'bucket short');
ok(A.abeSearchLengthBucket({ lengthSeconds: 240 }) === 'medium', 'bucket medium lo');
ok(A.abeSearchLengthBucket({ lengthSeconds: 1199 }) === 'medium', 'bucket medium hi');
ok(A.abeSearchLengthBucket({ lengthSeconds: 1200 }) === 'long', 'bucket long');
ok(A.abeSearchLengthBucket({ lengthSeconds: 0 }) === 'unknown', 'bucket unknown');
ok(A.abeSearchLengthBucket({ lengthSeconds: 600, liveNow: true }) === 'unknown',
   'bucket live unknown');
ok(A.abeSearchViewCount({ viewCount: 1234 }) === 1234, 'views number');
ok(A.abeSearchViewCount({ viewCount: '1,234' }) === 1234, 'views comma');
ok(A.abeSearchViewCount({ viewCount: '1.2万' }) === 12000, 'views man');
ok(A.abeSearchViewCount({ viewCount: '3億' }) === 300000000, 'views oku');
ok(A.abeSearchViewCount({ viewCount: '1.5M' }) === 1500000, 'views M');
ok(A.abeSearchViewCount({ viewCount: null }) === -1, 'views unknown');
ok(A.abeSearchViewCount({}) === -1, 'views missing');
ok(A.abeSearchPublishedTs({ publishedText: '3時間前' }, NOW) === NOW - 3 * 36e5,
   'published ja');
ok(A.abeSearchPublishedTs({ publishedText: '2 days ago' }, NOW) === NOW - 2 * 864e5,
   'published en');
ok(A.abeSearchPublishedTs({ published: (NOW - 1000) / 1000 }, NOW) === NOW - 1000,
   'published sec');
ok(A.abeSearchPublishedTs({ publishedText: '2025/01/02' }, NOW)
   === Date.UTC(2025, 0, 2), 'published date');
ok(A.abeSearchPublishedTs({ publishedText: 'なぞ' }, NOW) === 0, 'published unknown');
ok(A.abeSearchPublishedTs({ published: (NOW + 999999999) / 1000 }, NOW) === 0,
   'published future rejected');

/* 並び替え（安定・不明は末尾・元配列不変） */
ok(ids(A.abeSearchSort(V, 'relevance', NOW)) === ids(V), 'relevance = original');
ok(ids(A.abeSearchSort(V, 'bogus', NOW)) === ids(V), 'bogus = relevance');
ok(ids(A.abeSearchSort(V, 'views', NOW))
   === 'aaaaaaaaaaa,bbbbbbbbbbb,ccccccccccc,eeeeeeeeeee,ddddddddddd,UCddd',
   'views desc, ties stable, unknown last');
ok(ids(A.abeSearchSort(V, 'newest', NOW))
   === 'bbbbbbbbbbb,ccccccccccc,eeeeeeeeeee,aaaaaaaaaaa,ddddddddddd,UCddd',
   'newest desc, unknown last');
ok(ids(A.abeSearchSort(V, 'shortest', NOW))
   === 'bbbbbbbbbbb,ccccccccccc,eeeeeeeeeee,aaaaaaaaaaa,ddddddddddd,UCddd',
   'shortest asc, unknown last');
ok(ids(A.abeSearchSort(V, 'longest', NOW))
   === 'aaaaaaaaaaa,ccccccccccc,eeeeeeeeeee,bbbbbbbbbbb,ddddddddddd,UCddd',
   'longest desc, unknown last');
ok(ids(V) === 'aaaaaaaaaaa,bbbbbbbbbbb,ccccccccccc,ddddddddddd,UCddd,eeeeeeeeeee',
   'source order unchanged');
ok(A.abeSearchSort(null, 'views').length === 0, 'sort null safe');

/* 追加絞り込み */
ok(ids(A.abeSearchFilter(V, { length: 'short' })) === 'bbbbbbbbbbb', 'filter short');
ok(ids(A.abeSearchFilter(V, { length: 'medium' }))
   === 'ccccccccccc,eeeeeeeeeee', 'filter medium');
ok(ids(A.abeSearchFilter(V, { length: 'long' })) === 'aaaaaaaaaaa', 'filter long');
ok(ids(A.abeSearchFilter(V, { hideWatched: true,
     watchedIds: ['aaaaaaaaaaa', 'ccccccccccc'] }))
   === 'bbbbbbbbbbb,ddddddddddd,UCddd,eeeeeeeeeee', 'filter hide watched');
ok(ids(A.abeSearchFilter(V, { hideWatched: true, secretMode: true,
     watchedIds: ['aaaaaaaaaaa'] })) === ids(V),
   'secret mode never hides watched');
ok(ids(A.abeSearchFilter(V, { subsOnly: true, subIds: ['UCbbb'] }))
   === 'bbbbbbbbbbb,eeeeeeeeeee', 'filter subs by id');
ok(ids(A.abeSearchFilter(V, { subsOnly: true, subNames: ['甲'] }))
   === 'aaaaaaaaaaa,ccccccccccc', 'filter subs by name');
ok(ids(A.abeSearchApply(V, { length: 'medium', sort: 'views', now: NOW }))
   === 'ccccccccccc,eeeeeeeeeee', 'filter+sort combined');
ok(A.abeSearchFilter(null, {}).length === 0, 'filter null safe');
ok(A.abeSearchFilter([null, 'x', V[0]], {}).length === 1, 'broken entries skipped');

/* 一括追加の計画 */
const many = Array.from({ length: 15 }, (_, i) => ({
  videoId: 'vid' + String(i).padStart(8, '0'), title: 't' + i }));
const plan = A.abeSearchBulkPlan(many, ['vid00000000', 'vid00000001'],
  { limit: 10, maxTotal: 50, currentCount: 2 });
ok(plan.add.length === 10 && plan.skippedDup === 2, 'bulk limit + dup');
ok(plan.add[0].videoId === 'vid00000002', 'bulk order');
const capped = A.abeSearchBulkPlan(many, [],
  { limit: 10, maxTotal: 50, currentCount: 48 });
ok(capped.add.length === 2 && capped.skippedCap === 8 && capped.cappedByTotal,
   'bulk cap by total');
const dupInList = A.abeSearchBulkPlan([V[0], V[0], V[4], { videoId: 'bad id!' }],
  [], { limit: 10 });
ok(dupInList.add.length === 1 && dupInList.skippedDup === 1,
   'bulk in-list dup + invalid skipped');
ok(A.abeSearchBulkPlan(null, null, {}).add.length === 0, 'bulk null safe');

/* 端末内サジェスト */
const sources = {
  history: ['ゲーム実況', '料理 レシピ', 'ゲーム攻略'],
  saved: [{ q: 'ゲーム 実況 ライブ' }, { q: 'ニュース' }],
  channels: [{ author: 'ゲーム研究所' }, { author: 'キッチン乙' }],
};
const sug = A.abeSearchLocalSuggestions('ゲーム', sources, 8);
ok(sug.map(s => s.text).join('|')
   === 'ゲーム実況|ゲーム攻略|ゲーム 実況 ライブ|ゲーム研究所',
   'suggest prefix order history>saved>channel');
ok(sug.map(s => s.kind).join(',') === 'history,history,saved,channel',
   'suggest kinds');
const sugContains = A.abeSearchLocalSuggestions('実況', sources, 8);
ok(sugContains[0].text === 'ゲーム実況' && sugContains.length === 2,
   'suggest contains');
const sugSecret = A.abeSearchLocalSuggestions('ゲーム',
  { ...sources, secretMode: true }, 8);
ok(sugSecret.every(s => s.kind !== 'history') && sugSecret.length === 2,
   'secret mode hides history suggestions');
const sugEmpty = A.abeSearchLocalSuggestions('', sources, 8);
ok(sugEmpty.length === 7 && sugEmpty[0].kind === 'history'
   && sugEmpty[sugEmpty.length - 1].kind === 'channel', 'suggest empty query');
ok(A.abeSearchLocalSuggestions('ゲーム実況', sources, 8)
   .every(s => s.text !== 'ゲーム実況'), 'suggest excludes exact input');
const sugDedupe = A.abeSearchLocalSuggestions('テスト', {
  history: ['テスト動画'], saved: [{ q: 'テスト動画' }],
  channels: [{ author: 'テスト動画' }] }, 8);
ok(sugDedupe.length === 1 && sugDedupe[0].kind === 'history', 'suggest dedupe');
ok(A.abeSearchLocalSuggestions('げーむ', sources, 8).length === 4,
   'suggest kana-insensitive');
ok(A.abeSearchLocalSuggestions('x', null, 8).length === 0, 'suggest null safe');
ok(A.abeSearchLocalSuggestions('', sources, 3).length === 3, 'suggest limit');

/* キーボード移動（-1=入力そのもの、循環） */
ok(A.abeSearchNextSuggestIndex(-1, 3, 1) === 0, 'key down from input');
ok(A.abeSearchNextSuggestIndex(2, 3, 1) === -1, 'key down wraps to input');
ok(A.abeSearchNextSuggestIndex(-1, 3, -1) === 2, 'key up from input');
ok(A.abeSearchNextSuggestIndex(0, 3, -1) === -1, 'key up wraps to input');
ok(A.abeSearchNextSuggestIndex(0, 0, 1) === -1, 'key no items');

console.log(`test_search_v247.mjs: ${passed} passed, 0 failed`);
