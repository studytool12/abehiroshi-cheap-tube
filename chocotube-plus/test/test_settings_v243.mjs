/** v2.43 設定・データ管理強化パック ロジック */
import assert from 'node:assert'; import fs from 'node:fs'; import path from 'node:path'; import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = fs.readFileSync(path.join(root, 'templates/static/js/core/settings-tools.js'), 'utf8');
let passed = 0; const ok = (c, m) => { assert.ok(c, m); passed++; };
const ctx = { console };
ctx.window = ctx; ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(src, ctx);
const A = ctx;

/* 正規化・AND検索 */
ok(A.abeSettingsNormalize('  ＴＨＥＭＥ　テーマ ') === 'theme てーま', 'normalize');
ok(A.abeSettingsNormalize(null) === '', 'normalize null');
ok(A.abeSettingsTerms('音量　上げる').join() === '音量,上げる', 'terms');
ok(A.abeSettingsMatches('デフォルト音量', ''), 'empty query matches');
ok(A.abeSettingsMatches('デフォルト音量 動画を開いたとき', '音量 動画'), 'AND match');
ok(!A.abeSettingsMatches('デフォルト音量', '音量 テーマ'), 'AND fail');
ok(A.abeSettingsMatches('テーマ Pro', 'てーま'), 'hiragana matches katakana');
ok(A.abeSettingsMatches('テーマ Pro', 'ＰＲＯ'), 'fullwidth latin');

/* カテゴリ分類 */
ok(A.abeStorageCategory('chocotube_history') === '視聴履歴', 'cat history');
ok(A.abeStorageCategory('abe_video_notes_v1') === 'メモ', 'cat notes');
ok(A.abeStorageCategory('chocotube_settings') === '設定・表示', 'cat settings');
ok(A.abeStorageCategory('abe_pref_quality') === '設定・表示', 'cat pref');
ok(A.abeStorageCategory('unknown_key_xyz') === 'その他', 'cat unknown');
ok(A.abeStorageCategory(null) === 'その他', 'cat null');

/* 使用量集計: 大きい順・合計・割合 */
const usage = A.abeStorageUsage([
  { key: 'chocotube_history', value: 'x'.repeat(1000) },
  { key: 'chocotube_shorts_history', value: 'y'.repeat(500) },
  { key: 'chocotube_settings', value: '{}' },
  { key: 'mystery', value: 'z'.repeat(10) },
  null, { key: 42, value: 'bad' },
]);
ok(usage.categories[0].name === '視聴履歴', 'usage sorted desc');
ok(usage.categories[0].keys === 2, 'usage keys merged');
ok(usage.total === usage.categories.reduce((n, c) => n + c.bytes, 0), 'usage total');
ok(usage.categories[0].percent > 90, 'usage percent');
ok(A.abeStorageUsage([]).total === 0 && A.abeStorageUsage(null).categories.length === 0, 'usage empty');
ok(A.abeFormatBytes(0) === '0 B' && A.abeFormatBytes(512) === '512 B', 'bytes B');
ok(A.abeFormatBytes(2048) === '2 KB', 'bytes KB');
ok(A.abeFormatBytes(3 * 1024 * 1024) === '3 MB', 'bytes MB');
ok(A.abeFormatBytes(-5) === '0 B' && A.abeFormatBytes('x') === '0 B', 'bytes invalid');

/* バックアッププレビュー: 正常系 */
const good = A.abeBackupPreview(JSON.stringify({
  version: 3, exportedAt: '2026-12-15T00:00:00.000Z',
  history: [{}, {}], favorites: [{}], watchLater: [],
  playlists: [{ videos: [{}, {}, {}] }, { videos: [] }],
  subscriptions: [{}, {}, {}, {}],
  videoNotes: { abcdef12345: [{}, {}], xyz987: [{}] },
  positions: { a: {}, b: {} },
  settings: { loop: true, autoplay: false },
  prefs: { 'ui-theme': 'pro' },
  blocker: { channels: [{}], keywords: ['x', 'y'] },
}));
ok(good.ok && good.kind === 'json' && good.version === 3, 'preview ok');
ok(good.exportedAt === '2026-12-15T00:00:00.000Z', 'preview date');
const byKey = Object.fromEntries(good.counts.map(c => [c.key, c.count]));
ok(byKey.history === 2 && byKey.favorites === 1 && byKey.watchLater === 0, 'preview counts');
ok(byKey.playlists === 2 && byKey.playlistVideos === 3, 'preview playlist videos');
ok(byKey.subscriptions === 4 && byKey.videoNotes === 3 && byKey.positions === 2, 'preview notes/positions');
ok(byKey.settings === 2 && byKey.prefs === 1 && byKey.blocker === 3, 'preview settings/prefs/blocker');
ok(good.total === good.counts.reduce((n, c) => n + c.count, 0), 'preview total');

/* プレビュー: OPML / 配列 / 不正 */
const opml = A.abeBackupPreview('<?xml version="1.0"?><opml><body>'
  + '<outline xmlUrl="https://www.youtube.com/feeds/videos.xml?channel_id=UCabcdefghijklmnopqrstuv"/>'
  + '<outline htmlUrl="https://www.youtube.com/channel/UC1234567890abcdefghijkl"/>'
  + '<outline xmlUrl="https://www.youtube.com/feeds/videos.xml?channel_id=UCabcdefghijklmnopqrstuv"/>'
  + '</body></opml>');
ok(opml.ok && opml.kind === 'opml' && opml.total === 2, 'preview opml dedupe');
ok(!A.abeBackupPreview('').ok, 'preview empty');
ok(!A.abeBackupPreview('   ').ok, 'preview blank');
ok(!A.abeBackupPreview('{not json').ok, 'preview broken json');
ok(!A.abeBackupPreview('{"foo":1}').ok, 'preview unknown shape');
ok(!A.abeBackupPreview('42').ok, 'preview number');
ok(!A.abeBackupPreview('<html>no channels</html>').ok, 'preview opml no channels');
ok(!A.abeBackupPreview('{"history":"nope"}').ok, 'preview wrong type');
ok(!A.abeBackupPreview('{"videoNotes":[1]}').ok, 'preview notes wrong type');
ok(A.abeBackupPreview('{"history":[]}').ok, 'preview empty backup ok');
const arr = A.abeBackupPreview('[{}, {}, "x"]');
ok(arr.ok && arr.total === 2, 'preview array subs');
ok(!A.abeBackupPreview('[]').ok, 'preview empty array');
const badDate = A.abeBackupPreview('{"history":[],"exportedAt":"not-a-date","version":"3"}');
ok(badDate.ok && badDate.exportedAt === null && badDate.version === null, 'preview bad meta ignored');

/* 変更履歴 */
let log = [];
log = A.abeSettingsLogPush(log, { label: 'テーマ', at: 1000 }, false);
log = A.abeSettingsLogPush(log, { label: 'デフォルト音量', at: 2000 }, false);
ok(log.length === 2 && log[0].label === 'デフォルト音量', 'log newest first');
log = A.abeSettingsLogPush(log, { label: 'デフォルト音量', at: 3000 }, false);
ok(log.length === 2 && log[0].at === 3000, 'log consecutive dedupe');
const secretLog = A.abeSettingsLogPush(log, { label: '自動再生', at: 4000 }, true);
ok(secretLog.length === 2 && !secretLog.some(x => x.label === '自動再生'), 'log secret not recorded');
let big = [];
for (let i = 0; i < 30; i++) big = A.abeSettingsLogPush(big, { label: '項目' + i, at: i + 1 }, false);
ok(big.length === 20 && big[0].label === '項目29', 'log capped 20');
ok(A.abeSettingsLogPush(null, { label: '', at: 1 }, false).length === 0, 'log empty label');
ok(A.abeSettingsLogPush(null, { label: 'x', at: NaN }, false).length === 0, 'log bad time');
ok(A.abeSettingsLogParse('not json').length === 0, 'log parse broken');
ok(A.abeSettingsLogParse('{"a":1}').length === 0, 'log parse non-array');
const parsed = A.abeSettingsLogParse(JSON.stringify([{ label: 'テーマ', at: 5 }, { bad: 1 }, null]));
ok(parsed.length === 1 && parsed[0].label === 'テーマ' && parsed[0].at === 5, 'log parse filters');

console.log(`test_settings_v243.mjs: ${passed} passed`);
