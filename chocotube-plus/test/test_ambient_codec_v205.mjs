/** v2.05 アンビエントライト＋コーデック適応選択の単体テスト。
 * 実行: node test/test_ambient_codec_v205.mjs */
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
let passed = 0;
const ok = (c, m) => { assert.ok(c, m); passed++; };

const src = read('templates/static/js/watch/watch-ambient.js');
const a = src.indexOf('function abeResolveCodecPref');
const b = src.indexOf('/* ── ランタイム');
assert.ok(a >= 0 && b > a, 'extract pure part');
const { abeResolveCodecPref, abeCodecOrder, abeAmbientAllowed } =
  eval(src.slice(a, b) +
       '; ({ abeResolveCodecPref, abeCodecOrder, abeAmbientAllowed })');

/* 設定の正規化 */
ok(abeResolveCodecPref('av1') === 'av1', 'av1 そのまま');
ok(abeResolveCodecPref('junk') === 'auto', '不正値は auto');
ok(abeResolveCodecPref(undefined) === 'auto', '未設定は auto');

/* auto: 対応できる範囲で AV1 → VP9 → H.264 */
let o = abeCodecOrder('auto', { av1: true, vp9: true });
ok(o.AV1 < o.VP9 && o.VP9 < o['H.264'], 'auto 全対応は AV1 優先');
o = abeCodecOrder('auto', { av1: false, vp9: true });
ok(o.VP9 < o['H.264'] && o.AV1 > o['H.264'], 'auto AV1未対応は VP9 優先・AV1最下位');
o = abeCodecOrder('auto', { av1: false, vp9: false });
ok(o['H.264'] === 0, 'auto 未対応端末（iPad等）は H.264 優先＝従来通り');
o = abeCodecOrder('auto', undefined);
ok(o['H.264'] === 0, 'support 不明でも H.264 優先');

/* 固定指定でも未対応コーデックは最下位（再生不能を掴まない） */
o = abeCodecOrder('av1', { av1: false, vp9: true });
ok(o.VP9 < o['H.264'] && o.AV1 > o['H.264'], 'av1固定でも未対応なら落とす');
o = abeCodecOrder('h264', { av1: true, vp9: true });
ok(o['H.264'] < o.VP9 && o.VP9 < o.AV1, 'h264固定は従来順');
o = abeCodecOrder('vp9', { av1: true, vp9: true });
ok(o.VP9 < o['H.264'] && o['H.264'] < o.AV1, 'vp9固定');

/* アンビエントライトの可否 */
ok(abeAmbientAllowed({ ambientLight: true }, false) === true, 'ON・通常は有効');
ok(abeAmbientAllowed({ ambientLight: true }, true) === false, 'reduced motion では無効');
ok(abeAmbientAllowed({}, false) === false, '既定OFF');
ok(abeAmbientAllowed(undefined, false) === false, '設定なしはOFF');

/* 配線 */
const base = read('templates/base.html');
ok(base.indexOf('watch-ambient.js') >= 0
   && base.indexOf('watch-ambient.js') < base.indexOf('watch-hq.js'),
   'ambient は hq より先に読み込む');
const hq = read('templates/static/js/watch/watch-hq.js');
ok(hq.includes('abeCodecOrder(') && hq.includes('abeCodecSupport('),
   'HQ の形式ソートが適応選択を使う');
const watch = read('templates/watch.html');
ok(watch.includes('id="ambientToggle"') && watch.includes('id="codecPrefSelect"'),
   '再生設定にトグルとセレクトがある');
ok(watch.includes('ambient-canvas'), 'アンビエント用CSSがある');
const lib = read('templates/static/js/core/library.js');
ok(lib.includes('ambientLight: false') && lib.includes("codecPref: 'auto'"),
   '既定値は OFF / auto');
ok(src.includes('setInterval(draw, 100)'), '描画は10fps上限');
ok(src.includes("canPlayType('video/mp4; codecs=\"av01.0.08M.08\"') === 'probably'"),
   "AV1 は probably のときだけ対応扱い");

console.log(`test_ambient_codec_v205.mjs: ${passed} passed`);
