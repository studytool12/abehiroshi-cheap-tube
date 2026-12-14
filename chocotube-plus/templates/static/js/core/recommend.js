/* v2.10 ローカル推薦＋透明性＋意図的プリフェッチ（自前実装）
材料は端末内の視聴履歴・登録・お気に入り・検索履歴だけ。
サーバーへ推薦用のデータは送らない。シークレットモード中は並び替えない。 */
function abeRecTokens(s) {
return String(s || '').toLowerCase().split(/[\s　、。・|/\\\-_\[\]()（）「」『』:：;；!！?？]+/)
.map(t => t.trim()).filter(t => t.length >= 2);
}
function abeBuildAffinity(history, subs, favorites, searches) {
const channels = new Map(); const keywords = new Map(); const watched = new Set();
(history || []).slice(0, 200).forEach((h, i) => {
if (!h || typeof h!== 'object') return;
if (h.videoId) watched.add(h.videoId);
const w = i < 20? 3: i < 60? 2: 1;
const key = h.authorId || h.author;
if (key) {
const cur = channels.get(key) || { name: h.author || '', score: 0, count: 0, kinds: new Set()};
cur.score += w; cur.count += 1; cur.kinds.add('history');
if (h.author) cur.name = h.author;
channels.set(key, cur);
}
});
(subs || []).forEach(s => {
if (!s || typeof s!== 'object') return;
const key = s.authorId || s.author; if (!key) return;
const cur = channels.get(key) || { name: s.author || '', score: 0, count: 0, kinds: new Set()};
cur.score += 8; cur.kinds.add('sub'); if (s.author) cur.name = s.author;
channels.set(key, cur);
});
(favorites || []).forEach(f => {
if (!f || typeof f!== 'object') return;
const key = f.authorId || f.author; if (!key) return;
const cur = channels.get(key) || { name: f.author || '', score: 0, count: 0, kinds: new Set()};
cur.score += 4; cur.kinds.add('fav'); if (f.author) cur.name = f.author;
channels.set(key, cur);
});
(searches || []).slice(0, 30).forEach((q, i) => {
abeRecTokens(q).forEach(t => keywords.set(t, (keywords.get(t) || 0) + (i < 10? 2: 1)));
});
return { channels, keywords, watched};
}
function abeScoreRelated(video, affinity) {
if (!video ||!affinity) return { score: 0, reason: ''};
let score = 0; let reason = '';
const ch = affinity.channels.get(video.authorId) || affinity.channels.get(video.author);
if (ch) {
score += Math.min(ch.score, 18);
if (ch.kinds.has('sub')) reason = '登録チャンネル';
else if (ch.kinds.has('fav')) reason = 'お気に入りのチャンネル';
else if (ch.count >= 2) reason = 'よく見るチャンネル';
}
const title = String(video.title || '').toLowerCase();
let kwScore = 0; let kwHit = '';
affinity.keywords.forEach((w, t) => {
if (title.includes(t)) { kwScore += w; if (!kwHit) kwHit = t;}
});
if (kwScore) {
score += Math.min(kwScore * 2, 6);
if (!reason) reason = '検索した「' + kwHit + '」に関連';
}
if (affinity.watched.has(video.videoId)) { score -= 12; reason = '';}
return { score, reason: score > 0? reason: ''};
}
function abeRankRelated(videos, affinity) {
return (videos || []).map((v, i) => {
const r = abeScoreRelated(v, affinity);
return {...v, _recScore: r.score, _recReason: r.reason, _recIndex: i};
}).sort((a, b) => (b._recScore - a._recScore) || (a._recIndex - b._recIndex));
}
function abeAffinitySummary(affinity, limit) {
const n = limit || 8;
const channels = [...affinity.channels.values()]
.filter(c => c.name).sort((a, b) => b.score - a.score).slice(0, n)
.map(c => ({ name: c.name, count: c.count,
kind: c.kinds.has('sub')? '登録': c.kinds.has('fav')? 'お気に入り': 'よく見る'}));
const keywords = [...affinity.keywords.entries()]
.sort((a, b) => b[1] - a[1]).slice(0, n).map(([word]) => word);
return { channels, keywords, watchedCount: affinity.watched.size};
}
function abeLocalAffinity() {
return abeBuildAffinity(
typeof getHistory === 'function'? getHistory(): [],
typeof getSubscriptions === 'function'? getSubscriptions(): [],
typeof getFavorites === 'function'? getFavorites(): [],
typeof getSearchHistory === 'function'? getSearchHistory(): []);
}
function abeRecommendEnabled() {
try {
if (typeof isSecretMode === 'function' && isSecretMode()) return false;
return typeof getSettings!== 'function' || getSettings().localRecommend!== false;
} catch { return true;}
}
/* 意図的プリフェッチ: カードに500ms乗せた／フォーカスした動画だけ、
メタデータを先読みして開くときの待ちを減らす。省データ・低速回線ではしない。 */
const _abePrefetched = new Set();
function abePrefetchAllowed() {
try {
if (typeof getSettings === 'function' && getSettings().hoverPrefetch === false) return false;
const c = navigator.connection;
if (c && (c.saveData || /^(slow-)?2g$/.test(c.effectiveType || ''))) return false;
return!window.matchMedia || window.matchMedia('(pointer: fine)').matches;
} catch { return false;}
}
function abePrefetchVideo(videoId) {
if (!/^[A-Za-z0-9_-]{6,20}$/.test(videoId || '') || _abePrefetched.has(videoId)) return false;
_abePrefetched.add(videoId);
fetch('/api/videoinfo/' + encodeURIComponent(videoId),
{ credentials: 'same-origin', signal: AbortSignal.timeout(8000)}).catch(() => {});
return true;
}
if (typeof document!== 'undefined') {
let hoverTimer = null; let hoverId = '';
const arm = (target) => {
const a = target && target.closest? target.closest('a[href^="/watch?v="]'): null;
if (!a ||!abePrefetchAllowed()) return;
let id = '';
try { id = new URL(a.href, location.href).searchParams.get('v') || '';} catch { return;}
if (!id || id === hoverId) return;
hoverId = id; clearTimeout(hoverTimer);
hoverTimer = setTimeout(() => abePrefetchVideo(id), 500);
};
document.addEventListener('mouseover', e => arm(e.target), { passive: true});
document.addEventListener('focusin', e => arm(e.target));
document.addEventListener('mouseout', e => {
if (e.target && e.target.closest && e.target.closest('a[href^="/watch?v="]')) {
clearTimeout(hoverTimer); hoverId = '';
}
}, { passive: true});
/* ライブラリの透明性パネル */
document.addEventListener('DOMContentLoaded', () => {
const bindSwitch = (id, key) => {
const el = document.getElementById(id);
if (!el || typeof getSettings !== 'function') return;
const sync = () => {
const on = getSettings()[key] !== false;
el.setAttribute('aria-checked', String(on));
el.dataset.state = on ? 'checked' : 'unchecked';
const th = el.querySelector('.switch-thumb');
if (th) th.dataset.state = on ? 'checked' : 'unchecked';
};
el.addEventListener('click', () => {
saveSettings({ ...getSettings(), [key]: getSettings()[key] === false });
sync();
});
sync();
};
bindSwitch('recToggleWatch', 'localRecommend');
bindSwitch('prefetchToggle', 'hoverPrefetch');
const panel = document.getElementById('recPanel');
if (!panel) return;
const body = document.getElementById('recPanelBody');
const toggle = document.getElementById('recToggle');
const render = () => {
const on = abeRecommendEnabled();
if (toggle) {
toggle.setAttribute('aria-checked', String(on));
toggle.dataset.state = on? 'checked': 'unchecked';
const thumb = toggle.querySelector('.switch-thumb');
if (thumb) thumb.dataset.state = on? 'checked': 'unchecked';
}
if (!body) return;
body.innerHTML = '';
const note = document.createElement('p');
note.className = 'rec-note';
note.textContent = '関連動画の並び替えは、この端末の履歴・登録・お気に入り・検索履歴だけで行います。推薦用のデータはサーバーに送りません。';
body.appendChild(note);
const sum = abeAffinitySummary(abeLocalAffinity());
const mk = (label, items) => {
if (!items.length) return;
const row = document.createElement('div'); row.className = 'rec-row';
const lab = document.createElement('span'); lab.className = 'rec-label'; lab.textContent = label;
row.appendChild(lab);
items.forEach(t => {
const chip = document.createElement('span'); chip.className = 'rec-chip'; chip.textContent = t;
row.appendChild(chip);
});
body.appendChild(row);
};
mk('よく見る・登録', sum.channels.map(c => c.name + '（' + c.kind + (c.count? '・' + c.count + '本': '') + '）'));
mk('検索のことば', sum.keywords);
if (!sum.channels.length &&!sum.keywords.length) {
const p = document.createElement('p'); p.className = 'rec-note';
p.textContent = 'まだ材料がありません。動画を見たり検索したりすると、ここに使われる材料が表示されます。';
body.appendChild(p);
}
};
if (toggle) toggle.addEventListener('click', () => {
if (typeof getSettings === 'function' && typeof saveSettings === 'function') {
saveSettings({...getSettings(), localRecommend:!abeRecommendEnabled()});
}
render();
});
render();
});
}
