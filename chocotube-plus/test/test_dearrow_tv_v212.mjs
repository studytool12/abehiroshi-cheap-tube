import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const { pickNext } = require('../templates/static/js/core/tv-mode.js');
let fail = 0;
const check = (n, c) => { console.log((c ? 'PASS ' : 'FAIL ') + n); if (!c) fail++; };
// 2x2 grid
const g = [{x:0,y:0,w:100,h:50},{x:120,y:0,w:100,h:50},{x:0,y:70,w:100,h:50},{x:120,y:70,w:100,h:50}];
check('right', pickNext(g,0,'right')===1);
check('down', pickNext(g,0,'down')===2);
check('left from 1', pickNext(g,1,'left')===0);
check('up from 3', pickNext(g,3,'up')===1);
check('no candidate', pickNext(g,0,'up')===-1);
check('from none', pickNext(g,-1,'down')===0);
check('empty', pickNext([],'down')===-1 || pickNext([],-1,'down')===-1);
// aligned beats nearer diagonal
const d=[{x:0,y:0,w:100,h:50},{x:120,y:200,w:100,h:50},{x:300,y:0,w:100,h:50}];
check('aligned preferred', pickNext(d,0,'right')===2);
console.log(fail+' failures'); process.exit(fail?1:0);
