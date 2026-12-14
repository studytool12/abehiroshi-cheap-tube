/** v2.09 完全バックアップ / OPML / FreeTube・NewPipe取り込み */
import assert from 'node:assert'; import fs from 'node:fs'; import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
let passed = 0; const ok = (c,m)=>{assert.ok(c,m);passed++;};
const src = read('templates/static/js/core/library.js');
const a = src.indexOf('const BACKUP_PREF_KEYS');
const b = src.indexOf('function exportLibrary()');
assert.ok(a>=0 && b>a);
const { buildOpmlSubscriptions, parseOpmlSubscriptions, normalizeImportedSubscriptions,
  sanitizeImportedSettings, sanitizeImportedPrefs } =
  eval(src.slice(a,b)+'; ({buildOpmlSubscriptions,parseOpmlSubscriptions,normalizeImportedSubscriptions,sanitizeImportedSettings,sanitizeImportedPrefs})');
const UC1='UC'+'a'.repeat(22), UC2='UC'+'b'.repeat(22);
// OPML build: escape + skip invalid
const opml = buildOpmlSubscriptions([{authorId:UC1,author:'A & <B>'},{authorId:'junk',author:'x'}]);
ok(opml.includes('channel_id='+UC1) && opml.includes('A &amp; &lt;B&gt;'),'opml build escape');
ok(!opml.includes('junk'),'opml skips invalid id');
// OPML parse: youtube feed, htmlUrl only, dedupe, entities
const parsed = parseOpmlSubscriptions(`<opml><body>
<outline text="Chan &amp; One" xmlUrl="https://www.youtube.com/feeds/videos.xml?channel_id=${UC1}"/>
<outline title='Two' htmlUrl='https://www.youtube.com/channel/${UC2}'/>
<outline text="dup" xmlUrl="https://www.youtube.com/feeds/videos.xml?channel_id=${UC1}"/>
<outline text="folder"/></body></opml>`);
ok(parsed.length===2 && parsed[0].author==='Chan & One' && parsed[1].authorId===UC2,'opml parse+dedupe');
ok(parseOpmlSubscriptions('not xml').length===0,'opml junk empty');
// roundtrip
ok(parseOpmlSubscriptions(opml)[0].author==='A & <B>','opml roundtrip');
// FreeTube / NewPipe / own / array
ok(normalizeImportedSubscriptions({subscriptions:[{id:UC1,name:'FT'}]})[0].author==='FT','freetube shape');
ok(normalizeImportedSubscriptions({subscriptions:[{url:'https://www.youtube.com/channel/'+UC2,name:'NP',service_id:0}]})[0].authorId===UC2,'newpipe shape');
ok(normalizeImportedSubscriptions([{authorId:UC1,author:'Own'}]).length===1,'array shape');
ok(normalizeImportedSubscriptions({subscriptions:[{id:'bad'},{id:UC1},{id:UC1}]}).length===1,'invalid+dedupe');
ok(normalizeImportedSubscriptions(null).length===0,'null safe');
// settings sanitize: type match, unknown dropped, nested bools
const s = sanitizeImportedSettings({loop:true,defaultSpeed:'fast',evil:1,titleDisguiseCustom:'x'.repeat(300),
  sponsorBlockCats:{sponsor:false,hack:true,intro:'yes'}},
  {loop:false,defaultSpeed:1,titleDisguiseCustom:'',sponsorBlockCats:{sponsor:true,intro:false}});
ok(s.loop===true && !('defaultSpeed' in s) && !('evil' in s),'settings types+unknown');
ok(s.titleDisguiseCustom.length===200,'settings string cap');
ok(s.sponsorBlockCats.sponsor===false && s.sponsorBlockCats.intro===false && !('hack' in s.sponsorBlockCats),'settings nested');
// prefs sanitize
const p = sanitizeImportedPrefs({'ui-theme':'ember','abe_pref_quality':'720','abeCommentSort':'new','evil':'x'});
ok(p['ui-theme']==='ember' && p.abe_pref_quality==='720' && !('evil' in p),'prefs allowlist');
ok(!('ui-theme' in sanitizeImportedPrefs({'ui-theme':'light'})) ,'prefs theme validated');
ok(Object.keys(sanitizeImportedPrefs({'abe_pref_speed':'1;alert(1)'})) .length===0,'prefs charset');
// wiring
ok(src.includes('version: 3') && src.includes('searchHistory: getSearchHistory()')
  && src.includes('blocker,') && src.includes('prefs'),'export v3 fields');
ok(src.includes("text.trimStart().startsWith('<')"),'import opml branch');
ok(src.includes("typeof x === 'string' && x.trim()"),'search history string filter fix');
const html = read('templates/settings.html');
ok(html.includes('opmlExportBtn') && html.includes('.opml'),'settings opml ui');
const ps = read('templates/static/js/pages/page-settings.js');
ok(ps.includes('exportOpml()'),'settings opml wiring');
console.log(`test_backup_v209.mjs: ${passed} passed`);
