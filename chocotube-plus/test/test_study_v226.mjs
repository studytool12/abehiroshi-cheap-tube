/** v2.26 文字起こし検索・書き出し / A-Bリピート / 字幕サイズ ロジック */
import assert from 'node:assert'; import fs from 'node:fs'; import path from 'node:path'; import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0; const ok = (c, m) => { assert.ok(c, m); passed++; };

const store = new Map();
const ctx = {
  console, setTimeout, clearTimeout,
  localStorage: {
    getItem: k => store.has(k) ? store.get(k) : null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k),
  },
};
ctx.window = ctx; ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(root, 'templates/static/js/watch/watch-transcript.js'), 'utf8'), ctx);
vm.runInContext(fs.readFileSync(path.join(root, 'templates/static/js/watch/watch-abrepeat.js'), 'utf8'), ctx);

const lines = [
  { start: 0, duration: 2, text: 'Hello world' },
  { start: 2.5, duration: 2, text: 'hello again 世界' },
  { start: 65, duration: 3, text: '  ' },
  { start: 70, text: 'Last LINE' },
];
// normalize: 空行除外・end補完
const norm = ctx.abeTranscriptNormalize(lines);
ok(norm.length === 3, 'normalize drops blank');
ok(norm[0].end === 2.5 && norm[2].end === 75, 'normalize ends');
ok(ctx.abeTranscriptNormalize(null).length === 0, 'normalize null safe');
ok(ctx.abeTranscriptNormalize([{ start: 15000, text: 'ms?' }])[0].start === 15, 'ms start converted');

// search: AND・大小文字無視・空クエリ
ok(JSON.stringify(ctx.abeTranscriptSearch(norm, 'hello')) === '[0,1]', 'search hello');
ok(JSON.stringify(ctx.abeTranscriptSearch(norm, 'HELLO 世界')) === '[1]', 'search AND');
ok(ctx.abeTranscriptSearch(norm, '').length === 0, 'search empty');
ok(ctx.abeTranscriptSearch(norm, 'zzz').length === 0, 'search no hit');
ok(JSON.stringify(ctx.abeTranscriptSearch(norm, 'line')) === '[2]', 'search case-insensitive');

// text / srt 書き出し
const txt = ctx.abeTranscriptText(lines);
ok(txt.split('\n')[0] === '[0:00] Hello world', 'txt first line');
ok(txt.includes('[1:10] Last LINE'), 'txt timestamp');
ok(ctx.abeSrtTime(3661.234) === '01:01:01,234', 'srt time');
ok(ctx.abeSrtTime(-5) === '00:00:00,000', 'srt time clamp');
const srt = ctx.abeTranscriptSrt(lines);
ok(srt.startsWith('1\n00:00:00,000 --> 00:00:02,500\nHello world'), 'srt first block');
ok(srt.includes('3\n00:01:10,000 --> 00:01:15,000\nLast LINE'), 'srt last block');
ok(ctx.abeTranscriptSrt([]) === '\n', 'srt empty safe');

// caption size
ok(ctx.abeResolveCaptionSize('s') === 's' && ctx.abeResolveCaptionSize('l') === 'l', 'caption size s/l');
ok(ctx.abeResolveCaptionSize('x') === 'm' && ctx.abeResolveCaptionSize(undefined) === 'm', 'caption size default');

// A-B state machine
let st = { a: null, b: null };
st = ctx.abeAbNext(st, 'a', 10); ok(st.a === 10 && st.b === null, 'ab set A');
st = ctx.abeAbNext(st, 'b', 20); ok(st.a === 10 && st.b === 20, 'ab set B');
ok(ctx.abeAbLoopTarget(st, 19.9) === null, 'ab no loop before B');
ok(ctx.abeAbLoopTarget(st, 20) === 10, 'ab loop at B');
st = ctx.abeAbNext(st, 'b', 25); ok(st.a === null && st.b === null, 'ab B again clears');
st = ctx.abeAbNext({ a: null, b: null }, 'b', 5); ok(st.a === 5 && st.b === null, 'ab B first sets A');
st = ctx.abeAbNext({ a: 30, b: null }, 'b', 30.1); ok(st.a === 30.1 && st.b === null, 'ab too-short resets A');
st = ctx.abeAbNext({ a: 10, b: 20 }, 'a', 15); ok(st.a === null && st.b === null, 'ab A again clears');
st = ctx.abeAbNext({ a: 10, b: null }, 'a', 12); ok(st.a === 12 && st.b === null, 'ab A moves');
ok(ctx.abeAbLoopTarget({ a: 10, b: null }, 99) === null, 'ab incomplete no loop');
ok(ctx.abeAbNext({ a: 1, b: 2 }, 'clear', 0).a === null, 'ab clear');

console.log(`test_study_v226.mjs: ${passed} passed`);
