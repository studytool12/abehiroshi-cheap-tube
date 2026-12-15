/* ===== v2.43 設定・データ管理強化（純粋関数） =====
   設定検索の正規化、端末データ使用量の集計、バックアップのプレビュー判定、
   設定変更履歴の整形。通信・保存・DOM操作はしない（UI配線は page-settings.js）。 */

/* 全角→半角・大小文字・カタカナ→ひらがなを吸収して比べられる形にする */
function abeSettingsNormalize(s) {
  let t = String(s == null ? '' : s);
  try { t = t.normalize('NFKC'); } catch (_) {}
  t = t.toLowerCase();
  t = t.replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
  return t.replace(/\s+/g, ' ').trim();
}
function abeSettingsTerms(query) {
  const n = abeSettingsNormalize(query);
  return n ? n.split(' ').filter(Boolean) : [];
}
/* 空白区切りAND。クエリが空なら常に一致（絞り込みなし） */
function abeSettingsMatches(text, query) {
  const terms = abeSettingsTerms(query);
  if (!terms.length) return true;
  const hay = abeSettingsNormalize(text);
  return terms.every((t) => hay.includes(t));
}

/* ===== 端末データ使用量 =====
   localStorage のキー→カテゴリ。未知キーは「その他」に寄せ、消し方は案内しない */
const ABE_STORAGE_CATEGORIES = [
  ['視聴履歴', ['chocotube_history', 'chocotube_shorts_history', 'chocotube_positions',
    'abe_shorts_resume_v1', 'chocotube_dl_history']],
  ['お気に入り・あとで見る', ['chocotube_favorites', 'chocotube_watch_later',
    'chocotube_fav_playlists', 'chocotube_fav_mixes',
    'abe_lib_fav_sort', 'abe_lib_wl_sort', 'abe_lib_hist_view', 'abe_lib_pins_v1']],
  ['プレイリスト', ['chocotube_playlists', 'abe_play_queue_v1', 'abe_lib_pl_sort', 'abePlVideoSort']],
  ['登録チャンネル', ['chocotube_subs', 'chocotube_subs_feed', 'chocotube_subs_fresh',
    'chocotube_channel_icons', 'abe_channel_view_prefs_v1']],
  ['検索まわり', ['chocotube_search_history', 'abe_saved_searches_v1',
    'abe_search_view_prefs_v1']],
  ['メモ', ['abe_video_notes_v1', 'abe_channel_notes_v1']],
  ['設定・表示', ['chocotube_settings', 'ui-theme', 'choco_wallpaper', 'abe_blocker_v1',
    'abe_speed_memory_v1', 'abe_volume_memory_v1',
    'abe_settings_change_log_v1', 'chocotube_sidebar_narrow', 'chocotube_caption_on',
    'chocotube_caption_lang', 'choco_pb_settings_open']],
  ['同期・再生の記録', ['abe_lib_tombstones_v1', 'abe_lib_sync_base', 'abe_lib_sync_at',
    'abe_source_health_v1', 'choco_fallback_history']],
];
function abeStorageCategory(key) {
  const k = String(key == null ? '' : key);
  for (const [name, keys] of ABE_STORAGE_CATEGORIES) {
    if (keys.includes(k)) return name;
  }
  if (/^abe_pref_/.test(k) || k === 'abeCommentSort' || k === 'abeCommentLocalSort'
      || k === 'abeCommentMuteWords' || k === 'abe_shorts_speed'
      || k === 'abe_focus_mode_v1') return '設定・表示';
  return 'その他';
}
/* entries: [{key, value}]。サイズは UTF-16 換算の概算（キー+値の文字数×2） */
function abeStorageUsage(entries) {
  const byCat = new Map();
  let total = 0;
  for (const e of (Array.isArray(entries) ? entries : [])) {
    if (!e || typeof e.key !== 'string') continue;
    const bytes = (e.key.length + String(e.value == null ? '' : e.value).length) * 2;
    const cat = abeStorageCategory(e.key);
    const cur = byCat.get(cat) || { name: cat, bytes: 0, keys: 0 };
    cur.bytes += bytes; cur.keys += 1;
    byCat.set(cat, cur);
    total += bytes;
  }
  const categories = [...byCat.values()].sort((a, b) => b.bytes - a.bytes);
  for (const c of categories) c.percent = total ? Math.round((c.bytes / total) * 1000) / 10 : 0;
  return { total, categories };
}
function abeFormatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  if (n < 1024) return Math.round(n) + ' B';
  if (n < 1024 * 1024) return (Math.round((n / 1024) * 10) / 10) + ' KB';
  return (Math.round((n / (1024 * 1024)) * 100) / 100) + ' MB';
}

/* ===== バックアップのプレビュー =====
   importLibrary に渡す前の下見。読めない・形式違いは理由付きで ok:false。
   件数は「ファイルに入っている数」で、統合後の増分ではない */
const ABE_BACKUP_ARRAY_FIELDS = [
  ['history', '視聴履歴'], ['shortsHistory', 'ショート履歴'],
  ['favorites', 'お気に入り'], ['watchLater', 'あとで見る'],
  ['playlists', 'プレイリスト'], ['subscriptions', '登録チャンネル'],
  ['favPlaylists', 'お気に入りプレイリスト'], ['favMixes', 'お気に入りミックス'],
  ['searchHistory', '検索履歴'], ['savedSearches', '保存した検索'],
];
function abeBackupPreview(text) {
  const raw = String(text == null ? '' : text);
  if (!raw.trim()) return { ok: false, error: 'ファイルが空です' };
  if (raw.trimStart().startsWith('<')) {
    const ids = new Set();
    const re = /(?:channel_id=|\/channel\/)(UC[A-Za-z0-9_-]{10,})/g;
    let m;
    while ((m = re.exec(raw)) && ids.size < 2000) ids.add(m[1]);
    if (!ids.size) {
      return { ok: false, error: '登録チャンネルが見つかりません。OPMLファイルか確認してください' };
    }
    return { ok: true, kind: 'opml', version: null, exportedAt: null,
      counts: [{ key: 'subscriptions', label: '登録チャンネル', count: ids.size }],
      total: ids.size };
  }
  let data;
  try { data = JSON.parse(raw); } catch (_) {
    return { ok: false, error: 'JSONとして読めません。書き出したバックアップファイルか確認してください' };
  }
  if (Array.isArray(data)) {
    const n = data.filter((x) => x && typeof x === 'object').length;
    if (!n) return { ok: false, error: '取り込める登録チャンネルが入っていません' };
    return { ok: true, kind: 'json', version: null, exportedAt: null,
      counts: [{ key: 'subscriptions', label: '登録チャンネル', count: n }], total: n };
  }
  if (!data || typeof data !== 'object') {
    return { ok: false, error: 'バックアップ形式ではありません' };
  }
  const counts = [];
  let known = 0;
  for (const [key, label] of ABE_BACKUP_ARRAY_FIELDS) {
    if (!(key in data)) continue;
    known++;
    if (!Array.isArray(data[key])) {
      return { ok: false, error: '「' + label + '」の形式が壊れています' };
    }
    counts.push({ key, label, count: data[key].length });
    if (key === 'playlists') {
      const vids = data.playlists.reduce((n, p) =>
        n + (p && Array.isArray(p.videos) ? p.videos.length : 0), 0);
      if (vids) counts.push({ key: 'playlistVideos', label: 'プレイリスト内の動画', count: vids });
    }
  }
  if ('videoNotes' in data) {
    known++;
    if (!data.videoNotes || typeof data.videoNotes !== 'object' || Array.isArray(data.videoNotes)) {
      return { ok: false, error: '「メモ」の形式が壊れています' };
    }
    const n = Object.values(data.videoNotes)
      .reduce((sum, v) => sum + (Array.isArray(v) ? v.length : 0), 0);
    counts.push({ key: 'videoNotes', label: 'メモ', count: n });
  }
  if ('channelNotes' in data) {
    known++;
    if (!data.channelNotes || typeof data.channelNotes !== 'object' || Array.isArray(data.channelNotes)) {
      return { ok: false, error: '「チャンネルのメモ」の形式が壊れています' };
    }
    counts.push({ key: 'channelNotes', label: 'チャンネルのメモ',
                  count: Object.keys(data.channelNotes).length });
  }
  if ('positions' in data) {
    known++;
    if (!data.positions || typeof data.positions !== 'object' || Array.isArray(data.positions)) {
      return { ok: false, error: '「再生位置」の形式が壊れています' };
    }
    counts.push({ key: 'positions', label: '再生位置', count: Object.keys(data.positions).length });
  }
  if ('settings' in data && data.settings != null) {
    known++;
    if (typeof data.settings !== 'object' || Array.isArray(data.settings)) {
      return { ok: false, error: '「設定」の形式が壊れています' };
    }
    counts.push({ key: 'settings', label: '設定', count: Object.keys(data.settings).length });
  }
  if ('prefs' in data && data.prefs != null) {
    known++;
    if (typeof data.prefs !== 'object' || Array.isArray(data.prefs)) {
      return { ok: false, error: '「表示の好み」の形式が壊れています' };
    }
    counts.push({ key: 'prefs', label: '表示の好み', count: Object.keys(data.prefs).length });
  }
  if ('blocker' in data && data.blocker != null) {
    known++;
    if (typeof data.blocker !== 'object' || Array.isArray(data.blocker)) {
      return { ok: false, error: '「ブロッカー」の形式が壊れています' };
    }
    const n = (Array.isArray(data.blocker.channels) ? data.blocker.channels.length : 0)
      + (Array.isArray(data.blocker.keywords) ? data.blocker.keywords.length : 0);
    counts.push({ key: 'blocker', label: 'ブロッカー', count: n });
  }
  if (!known) {
    return { ok: false, error: 'バックアップ形式ではありません。書き出したJSON／OPMLを選んでください' };
  }
  const version = (typeof data.version === 'number' && Number.isFinite(data.version))
    ? data.version : null;
  let exportedAt = null;
  if (typeof data.exportedAt === 'string' && !Number.isNaN(Date.parse(data.exportedAt))) {
    exportedAt = data.exportedAt;
  }
  const total = counts.reduce((n, c) => n + c.count, 0);
  return { ok: true, kind: 'json', version, exportedAt, counts, total };
}

/* ===== 設定の変更履歴 =====
   直近20件・新しい順。同じ項目の連続変更は1件にまとめて日時だけ更新する。
   シークレットモード中は記録しない（呼び出し側が secret を渡す） */
const ABE_SETTINGS_LOG_MAX = 20;
function abeSettingsLogPush(list, entry, secret) {
  const cur = (Array.isArray(list) ? list : [])
    .filter((x) => x && typeof x.label === 'string' && x.label);
  if (secret) return cur.slice(0, ABE_SETTINGS_LOG_MAX);
  const label = String(entry && entry.label ? entry.label : '').trim().slice(0, 80);
  const at = Number(entry && entry.at);
  if (!label || !Number.isFinite(at) || at <= 0) return cur.slice(0, ABE_SETTINGS_LOG_MAX);
  const rest = (cur.length && cur[0].label === label) ? cur.slice(1) : cur;
  return [{ label, at }, ...rest].slice(0, ABE_SETTINGS_LOG_MAX);
}
function abeSettingsLogParse(raw) {
  try {
    const v = JSON.parse(String(raw || '[]'));
    if (!Array.isArray(v)) return [];
    return v.filter((x) => x && typeof x.label === 'string' && x.label
      && Number.isFinite(Number(x.at)))
      .map((x) => ({ label: x.label.slice(0, 80), at: Number(x.at) }))
      .slice(0, ABE_SETTINGS_LOG_MAX);
  } catch (_) { return []; }
}
