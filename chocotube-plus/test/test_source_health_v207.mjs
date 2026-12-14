/** v2.07 取得元の失敗記憶 */
import assert from 'node:assert'; import fs from 'node:fs'; import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
let passed = 0; const ok = (c,m)=>{assert.ok(c,m);passed++;};
const store = {};
globalThis.localStorage = { getItem:k=>store[k]??null, setItem:(k,v)=>{store[k]=v;} };
const src = read('templates/static/js/watch/watch-controls.js');
const a = src.indexOf('const SOURCE_HEALTH_KEY');
const b = src.indexOf('async function fetchAutoRace');
assert.ok(a>=0 && b>a);
const { recordSourceFailure, recordSourceSuccess, pickRaceSources } =
  eval(src.slice(a,b)+'; ({recordSourceFailure,recordSourceSuccess,pickRaceSources})');
const names=['inv','rapid','sia','alt'];
ok(pickRaceSources(names,1000).length===4,'all active initially');
recordSourceFailure('sia',1000);
ok(!pickRaceSources(names,2000).includes('sia'),'failed source cooling');
ok(pickRaceSources(names,1000+91000).includes('sia'),'recovers after 90s');
recordSourceFailure('sia',200000); // 2nd consecutive: 180s
ok(!pickRaceSources(names,200000+100000).includes('sia'),'backoff doubles');
recordSourceSuccess('sia');
ok(pickRaceSources(names,200001).includes('sia'),'success clears');
for (const n of names) recordSourceFailure(n,300000);
ok(pickRaceSources(names,300001).length===4,'all cooling -> try all');
ok(src.includes("e.name !== 'AbortError'"),'abort not counted');
ok(src.includes('pickRaceSources([..._entries.map'),'race uses picker');
ok(read('templates/static/js/watch/watch-playlist.js').includes('_invalidateAutoRaceCache(videoId)'),'reloadAll invalidates');
console.log(`test_source_health_v207.mjs: ${passed} passed`);
