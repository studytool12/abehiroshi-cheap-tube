// v2.04: チャンネル／キーワードブロッカー（SkyTube / BravePipe の仕様を参考に自前実装）
// 見たくないチャンネル・キーワードを含む動画を、検索・トレンド・登録・関連などの
// カード一覧から端末内だけで消す。サーバーへは送らない（localStorage完結・帯域ゼロ）。
(function () {
  var KEY = 'abe_blocker_v1';
  var cache = null;

  function normalize(s) {
    return String(s == null ? '' : s).trim().toLowerCase();
  }

  function sanitize(raw) {
    var out = { channels: [], keywords: [] };
    if (!raw || typeof raw !== 'object') return out;
    if (Array.isArray(raw.channels)) {
      raw.channels.forEach(function (c) {
        if (!c || typeof c !== 'object') return;
        var id = String(c.id || '').trim().slice(0, 64);
        var name = String(c.name || '').trim().slice(0, 120);
        if (!id && !name) return;
        if (out.channels.length >= 200) return;
        var dup = out.channels.some(function (x) {
          return (id && x.id === id) || (name && normalize(x.name) === normalize(name));
        });
        if (!dup) out.channels.push({ id: id, name: name });
      });
    }
    if (Array.isArray(raw.keywords)) {
      raw.keywords.forEach(function (k) {
        var kw = String(k || '').trim().slice(0, 80);
        if (!kw || out.keywords.length >= 200) return;
        if (!out.keywords.some(function (x) { return normalize(x) === normalize(kw); })) {
          out.keywords.push(kw);
        }
      });
    }
    return out;
  }

  function load() {
    if (cache) return cache;
    try {
      cache = sanitize(JSON.parse(localStorage.getItem(KEY) || 'null'));
    } catch (e) {
      cache = { channels: [], keywords: [] };
    }
    return cache;
  }

  function save(data) {
    cache = sanitize(data);
    try { localStorage.setItem(KEY, JSON.stringify(cache)); } catch (e) {}
    return cache;
  }

  function isBlocked(video) {
    if (!video || typeof video !== 'object') return false;
    var data = load();
    if (!data.channels.length && !data.keywords.length) return false;
    var authorId = String(video.authorId || '').trim();
    var author = normalize(video.author);
    for (var i = 0; i < data.channels.length; i++) {
      var c = data.channels[i];
      if (c.id && authorId && c.id === authorId) return true;
      if (c.name && author && normalize(c.name) === author) return true;
    }
    var title = normalize(video.title);
    if (title) {
      for (var j = 0; j < data.keywords.length; j++) {
        if (title.indexOf(normalize(data.keywords[j])) !== -1) return true;
      }
    }
    return false;
  }

  function addChannel(id, name) {
    var data = load();
    data.channels.push({ id: String(id || '').trim(), name: String(name || '').trim() });
    return save(data);
  }

  function removeChannel(index) {
    var data = load();
    data.channels.splice(index, 1);
    return save(data);
  }

  /* v2.48: チャンネルページのブロック/解除導線用。ID一致を優先し、
     IDが無い登録は名前一致で判定する（isBlocked と同じ規則）。 */
  function isChannelBlocked(id, name) {
    var cid = String(id || '').trim();
    var cname = normalize(name);
    if (!cid && !cname) return false;
    return load().channels.some(function (c) {
      return (cid && c.id === cid) || (cname && normalize(c.name) === cname);
    });
  }

  function removeChannelById(id, name) {
    var cid = String(id || '').trim();
    var cname = normalize(name);
    var data = load();
    var before = data.channels.length;
    data.channels = data.channels.filter(function (c) {
      return !((cid && c.id === cid) || (cname && normalize(c.name) === cname));
    });
    if (data.channels.length !== before) save(data);
    return before - data.channels.length;
  }

  function addKeyword(keyword) {
    var data = load();
    data.keywords.push(String(keyword || '').trim());
    return save(data);
  }

  function removeKeyword(index) {
    var data = load();
    data.keywords.splice(index, 1);
    return save(data);
  }

  function hiddenCard() {
    var el = document.createElement('div');
    el.className = 'blocked-card-hidden';
    el.hidden = true;
    el.setAttribute('aria-hidden', 'true');
    return el;
  }

  var api = {
    load: load,
    save: save,
    sanitize: sanitize,
    isBlocked: isBlocked,
    addChannel: addChannel,
    removeChannel: removeChannel,
    isChannelBlocked: isChannelBlocked,
    removeChannelById: removeChannelById,
    addKeyword: addKeyword,
    removeKeyword: removeKeyword,
    hiddenCard: hiddenCard,
  };

  if (typeof window !== 'undefined') window.AbeBlocker = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
