/** v2.02 外部プロジェクト取り込みの単体テスト（純粋関数を切り出して検証）。
 * 実行: node test/test_external_v202.mjs */
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
let passed = 0;
const ok = (c, m) => { assert.ok(c, m); passed++; };

// 関数定義を切り出して評価する（ファイル全体の副作用を避ける）
function extract(src, startMarker, endMarker) {
  const a = src.indexOf(startMarker);
  const b = src.indexOf(endMarker, a);
  assert.ok(a >= 0 && b > a, `extract ${startMarker}`);
  return src.slice(a, b);
}

// ── pickAutoNext（自動送りフィルタ） ──
const wc = read('templates/static/js/watch/watch-controls.js');
const pickAutoNext = eval(extract(wc, 'function pickAutoNext', '\nfunction instanceHostname') + '; pickAutoNext');
const rel = [
  { videoId: 'cur', lengthSeconds: 60 },
  { videoId: 'long', lengthSeconds: 3600 },
  { videoId: 'short', lengthSeconds: 300 },
  { videoId: 'unknown' },
];
ok(pickAutoNext(rel, {}, [], 'cur').videoId === 'long', '既定は従来どおり先頭（現在動画は除外）');
ok(pickAutoNext(rel, { autoNextMaxMin: 10 }, [], 'cur').videoId === 'short', '10分以下だけ次へ');
ok(pickAutoNext(rel, { autoNextMaxMin: 1 }, [], 'cur') === null, '全滅したら自動送りしない');
ok(pickAutoNext(rel, { autoNextSkipRecent: true }, ['long', 'short', 'x'], 'cur').videoId === 'unknown',
  '直近3件を飛ばす');
ok(pickAutoNext(rel, { autoNextSkipRecent: false }, ['long'], 'cur').videoId === 'long',
  '直近除外OFFなら飛ばさない');
ok(pickAutoNext([], {}, [], 'cur') === null, '関連なしは null');
ok(pickAutoNext(rel, { autoNextMaxMin: 60 }, [], 'cur').videoId === 'long', '上限ちょうどは含む');

// ── extractChapters（チャプター抽出） ──
const wi = read('templates/static/js/watch/watch-info.js');
const formatTs = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const extractChapters = eval(extract(wi, 'function extractChapters', '\nfunction renderChapters') + '; extractChapters');
const desc = ['0:00 オープニング', '1:23 本題', '10:00 まとめ', 'リンク https://example.com'].join('\n');
const ch = extractChapters(desc, 900);
ok(ch.length === 3 && ch[1].secs === 83 && ch[1].title === '本題', '行頭タイムスタンプを抽出');
const desc2 = ['導入 0:00', '中盤 - 2:30', '終盤 1:02:03'].join('\n');
const ch2 = extractChapters(desc2, 0);
ok(ch2.length === 3 && ch2[2].secs === 3723, '行末・h:mm:ss も抽出');
ok(extractChapters('0:00 a\n1:00 b', 0).length === 0, '2件以下はチャプター扱いしない');
ok(extractChapters(desc, 120).length === 0, '尺を超えるものは除外して3件未満なら無効');
ok(extractChapters('', 0).length === 0, '説明文なしは空');
const dup = extractChapters('0:00 a\n0:00 b\n1:00 c\n2:00 d', 0);
ok(dup.length === 3, '同一時刻は重複排除');

// ── feedPerChannel（登録フィード本数スケーリング） ──
const ps = read('templates/static/js/pages/page-subscriptions.js');
const feedPerChannel = eval(extract(ps, 'function feedPerChannel', '\n}\n') + '\n}; feedPerChannel');
ok(feedPerChannel(1) === 30 && feedPerChannel(10) === 30, '10件以下→30本');
ok(feedPerChannel(11) === 10 && feedPerChannel(30) === 10, '30件以下→10本');
ok(feedPerChannel(31) === 5 && feedPerChannel(60) === 5, '60件以下→5本');
ok(feedPerChannel(61) === 3 && feedPerChannel(500) === 3, 'それ以上→3本');
ok(ps.includes('FEED_CHUNK = 5'), '5チャンネル分割');
ok(ps.includes('gen !== _feedGen'), '逐次描画の世代ガード');

// ── 字幕オーバーレイ配線 ──
const wt = read('templates/static/js/watch/watch-transcript.js');
const wh = read('templates/watch.html');
ok(wh.includes('id="captionOverlay"') && wh.includes('id="vcCc"'), '字幕オーバーレイとCCボタン');
ok(wt.includes('chocotube_caption_on') && wt.includes('chocotube_caption_lang'), 'ON/OFFと言語の記憶');
ok(wt.includes('setCaptionLines(lines)'), 'トランスクリプト表示と字幕が同じ行を共有');
ok(wh.includes('id="chapterSection"') && wh.includes('id="chapterMarkers"'), 'チャプター一覧と目印');
ok(wh.includes('id="pbAutoNextMaxMin"') && wh.includes('id="pbAutoNextSkipRecentToggle"'),
  '自動送りフィルタUI');

console.log(`PASS ${passed}件`);
