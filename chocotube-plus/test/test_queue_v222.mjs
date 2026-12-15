/* v2.22 シャッフル/リピート・t=開始位置の単体テスト */
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { pass++; } else { fail++; console.log('FAIL', name); }
}

const pl = readFileSync('templates/static/js/watch/watch-playlist.js', 'utf8');
const pw = readFileSync('templates/static/js/watch/page-watch.js', 'utf8');
const ctx = vm.createContext({ console, URLSearchParams });
/* 純粋関数だけを切り出して評価する（DOM依存部は実行しない） */
const plFn = pl.slice(pl.indexOf('function plNextIndex'), pl.indexOf('function _plPrefs'));
const tFn = pw.slice(pw.indexOf('function parseStartTimeParam'), pw.indexOf('function getSavedPosition'));
vm.runInContext(plFn + '\n' + tFn, ctx);
const { plNextIndex, parseStartTimeParam } = ctx;

/* 通常進行 */
check('next', plNextIndex(5, 1, false, 'off') === 2);
check('end off', plNextIndex(5, 4, false, 'off') === -1);
check('end repeat all wraps', plNextIndex(5, 4, false, 'all') === 0);
check('repeat one stays', plNextIndex(5, 2, false, 'one') === 2);
check('repeat one beats shuffle', plNextIndex(5, 2, true, 'one') === 2);
check('empty', plNextIndex(0, 0, false, 'all') === -1);
check('single shuffle falls through to repeat', plNextIndex(1, 0, true, 'all') === 0);
check('single shuffle off ends', plNextIndex(1, 0, true, 'off') === -1);
/* シャッフルは現在以外・範囲内 */
for (const r of [0, 0.25, 0.5, 0.99]) {
  const n = plNextIndex(5, 2, true, 'off', () => r);
  check(`shuffle r=${r}`, n >= 0 && n < 5 && n !== 2);
}
check('shuffle rand0 picks first other', plNextIndex(5, 2, true, 'off', () => 0) === 0);
check('shuffle at 0 never repeats', plNextIndex(3, 0, true, 'off', () => 0) === 1);

/* t= 解析 */
check('t seconds', parseStartTimeParam('?v=x&t=90') === 90);
check('t 1m30s', parseStartTimeParam('?t=1m30s') === 90);
check('t 1h2m3s', parseStartTimeParam('?t=1h2m3s') === 3723);
check('t 2m', parseStartTimeParam('?t=2m') === 120);
check('t none', parseStartTimeParam('?v=x') === 0);
check('t garbage', parseStartTimeParam('?t=abc') === 0);
check('t negative', parseStartTimeParam('?t=-5') === 0);
check('t empty', parseStartTimeParam('') === 0);

console.log(`test_queue_v222.mjs: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
