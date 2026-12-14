/** v2.03 SponsorBlock 連携の単体テスト（純粋関数を切り出して検証）。
 * 実行: node test/test_sponsorblock_v203.mjs */
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
let passed = 0;
const ok = (c, m) => { assert.ok(c, m); passed++; };

const src = read('templates/static/js/watch/watch-sponsorblock.js');
const a = src.indexOf('const SB_CATEGORY_META');
const b = src.indexOf('/* ── ランタイム');
assert.ok(a >= 0 && b > a, 'extract pure part');
const { sbDefaultCats, sbResolveSettings, sbEnabledSegments,
        sbFindActiveSegment, sbCategoryLabel } =
  eval(src.slice(a, b) +
       '; ({ sbDefaultCats, sbResolveSettings, sbEnabledSegments,' +
       ' sbFindActiveSegment, sbCategoryLabel })');

/* 既定値 */
const d = sbDefaultCats();
ok(d.sponsor === true && d.selfpromo === true, '既定はスポンサー+自己宣伝ON');
ok(d.intro === false && d.outro === false && d.filler === false,
   '既定は他カテゴリOFF');

/* 設定の正規化 */
ok(sbResolveSettings(undefined).enabled === true, '未設定は有効');
ok(sbResolveSettings({ sponsorBlock: false }).enabled === false, 'マスターOFF');
const partial = sbResolveSettings({ sponsorBlockCats: { intro: true } });
ok(partial.cats.intro === true && partial.cats.sponsor === true,
   '部分保存でも既定で補完');
const off = sbResolveSettings({ sponsorBlockCats: { sponsor: false } });
ok(off.cats.sponsor === false && off.cats.selfpromo === true,
   '個別OFFが効く');

/* 区間フィルタ */
const segs = [
  { start: 10, end: 40, category: 'sponsor', actionType: 'skip', uuid: 'a' },
  { start: 50, end: 55, category: 'intro', actionType: 'skip', uuid: 'b' },
  { start: 60, end: 70, category: 'selfpromo', actionType: 'mute', uuid: 'c' },
  { start: 80, end: 90, category: 'bogus', actionType: 'skip', uuid: 'd' },
];
ok(sbEnabledSegments(segs, {}).map(s => s.uuid).join() === 'a,c',
   '既定カテゴリだけ残る');
ok(sbEnabledSegments(segs, { sponsorBlock: false }).length === 0,
   'マスターOFFで全て無効');
ok(sbEnabledSegments(segs,
     { sponsorBlockCats: { intro: true } }).map(s => s.uuid).join() === 'a,b,c',
   'イントロ追加で残る');
ok(sbEnabledSegments(null, {}).length === 0, 'null 区間でも落ちない');

/* アクティブ区間判定 */
const active = sbEnabledSegments(segs, {});
ok(sbFindActiveSegment(active, 9.9, new Set()) === null, '区間前は null');
ok(sbFindActiveSegment(active, 10, new Set()).uuid === 'a', '開始ちょうどで対象');
ok(sbFindActiveSegment(active, 39.9, new Set()).uuid === 'a', '区間内は対象');
ok(sbFindActiveSegment(active, 39.99, new Set()) === null, '末尾直前は対象外');
ok(sbFindActiveSegment(active, 65, new Set()).uuid === 'c', 'mute 区間も対象');
ok(sbFindActiveSegment(active, 20, new Set(['a'])) === null,
   '元に戻した区間は再スキップしない');
const poi = [{ start: 100, end: 100, category: 'poi_highlight',
               actionType: 'poi', uuid: 'p' }];
ok(sbFindActiveSegment(poi, 100, new Set()) === null, 'poi はスキップ対象外');

ok(sbCategoryLabel('sponsor') === 'スポンサー', 'ラベル変換');
ok(sbCategoryLabel('nope') === 'nope', '未知カテゴリはそのまま');

console.log(`ALL PASS (${passed})`);
