// v2.04 チャンネル／キーワードブロッカーの単体テスト
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

// localStorage スタブ
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
};

const src = readFileSync(new URL('../templates/static/js/core/blocker.js', import.meta.url), 'utf8');
const mod = { exports: {} };
new Function('module', 'exports', 'window', src)(mod, mod.exports, undefined);
const B = mod.exports;

let passed = 0;
function ok(cond, msg) { assert.ok(cond, msg); passed++; }

// 空のときは何も隠さない
ok(B.isBlocked({ title: 'test', author: 'A', authorId: 'UCx' }) === false, 'empty blocks nothing');
ok(B.isBlocked(null) === false, 'null safe');
ok(B.isBlocked('str') === false, 'non-object safe');

// キーワード（大小文字無視・部分一致）
B.addKeyword('Spoiler');
ok(B.isBlocked({ title: 'big SPOILER here' }) === true, 'keyword case-insensitive');
ok(B.isBlocked({ title: 'normal video' }) === false, 'keyword non-match');
B.addKeyword('spoiler'); // 重複は増えない
ok(B.load().keywords.length === 1, 'keyword dedupe');

// チャンネルID一致
B.addChannel('UC1234567890123456789012', '');
ok(B.isBlocked({ title: 'x', authorId: 'UC1234567890123456789012' }) === true, 'channel id match');
ok(B.isBlocked({ title: 'x', authorId: 'UCother' }) === false, 'channel id non-match');

// チャンネル名一致（完全一致・大小文字無視、部分一致では隠さない）
B.addChannel('', 'Bad Channel');
ok(B.isBlocked({ title: 'x', author: 'bad channel' }) === true, 'channel name match');
ok(B.isBlocked({ title: 'x', author: 'Bad Channel Fan' }) === false, 'channel name partial no match');

// 解除
B.removeKeyword(0);
ok(B.isBlocked({ title: 'spoiler' }) === false, 'keyword removed');
B.removeChannel(0);
B.removeChannel(0);
ok(B.load().channels.length === 0, 'channels removed');

// sanitize: 不正データ・上限・切り詰め
const s = B.sanitize({ channels: [{ id: 'UCa', name: 'A' }, { id: 'UCa', name: 'A' }, null, {}], keywords: ['x', 'X', '', 123] });
ok(s.channels.length === 1, 'sanitize channel dedupe');
ok(s.keywords.length === 2, 'sanitize keywords');
ok(B.sanitize(null).channels.length === 0, 'sanitize null');
ok(B.sanitize('junk').keywords.length === 0, 'sanitize junk');

// 永続化
B.addKeyword('persisted');
ok(JSON.parse(store.get('abe_blocker_v1')).keywords.includes('persisted'), 'persisted to localStorage');

console.log(`test_external_v204.mjs: ${passed} passed`);
