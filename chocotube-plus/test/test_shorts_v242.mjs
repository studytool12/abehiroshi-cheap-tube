/** v2.42 ショート視聴強化パック ロジック */
import assert from 'node:assert'; import fs from 'node:fs'; import path from 'node:path'; import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = fs.readFileSync(path.join(root, 'templates/static/js/pages/page-shorts.js'), 'utf8');
let passed = 0; const ok = (c, m) => { assert.ok(c, m); passed++; };

/* UI配線部は document が無い環境では何もしない（純粋関数だけ読める） */
const store = new Map();
const ctx = { console, setTimeout: () => 0, clearTimeout: () => {},
  localStorage: { getItem: k => store.has(k) ? store.get(k) : null,
                  setItem: (k, v) => store.set(k, String(v)),
                  removeItem: k => store.delete(k) } };
ctx.window = ctx; ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(src, ctx);
const A = ctx;

/* 速度: 1x→1.5x→2x→1x、不正値は1x */
ok(A.ABE_SHORTS_SPEEDS.join() === '1,1.5,2', 'speeds list');
ok(A.abeShortsNormalizeSpeed('1.5') === 1.5, 'speed from storage string');
ok(A.abeShortsNormalizeSpeed(3) === 1 && A.abeShortsNormalizeSpeed(null) === 1
   && A.abeShortsNormalizeSpeed('x') === 1, 'speed invalid -> 1');
ok(A.abeShortsNextSpeed(1) === 1.5 && A.abeShortsNextSpeed(1.5) === 2
   && A.abeShortsNextSpeed(2) === 1 && A.abeShortsNextSpeed(9) === 1.5, 'speed cycle');
ok(A.abeShortsSpeedLabel(1) === '1x' && A.abeShortsSpeedLabel(1.5) === '1.5x'
   && A.abeShortsSpeedLabel(2) === '2x', 'speed labels');

/* 保存ペイロード: 既存ライブラリ形・切り詰め・不正ID拒否 */
const meta = { title: 't'.repeat(400), author: 'chan', authorId: 'UCabcdefghijklmnopqrstuv',
  authorThumbnails: [1,2,3,4,5], videoThumbnails: [{url:'u'}], lengthSeconds: '42',
  viewCount: 10, publishedText: '1 day ago' };
const pay = A.abeShortsSavePayload(meta, 'abcdefghijk');
ok(pay.videoId === 'abcdefghijk' && pay.title.length === 300, 'payload title capped');
ok(pay.author === 'chan' && pay.authorId === meta.authorId, 'payload author');
ok(pay.authorThumbnails.length === 4 && pay.lengthSeconds === 42, 'payload thumbs/length');
ok(A.abeShortsSavePayload(null, 'abcdefghijk').title === '', 'payload meta null safe');
ok(A.abeShortsSavePayload(meta, 'bad id!') === null
   && A.abeShortsSavePayload(meta, '') === null
   && A.abeShortsSavePayload(meta, null) === null, 'payload invalid id rejected');

/* 共有URL */
ok(A.abeShortsShareUrl('https://example.com/', 'abcdefghijk')
   === 'https://example.com/shorts/abcdefghijk', 'share url');
ok(A.abeShortsShareUrl('https://example.com', 'bad!') === '', 'share url invalid id');

/* 続きから: 作成・復元・期限・重複除去・位置 */
const now = 1700000000000;
const entry = A.abeShortsMakeResume(meta, 'bbbbbbbbbbb',
  ['aaaaaaaaaaa', 'bbbbbbbbbbb', 'bbbbbbbbbbb', 'bad!', 'ccccccccccc'], 1, now);
ok(entry.idx === 1 && entry.queueIds.join() === 'aaaaaaaaaaa,bbbbbbbbbbb,ccccccccccc',
   'resume dedupe/filter/idx');
const back = A.abeShortsParseResume(JSON.stringify(entry), now + 1000);
ok(back && back.videoId === 'bbbbbbbbbbb' && back.idx === 1 && back.title.length === 300,
   'resume roundtrip');
ok(A.abeShortsParseResume(JSON.stringify(entry), now + A.ABE_SHORTS_RESUME_TTL + 1) === null,
   'resume expired');
ok(A.abeShortsParseResume(JSON.stringify({ ...entry, ts: now + 3600e3 }), now) === null,
   'resume future ts rejected');
ok(A.abeShortsParseResume('not json', now) === null
   && A.abeShortsParseResume(null, now) === null
   && A.abeShortsParseResume('{"videoId":"bad!","ts":' + now + '}', now) === null,
   'resume garbage rejected');
const solo = A.abeShortsMakeResume(null, 'ddddddddddd', [], 5, now);
ok(solo.queueIds.join() === 'ddddddddddd' && solo.idx === 0, 'resume solo queue');
const many = A.abeShortsMakeResume(null, 'aaaaaaaaaaa',
  Array.from({length: 80}, (_, i) => 'vid' + String(i).padStart(8, '0')), 0, now);
ok(many.queueIds.length === 50, 'resume queue capped at 50');

/* 興味なし判定: ID一致・名前一致（大小無視）・不明は残す */
const channels = [{ id: 'UCabcdefghijklmnopqrstuv', name: 'Chan' }, { id: '', name: 'Other' }];
ok(A.abeShortsIsBlockedChannel({ authorId: 'UCabcdefghijklmnopqrstuv' }, channels), 'blocked by id');
ok(A.abeShortsIsBlockedChannel({ author: 'chan' }, channels), 'blocked by name ci');
ok(A.abeShortsIsBlockedChannel({ author: 'OTHER' }, channels), 'blocked by name only');
ok(!A.abeShortsIsBlockedChannel({ authorId: 'UCzzzzzzzzzzzzzzzzzzzzzz', author: 'zzz' }, channels),
   'not blocked');
ok(!A.abeShortsIsBlockedChannel(null, channels)
   && !A.abeShortsIsBlockedChannel({}, channels)
   && !A.abeShortsIsBlockedChannel({ author: 'chan' }, []), 'blocked null/empty safe');

const queue = [
  { videoId: 'aaaaaaaaaaa', meta: { authorId: 'UCabcdefghijklmnopqrstuv', author: 'Chan' } },
  { videoId: 'bbbbbbbbbbb', meta: { authorId: 'UCzzzzzzzzzzzzzzzzzzzzzz', author: 'zzz' } },
  { videoId: 'ccccccccccc', meta: null },
];
ok(A.abeShortsFilterQueue(queue, channels, null).map(q => q.videoId).join()
   === 'bbbbbbbbbbb,ccccccccccc', 'filter queue drops blocked, keeps unknown');
ok(A.abeShortsFilterQueue(queue, channels, 'aaaaaaaaaaa').length === 3,
   'filter queue keeps explicit video');
ok(A.abeShortsFilterQueue(queue, [], null).length === 3, 'filter queue no channels = same');
ok(A.abeShortsFilterQueue(null, channels, null).length === 0, 'filter queue null safe');

/* 既存ブロッカーとの統合: addChannel した形をそのまま判定に使える */
const blockerSrc = fs.readFileSync(
  path.join(root, 'templates/static/js/core/blocker.js'), 'utf8');
vm.runInContext(blockerSrc, ctx);
A.AbeBlocker.addChannel('UCabcdefghijklmnopqrstuv', 'Chan');
const saved = A.AbeBlocker.load().channels;
ok(saved.length === 1 && A.abeShortsIsBlockedChannel({ authorId: 'UCabcdefghijklmnopqrstuv' }, saved),
   'blocker integration');
ok(JSON.parse(store.get('abe_blocker_v1')).channels.length === 1,
   'blocker persisted for settings unblock UI');

console.log('test_shorts_v242.mjs: ' + passed + ' passed');
