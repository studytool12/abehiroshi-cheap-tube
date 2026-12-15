/** v2.37 ライブラリ書き出し・整理パック ロジック */
import assert from 'node:assert'; import fs from 'node:fs'; import path from 'node:path'; import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = fs.readFileSync(path.join(root, 'templates/static/js/core/library.js'), 'utf8');
let passed = 0; const ok = (c, m) => { assert.ok(c, m); passed++; };

const store = new Map();
const downloads = [];
class FakeBlob {
  constructor(parts, opts) { this.parts = parts; this.type = opts && opts.type; }
}
const ctx = {
  console, clearTimeout: () => {}, setTimeout: () => 0,
  URLSearchParams, Blob: FakeBlob,
  URL: { createObjectURL: () => 'blob:fake', revokeObjectURL: () => {} },
  document: {
    addEventListener: () => {},
    createElement: () => {
      const a = { href: '', download: '', click() { downloads.push(a); } };
      return a;
    },
  },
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
const DAY = 24 * 60 * 60 * 1000;

/* ── 履歴CSV: 基本形 ── */
const csv = L.buildHistoryCsv([
  { watchedAt: Date.UTC(2026, 11, 15, 12, 0, 0), title: '動画A', author: 'チャンネルA', videoId: 'abcDEF123_-', lengthSeconds: 372 },
]);
const csvLines = csv.split('\r\n');
ok(csvLines[0] === '見た日時,タイトル,チャンネル,動画ID,URL,長さ(秒)', 'csv header');
ok(csvLines[1] === '2026-12-15T12:00:00.000Z,動画A,チャンネルA,abcDEF123_-,https://www.youtube.com/watch?v=abcDEF123_-,372', 'csv row');
ok(csv.endsWith('\r\n') && !/(^|[^\r])\n/.test(csv), 'csv CRLF only');
ok(L.buildHistoryCsv([]) === '見た日時,タイトル,チャンネル,動画ID,URL,長さ(秒)\r\n', 'csv empty = header only');
ok(L.buildHistoryCsv(null).split('\r\n').length === 2, 'csv null safe');
ok(L.buildHistoryCsv([null, 'x', 42]).split('\r\n').length === 2, 'csv skips non-objects');

/* ── 履歴CSV: エスケープ ── */
const esc = L.buildHistoryCsv([
  { watchedAt: 0, title: 'a,b"c\nd', author: 'x\ry', videoId: 'v1', lengthSeconds: 0 },
]).split('\r\n');
ok(esc[1] === ',"a,b""c\nd","x\ry",v1,https://www.youtube.com/watch?v=v1,0', 'csv quote escape');

/* ── 履歴CSV: インジェクション対策 ── */
for (const prefix of ['=', '+', '-', '@', '\t']) {
  const line = L.buildHistoryCsv([{ title: prefix + 'cmd', author: '=evil', videoId: 'v1' }])
    .split('\r\n')[1];
  ok(line.startsWith(",'" + prefix + "cmd,'=evil,"), 'csv injection prefix ' + JSON.stringify(prefix));
}
const crLine = L.buildHistoryCsv([{ title: '\rcmd', videoId: 'v1' }]);
ok(crLine.includes('"\'\rcmd"'), 'csv injection CR prefix quoted');

/* ── 履歴CSV: 不正値 ── */
const bad = L.buildHistoryCsv([
  { watchedAt: 'bogus', title: 'A', author: 'B', videoId: 'a/b?x=1', lengthSeconds: 'abc' },
  { watchedAt: null, title: 'C', videoId: 'a b', lengthSeconds: -5 },
  { watchedAt: -100, title: 'D', videoId: '', lengthSeconds: null },
  { watchedAt: NaN, title: 'E', lengthSeconds: undefined },
]).split('\r\n');
ok(bad[1] === ',A,B,a/b?x=1,,', 'csv invalid id no url / bad date+length empty');
ok(bad[2] === ',C,,a b,,', 'csv space id no url');
ok(bad[3] === ['', 'D', '', '', '', ''].join(','), 'csv empty id');
ok(bad[4] === ['', 'E', '', '', '', ''].join(','), 'csv missing fields');
const numStr = L.buildHistoryCsv([{ watchedAt: String(Date.UTC(2026, 0, 1)), videoId: 'v9' }]);
ok(numStr.includes('2026-01-01T00:00:00.000Z'), 'csv numeric-string watchedAt');

/* ── テキスト一覧 ── */
const txt = L.buildVideoListText('お気に入り', [
  { title: '動画A', videoId: 'aaa111' },
  { videoId: 'bbb222' },
  { title: '不正IDの動画', videoId: 'a/b' },
  { title: '', videoId: '' },
  null,
  { title: '改行\n入り\tタイトル', videoId: 'ccc333' },
]);
ok(txt.startsWith('# お気に入り\n\n'), 'text heading');
ok(txt.includes('動画A\nhttps://www.youtube.com/watch?v=aaa111\n'), 'text title+url');
ok(txt.includes('\nbbb222\nhttps://www.youtube.com/watch?v=bbb222\n'), 'text missing title uses id');
ok(txt.includes('不正IDの動画\n') && !txt.includes('watch?v=a/b'), 'text invalid id no url');
ok(txt.includes('改行 入り タイトル\nhttps://www.youtube.com/watch?v=ccc333\n'), 'text title newlines collapsed');
ok(L.buildVideoListText('空', []) === '# 空\n', 'text empty list heading only');
ok(L.buildVideoListText('', null) === '# 一覧\n', 'text default heading');

const plTxt = L.buildPlaylistsText([
  { name: '作業用', videos: [{ title: '曲1', videoId: 'song1' }] },
  { videos: [] },
  null,
]);
ok(plTxt.includes('# マイプレイリスト: 作業用\n\n曲1\nhttps://www.youtube.com/watch?v=song1\n'), 'playlists text section');
ok(plTxt.includes('# マイプレイリスト: 名前のないプレイリスト\n'), 'playlists text unnamed');
ok(L.buildPlaylistsText([]) === '' && L.buildPlaylistsText(null) === '', 'playlists text empty');

/* ── 書き出し（Blobダウンロード・空はfalse） ── */
store.clear(); downloads.length = 0;
ok(L.exportHistoryCsv() === false && downloads.length === 0, 'export csv empty false');
ok(L.exportSavedListsText() === false && downloads.length === 0, 'export text empty false');
store.set('chocotube_playlists', JSON.stringify([{ id: 'p1', name: '空', videos: [] }]));
ok(L.exportSavedListsText() === false && downloads.length === 0, 'export text empty playlists false');

store.set('chocotube_history', JSON.stringify([
  { watchedAt: Date.UTC(2026, 11, 15), title: '動画A', author: 'A', videoId: 'aaa111', lengthSeconds: 10 },
]));
ok(L.exportHistoryCsv() === true && downloads.length === 1, 'export csv downloads');
ok(/^abehiroshi-cheap-history-\d{4}-\d{2}-\d{2}\.csv$/.test(downloads[0].download), 'export csv filename with date');

store.set('chocotube_favorites', JSON.stringify([{ title: 'お気に入り動画', videoId: 'fav111' }]));
store.set('chocotube_watch_later', JSON.stringify([{ title: 'あとで動画', videoId: 'wl1111' }]));
store.set('chocotube_playlists', JSON.stringify([
  { id: 'p1', name: '作業用', videos: [{ title: '曲1', videoId: 'song1' }] },
]));
ok(L.exportSavedListsText() === true && downloads.length === 2, 'export text downloads');
ok(/^abehiroshi-cheap-saved-lists-\d{4}-\d{2}-\d{2}\.txt$/.test(downloads[1].download), 'export text filename with date');

/* Blobの中身（BOM・セクション）を確認するため捕捉し直す */
let lastBlob = null;
ctx.Blob = class extends FakeBlob { constructor(p, o) { super(p, o); lastBlob = this; } };
L.exportHistoryCsv();
ok(lastBlob.parts[0].startsWith('\uFEFF見た日時,'), 'export csv BOM');
ok(lastBlob.type.includes('text/csv'), 'export csv mime');
L.exportSavedListsText();
const savedText = lastBlob.parts[0];
ok(savedText.includes('# お気に入り') && savedText.includes('# あとで見る')
  && savedText.includes('# マイプレイリスト: 作業用'), 'export text sections');
ok(lastBlob.type.includes('text/plain'), 'export text mime');

/* ── 重複整理 ── */
store.clear();
store.set('chocotube_history', JSON.stringify([
  { videoId: 'v1', title: '新しい方' }, { videoId: 'v2' }, { videoId: 'v1', title: '古い方' },
  { title: 'IDなし1' }, { title: 'IDなし2' },
]));
store.set('chocotube_shorts_history', JSON.stringify([
  { videoId: 's1' }, { videoId: 's1' }, { videoId: 's1' },
]));
store.set('chocotube_favorites', JSON.stringify([{ videoId: 'f1' }, { videoId: 'f1' }]));
store.set('chocotube_watch_later', JSON.stringify([{ videoId: 'w1' }, { videoId: 'w2' }]));
store.set('chocotube_subs', JSON.stringify([
  { authorId: 'UCaaa', author: '先' }, { authorId: 'UCbbb' }, { authorId: 'UCaaa', author: '後' },
]));
store.set('chocotube_playlists', JSON.stringify([
  { id: 'p1', name: 'A', updatedAt: 100, videos: [{ videoId: 'x1' }, { videoId: 'x2' }, { videoId: 'x1' }] },
  { id: 'p2', name: 'B', updatedAt: 200, videos: [{ videoId: 'y1' }] },
]));
const dc = L.dedupeLibrary();
ok(dc.history === 1 && dc.shorts === 2 && dc.favorites === 1 && dc.watchLater === 0
  && dc.subscriptions === 1 && dc.playlistVideos === 1 && dc.total === 6, 'dedupe counts');
const histAfter = L.getHistory();
ok(histAfter.length === 4 && histAfter[0].title === '新しい方', 'dedupe keeps first + id-less');
ok(L.getSubscriptions()[0].author === '先' && L.getSubscriptions().length === 2, 'dedupe subs keeps first');
const plsAfter = L.getPlaylists();
ok(plsAfter[0].videos.length === 2 && plsAfter[0].updatedAt > 100, 'dedupe playlist videos + updatedAt bump');
ok(plsAfter[1].updatedAt === 200, 'dedupe untouched playlist unchanged');
ok(!store.has('abe_lib_tombstones_v1'), 'dedupe sets no tombstone');
ok(L.dedupeLibrary().total === 0, 'dedupe second run zero');

/* ── 古い履歴の削除 ── */
store.clear();
const now = Date.UTC(2026, 11, 15, 12, 0, 0);
store.set('chocotube_history', JSON.stringify([
  { videoId: 'recent', watchedAt: now - DAY },
  { videoId: 'boundary', watchedAt: now - 90 * DAY },
  { videoId: 'old', watchedAt: now - 90 * DAY - 1 },
  { videoId: 'future', watchedAt: now + DAY },
  { videoId: 'bogus', watchedAt: 'bogus' },
  { videoId: 'none' },
  { videoId: 'zero', watchedAt: 0 },
]));
store.set('chocotube_shorts_history', JSON.stringify([
  { videoId: 's-old', watchedAt: now - 200 * DAY },
  { videoId: 's-new', watchedAt: now - DAY },
]));
const pc = L.pruneOldHistory(90, now);
ok(pc.history === 1 && pc.shorts === 1 && pc.total === 2, 'prune counts');
ok(L.getHistory().map(h => h.videoId).join() === 'recent,boundary,future,bogus,none,zero',
  'prune keeps boundary/future/invalid');
ok(L.getShortsHistory().map(h => h.videoId).join() === 's-new', 'prune shorts');
const tomb = JSON.parse(store.get('abe_lib_tombstones_v1'));
ok(tomb.history && tomb.history.old > 0, 'prune history tombstone');
ok(tomb.shorts && tomb.shorts['s-old'] > 0, 'prune shorts tombstone');
ok(L.pruneOldHistory(0, now).total === 0 && L.pruneOldHistory(-1, now).total === 0
  && L.pruneOldHistory(NaN, now).total === 0, 'prune invalid days no-op');
ok(L.getHistory().length === 6, 'prune invalid days keeps data');

/* ── 同期マージ: 個別墓標で復活しない／再視聴は残る ── */
const deadAt = Date.now();
const merged = L.mergeLibraryData(
  { tombstones: { history: { old: deadAt }, shorts: { 's-old': deadAt } } },
  {
    history: [
      { videoId: 'old', watchedAt: deadAt - 1000 },
      { videoId: 'kept', watchedAt: deadAt - 1000 },
    ],
    shortsHistory: [{ videoId: 's-old', watchedAt: deadAt - 1000 }],
  });
ok(merged.history.map(h => h.videoId).join() === 'kept', 'merge history tombstone drops');
ok(merged.shortsHistory.length === 0, 'merge shorts tombstone drops');
const rewatched = L.mergeLibraryData(
  { tombstones: { history: { old: deadAt } } },
  { history: [{ videoId: 'old', watchedAt: deadAt + 1000 }] });
ok(rewatched.history.length === 1, 'merge rewatched after tombstone kept');

console.log(`${passed} passed`);
