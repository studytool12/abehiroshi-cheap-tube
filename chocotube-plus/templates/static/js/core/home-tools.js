/* v2.49 ホーム・発見棚強化パック（純粋関数）
   ホームの任意表示棚（最近見たチャンネルの新着／あとで見るの続き／
   保存した検索）の表示設定・並び順と、端末内に既にあるデータ
   （視聴履歴・登録新着キャッシュ・あとで見る・再生位置・保存した検索）
   からの棚の中身の組み立てだけを行う。
   通信・保存・DOM操作はしない。元の配列も変えない。
   棚は既定すべてOFF（ホームの検索専用設計と既定表示を変えない）。
   シークレットモードでは棚を一切出さない。 */

var ABE_HOME_SHELVES = ['recentFresh', 'watchLater', 'savedSearches'];
var ABE_HOME_SHELF_VIDEO_LIMIT = 12;
var ABE_HOME_SHELF_SAVED_LIMIT = 12;
var ABE_HOME_RECENT_CHANNELS = 10;
var ABE_HOME_FRESH_PER_CHANNEL = 3;

function abeHomeNormalizeText(s) {
  var t = String(s == null ? '' : s);
  try { t = t.normalize('NFKC'); } catch (e) {}
  return t.toLowerCase().replace(/[ァ-ヶ]/g, function (c) {
    return String.fromCharCode(c.charCodeAt(0) - 0x60);
  }).replace(/\s+/g, ' ').trim();
}

function _abeHomeLimit(v, fallback) {
  var n = Math.floor(Number(v));
  return Number.isFinite(n) && n > 0 ? n : fallback;
}
function _abeHomeVideoId(v) {
  return (v && typeof v.videoId === 'string'
    && /^[A-Za-z0-9_-]{6,20}$/.test(v.videoId)) ? v.videoId : '';
}

/* 設定（chocotube_settings の homeShelves / homeShelfOrder）を正規化する。
   未知の棚ID・重複は捨て、足りない棚は既定順の末尾に補う。
   ON/OFFは明示的に true のときだけON（既定OFF）。 */
function abeHomeShelfPrefs(settings) {
  var s = (settings && typeof settings === 'object') ? settings : {};
  var rawEnabled = (s.homeShelves && typeof s.homeShelves === 'object')
    ? s.homeShelves : {};
  var enabled = {};
  ABE_HOME_SHELVES.forEach(function (id) { enabled[id] = rawEnabled[id] === true; });
  var order = [];
  (Array.isArray(s.homeShelfOrder) ? s.homeShelfOrder : []).forEach(function (id) {
    if (ABE_HOME_SHELVES.indexOf(id) >= 0 && order.indexOf(id) < 0) order.push(id);
  });
  ABE_HOME_SHELVES.forEach(function (id) {
    if (order.indexOf(id) < 0) order.push(id);
  });
  return { enabled: enabled, order: order };
}

/* 実際に表示する棚IDを表示順で返す。シークレットモードでは空。 */
function abeHomeVisibleShelves(prefs, secretMode) {
  if (secretMode) return [];
  var p = abeHomeShelfPrefs({
    homeShelves: prefs && prefs.enabled,
    homeShelfOrder: prefs && prefs.order,
  });
  return p.order.filter(function (id) { return p.enabled[id]; });
}

/* 棚を上下へ1つ動かす。入れ替え相手は「表示中の棚」の隣だけ
   （非表示の棚を飛び越えて見た目が変わらない移動にしない）。
   端・未知ID・方向不正は元の並びのまま。新しい配列を返す。 */
function abeHomeMoveShelf(order, id, dir, visibleIds) {
  var p = abeHomeShelfPrefs({ homeShelfOrder: order });
  var next = p.order.slice();
  var visible = (Array.isArray(visibleIds) ? visibleIds : next)
    .filter(function (v) { return next.indexOf(v) >= 0; });
  var vi = visible.indexOf(id);
  if (vi < 0 || (dir !== -1 && dir !== 1)) return next;
  var vj = vi + dir;
  if (vj < 0 || vj >= visible.length) return next;
  var i = next.indexOf(id);
  var j = next.indexOf(visible[vj]);
  next[i] = visible[vj];
  next[j] = id;
  return next;
}

/* 最近見たチャンネル（新しい順・最大 maxChannels 件）。
   同じチャンネルは authorId、無ければ正規化した名前で1つにまとめる。 */
function abeHomeRecentChannels(history, maxChannels) {
  var limit = _abeHomeLimit(maxChannels, ABE_HOME_RECENT_CHANNELS);
  var byKey = new Map();
  (Array.isArray(history) ? history : []).forEach(function (h) {
    if (!h || typeof h !== 'object') return;
    var authorId = typeof h.authorId === 'string' ? h.authorId.trim() : '';
    var author = String(h.author || '').trim();
    var nameKey = abeHomeNormalizeText(author);
    if (!authorId && !nameKey) return;
    var key = authorId ? 'id:' + authorId : 'name:' + nameKey;
    var at = Number(h.watchedAt) || 0;
    var cur = byKey.get(key);
    if (!cur) {
      byKey.set(key, { authorId: authorId, author: author, lastWatchedAt: at });
    } else if (at > cur.lastWatchedAt) {
      cur.lastWatchedAt = at;
      if (!cur.author && author) cur.author = author;
    }
  });
  return Array.from(byKey.values())
    .sort(function (a, b) { return b.lastWatchedAt - a.lastWatchedAt; })
    .slice(0, limit);
}

function _abeHomePublishedTs(v) {
  var pub = Number(v && v.published);
  if (!Number.isFinite(pub) || pub <= 0) return 0;
  return pub < 1e12 ? pub * 1000 : pub;
}

/* 「最近見たチャンネルの新着」棚。
   feedItems は登録チャンネルページが取得済みの新着キャッシュ
   （ここでは再取得しない）。最近見たチャンネルの分だけを、視聴済みを
   除いて新しい順に。1チャンネル最大3本で偏りを抑える。 */
function abeHomeFreshShelf(feedItems, history, opts) {
  var o = opts || {};
  if (o.secretMode) return [];
  var limit = _abeHomeLimit(o.limit, ABE_HOME_SHELF_VIDEO_LIMIT);
  var perChannel = _abeHomeLimit(o.perChannel, ABE_HOME_FRESH_PER_CHANNEL);
  var channels = abeHomeRecentChannels(history, o.maxChannels);
  if (!channels.length) return [];
  var ids = new Set();
  var names = new Set();
  channels.forEach(function (c) {
    if (c.authorId) ids.add(c.authorId);
    var n = abeHomeNormalizeText(c.author);
    if (n) names.add(n);
  });
  var watched = new Set();
  (Array.isArray(history) ? history : []).forEach(function (h) {
    var id = _abeHomeVideoId(h);
    if (id) watched.add(id);
  });
  if (o.watchedIds && typeof o.watchedIds.forEach === 'function') {
    o.watchedIds.forEach(function (id) { if (id) watched.add(id); });
  }
  var seen = new Set();
  var picked = [];
  (Array.isArray(feedItems) ? feedItems : []).forEach(function (v, i) {
    var videoId = _abeHomeVideoId(v);
    if (!videoId || seen.has(videoId) || watched.has(videoId)) return;
    var authorId = typeof v.authorId === 'string' ? v.authorId.trim() : '';
    var name = abeHomeNormalizeText(v.author);
    if (!((authorId && ids.has(authorId)) || (name && names.has(name)))) return;
    seen.add(videoId);
    picked.push({ video: v, i: i, ts: _abeHomePublishedTs(v),
                  chan: authorId || name });
  });
  picked.sort(function (a, b) {
    var live = (b.video.liveNow ? 1 : 0) - (a.video.liveNow ? 1 : 0);
    if (live) return live;
    return (b.ts - a.ts) || (a.i - b.i);
  });
  var counts = {};
  var out = [];
  for (var k = 0; k < picked.length && out.length < limit; k++) {
    var p = picked[k];
    counts[p.chan] = (counts[p.chan] || 0) + 1;
    if (counts[p.chan] > perChannel) continue;
    out.push(p.video);
  }
  return out;
}

/* 「あとで見るの続き」棚。
   途中で止めたもの（再生位置あり）を最後に見た順に先へ、残りは
   追加した順（新しい順）。ほぼ見終わった位置は続き扱いしない。
   返り値は元の項目に resumeAt / resumePct を付けた複製。 */
function abeHomeWatchLaterShelf(watchLater, positions, opts) {
  var o = opts || {};
  if (o.secretMode) return [];
  var limit = _abeHomeLimit(o.limit, ABE_HOME_SHELF_VIDEO_LIMIT);
  var pos = (positions && typeof positions === 'object' && !Array.isArray(positions))
    ? positions : {};
  var seen = new Set();
  var items = [];
  (Array.isArray(watchLater) ? watchLater : []).forEach(function (v, i) {
    var videoId = _abeHomeVideoId(v);
    if (!videoId || seen.has(videoId)) return;
    seen.add(videoId);
    var ent = pos[videoId];
    var t = ent && typeof ent === 'object' ? Number(ent.t) || 0 : 0;
    var ts = ent && typeof ent === 'object' ? Number(ent.ts) || 0 : 0;
    var len = Number(v.lengthSeconds) || 0;
    var resumeAt = (t > 5 && !(len > 0 && t >= len - 10)) ? Math.floor(t) : 0;
    var item = Object.assign({}, v, {
      resumeAt: resumeAt,
      resumePct: resumeAt && len > 0
        ? Math.min(100, Math.round(resumeAt / len * 100)) : null,
    });
    items.push({ item: item, i: i, resumeTs: resumeAt ? ts : 0,
                 addedAt: Number(v.addedAt) || 0 });
  });
  items.sort(function (a, b) {
    var aRes = a.item.resumeAt > 0, bRes = b.item.resumeAt > 0;
    if (aRes !== bRes) return aRes ? -1 : 1;
    if (aRes) return (b.resumeTs - a.resumeTs) || (a.i - b.i);
    return (b.addedAt - a.addedAt) || (a.i - b.i);
  });
  return items.slice(0, limit).map(function (x) { return x.item; });
}

/* 「保存した検索」棚。保存順（新しい順）のまま、同じ検索語＋絞り込みの
   重複だけ除く。URL化は呼び出し側（savedSearchUrl）が行う。 */
function abeHomeSavedSearchShelf(saved, limit) {
  var max = _abeHomeLimit(limit, ABE_HOME_SHELF_SAVED_LIMIT);
  var seen = new Set();
  var out = [];
  (Array.isArray(saved) ? saved : []).forEach(function (e) {
    if (out.length >= max || !e || typeof e !== 'object') return;
    var q = String(e.q || '').trim().slice(0, 200);
    if (!q) return;
    var f = (e.filters && typeof e.filters === 'object') ? e.filters : {};
    var sig = abeHomeNormalizeText(q) + ''
      + ['sort_by', 'date', 'duration', 'type', 'features', 'region']
        .map(function (k) { return String(f[k] || ''); }).join('');
    if (seen.has(sig)) return;
    seen.add(sig);
    out.push(e);
  });
  return out;
}
