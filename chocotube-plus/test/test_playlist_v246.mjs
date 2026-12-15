/** v2.46 プレイリスト強化パック ロジック */
import assert from 'node:assert'; import fs from 'node:fs'; import path from 'node:path'; import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = fs.readFileSync(path.join(root, 'templates/static/js/core/playlist-tools.js'), 'utf8');
let passed = 0; const ok = (c, m) => { assert.ok(c, m); passed++; };

const ctx = { console };
ctx.window = ctx; ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(src, ctx);
const A = ctx;

const V = [
  { videoId: 'aaaaaaaaaaa', title: 'ゲーム実況 テスト', author: 'チャンネル甲', lengthSeconds: 600 },
  { videoId: 'bbbbbbbbbbb', title: '料理の基本', author: 'キッチン乙', lengthSeconds: 1800 },
  { videoId: 'ccccccccccc', title: 'ＡＢＣ入門', author: 'チャンネル甲', lengthSeconds: '120' },
  { videoId: 'ddddddddddd', title: '長さ不明の動画', author: '', lengthSeconds: 0 },
  { videoId: 'eeeeeeeeeee', title: 'ゲーム攻略', author: 'キッチン乙', lengthSeconds: 600 },
];
const idx = l => l.map(e => e.index).join(',');

/* 正規化・絞り込み（空白AND・全角・カタカナ/ひらがな） */
ok(A.abePlNormalizeText('ＡＢＣ　テスト') === 'abc てすと', 'normalize');
ok(idx(A.abePlFilterVideos(V, '')) === '0,1,2,3,4', 'empty query = all');
ok(idx(A.abePlFilterVideos(V, 'げーむ')) === '0,4', 'kana-insensitive title');
ok(idx(A.abePlFilterVideos(V, 'ゲーム チャンネル甲')) === '0', 'AND title+channel');
ok(idx(A.abePlFilterVideos(V, 'abc')) === '2', 'fullwidth title');
ok(idx(A.abePlFilterVideos(V, 'キッチン')) === '1,4', 'channel match');
ok(A.abePlFilterVideos(V, '存在しない').length === 0, 'no match');
ok(A.abePlFilterVideos(null, 'x').length === 0, 'null safe');
ok(A.abePlFilterVideos([null, 'x', V[0]], '').length === 1, 'broken entries skipped');

/* 並び替え表示（元index保持・安定・元配列不変） */
ok(idx(A.abePlViewVideos(V, '', 'added')) === '0,1,2,3,4', 'added = original');
ok(idx(A.abePlViewVideos(V, '', 'bogus')) === '0,1,2,3,4', 'bogus = added');
ok(idx(A.abePlViewVideos(V, '', 'length')) === '1,0,4,2,3',
   'length desc, ties stable, unknown last');
const byTitle = A.abePlViewVideos(V, '', 'title');
ok(byTitle[0].video.videoId === 'ccccccccccc', 'title sort first (abc)');
ok(idx(A.abePlViewVideos(V, '', 'channel')) === '3,4,1,2,0',
   'channel sort, then title');
ok(V.map(v => v.videoId).join(',') ===
   'aaaaaaaaaaa,bbbbbbbbbbb,ccccccccccc,ddddddddddd,eeeeeeeeeee',
   'source order unchanged');
ok(idx(A.abePlViewVideos(V, 'ゲーム', 'length')) === '0,4', 'filter+sort combined');
ok(A.abePlNormalizeVideoSort('title') === 'title'
   && A.abePlNormalizeVideoSort('evil') === 'added', 'sort whitelist');

/* 長さの解釈 */
ok(A.abePlVideoLength({ lengthSeconds: 90 }) === 90, 'length number');
ok(A.abePlVideoLength({ lengthSeconds: '90' }) === 90, 'length string');
ok(A.abePlVideoLength({ lengthSeconds: -5 }) === 0, 'length negative');
ok(A.abePlVideoLength({ lengthSeconds: 999999 }) === 0, 'length too long');
ok(A.abePlVideoLength({}) === 0 && A.abePlVideoLength(null) === 0, 'length missing');

/* 重複排除・統合 */
const dup = A.abePlDedupeVideos([V[0], V[1], V[0], { title: 'idなし' }, null]);
ok(dup.videos.length === 2 && dup.removed === 3, 'dedupe');
const merged = A.abePlMergeVideos([V[0], V[1]], [V[1], V[2], V[2]]);
ok(merged.videos.map(v => v.videoId).join(',') ===
   'aaaaaaaaaaa,bbbbbbbbbbb,ccccccccccc', 'merge order');
ok(merged.added === 1 && merged.duplicates === 2, 'merge counts');
ok(A.abePlMergeVideos(null, null).videos.length === 0, 'merge null safe');

/* 複製名 */
ok(A.abePlDuplicateName('お気に入り', ['お気に入り']) === 'お気に入り のコピー', 'copy name');
ok(A.abePlDuplicateName('お気に入り', ['お気に入り', 'お気に入り のコピー'])
   === 'お気に入り のコピー 2', 'copy name numbered');
ok(A.abePlDuplicateName('', []) === '名前のないプレイリスト のコピー', 'copy name empty');

/* 書き出し（テキスト / M3U） */
const text = A.abePlBuildText('マイリスト', V.slice(0, 2));
ok(text.startsWith('# マイリスト\n'), 'text header');
ok(text.includes('ゲーム実況 テスト\nhttps://www.youtube.com/watch?v=aaaaaaaaaaa'),
   'text title+url');
const m3u = A.abePlBuildM3u('マイリスト', V);
ok(m3u.startsWith('#EXTM3U\n#PLAYLIST:マイリスト\n'), 'm3u header');
ok(m3u.includes('#EXTINF:600,チャンネル甲 - ゲーム実況 テスト'), 'm3u extinf');
ok(m3u.includes('#EXTINF:-1,長さ不明の動画'), 'm3u unknown length');
ok(A.abePlBuildText('x', [{ videoId: 'bad id!', title: 't' }])
   === '# x\n', 'unsafe id excluded from export');

/* 読み込み（URL一覧） */
const parsed = A.abePlParseUrlList([
  'https://www.youtube.com/watch?v=aaaaaaaaaaa&list=PLx',
  'https://youtu.be/bbbbbbbbbbb?t=10',
  'https://www.youtube.com/shorts/ccccccccccc',
  'https://music.youtube.com/watch?v=ddddddddddd',
  '/watch?v=eeeeeeeeeee&list=pl_1',
  'fffffffffff',
  'https://www.youtube.com/watch?v=aaaaaaaaaaa', /* 重複 */
  'https://example.com/no-video-here',            /* 不正 */
  'ただのメモ行',                                  /* 不正（タイトル未使用） */
  '',
].join('\n'));
ok(parsed.videos.map(v => v.videoId).join(',') ===
   'aaaaaaaaaaa,bbbbbbbbbbb,ccccccccccc,ddddddddddd,eeeeeeeeeee,fffffffffff',
   'parse url forms');
ok(parsed.duplicates === 1, 'parse duplicates counted');
ok(parsed.invalid === 2, 'parse invalid counted');

/* 書き出し→読み込みの往復（タイトル引き継ぎ） */
const round = A.abePlParseUrlList(A.abePlBuildText('マイリスト', V.slice(0, 3)));
ok(round.videos.length === 3 && round.invalid === 0, 'text roundtrip');
ok(round.videos[0].title === 'ゲーム実況 テスト', 'text roundtrip title');
const roundM3u = A.abePlParseUrlList(A.abePlBuildM3u('マイリスト', V.slice(0, 2)));
ok(roundM3u.videos.length === 2 && roundM3u.invalid === 0, 'm3u roundtrip');
ok(roundM3u.videos[1].title === 'キッチン乙 - 料理の基本', 'm3u roundtrip title');
ok(A.abePlParseUrlList('').videos.length === 0
   && A.abePlParseUrlList(null).invalid === 0, 'parse empty');
const many = Array.from({ length: A.ABE_PL_IMPORT_MAX + 5 },
  (_, i) => 'vid' + String(i).padStart(8, '0')).join('\n');
const capped = A.abePlParseUrlList(many);
ok(capped.videos.length === A.ABE_PL_IMPORT_MAX && capped.truncated === 5,
   'import cap');

/* 統計 */
const st = A.abePlStats(V);
ok(st.count === 5 && st.totalSec === 3120 && st.knownCount === 4, 'stats totals');
ok(st.avgSec === 780, 'stats average over known');
ok(st.channelCount === 2, 'stats channel count');
ok(st.topChannels[0].author === 'キッチン乙' && st.topChannels[0].count === 2
   && st.topChannels[0].sec === 2400, 'stats top channel by count then sec');
ok(A.abePlStats([]).avgSec === 0 && A.abePlStats(null).count === 0, 'stats empty');
ok(A.abePlFormatDuration(3725) === '1時間2分', 'format h');
ok(A.abePlFormatDuration(125) === '2分5秒', 'format m');
ok(A.abePlFormatDuration(45) === '45秒' && A.abePlFormatDuration(0) === '0秒',
   'format s');

console.log(`test_playlist_v246.mjs: ${passed} passed, 0 failed`);
