/* v2.50 再生まわり総仕上げパック（純粋関数）
   スリープタイマー（動画終了時・フェードアウト）／再生速度・音量の
   動画別・チャンネル別記憶／シークプレビュー（チャプター名・残り時間）／
   ダブルタップシーク秒数／ミュート状態の復元の判定だけを行う。
   通信・保存・DOM操作はしない。元のオブジェクトも変えない。
   速度・音量の記憶は設定でONにしたときだけ使う（既定OFF）。
   音量の正規化（Web Audio 経由）は CORS で無音になる危険があるため
   行わず、記憶と復元で代替する。 */

var ABE_SLEEP_MINUTES = [15, 30, 60];
var ABE_SLEEP_FADE_MS = 3000;
var ABE_DOUBLE_TAP_SECS = [5, 10, 15, 30];
var ABE_PLAYBACK_MEMORY_MAX = 200;

/* スリープ設定の正規化: 0=オフ / 15 / 30 / 60 / 'end'=動画終了時。
   文字列の数字・未知値はオフに倒す（壊れた値で勝手に止めない）。 */
function abeSleepNormalizeMode(v) {
  if (v === 'end') return 'end';
  var n = Number(v);
  return ABE_SLEEP_MINUTES.indexOf(n) >= 0 ? n : 0;
}
function abeSleepIsEndMode(v) { return abeSleepNormalizeMode(v) === 'end'; }

/* 残り時間の表示（分:秒、1時間以上は時:分:秒）。負値は 0:00。 */
function abeSleepRemainingText(remainMs) {
  var ms = Number(remainMs);
  if (!Number.isFinite(ms) || ms < 0) ms = 0;
  var totalSec = Math.ceil(ms / 1000);
  var h = Math.floor(totalSec / 3600);
  var m = Math.floor((totalSec % 3600) / 60);
  var s = totalSec % 60;
  var ss = String(s).padStart(2, '0');
  if (h > 0) return h + ':' + String(m).padStart(2, '0') + ':' + ss;
  return m + ':' + ss;
}

/* フェードアウト中の音量。開始音量から fadeMs かけて線形に 0 へ。
   経過が負なら開始音量、fadeMs 以上なら 0。 */
function abeSleepFadeVolume(startVol, elapsedMs, fadeMs) {
  var start = Number(startVol);
  if (!Number.isFinite(start)) start = 0;
  start = Math.min(1, Math.max(0, start));
  var fade = Number(fadeMs);
  if (!Number.isFinite(fade) || fade <= 0) fade = ABE_SLEEP_FADE_MS;
  var elapsed = Number(elapsedMs);
  if (!Number.isFinite(elapsed) || elapsed <= 0) return start;
  if (elapsed >= fade) return 0;
  return Math.round(start * (1 - elapsed / fade) * 1000) / 1000;
}

/* ダブルタップ左右シークの秒数（5/10/15/30、既定10）。 */
function abeDoubleTapSeekSeconds(v) {
  var n = Number(v);
  return ABE_DOUBLE_TAP_SECS.indexOf(n) >= 0 ? n : 10;
}
/* タップ位置の左右判定: 左1/3=戻る、右1/3=進む、中央=null（再生/停止に任せる）。 */
function abeDoubleTapSide(x, width) {
  var px = Number(x), w = Number(width);
  if (!Number.isFinite(px) || !Number.isFinite(w) || w <= 0) return null;
  var ratio = px / w;
  if (ratio < 1 / 3) return 'left';
  if (ratio > 2 / 3) return 'right';
  return null;
}

/* ===== 速度・音量の動画別／チャンネル別記憶 =====
   保存形: { videos: {videoId: {value, ts}}, channels: {channelId: {value, ts}} }
   動画別の記録がチャンネル別より優先。件数は各200件まで（古い順に落とす）。 */
function _abePlaybackValidVideoId(v) {
  return typeof v === 'string' && /^[A-Za-z0-9_-]{6,20}$/.test(v);
}
function _abePlaybackValidChannelId(v) {
  return typeof v === 'string' && /^[A-Za-z0-9_-]{6,64}$/.test(v.trim())
    ? v.trim() : '';
}
function abeNormalizeSpeedValue(v) {
  var n = Number(v);
  if (!Number.isFinite(n) || n < 0.25 || n > 4) return null;
  return Math.round(n * 20) / 20;
}
function abeNormalizeVolumeValue(v) {
  if (!v || typeof v !== 'object') return null;
  var vol = Number(v.vol);
  if (!Number.isFinite(vol)) return null;
  vol = Math.min(1, Math.max(0, Math.round(vol * 100) / 100));
  return { vol: vol, muted: v.muted === true || vol === 0 };
}

function _abePlaybackNormalizeStore(raw, normalizeValue) {
  var out = { videos: {}, channels: {} };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  [['videos', _abePlaybackValidVideoId],
   ['channels', function (k) { return !!_abePlaybackValidChannelId(k); }]]
  .forEach(function (pair) {
    var src = raw[pair[0]];
    if (!src || typeof src !== 'object' || Array.isArray(src)) return;
    var entries = [];
    Object.keys(src).forEach(function (key) {
      if (!pair[1](key)) return;
      var entry = src[key];
      if (!entry || typeof entry !== 'object') return;
      var value = normalizeValue(entry.value);
      if (value === null) return;
      var ts = Number(entry.ts);
      entries.push([key, { value: value, ts: Number.isFinite(ts) && ts > 0 ? ts : 0 }]);
    });
    entries.sort(function (a, b) { return b[1].ts - a[1].ts; });
    entries.slice(0, ABE_PLAYBACK_MEMORY_MAX).forEach(function (e) {
      out[pair[0]][e[0]] = e[1];
    });
  });
  return out;
}
function abeSpeedMemoryNormalize(raw) {
  return _abePlaybackNormalizeStore(raw, abeNormalizeSpeedValue);
}
function abeVolumeMemoryNormalize(raw) {
  return _abePlaybackNormalizeStore(raw, abeNormalizeVolumeValue);
}

function _abePlaybackMemoryGet(store, videoId, channelId) {
  if (_abePlaybackValidVideoId(videoId) && store.videos[videoId]) {
    return store.videos[videoId].value;
  }
  var cid = _abePlaybackValidChannelId(channelId);
  if (cid && store.channels[cid]) return store.channels[cid].value;
  return null;
}
function abeSpeedMemoryGet(raw, videoId, channelId) {
  return _abePlaybackMemoryGet(abeSpeedMemoryNormalize(raw), videoId, channelId);
}
function abeVolumeMemoryGet(raw, videoId, channelId) {
  return _abePlaybackMemoryGet(abeVolumeMemoryNormalize(raw), videoId, channelId);
}

/* 動画別とチャンネル別の両方へ記録する（どちらか欠けても記録できる分だけ）。
   記録できるキーが無い・値が不正なら正規化済みストアをそのまま返す。 */
function _abePlaybackMemorySet(store, videoId, channelId, value, nowMs) {
  var ts = Number(nowMs);
  if (!Number.isFinite(ts) || ts <= 0) ts = 0;
  if (_abePlaybackValidVideoId(videoId)) {
    store.videos[videoId] = { value: value, ts: ts };
  }
  var cid = _abePlaybackValidChannelId(channelId);
  if (cid) store.channels[cid] = { value: value, ts: ts };
  return store;
}
function abeSpeedMemorySet(raw, videoId, channelId, speed, nowMs) {
  var store = abeSpeedMemoryNormalize(raw);
  var value = abeNormalizeSpeedValue(speed);
  if (value === null) return store;
  return abeSpeedMemoryNormalize(
    _abePlaybackMemorySet(store, videoId, channelId, value, nowMs));
}
function abeVolumeMemorySet(raw, videoId, channelId, volume, nowMs) {
  var store = abeVolumeMemoryNormalize(raw);
  var value = abeNormalizeVolumeValue(volume);
  if (value === null) return store;
  return abeVolumeMemoryNormalize(
    _abePlaybackMemorySet(store, videoId, channelId, value, nowMs));
}

/* ミュート状態の復元計画。
   保存がミュート中でも音量そのものは保持し、ミュート解除で元の音量へ
   戻れるようにする（表示は0）。保存が無ければ既定音量・ミュートなし。
   保存音量が0でミュート解除されていた場合は既定音量へ戻す
   （無音のまま「解除済み」にならないため）。 */
function abeMuteRestorePlan(saved, defaultVol) {
  var def = Number(defaultVol);
  if (!Number.isFinite(def)) def = 1;
  def = Math.min(1, Math.max(0, def));
  var norm = abeNormalizeVolumeValue(saved);
  if (!norm) return { vol: def, muted: def === 0, displayVol: def };
  if (norm.muted) {
    var keepVol = norm.vol > 0 ? norm.vol : def;
    return { vol: keepVol, muted: true, displayVol: 0 };
  }
  return { vol: norm.vol, muted: false, displayVol: norm.vol };
}

/* ===== シークプレビュー ===== */
function _abePlaybackFmtTime(sec) {
  var s = Math.floor(Number(sec));
  if (!Number.isFinite(s) || s < 0) s = 0;
  var h = Math.floor(s / 3600);
  var m = Math.floor((s % 3600) / 60);
  var ss = String(s % 60).padStart(2, '0');
  if (h > 0) return h + ':' + String(m).padStart(2, '0') + ':' + ss;
  return m + ':' + ss;
}
/* secs 時点のチャプター（開始が secs 以下の最後）。無ければ null。
   chapters は {secs, title} の配列（順不同・壊れた要素は無視）。 */
function abeChapterAt(chapters, secs) {
  var t = Number(secs);
  if (!Number.isFinite(t) || t < 0 || !Array.isArray(chapters)) return null;
  var best = null;
  chapters.forEach(function (ch) {
    if (!ch || typeof ch !== 'object') return;
    var start = Number(ch.secs);
    var title = String(ch.title == null ? '' : ch.title).trim();
    if (!Number.isFinite(start) || start < 0 || start > t || !title) return;
    if (!best || start > best.secs) best = { secs: start, title: title.slice(0, 80) };
  });
  return best;
}
/* ドラッグ／ホバー中のプレビュー文: 「時刻 · 残り -時刻 · チャプター名」。
   尺が不明なら％のみ。チャプターが無ければその分を省く。 */
function abeSeekPreviewText(pct, duration, chapters) {
  var p = Number(pct);
  if (!Number.isFinite(p)) p = 0;
  p = Math.min(1, Math.max(0, p));
  var dur = Number(duration);
  if (!Number.isFinite(dur) || dur <= 0) return Math.round(p * 100) + '%';
  var target = p * dur;
  var parts = [_abePlaybackFmtTime(target),
               '残り -' + _abePlaybackFmtTime(Math.ceil(dur - target))];
  var chapter = abeChapterAt(chapters, target);
  if (chapter) parts.push(chapter.title);
  return parts.join(' · ');
}
