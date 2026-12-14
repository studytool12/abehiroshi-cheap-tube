// v1.92: 単一取得元(sia/rapidapi/zernio)失敗時に fetchAutoRace へ
// フォールバックすることの静的回帰テスト。
import { readFileSync } from 'node:fs';
const src = readFileSync(new URL('../templates/static/js/watch/watch-controls.js', import.meta.url), 'utf8');
let pass = 0, fail = 0;
for (const name of ['rapidapi', 'zernio', 'sia']) {
  const re = new RegExp(`src === '${name}'[^\\n]*\\.catch\\(\\(\\) => fetchAutoRace\\(videoId, invPath\\)\\)`);
  if (re.test(src)) { pass++; } else { fail++; console.log('FAIL', name); }
}
// companion / invidious の既存フォールバックが残っていること
if (/src === 'companion'.*catch\(\(\) => fetchAutoRace/.test(src)) pass++; else { fail++; console.log('FAIL companion'); }
console.log(`v192 fallback test: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
