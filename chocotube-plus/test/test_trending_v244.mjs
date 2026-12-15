/** v2.44 トレンド・発見強化パック ロジック */
import assert from 'node:assert'; import fs from 'node:fs'; import path from 'node:path'; import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = fs.readFileSync(path.join(root, 'templates/static/js/pages/page-trending.js'), 'utf8');
let passed = 0; const ok = (c, m) => { assert.ok(c, m); passed++; };

/* UI配線部は document が無い環境では何もしない（純粋関数だけ読める） */
const ctx = { console, setTimeout: () => 0, clearTimeout: () => {} };
ctx.window = ctx; ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(src, ctx);
const A = ctx;
const ids = list => list.map(v => v.videoId).join(',');

/* 正規化: 全角・大小・カタカナ→ひらがな・空白 */
ok(A.abeTrendNormalizeText('ＡＢＣ　テスト') === 'abc てすと', 'normalize width/kana');
ok(A.abeTrendNormalizeText(null) === '' && A.abeTrendNormalizeText(undefined) === '', 'normalize null safe');
ok(A.abeTrendTokens('  ゲーム　実況  ゲーム ').join('|') === 'げーむ|実況|げーむ', 'tokens AND split');
ok(A.abeTrendTokens('').length === 0 && A.abeTrendTokens(null).length === 0, 'tokens empty');

const V = [
  { videoId: 'aaaaaaaaaaa', title: 'ゲーム実況 テスト', author: 'Chan One', authorId: 'UC1', lengthSeconds: 600, viewCount: 100, publishedText: '3 hours ago' },
  { videoId: 'bbbbbbbbbbb', title: '料理動画', author: 'Kitchen', authorId: 'UC2', lengthSeconds: 60, viewCount: 5000, publishedText: '1 day ago' },
  { videoId: 'ccccccccccc', title: 'ゲーム解説ロング', author: 'Chan One', authorId: 'UC1', lengthSeconds: 3600, viewCount: 300, publishedText: '2日前' },
  { videoId: 'ddddddddddd', title: 'ライブ配信', author: 'LiveChan', authorId: 'UC3', lengthSeconds: 0, viewCount: 99999, publishedText: '0 seconds ago' },
  { videoId: 'eeeeeeeeeee', title: '短い通常動画', author: 'Kitchen', authorId: 'UC2', lengthSeconds: 120, viewCount: 50, publishedText: '30分前' },
];

/* キーワード絞り込み: タイトル・チャンネル名、AND、カナ違い */
ok(ids(A.abeTrendFilter(V, { query: 'ゲーム' })) === 'aaaaaaaaaaa,ccccccccccc', 'filter title kana');
ok(ids(A.abeTrendFilter(V, { query: 'げーむ 実況' })) === 'aaaaaaaaaaa', 'filter AND');
ok(ids(A.abeTrendFilter(V, { query: 'chan one' })) === 'aaaaaaaaaaa,ccccccccccc', 'filter channel AND');
ok(ids(A.abeTrendFilter(V, { query: 'ＫＩＴＣＨＥＮ' })) === 'bbbbbbbbbbb,eeeeeeeeeee', 'filter fullwidth author');
ok(A.abeTrendFilter(V, { query: '存在しない' }).length === 0, 'filter no match');
ok(A.abeTrendFilter(V, {}).length === 5 && A.abeTrendFilter(null, {}).length === 0, 'filter default/null');

/* 長さ区分 */
ok(A.abeTrendLengthBucket({ lengthSeconds: 90 }) === 'short', 'bucket 90 short');
ok(A.abeTrendLengthBucket({ lengthSeconds: 91 }) === 'normal', 'bucket 91 normal');
ok(A.abeTrendLengthBucket({ lengthSeconds: 1199 }) === 'normal', 'bucket 1199 normal');
ok(A.abeTrendLengthBucket({ lengthSeconds: 1200 }) === 'long', 'bucket 1200 long');
ok(A.abeTrendLengthBucket({ lengthSeconds: 0 }) === 'unknown'
   && A.abeTrendLengthBucket(null) === 'unknown'
   && A.abeTrendLengthBucket({ isShort: true, lengthSeconds: 600 }) === 'short', 'bucket unknown/flag');
ok(ids(A.abeTrendFilter(V, { length: 'short' })) === 'bbbbbbbbbbb', 'filter short');
ok(ids(A.abeTrendFilter(V, { length: 'normal' })) === 'aaaaaaaaaaa,eeeeeeeeeee', 'filter normal');
ok(ids(A.abeTrendFilter(V, { length: 'long' })) === 'ccccccccccc', 'filter long');
ok(A.abeTrendFilter(V, { length: 'bogus' }).length === 5, 'filter bogus length = all');

/* 発見フィルタ: 視聴済み・見たチャンネル・登録済みだけ */
ok(ids(A.abeTrendFilter(V, { hideWatched: true, watchedIds: ['aaaaaaaaaaa', 'bbbbbbbbbbb'] }))
   === 'ccccccccccc,ddddddddddd,eeeeeeeeeee', 'hide watched');
ok(ids(A.abeTrendFilter(V, { hideSeenChannels: true, seenChannelIds: ['UC1'] }))
   === 'bbbbbbbbbbb,ddddddddddd,eeeeeeeeeee', 'hide seen channel by id');
ok(ids(A.abeTrendFilter(V, { hideSeenChannels: true, seenChannelNames: ['kitchen'] }))
   === 'aaaaaaaaaaa,ccccccccccc,ddddddddddd', 'hide seen channel by name ci');
ok(ids(A.abeTrendFilter(V, { subsOnly: true, subIds: ['UC2'] }))
   === 'bbbbbbbbbbb,eeeeeeeeeee', 'subs only by id');
ok(ids(A.abeTrendFilter(V, { subsOnly: true, subNames: ['Chan One'] }))
   === 'aaaaaaaaaaa,ccccccccccc', 'subs only by name');
ok(A.abeTrendFilter(V, { subsOnly: true, subIds: [], subNames: [] }).length === 0,
   'subs only empty = none');

/* シークレットモードでは履歴照合しない（登録照合はする） */
ok(A.abeTrendFilter(V, { hideWatched: true, hideSeenChannels: true, secretMode: true,
   watchedIds: V.map(v => v.videoId), seenChannelIds: ['UC1', 'UC2', 'UC3'] }).length === 5,
   'secret ignores history');
ok(ids(A.abeTrendFilter(V, { subsOnly: true, secretMode: true, subIds: ['UC3'] }))
   === 'ddddddddddd', 'secret still subs filter');

/* 投稿時刻パース */
const now = 1700000000000;
ok(A.abeTrendPublishedTs({ published: 1699990000 }, now) === 1699990000000, 'published sec');
ok(A.abeTrendPublishedTs({ published: 1699990000000 }, now) === 1699990000000, 'published ms');
ok(A.abeTrendPublishedTs({ publishedText: '3 hours ago' }, now) === now - 3 * 36e5, 'publishedText en');
ok(A.abeTrendPublishedTs({ publishedText: 'streamed 2 days ago' }, now) === now - 2 * 864e5, 'streamed en');
ok(A.abeTrendPublishedTs({ publishedText: '30分前' }, now) === now - 30 * 6e4, 'publishedText ja min');
ok(A.abeTrendPublishedTs({ publishedText: '2日前' }, now) === now - 2 * 864e5, 'publishedText ja day');
ok(A.abeTrendPublishedTs({ publishedText: '3か月前' }, now) === now - 3 * 2592e6, 'publishedText ja month');
ok(A.abeTrendPublishedTs({ publishedText: 'garbage' }, now) === 0
   && A.abeTrendPublishedTs(null, now) === 0
   && A.abeTrendPublishedTs({ published: now / 1000 + 999999 }, now) === 0, 'published garbage/future');

/* 並び替え: 既定不変・安定・不明は末尾・元データ不変 */
const before = ids(V);
ok(ids(A.abeTrendSort(V, 'recommended', now)) === before, 'sort recommended = original');
ok(ids(A.abeTrendSort(V, 'bogus', now)) === before, 'sort bogus = original');
ok(ids(A.abeTrendSort(V, 'views', now))
   === 'ddddddddddd,bbbbbbbbbbb,ccccccccccc,aaaaaaaaaaa,eeeeeeeeeee', 'sort views desc');
ok(ids(A.abeTrendSort(V, 'newest', now))
   === 'ddddddddddd,eeeeeeeeeee,aaaaaaaaaaa,bbbbbbbbbbb,ccccccccccc', 'sort newest, live first');
const noDate = [{ videoId: 'y1', publishedText: 'garbage' },
                { videoId: 'y2', publishedText: '1 hour ago' }];
ok(ids(A.abeTrendSort(noDate, 'newest', now)) === 'y2,y1', 'sort newest unknown last');
ok(ids(A.abeTrendSort(V, 'shortest', now))
   === 'bbbbbbbbbbb,eeeeeeeeeee,aaaaaaaaaaa,ccccccccccc,ddddddddddd', 'sort shortest, unknown last');
ok(ids(V) === before, 'sort does not mutate source');
const ties = [{ videoId: 'x1', viewCount: 10 }, { videoId: 'x2', viewCount: 10 },
              { videoId: 'x3' }, { videoId: 'x4', viewCount: 10 }];
ok(ids(A.abeTrendSort(ties, 'views', now)) === 'x1,x2,x4,x3', 'sort stable, missing views last');

/* prefs 正規化 */
const p = A.abeTrendNormalizePrefs({ sort: 'views', length: 'long', hideWatched: 1 });
ok(p.sort === 'views' && p.length === 'long' && p.hideWatched === true
   && p.hideSeenChannels === false && p.subsOnly === false, 'prefs normalize');
const p2 = A.abeTrendNormalizePrefs({ sort: 'evil', length: 'evil' });
ok(p2.sort === 'recommended' && p2.length === 'all', 'prefs whitelist');
ok(A.abeTrendNormalizePrefs(null).sort === 'recommended', 'prefs null safe');

/* apply = filter + sort */
ok(ids(A.abeTrendApply(V, { query: 'ゲーム', sort: 'views', now }))
   === 'ccccccccccc,aaaaaaaaaaa', 'apply filter+sort');

/* 一括計画: 重複排除・上限・上位件数 */
const many = Array.from({ length: 15 }, (_, i) => ({ videoId: 'vid' + String(i).padStart(8, '0') }));
let plan = A.abeTrendBulkPlan(many, [], { limit: 10, maxTotal: 50, currentCount: 0 });
ok(plan.add.length === 10 && plan.skippedDup === 0 && plan.skippedCap === 0, 'bulk top10');
plan = A.abeTrendBulkPlan(many, many.slice(0, 3).map(v => v.videoId),
  { limit: 10, maxTotal: 50, currentCount: 3 });
ok(plan.add.length === 10 && plan.skippedDup === 3
   && plan.add[0].videoId === many[3].videoId, 'bulk skips existing, scans on');
plan = A.abeTrendBulkPlan([many[0], many[0], many[1]], [], { limit: 10 });
ok(plan.add.length === 2 && plan.skippedDup === 1, 'bulk dedupe within list');
plan = A.abeTrendBulkPlan(many, [], { limit: 10, maxTotal: 50, currentCount: 48 });
ok(plan.add.length === 2 && plan.cappedByTotal === true && plan.skippedCap === 13,
   'bulk respects total cap');
plan = A.abeTrendBulkPlan(many, [], { limit: 10, maxTotal: 500, currentCount: 500 });
ok(plan.add.length === 0 && plan.skippedCap === 15, 'bulk full = none');
plan = A.abeTrendBulkPlan(null, null, {});
ok(plan.add.length === 0, 'bulk null safe');
plan = A.abeTrendBulkPlan([{ title: 'no id' }, many[0]], [], {});
ok(plan.add.length === 1, 'bulk skips id-less');

console.log('test_trending_v244.mjs: ' + passed + ' passed');
