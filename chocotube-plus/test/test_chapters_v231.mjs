/** v2.31 チャプターパック＋説明文時刻シーク ロジック */
import assert from 'node:assert'; import fs from 'node:fs'; import path from 'node:path'; import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0; const ok = (c, m) => { assert.ok(c, m); passed++; };

const ctx = {
  console, setTimeout, clearTimeout, URLSearchParams,
  escapeHtml: (str) => !str ? '' : String(str)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;'),
};
ctx.window = ctx; ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(root, 'templates/static/js/watch/watch-player.js'), 'utf8'), ctx);
vm.runInContext(fs.readFileSync(path.join(root, 'templates/static/js/watch/watch-info.js'), 'utf8'), ctx);
const L = ctx;

// 現在チャプター判定
const ch = [
  { secs: 0, title: '導入' }, { secs: 83, title: '本題' },
  { secs: 3723, title: 'まとめ' },
];
ok(L.currentChapterIndex(ch, 0) === 0, 'idx at start');
ok(L.currentChapterIndex(ch, 82.9) === 0, 'idx before next');
ok(L.currentChapterIndex(ch, 83) === 1, 'idx at boundary');
ok(L.currentChapterIndex(ch, 99999) === 2, 'idx past end');
ok(L.currentChapterIndex(ch, -1) === -1, 'idx negative');
ok(L.currentChapterIndex([], 10) === -1, 'idx empty');
ok(L.currentChapterIndex(null, 10) === -1, 'idx null');
ok(L.currentChapterIndex(ch, NaN) === -1, 'idx NaN');
const chLate = [{ secs: 30, title: 'A' }, { secs: 60, title: 'B' }];
ok(L.currentChapterIndex(chLate, 10) === -1, 'idx before first');

// 前/次決定
ok(L.prevChapterTarget(ch, 90) === 83, 'prev >3s goes chapter start');
ok(L.prevChapterTarget(ch, 86) === 0, 'prev exactly 3s goes previous chapter');
ok(L.prevChapterTarget(ch, 86.1) === 83, 'prev just over 3s');
ok(L.prevChapterTarget(ch, 84) === 0, 'prev within 3s goes previous chapter');
ok(L.prevChapterTarget(ch, 2) === null, 'prev at first chapter head disabled');
ok(L.prevChapterTarget(ch, 10) === 0, 'prev in first chapter >3s goes its start');
ok(L.prevChapterTarget(chLate, 10) === null, 'prev before first disabled');
ok(L.prevChapterTarget([], 10) === null, 'prev empty');
ok(L.nextChapterTarget(ch, 0) === 83, 'next from first');
ok(L.nextChapterTarget(ch, 83) === 3723, 'next from second');
ok(L.nextChapterTarget(ch, 3723) === null, 'next at last disabled');
ok(L.nextChapterTarget(ch, 99999) === null, 'next past end disabled');
ok(L.nextChapterTarget(chLate, 10) === 30, 'next before first goes first');
ok(L.nextChapterTarget([], 10) === null, 'next empty');

// 一覧コピー文字列
ok(L.chapterListText(ch) === '0:00 導入\n1:23 本題\n1:02:03 まとめ',
   'copy text: ' + L.chapterListText(ch));
ok(L.chapterListText([]) === '', 'copy text empty');

// 説明文の時刻検出
const secsOf = (t) => L.findDescTimestamps(t).map(x => x.secs);
ok(JSON.stringify(secsOf('見どころ 1:23 から')) === '[83]', 'ts 1:23');
ok(JSON.stringify(secsOf('1:02:03 まとめ')) === '[3723]', 'ts h:mm:ss');
ok(JSON.stringify(secsOf('（0:00）導入、12:34 本題')) === '[0,754]', 'ts brackets');
ok(secsOf('1:60 は不正').length === 0, 'ts sec 60 rejected');
ok(secsOf('1:60:00 は不正').length === 0, 'ts min 60 rejected');
ok(secsOf('1:02:60 は不正').length === 0, 'ts h sec 60 rejected');
ok(secsOf('12:345 は続き').length === 0, 'ts trailing digit rejected');
ok(secsOf('1234:56 は長い数字列').length === 0, 'ts long digits rejected');
ok(secsOf('https://example.com/1:23 はURL内').length === 0, 'ts in url path rejected');
ok(secsOf('1:23:45:67 は続き').length === 0, 'ts 4 parts rejected');
ok(secsOf('1:23.5 は小数').length === 0, 'ts decimal rejected');
ok(secsOf('1:2 は桁不足').length === 0, 'ts short sec rejected');
ok(JSON.stringify(secsOf('90:15 長い動画')) === '[5415]', 'ts minutes over 59 allowed as m:ss');

// t= 変換
ok(L.parseYtStartSeconds('90') === 90, 't plain');
ok(L.parseYtStartSeconds('90s') === 90, 't 90s');
ok(L.parseYtStartSeconds('1m30s') === 90, 't 1m30s');
ok(L.parseYtStartSeconds('1h2m3s') === 3723, 't 1h2m3s');
ok(L.parseYtStartSeconds('2m') === 120, 't 2m');
ok(L.parseYtStartSeconds('abc') === null, 't garbage');
ok(L.parseYtStartSeconds('-5') === null, 't negative');
ok(L.parseYtStartSeconds('0') === null, 't zero dropped');
ok(L.parseYtStartSeconds('1x30s') === null, 't bad unit');
ok(L.parseYtStartSeconds('') === null, 't empty');
ok(L.parseYtStartSeconds('99999999999') === null, 't huge dropped');

ok(L.ytWatchHref('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=90')
   === '/watch?v=dQw4w9WgXcQ&t=90', 'href watch t=90');
ok(L.ytWatchHref('https://www.youtube.com/watch?t=1m30s&v=dQw4w9WgXcQ')
   === '/watch?v=dQw4w9WgXcQ&t=90', 'href t before v');
ok(L.ytWatchHref('https://youtu.be/dQw4w9WgXcQ?t=1m30s')
   === '/watch?v=dQw4w9WgXcQ&t=90', 'href youtu.be');
ok(L.ytWatchHref('https://youtu.be/dQw4w9WgXcQ')
   === '/watch?v=dQw4w9WgXcQ', 'href youtu.be no t');
ok(L.ytWatchHref('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=abc')
   === '/watch?v=dQw4w9WgXcQ', 'href bad t dropped');
ok(L.ytWatchHref('/watch?v=dQw4w9WgXcQ&t=45')
   === '/watch?v=dQw4w9WgXcQ&t=45', 'href relative');
ok(L.ytWatchHref('https://example.com/watch?v=dQw4w9WgXcQ&t=90') === null,
   'href other site untouched');
ok(L.ytWatchHref('https://www.youtube.com/watch?v=dQw4w9WgXcQextra') === null,
   'href overlong id rejected');

// プレーンテキスト経路
const plain = L.linkifyDescriptionText(
  '導入 0:00\n本題 1:23 を見て https://example.com/a/2:34 と ' +
  'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1m30s #tag <b>太字</b>');
ok(plain.includes('<button type="button" class="desc-ts-link" data-secs="0">0:00</button>'),
   'plain ts button 0');
ok(plain.includes('data-secs="83">1:23</button>'), 'plain ts button 83');
ok(!plain.includes('data-secs="154"'), 'plain url inner ts untouched');
ok(plain.includes('<a href="/watch?v=dQw4w9WgXcQ&t=90">'), 'plain yt t kept');
ok(plain.includes('<a href="/hashtag?tag=tag">#tag</a>'), 'plain hashtag');
ok(plain.includes('&lt;b&gt;') && !plain.includes('<b>'), 'plain escaped, no XSS');
ok(plain.includes('<br>'), 'plain newline br');
const bare = L.linkifyDescriptionText('続き youtu.be/dQw4w9WgXcQ?t=45 から');
ok(bare.includes('<a href="/watch?v=dQw4w9WgXcQ&t=45">youtu.be/dQw4w9WgXcQ?t=45</a>'),
   'plain bare youtu.be');
ok(!bare.includes('desc-ts-link'), 'plain bare link no ts button');

console.log(`${passed} passed`);
