/** v2.41 操作性・アクセシビリティ強化パック ロジック */
import assert from 'node:assert'; import fs from 'node:fs'; import path from 'node:path'; import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = fs.readFileSync(path.join(root, 'templates/static/js/core/a11y.js'), 'utf8');
let passed = 0; const ok = (c, m) => { assert.ok(c, m); passed++; };

/* UI配線部は document.body が無い環境では何もしない */
const ctx = { console, setTimeout: () => 0, clearTimeout: () => {} };
ctx.window = ctx; ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(src, ctx);
const A = ctx;

/* 正規化: 全角・大小・カタカナ→ひらがな・空白 */
ok(A.abeA11yNormalize('  ＦＵＬＬ　スクリーン ') === 'full すくりーん', 'normalize fullwidth+kana');
ok(A.abeA11yNormalize('ミュート') === 'みゅーと', 'normalize katakana');
ok(A.abeA11yNormalize(null) === '' && A.abeA11yNormalize(undefined) === '', 'normalize null safe');
ok(A.abeA11yTerms('音量　上げる 音量').join() === '音量,上げる,音量', 'terms split');
ok(A.abeA11yTerms('   ').length === 0, 'terms empty');

/* 文字サイズ: 既定は標準=100%（現行表示）、不正値は標準へ */
ok(A.abeNormalizeFontSize('small') === 'small', 'font small');
ok(A.abeNormalizeFontSize('xlarge') === 'xlarge', 'font xlarge');
ok(A.abeNormalizeFontSize('huge') === 'standard', 'font invalid -> standard');
ok(A.abeNormalizeFontSize(null) === 'standard'
  && A.abeNormalizeFontSize(undefined) === 'standard', 'font null -> standard');
ok(A.abeNormalizeFontSize('constructor') === 'standard', 'font prototype key safe');
ok(A.abeFontSizePercent('standard') === 100, 'font standard 100%');
ok(A.abeFontSizePercent('small') === 93.75, 'font small 93.75%');
ok(A.abeFontSizePercent('large') === 112.5, 'font large 112.5%');
ok(A.abeFontSizePercent('xlarge') === 125, 'font xlarge 125%');
ok(A.abeFontSizePercent('bogus') === 100, 'font bogus 100%');
ok(Object.keys(A.ABE_FONT_SIZES).join() === 'small,standard,large,xlarge', 'font keys order');

/* ショートカット絞り込み */
const all = A.ABE_SHORTCUTS;
ok(Array.isArray(all) && all.length >= 20, 'shortcuts list exists');
ok(all.every(i => i.keys && i.label && i.scope), 'shortcuts have keys/label/scope');
ok(A.abeShortcutFilter(all, '').length === all.length, 'filter empty = all');
ok(A.abeShortcutFilter(all, '   ').length === all.length, 'filter blank = all');
const vol = A.abeShortcutFilter(all, '音量');
ok(vol.length === 2 && vol.every(i => i.label.includes('音量')), 'filter volume');
ok(A.abeShortcutFilter(all, 'みゅーと').some(i => i.keys === 'M'), 'filter hiragana matches katakana label');
ok(A.abeShortcutFilter(all, 'ミュート').some(i => i.keys === 'M'), 'filter katakana');
ok(A.abeShortcutFilter(all, 'Ｆ').some(i => i.keys === 'F'), 'filter fullwidth key');
ok(A.abeShortcutFilter(all, '再生 一時停止').some(i => i.keys.includes('Space')), 'filter AND terms');
ok(A.abeShortcutFilter(all, '再生 存在しない語').length === 0, 'filter AND fails');
ok(A.abeShortcutFilter(all, 'ショート').every(i => i.scope === 'ショート'
  || i.label.includes('ショート')), 'filter scope');
ok(A.abeShortcutFilter(null, '音量').length === 0, 'filter null safe');
ok(A.abeShortcutFilter([null, { keys: 'X', label: 'テスト', scope: '全体' }], 'テスト').length === 1,
  'filter skips null items');
const copy = A.abeShortcutFilter(all, '');
copy.pop();
ok(all.length === A.ABE_SHORTCUTS.length && copy.length === all.length - 1,
  'filter returns a copy');

/* フォーカストラップ位置 */
ok(A.abeFocusTrapIndex(3, 0, false) === 1, 'trap next');
ok(A.abeFocusTrapIndex(3, 2, false) === 0, 'trap wraps forward');
ok(A.abeFocusTrapIndex(3, 0, true) === 2, 'trap wraps backward');
ok(A.abeFocusTrapIndex(3, 2, true) === 1, 'trap prev');
ok(A.abeFocusTrapIndex(3, -1, false) === 0, 'trap enter from outside');
ok(A.abeFocusTrapIndex(3, -1, true) === 2, 'trap enter backward from outside');
ok(A.abeFocusTrapIndex(3, 99, false) === 0, 'trap out of range');
ok(A.abeFocusTrapIndex(1, 0, false) === 0, 'trap single');
ok(A.abeFocusTrapIndex(0, 0, false) === -1, 'trap empty');
ok(A.abeFocusTrapIndex('x', 0, false) === -1, 'trap invalid count');

console.log(`test_a11y_v241.mjs: ${passed} passed`);
