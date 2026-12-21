;(() => {
  if (!document.body.classList.contains('page-settings')) return;
document.addEventListener('DOMContentLoaded', () => {
  initHeaderSearch();
  initTabs();
  initSettings();
  initSettingsTools();
  initWallpaper();
  initVip();
  initBlocker();
});

function initTabs() {
  const tabs   = document.querySelectorAll('.settings-tab');
  const panels = document.querySelectorAll('.settings-tab-panel');

  const saved = sessionStorage.getItem('settings_tab') || 'playback';
  activateTab(saved);

  tabs.forEach(tab => {
    tab.addEventListener('click', () => {
      const name = tab.dataset.tab;
      sessionStorage.setItem('settings_tab', name);
      activateTab(name);
    });
  });

  function activateTab(name) {
    // 管理タブは owner のときだけボタンが見える。非ownerで保存済みタブが
    // 'owner' のまま残っていても、空のパネルを開かないよう VIP に倒す。
    const target = document.querySelector('.settings-tab[data-tab="' + name + '"]');
    if (!target || target.hidden) name = 'vip';
    tabs.forEach(t => {
      const on = t.dataset.tab === name;
      t.classList.toggle('active', on);
      t.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    panels.forEach(p => p.classList.toggle('active', p.dataset.panel === name));
  }
}

function initSettings() {
  const settings = getSettings();

  const speedSelect           = document.getElementById('defaultSpeedSelect');
  const loopToggle            = document.getElementById('loopToggle');
  const autoplayNextToggle    = document.getElementById('autoplayNextToggle');
  const autoplayToggle        = document.getElementById('autoplayToggle');
  const savePositionToggle    = document.getElementById('savePositionToggle');
  const volumeSlider          = document.getElementById('defaultVolumeSlider');
  const volumeValue           = document.getElementById('defaultVolumeValue');
  const channelSpeedMemoryToggle  = document.getElementById('channelSpeedMemoryToggle');
  const channelVolumeMemoryToggle = document.getElementById('channelVolumeMemoryToggle');
  const doubleTapSeekSelect       = document.getElementById('doubleTapSeekSelect');
  const resetBtn              = document.getElementById('resetSettingsBtn');
  const clearHistBtn          = document.getElementById('clearHistBtn');
  const clearFavBtn           = document.getElementById('clearFavBtn');
  const clearPlaylistsBtn     = document.getElementById('clearPlaylistsBtn');
  const clearSubsBtn          = document.getElementById('clearSubsBtn');
  const backupExportBtn       = document.getElementById('backupExportBtn');
  const backupImportBtn       = document.getElementById('backupImportBtn');
  const backupImportInput     = document.getElementById('backupImportInput');
  const backupImportMsg       = document.getElementById('backupImportMsg');
  const opmlExportBtn         = document.getElementById('opmlExportBtn');
  const toast                 = document.getElementById('savedToast');

  const thumbnailModeSelect   = document.getElementById('thumbnailModeSelect');
  const streamSourceSelect    = document.getElementById('streamSourceSelect');
  const prefQualitySelect     = document.getElementById('prefQualitySelect');
  const prefDensitySelect     = document.getElementById('prefDensitySelect');
  const prefFontSizeSelect    = document.getElementById('prefFontSizeSelect');
  const prefAccentSelect      = document.getElementById('prefAccentSelect');
  const prefThemeSelect       = document.getElementById('prefThemeSelect');

  const searchRegionSelect    = document.getElementById('searchRegionSelect');
  const searchSortSelect      = document.getElementById('searchSortSelect');
  const searchDateSelect      = document.getElementById('searchDateSelect');
  const searchDurationSelect  = document.getElementById('searchDurationSelect');
  const searchTypeSelect      = document.getElementById('searchTypeSelect');
  const searchFeaturesWrap    = document.getElementById('searchFeaturesWrap');
  const searchIncludeShorts      = document.getElementById('searchIncludeShortsToggle');
  const searchSuggestions        = document.getElementById('searchSuggestionsToggle');

  const homeShelfToggles = {
    recentFresh:   document.getElementById('homeShelfRecentFreshToggle'),
    watchLater:    document.getElementById('homeShelfWatchLaterToggle'),
    savedSearches: document.getElementById('homeShelfSavedSearchesToggle'),
  };
  const secretModeToggle       = document.getElementById('secretModeToggle');
  const titleDisguiseSelect    = document.getElementById('titleDisguiseSelect');
  const titleDisguiseCustomRow = document.getElementById('titleDisguiseCustomRow');
  const titleDisguiseCustomInput = document.getElementById('titleDisguiseCustomInput');

  speedSelect.value            = String(settings.defaultSpeed);
  try {
    const prefSpeed = localStorage.getItem('abe_pref_speed');
    if (prefSpeed && [...speedSelect.options].some(o => o.value === prefSpeed)) {
      speedSelect.value = prefSpeed;
    }
    // abe_pref_speed はここでは作らない。設定ページを開いただけで
    // 既定速度が固定され、再生画面で手動変更した速度が次動画で
    // 上書きされ続けるため。速度セレクト自体を変えたときだけ保存する。
    if (prefQualitySelect) {
      const q = localStorage.getItem('abe_pref_quality') || 'auto';
      prefQualitySelect.value = [...prefQualitySelect.options].some(o => o.value === q) ? q : 'auto';
    }
    if (prefDensitySelect) {
      const d = localStorage.getItem('abe_pref_density') || 'standard';
      prefDensitySelect.value = [...prefDensitySelect.options].some(o => o.value === d) ? d : 'standard';
    }
    if (prefFontSizeSelect) {
      const f = localStorage.getItem('abe_pref_font_size') || 'standard';
      prefFontSizeSelect.value = [...prefFontSizeSelect.options].some(o => o.value === f) ? f : 'standard';
    }
    if (prefAccentSelect) {
      const a = localStorage.getItem('abe_pref_accent') || 'teal';
      prefAccentSelect.value = [...prefAccentSelect.options].some(o => o.value === a) ? a : 'teal';
    }
    if (prefThemeSelect) {
      /* head 側で移行済みのはずだが、旧値（default/light）が残っていても
         同じ規則で表示を合わせる */
      const migrate = window.__migrateUiTheme || (v => v);
      prefThemeSelect.value = migrate(localStorage.getItem('ui-theme'));
    }
  } catch (_) {}
  loopToggle.checked           = !!settings.loop;
  autoplayNextToggle.checked   = !!settings.autoplayNext;
  autoplayToggle.checked       = settings.autoplay !== false;
  savePositionToggle.checked   = !!settings.savePosition;
  volumeSlider.value           = String(settings.defaultVolume ?? 100);
  volumeValue.textContent      = `${settings.defaultVolume ?? 100}%`;
  if (channelSpeedMemoryToggle) channelSpeedMemoryToggle.checked = settings.channelSpeedMemory === true;
  if (channelVolumeMemoryToggle) channelVolumeMemoryToggle.checked = settings.channelVolumeMemory === true;
  if (doubleTapSeekSelect) doubleTapSeekSelect.value = String(
    typeof abeDoubleTapSeekSeconds === 'function'
      ? abeDoubleTapSeekSeconds(settings.doubleTapSeekSec) : 10);
  thumbnailModeSelect.value    = settings.thumbnailMode || 'proxy';
  if (streamSourceSelect) streamSourceSelect.value = (settings.streamSource === 'rapidapi' ? 'acethinker' : settings.streamSource) || 'companion'; // v2.61 旧設定移行

  searchRegionSelect.value    = settings.searchRegion   || 'JP';
  searchSortSelect.value      = settings.searchSort     || 'relevance';
  searchDateSelect.value      = settings.searchDate     || '';
  searchDurationSelect.value  = settings.searchDuration || '';
  searchTypeSelect.value      = settings.searchType     || 'all';
  searchIncludeShorts.checked     = settings.searchIncludeShorts !== false;
  searchSuggestions.checked       = settings.searchSuggestions  !== false;
  // v2.49 ホームの発見棚（既定OFF）
  const homeShelfPrefs = typeof abeHomeShelfPrefs === 'function'
    ? abeHomeShelfPrefs(settings) : { enabled: {} };
  Object.entries(homeShelfToggles).forEach(([id, el]) => {
    if (el) el.checked = !!homeShelfPrefs.enabled[id];
  });
  if (secretModeToggle) secretModeToggle.checked = !!settings.secretMode;
  if (titleDisguiseSelect) {
    titleDisguiseSelect.value = settings.titleDisguise || 'off';
    if (titleDisguiseCustomInput) titleDisguiseCustomInput.value = settings.titleDisguiseCustom || '';
    if (titleDisguiseCustomRow) titleDisguiseCustomRow.hidden = titleDisguiseSelect.value !== 'custom';
  }
  if (settings.searchFeatures) {
    settings.searchFeatures.split(',').forEach(f => {
      const cb = searchFeaturesWrap.querySelector(`input[value="${f}"]`);
      if (cb) cb.checked = true;
    });
  }

  function updateVolSliderFill() {
    const pct = ((volumeSlider.value - volumeSlider.min) / (volumeSlider.max - volumeSlider.min)) * 100;
    volumeSlider.style.setProperty('--fill', `${pct}%`);
  }
  updateVolSliderFill();

  let toastTimer = null;
  function showToast() {
    if (!toast) return;
    toast.textContent = '';
    toast.classList.add('visible');
    requestAnimationFrame(() => { toast.textContent = '設定を保存しました'; });
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('visible'), 2000);
  }

  function persistPlayback(saveSpeed) {
    saveSettings({
      ...getSettings(),
      defaultSpeed:    parseFloat(speedSelect.value),
      loop:            loopToggle.checked,
      autoplayNext:    autoplayNextToggle.checked,
      autoplay:        autoplayToggle.checked,
      savePosition:    savePositionToggle.checked,
      defaultVolume:   parseInt(volumeSlider.value, 10),
      channelSpeedMemory:  channelSpeedMemoryToggle ? channelSpeedMemoryToggle.checked : false,
      channelVolumeMemory: channelVolumeMemoryToggle ? channelVolumeMemoryToggle.checked : false,
      doubleTapSeekSec: doubleTapSeekSelect
        ? (typeof abeDoubleTapSeekSeconds === 'function'
            ? abeDoubleTapSeekSeconds(doubleTapSeekSelect.value)
            : parseInt(doubleTapSeekSelect.value, 10) || 10)
        : 10,
      thumbnailMode:   thumbnailModeSelect.value,
      streamSource:    streamSourceSelect ? streamSourceSelect.value : (getSettings().streamSource || 'companion'),
    });
    if (saveSpeed) {
      try { localStorage.setItem('abe_pref_speed', speedSelect.value); } catch (_) {}
    }
    showToast();
  }

  function getSelectedFeatures() {
    return [...searchFeaturesWrap.querySelectorAll('input:checked')]
      .map(cb => cb.value).join(',');
  }

  function persistSearch() {
    saveSettings({
      ...getSettings(),
      searchRegion:         searchRegionSelect.value,
      searchSort:           searchSortSelect.value,
      searchDate:           searchDateSelect.value,
      searchDuration:       searchDurationSelect.value,
      searchType:           searchTypeSelect.value,
      searchFeatures:       getSelectedFeatures(),
      searchIncludeShorts:  searchIncludeShorts.checked,
      searchSuggestions:    searchSuggestions.checked,
    });
    showToast();
  }

  function persistHomeShelves() {
    const cur = getSettings();
    const prefs = typeof abeHomeShelfPrefs === 'function'
      ? abeHomeShelfPrefs(cur) : { enabled: {}, order: undefined };
    const homeShelves = { ...prefs.enabled };
    Object.entries(homeShelfToggles).forEach(([id, el]) => {
      if (el) homeShelves[id] = el.checked;
    });
    saveSettings({ ...cur, homeShelves, homeShelfOrder: prefs.order });
    showToast();
  }

  function persistPrivacy() {
    saveSettings({
      ...getSettings(),
      secretMode:         secretModeToggle ? secretModeToggle.checked : false,
      titleDisguise:      titleDisguiseSelect ? titleDisguiseSelect.value : 'off',
      titleDisguiseCustom: titleDisguiseCustomInput ? titleDisguiseCustomInput.value.trim() : '',
    });
    if (typeof applyTitleDisguise === 'function') applyTitleDisguise();
    showToast();
  }

  volumeSlider.addEventListener('input', () => {
    volumeValue.textContent = `${volumeSlider.value}%`;
    updateVolSliderFill();
    persistPlayback();
  });

  speedSelect.addEventListener('change', () => persistPlayback(true));
  loopToggle.addEventListener('change', () => {
    if (loopToggle.checked && autoplayNextToggle.checked) autoplayNextToggle.checked = false;
    persistPlayback();
  });
  autoplayNextToggle.addEventListener('change', () => {
    if (autoplayNextToggle.checked && loopToggle.checked) loopToggle.checked = false;
    persistPlayback();
  });
  autoplayToggle.addEventListener('change', persistPlayback);
  if (channelSpeedMemoryToggle) channelSpeedMemoryToggle.addEventListener('change', () => persistPlayback());
  if (channelVolumeMemoryToggle) channelVolumeMemoryToggle.addEventListener('change', () => persistPlayback());
  if (doubleTapSeekSelect) doubleTapSeekSelect.addEventListener('change', () => persistPlayback());
  savePositionToggle.addEventListener('change', persistPlayback);
  thumbnailModeSelect.addEventListener('change', persistPlayback);
  if (streamSourceSelect) streamSourceSelect.addEventListener('change', persistPlayback);
  if (prefQualitySelect) prefQualitySelect.addEventListener('change', () => {
    try { localStorage.setItem('abe_pref_quality', prefQualitySelect.value); } catch (_) {}
    showToast();
  });
  if (prefDensitySelect) prefDensitySelect.addEventListener('change', () => {
    try {
      if (prefDensitySelect.value === 'standard') localStorage.removeItem('abe_pref_density');
      else localStorage.setItem('abe_pref_density', prefDensitySelect.value);
    } catch (_) {}
    if (typeof window.__applyDisplayPrefs === 'function') window.__applyDisplayPrefs();
    showToast();
  });
  if (prefFontSizeSelect) prefFontSizeSelect.addEventListener('change', () => {
    try {
      if (prefFontSizeSelect.value === 'standard') localStorage.removeItem('abe_pref_font_size');
      else localStorage.setItem('abe_pref_font_size', prefFontSizeSelect.value);
    } catch (_) {}
    if (typeof window.__applyDisplayPrefs === 'function') window.__applyDisplayPrefs();
    showToast();
  });
  if (prefAccentSelect) prefAccentSelect.addEventListener('change', () => {
    try {
      if (prefAccentSelect.value === 'teal') localStorage.removeItem('abe_pref_accent');
      else localStorage.setItem('abe_pref_accent', prefAccentSelect.value);
    } catch (_) {}
    if (typeof window.__applyDisplayPrefs === 'function') window.__applyDisplayPrefs();
    showToast();
  });
  if (prefThemeSelect) prefThemeSelect.addEventListener('change', () => {
    const theme = prefThemeSelect.value;
    if (typeof window.__applyUiTheme === 'function') {
      /* その場でCSSを差し替え（保存も共通関数側で行う） */
      prefThemeSelect.value = window.__applyUiTheme(theme);
      /* サイドバーのテーマ表示も合わせておく */
      const labels = { pro: 'Pro', midnight: 'Midnight', graphite: 'Graphite', ember: 'Ember' };
      const label = document.getElementById('uiThemeLabel');
      if (label) label.textContent = labels[prefThemeSelect.value] || 'Pro';
      const btn = document.getElementById('uiThemeBtnSidebar');
      if (btn) btn.classList.toggle('ui-btn-pro', prefThemeSelect.value === 'pro');
    } else {
      /* 共通関数が無い環境では保存して再読み込みで反映する */
      try { localStorage.setItem('ui-theme', theme); } catch (_) {}
      location.reload();
      return;
    }
    showToast();
  });

  searchRegionSelect.addEventListener('change', persistSearch);
  searchSortSelect.addEventListener('change', persistSearch);
  searchDateSelect.addEventListener('change', persistSearch);
  searchDurationSelect.addEventListener('change', persistSearch);
  searchTypeSelect.addEventListener('change', persistSearch);
  searchFeaturesWrap.addEventListener('change', persistSearch);
  searchIncludeShorts.addEventListener('change', persistSearch);
  searchSuggestions.addEventListener('change', persistSearch);

  Object.values(homeShelfToggles).forEach(el => {
    if (el) el.addEventListener('change', persistHomeShelves);
  });
  if (secretModeToggle) secretModeToggle.addEventListener('change', () => {
    if (secretModeToggle.checked) {
      if (confirm('シークレットモードをオンにします。すでに保存されている視聴履歴・検索履歴・再生位置も削除しますか？')) {
        clearHistory();
        clearShortsHistory();
        clearSearchHistory();
        if (typeof clearAllPositions === 'function') clearAllPositions();
      }
    }
    persistPrivacy();
  });
  if (titleDisguiseSelect) titleDisguiseSelect.addEventListener('change', () => {
    if (titleDisguiseCustomRow) titleDisguiseCustomRow.hidden = titleDisguiseSelect.value !== 'custom';
    persistPrivacy();
  });
  if (titleDisguiseCustomInput) titleDisguiseCustomInput.addEventListener('input', persistPrivacy);

  initShortsSourceOrder(showToast);

  resetBtn.addEventListener('click', () => {
    if (!confirm('設定をすべてリセットしますか？')) return;
    localStorage.removeItem('chocotube_settings');
    // v1.4: 壁紙も一緒にリセットする
    try { localStorage.removeItem('choco_wallpaper'); } catch (_) {}
    try {
      ['abe_pref_speed', 'abe_pref_quality', 'abe_pref_density', 'abe_pref_accent', 'abe_pref_font_size']
        .forEach(k => localStorage.removeItem(k));
    } catch (_) {}
    if (prefQualitySelect) prefQualitySelect.value = 'auto';
    if (prefDensitySelect) prefDensitySelect.value = 'standard';
    if (prefFontSizeSelect) prefFontSizeSelect.value = 'standard';
    if (prefAccentSelect) prefAccentSelect.value = 'teal';
    if (typeof window.__applyDisplayPrefs === 'function') window.__applyDisplayPrefs();
    if (typeof window.applyWallpaper === 'function') window.applyWallpaper();
    const def = getSettings();
    speedSelect.value            = String(def.defaultSpeed);
    loopToggle.checked           = def.loop;
    autoplayNextToggle.checked   = def.autoplayNext;
    autoplayToggle.checked       = def.autoplay !== false;
    savePositionToggle.checked   = !!def.savePosition;
    volumeSlider.value           = String(def.defaultVolume);
    volumeValue.textContent      = `${def.defaultVolume}%`;
    if (channelSpeedMemoryToggle) channelSpeedMemoryToggle.checked = false;
    if (channelVolumeMemoryToggle) channelVolumeMemoryToggle.checked = false;
    if (doubleTapSeekSelect) doubleTapSeekSelect.value = '10';
    thumbnailModeSelect.value    = def.thumbnailMode || 'proxy';
    if (streamSourceSelect) streamSourceSelect.value = def.streamSource || 'companion';
    searchRegionSelect.value    = def.searchRegion   || 'JP';
    searchSortSelect.value      = def.searchSort     || 'relevance';
    searchDateSelect.value      = def.searchDate     || '';
    searchDurationSelect.value  = def.searchDuration || '';
    searchTypeSelect.value      = def.searchType     || 'all';
    searchFeaturesWrap.querySelectorAll('input').forEach(cb => cb.checked = false);
    searchIncludeShorts.checked    = def.searchIncludeShorts !== false;
    searchSuggestions.checked      = def.searchSuggestions  !== false;
    Object.values(homeShelfToggles).forEach(el => { if (el) el.checked = false; });
    if (secretModeToggle) secretModeToggle.checked = false;
    if (titleDisguiseSelect) titleDisguiseSelect.value = 'off';
    if (titleDisguiseCustomInput) titleDisguiseCustomInput.value = '';
    if (titleDisguiseCustomRow) titleDisguiseCustomRow.hidden = true;
    if (typeof applyTitleDisguise === 'function') applyTitleDisguise();
    updateVolSliderFill();
    initShortsSourceOrder(showToast);
    showToast();
  });

  clearHistBtn.addEventListener('click', () => {
    if (!confirm('視聴履歴をすべて削除しますか？')) return;
    clearHistory();
    showToast();
  });

  clearFavBtn.addEventListener('click', () => {
    if (!confirm('お気に入りをすべて削除しますか？')) return;
    clearFavorites();
    showToast();
  });

  clearPlaylistsBtn.addEventListener('click', () => {
    if (!confirm('プレイリストをすべて削除しますか？')) return;
    clearPlaylists();
    showToast();
  });

  clearSubsBtn.addEventListener('click', () => {
    if (!confirm('登録チャンネルをすべて解除しますか？')) return;
    clearSubscriptions();
    showToast();
  });

  /* ===== BACKUP: 履歴・お気に入りのJSON書き出し／復元 (v1.32) =====
     書き出し・読み込みは core/library.js の exportLibrary / importLibrary を
     そのまま使う。復元は上書きではなく統合（足りない分だけ追加）される。 */
  if (backupExportBtn) backupExportBtn.addEventListener('click', () => {
    exportLibrary();
    showToast();
  });

  if (opmlExportBtn) opmlExportBtn.addEventListener('click', () => {
    exportOpml();
    showToast();
  });

  /* v2.43: 取り込む前に中身（件数・バージョン・日時）をプレビューして確認する。
     不正ファイルは理由を表示して取り込まない。取り込み自体は従来通り
     importLibrary の統合（既存データを消さない） */
  if (backupImportBtn && backupImportInput) {
    const previewBox = document.getElementById('backupPreview');
    const previewText = document.getElementById('backupPreviewText');
    const previewApply = document.getElementById('backupPreviewApplyBtn');
    const previewCancel = document.getElementById('backupPreviewCancelBtn');
    let pendingFile = null;
    const hidePreview = () => {
      pendingFile = null;
      if (previewBox) previewBox.hidden = true;
    };
    backupImportBtn.addEventListener('click', () => backupImportInput.click());
    backupImportInput.addEventListener('change', async () => {
      const file = backupImportInput.files[0];
      backupImportInput.value = '';
      if (!file) return;
      hidePreview();
      if (backupImportMsg) backupImportMsg.textContent = '確認中...';
      let preview;
      try {
        preview = abeBackupPreview(await file.text());
      } catch {
        preview = { ok: false, error: 'ファイルを読めませんでした' };
      }
      if (!preview.ok) {
        if (backupImportMsg) backupImportMsg.textContent = '取り込めません：' + preview.error;
        return;
      }
      pendingFile = file;
      const lines = [];
      if (preview.kind === 'opml') lines.push('OPML（登録チャンネルのみ）');
      if (preview.version != null) lines.push('バックアップ形式 v' + preview.version);
      if (preview.exportedAt) {
        lines.push('書き出し日時：' + new Date(preview.exportedAt).toLocaleString('ja-JP'));
      }
      const parts = preview.counts.filter(c => c.count > 0)
        .map(c => c.label + ' ' + c.count + '件');
      lines.push(parts.length ? parts.join('／') : '中身は空です');
      lines.push('今あるデータは消えず、足りない分だけ追加されます');
      if (previewText) previewText.textContent = lines.join('。');
      if (previewBox) previewBox.hidden = false;
      if (backupImportMsg) backupImportMsg.textContent = '';
    });
    if (previewCancel) previewCancel.addEventListener('click', () => {
      hidePreview();
      if (backupImportMsg) backupImportMsg.textContent = '取り込みをやめました';
    });
    if (previewApply) previewApply.addEventListener('click', async () => {
      if (!pendingFile) return;
      const file = pendingFile;
      hidePreview();
      if (backupImportMsg) backupImportMsg.textContent = '読み込み中...';
      try {
        const summary = await importLibrary(file);
        const added = summary && summary.subscriptions ? `（登録チャンネル ${summary.subscriptions}件追加）` : '';
        if (backupImportMsg) backupImportMsg.textContent = '復元しました' + added + '。設定は再読み込みで反映されます';
        showToast();
        if (typeof window.__abeRefreshStorageUsage === 'function') window.__abeRefreshStorageUsage();
      } catch {
        if (backupImportMsg) backupImportMsg.textContent = '読み込みに失敗しました。JSON／OPMLファイルか確認してください';
      }
    });
  }
}
/* ===== WALLPAPER (v1.4) =====
   壁紙は localStorage 'choco_wallpaper' ({type:'color'|'image'|'none', value}) に
   保存し、全ページで background.js が適用する。画像ファイルは
   canvas で最大1280pxに縮小してから保存し、容量を抑える。 */
function initWallpaper() {
  const KEY = 'choco_wallpaper';
  const preview = document.getElementById('wallpaperPreview');
  const previewLabel = document.getElementById('wallpaperPreviewLabel');
  if (!preview) return;

  const toast = document.getElementById('savedToast');
  let toastTimer = null;
  function showToast() {
    if (!toast) return;
    toast.textContent = '';
    toast.classList.add('visible');
    requestAnimationFrame(() => { toast.textContent = '設定を保存しました'; });
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('visible'), 2000);
  }

  function getWallpaper() {
    try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { return null; }
  }

  function renderPreview() {
    const wp = getWallpaper();
    preview.style.backgroundImage = '';
    preview.style.backgroundColor = '';
    document.querySelectorAll('.wallpaper-swatch').forEach(b => {
      b.classList.toggle('active', !!(wp && wp.type === 'color' && wp.value === b.dataset.color));
    });
    if (!wp || wp.type === 'none' || !wp.value) {
      previewLabel.textContent = '壁紙なし';
      return;
    }
    if (wp.type === 'color') {
      preview.style.backgroundColor = wp.value;
      previewLabel.textContent = '色: ' + wp.value;
    } else {
      preview.style.backgroundImage = 'url("' + wp.value.replace(/"/g, '%22') + '")';
      previewLabel.textContent = '画像の壁紙';
    }
  }

  function saveWallpaper(wp) {
    try {
      if (!wp || wp.type === 'none') localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, JSON.stringify(wp));
    } catch (e) {
      alert('壁紙を保存できませんでした（容量オーバーかもしれません）。小さい画像をお試しください。');
      return;
    }
    if (typeof window.applyWallpaper === 'function') window.applyWallpaper();
    renderPreview();
    showToast();
  }

  document.querySelectorAll('.wallpaper-swatch').forEach(btn => {
    btn.addEventListener('click', () => saveWallpaper({ type: 'color', value: btn.dataset.color }));
  });

  const picker = document.getElementById('wallpaperColorPicker');
  document.getElementById('wallpaperColorApplyBtn')?.addEventListener('click', () => {
    if (picker) saveWallpaper({ type: 'color', value: picker.value });
  });

  const urlInput = document.getElementById('wallpaperUrlInput');
  document.getElementById('wallpaperUrlApplyBtn')?.addEventListener('click', () => {
    const v = (urlInput?.value || '').trim();
    if (!v) return;
    if (!/^https?:\/\//i.test(v)) { alert('http(s)から始まる画像URLを入力してください。'); return; }
    saveWallpaper({ type: 'image', value: v });
  });

  const fileInput = document.getElementById('wallpaperFileInput');
  const fileName = document.getElementById('wallpaperFileName');
  fileInput?.addEventListener('change', () => {
    const file = fileInput.files && fileInput.files[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) { alert('画像ファイルを選んでください。'); return; }
    if (fileName) fileName.textContent = file.name;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const MAX = 1280;
        const scale = Math.min(1, MAX / Math.max(img.width, img.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        saveWallpaper({ type: 'image', value: canvas.toDataURL('image/jpeg', 0.82) });
      };
      img.onerror = () => alert('画像を読み込めませんでした。');
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });

  /* 背景画像の NAS 保存アップロード。storage_upload_enabled のときだけ
     要素が出るので、無い環境（無効時）では何もしない。
     成功したら返ってきた URL を既存の壁紙保存（choco_wallpaper）に
     {type:'image', value:url} で入れて即時反映する。 */
  const storageFileInput = document.getElementById('storageBackgroundFileInput');
  const storageUploadBtn = document.getElementById('storageBackgroundUploadBtn');
  const storageFileName = document.getElementById('storageBackgroundFileName');
  const storageStatus = document.getElementById('storageBackgroundStatus');
  if (storageFileInput && storageUploadBtn) {
    const STORAGE_MAX_BYTES = 5 * 1024 * 1024;
    const STORAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
    const showStorageStatus = (text) => { if (storageStatus) storageStatus.textContent = text; };

    storageFileInput.addEventListener('change', () => {
      const file = storageFileInput.files && storageFileInput.files[0];
      if (storageFileName) storageFileName.textContent = file ? file.name : '';
      showStorageStatus('');
    });

    storageUploadBtn.addEventListener('click', async () => {
      const file = storageFileInput.files && storageFileInput.files[0];
      if (!file) { showStorageStatus('画像ファイルを選んでください'); return; }
      /* クライアント側の事前チェック（最終判定はサーバー側の検証） */
      const typeOk = file.type
        ? STORAGE_TYPES.includes(file.type)
        : /\.(jpe?g|png|webp|gif)$/i.test(file.name);
      if (!typeOk) {
        showStorageStatus('対応していない形式です。JPEG / PNG / WebP / GIF の画像を選んでください');
        return;
      }
      if (file.size > STORAGE_MAX_BYTES) {
        showStorageStatus('ファイルが大きすぎます（' + (file.size / (1024 * 1024)).toFixed(1) + 'MB）。5MBまでの画像を選んでください');
        return;
      }
      storageUploadBtn.disabled = true;
      showStorageStatus('アップロード中…');
      try {
        const formData = new FormData();
        formData.append('file', file);
        const res = await fetch('/api/storage/background', {
          method: 'POST',
          credentials: 'same-origin',
          body: formData,
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.ok && data.url) {
          saveWallpaper({ type: 'image', value: data.url });
          showStorageStatus('NASに保存して壁紙にしました');
          storageFileInput.value = '';
          if (storageFileName) storageFileName.textContent = '';
        } else {
          const detail = Array.isArray(data.detail)
            ? data.detail.map((d) => d && d.msg).filter(Boolean).join(' / ')
            : data.detail;
          showStorageStatus(detail || data.message || ('アップロードに失敗しました（' + res.status + '）'));
        }
      } catch (_e) {
        showStorageStatus('アップロードできませんでした。接続を確認してください');
      } finally {
        storageUploadBtn.disabled = false;
      }
    });
  }

  document.getElementById('wallpaperResetBtn')?.addEventListener('click', () => {
    saveWallpaper({ type: 'none', value: '' });
  });

  renderPreview();
}

function initShortsSourceOrder(showToastFn) {
  const SOURCES = {
    xeroxyt:   'Xeroxyt API',
    cse:       'Google 検索',
    invidious: 'Invidious',
    innertube: 'InnerTube',
  };
  const DEFAULT_ORDER   = ['xeroxyt', 'cse', 'invidious', 'innertube'];
  const DEFAULT_ENABLED = { xeroxyt: true, cse: true, invidious: true, innertube: true };

  const listEl = document.getElementById('shortsSourceList');
  if (!listEl) return;

  const s = getSettings();
  let order   = (s.shortsSourceOrder   || DEFAULT_ORDER).filter(id => SOURCES[id]);
  DEFAULT_ORDER.forEach(id => { if (!order.includes(id)) order.push(id); });
  let enabled = { ...DEFAULT_ENABLED, ...(s.shortsSourceEnabled || {}) };

  function persist() {
    saveSettings({ ...getSettings(), shortsSourceOrder: [...order], shortsSourceEnabled: { ...enabled } });
    if (showToastFn) showToastFn();
  }

  function render() {
    listEl.innerHTML = '';
    order.forEach((id, i) => {
      const item = document.createElement('div');
      item.className = 'shorts-source-item' + (enabled[id] ? '' : ' ssi-disabled');

      const numEl  = document.createElement('span');
      numEl.className = 'ssi-num';
      numEl.textContent = i + 1;

      const nameEl = document.createElement('span');
      nameEl.className = 'ssi-name';
      nameEl.textContent = SOURCES[id] || id;

      const upBtn  = document.createElement('button');
      upBtn.className = 'ssi-btn';
      upBtn.title = '上へ';
      upBtn.disabled = (i === 0);
      upBtn.textContent = '▲';
      upBtn.addEventListener('click', () => {
        if (i === 0) return;
        [order[i - 1], order[i]] = [order[i], order[i - 1]];
        render(); persist();
      });

      const downBtn = document.createElement('button');
      downBtn.className = 'ssi-btn';
      downBtn.title = '下へ';
      downBtn.disabled = (i === order.length - 1);
      downBtn.textContent = '▼';
      downBtn.addEventListener('click', () => {
        if (i === order.length - 1) return;
        [order[i], order[i + 1]] = [order[i + 1], order[i]];
        render(); persist();
      });

      const toggleLabel = document.createElement('label');
      toggleLabel.className = 'settings-toggle';
      toggleLabel.style.flexShrink = '0';
      const chk = document.createElement('input');
      chk.type = 'checkbox';
      chk.checked = !!enabled[id];
      chk.addEventListener('change', () => {
        enabled[id] = chk.checked;
        item.classList.toggle('ssi-disabled', !chk.checked);
        persist();
      });
      const track = document.createElement('span');
      track.className = 'settings-toggle-track';
      const thumb = document.createElement('span');
      thumb.className = 'settings-toggle-thumb';
      track.appendChild(thumb);
      toggleLabel.appendChild(chk);
      toggleLabel.appendChild(track);

      item.appendChild(numEl);
      item.appendChild(nameEl);
      item.appendChild(upBtn);
      item.appendChild(downBtn);
      item.appendChild(toggleLabel);
      listEl.appendChild(item);
    });
  }

  render();
}

// ===== VIP（v2 Step 5）=====
function initVip() {
  const statusLabel   = document.getElementById('vipStatusLabel');
  const statusDesc    = document.getElementById('vipStatusDesc');
  const upgradeRow    = document.getElementById('vipUpgradeRow');
  const downgradeRow  = document.getElementById('vipDowngradeRow');
  const ownerRow      = document.getElementById('ownerForceLogoutRow');
  const ownerTabBtn   = document.getElementById('ownerTabBtn');
  const ownerBtn      = document.getElementById('ownerForceLogoutBtn');
  const ownerMessage  = document.getElementById('ownerMessage');
  const input         = document.getElementById('vipPassphraseInput');
  const upgradeBtn    = document.getElementById('vipUpgradeBtn');
  const downgradeBtn  = document.getElementById('vipDowngradeBtn');
  const message       = document.getElementById('vipMessage');
  if (!statusLabel || !upgradeBtn) return;

  const showMessage = (text) => { if (message) message.textContent = text; };
  const showOwnerMessage = (text) => { if (ownerMessage) ownerMessage.textContent = text; };

  async function refreshStatus() {
    try {
      const res = await fetch('/api/vip/status', { credentials: 'same-origin' });
      const data = await res.json();
      const role = data.role || 'free';
      const vip = !!data.vip;
      const owner = !!data.owner;
      const user = data.user || null;
      // v1.78：表示名は plan（一般 / VIP / SVIP / owner）を使う。
      // role の値（free / vip / owner）は互換のため従来通り。
      statusLabel.textContent = data.plan || (owner ? 'owner' : (vip ? 'VIP' : '一般'));
      // レベル確定仕様（v1.46）の案内文。プランごとに上限を伝える。
      const planSpec = {
        '一般': 'ダウンロードはVIP専用で、画質は144pまで、視聴は1日5回までです。',
        'VIP': '視聴は1日50回まで、画質は720pまで、ダウンロードは1日10回までです。',
        'SVIP': '視聴・画質は無制限、ダウンロードは1日30回までです。自前Innertubeの経路の単一選択など、SVIP限定機能が使えます。',
      };
      let desc = owner
        ? 'ownerです。VIPの機能に加えて、一括強制ログアウトが使えます。ダウンロードは無制限です。'
        : (user
          ? `${user.name} さんの個人アカウント（${data.plan || ''}）で使っています。${planSpec[data.plan] || ''}`
          : (vip
            ? `VIPです。${planSpec['VIP']}`
            : `一般プランです。個人パスワードか合言葉でアップグレードできます。${planSpec['一般']}`));
      // v1.18：VIP の今日のダウンロード残り回数を表示する。
      if (vip && !owner) {
        try {
          const sres = await fetch('/api/dl/status', { credentials: 'same-origin', signal: AbortSignal.timeout(5000) });
          if (sres.ok) {
            const sdata = await sres.json();
            desc += `今日のダウンロード：あと${sdata.remaining ?? '?'}回（1日${sdata.limit ?? 10}回まで）。`;
          }
        } catch (_e) {}
      }
      statusDesc.textContent = desc;
      upgradeRow.hidden = vip;
      downgradeRow.hidden = !vip;
      if (ownerRow) ownerRow.hidden = !owner;
      // 管理タブは owner のときだけ見せる。owner でなくなったら、
      // 管理タブを開いたままにせず VIP タブへ戻す。
      if (ownerTabBtn) ownerTabBtn.hidden = !owner;
      if (!owner) {
        const ownerPanel = document.querySelector('.settings-tab-panel[data-panel="owner"]');
        if (ownerPanel && ownerPanel.classList.contains('active')) {
          const vipTab = document.querySelector('.settings-tab[data-tab="vip"]');
          if (vipTab) vipTab.click();
        }
      }
      if (typeof window.__refreshOwnerPanel === 'function') {
        window.__refreshOwnerPanel(owner);
      }
    } catch (_e) {
      statusLabel.textContent = '—';
      statusDesc.textContent = '状態を確認できませんでした。';
    }
  }

  upgradeBtn.addEventListener('click', async () => {
    const passphrase = (input.value || '').trim();
    if (!passphrase) { showMessage('合言葉を入力してください'); return; }
    upgradeBtn.disabled = true;
    showMessage('確認中…');
    try {
      const res = await fetch('/api/vip/upgrade', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passphrase }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        input.value = '';
        showMessage(data.personal
          ? `${(data.user && data.user.name) || ''} さん、${data.plan || 'VIP'}になりました`
          : (data.role === 'owner' ? 'ownerになりました' : 'VIPになりました'));
        // v1.48: 役割キャッシュを捨て直さないと、経路の単一選択
        // などの限定機能が古いプランのまま無効になっていた。
        if (typeof invalidateCachedRole === 'function') invalidateCachedRole();
        await refreshStatus();
      } else {
        showMessage(data.message || '合言葉が正しくありません');
      }
    } catch (_e) {
      showMessage('認証サーバーに接続できませんでした');
    } finally {
      upgradeBtn.disabled = false;
    }
  });

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') upgradeBtn.click();
  });

  if (downgradeBtn) {
    downgradeBtn.addEventListener('click', async () => {
      try {
        await fetch('/api/vip/downgrade', { method: 'POST', credentials: 'same-origin' });
      } catch (_e) { /* Cookie 削除はベストエフォート */ }
      showMessage('一般に戻りました');
      if (typeof invalidateCachedRole === 'function') invalidateCachedRole();
      await refreshStatus();
    });
  }

  if (ownerBtn) {
    ownerBtn.addEventListener('click', async () => {
      if (!window.confirm('ログイン中の全ユーザーをログアウトさせます。自分もログアウトされます。よろしいですか？')) return;
      ownerBtn.disabled = true;
      showOwnerMessage('実行中…');
      try {
        const res = await fetch('/api/owner/force-logout', {
          method: 'POST',
          credentials: 'same-origin',
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.ok) {
          showOwnerMessage('全員をログアウトさせました。ログイン画面へ移動します。');
          setTimeout(() => { window.location.href = '/login'; }, 1200);
        } else {
          showOwnerMessage(data.message || '強制ログアウトに失敗しました');
        }
      } catch (_e) {
        showOwnerMessage('認証サーバーに接続できませんでした');
      } finally {
        ownerBtn.disabled = false;
      }
    });
  }

  initOwnerPanel();

  refreshStatus();
}


/* ownerパネル整理（2026-12-20 owner要望「ごちゃついてるから整理」）:
 * 全部開いた長い一覧を、ダッシュボード＋グループ別アコーディオンに
 * 作り替える。項目・機能・IDは一切変えず、到達可能性を保つ。
 * 長い説明は2行で畳んでタップで開く。設定検索中は全グループを開く。 */
function organizeOwnerPanel(extraRows) {
  if (extraRows.dataset.organized) return;
  extraRows.dataset.organized = '1';
  const sections = [...extraRows.querySelectorAll(':scope > section.settings-section')];
  if (!sections.length) return;

  const dash = document.createElement('div');
  dash.className = 'owner-dash';
  const dashTitle = document.createElement('div');
  dashTitle.className = 'owner-dash-title';
  dashTitle.textContent = '管理ダッシュボード';
  const dashNote = document.createElement('div');
  dashNote.className = 'owner-dash-note';
  dashNote.textContent = '項目はグループごとに畳んであります。よく使うものから開いてください。探すときは上の設定検索も使えます。';
  const nav = document.createElement('div');
  nav.className = 'owner-dash-nav';
  dash.appendChild(dashTitle);
  dash.appendChild(dashNote);
  dash.appendChild(nav);
  extraRows.insertBefore(dash, sections[0]);

  const groups = [];
  sections.forEach((section, i) => {
    const titleEl = section.querySelector(':scope > .settings-section-title');
    const title = titleEl ? titleEl.textContent.trim() : ('グループ' + (i + 1));
    const rowCount = section.querySelectorAll(':scope > .settings-row').length;
    const details = document.createElement('details');
    details.className = 'owner-group';
    details.id = 'ownerGroup' + i;
    // サイトの状態だけ最初から開き、他は畳んで全体を見渡せるようにする
    if (title.indexOf('サイトの状態') === 0) details.open = true;
    const summary = document.createElement('summary');
    summary.className = 'owner-group-summary';
    const name = document.createElement('span');
    name.className = 'owner-group-name';
    name.textContent = title;
    const count = document.createElement('span');
    count.className = 'owner-group-count';
    count.textContent = rowCount + '項目';
    const chevron = document.createElement('span');
    chevron.className = 'owner-group-chevron';
    chevron.setAttribute('aria-hidden', 'true');
    summary.appendChild(name);
    summary.appendChild(count);
    summary.appendChild(chevron);
    details.appendChild(summary);
    extraRows.insertBefore(details, section);
    details.appendChild(section);
    groups.push(details);

    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'owner-dash-chip';
    chip.textContent = title;
    chip.addEventListener('click', () => {
      details.open = true;
      details.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    nav.appendChild(chip);
  });

  const healthChip = document.createElement('a');
  healthChip.className = 'owner-dash-chip owner-dash-chip--link';
  healthChip.href = '/health';
  healthChip.textContent = 'healthを開く';
  nav.appendChild(healthChip);

  // 長い説明は畳んでおき、タップで全文を開く（情報は削らない）
  extraRows.querySelectorAll('.settings-row-info .settings-row-desc').forEach((desc) => {
    if ((desc.textContent || '').length > 150) {
      desc.classList.add('owner-desc-clamp');
      desc.title = 'タップで全文を表示';
      desc.addEventListener('click', () => desc.classList.toggle('owner-desc-open'));
    }
  });

  // 設定検索中は畳んだ中身も見えるよう全グループを開く
  const searchInput = document.getElementById('settingsSearchInput');
  if (searchInput) {
    searchInput.addEventListener('input', () => {
      if (searchInput.value.trim()) groups.forEach((g) => { g.open = true; });
    });
  }
}

/* owner 専用パネル（管理タブの owner だけに見える部分）。
 * ユーザー管理・サイトの状態・帯域と表示の設定・セキュリティ・要望。 */
function initOwnerPanel() {
  const extraRows = document.getElementById('ownerExtraRows');
  if (!extraRows) return;
  organizeOwnerPanel(extraRows);
  const totalLabel = document.getElementById('ownerTotalAccessLabel');
  const bwRow = document.getElementById('ownerBandwidthRow');
  const bwMessage = document.getElementById('ownerBandwidthMessage');

  const showBwMessage = (text) => { if (bwMessage) bwMessage.textContent = text; };

  // 緊急帯域保護モード（v1.29）：オン／オフを owner が設定する。
  const emEnabled = document.getElementById('ownerEmergencyEnabled');
  const emSaveBtn = document.getElementById('ownerEmergencySaveBtn');
  const emMessage = document.getElementById('ownerEmergencyMessage');
  const showEmMessage = (text) => { if (emMessage) emMessage.textContent = text; };

  // お知らせバナー（v1.26）：文面と表示／非表示を owner が設定する。
  const annInput = document.getElementById('ownerAnnouncementInput');
  const annEnabled = document.getElementById('ownerAnnouncementEnabled');
  const annSaveBtn = document.getElementById('ownerAnnouncementSaveBtn');
  const annMessage = document.getElementById('ownerAnnouncementMessage');
  const showAnnMessage = (text) => { if (annMessage) annMessage.textContent = text; };

  function markBandwidthMode(mode) {
    if (!bwRow) return;
    const labels = { normal: '通常', limited: '節約', relaxed: '緩和' };
    bwRow.querySelectorAll('button[data-mode]').forEach((btn) => {
      const m = btn.getAttribute('data-mode');
      btn.textContent = (m === mode ? '✓ ' : '') + (labels[m] || m);
    });
  }

  async function refreshOwnerInfo() {
    try {
      const res = await fetch('/api/owner/stats', { credentials: 'same-origin' });
      if (res.ok) {
        const data = await res.json();
        if (totalLabel) totalLabel.textContent = String(data.total_access ?? '—') + ' 回';
      }
    } catch (_e) { /* 表示だけなので失敗しても無視する */ }
    try {
      const res = await fetch('/api/site-settings', { credentials: 'same-origin' });
      if (res.ok) {
        const data = await res.json();
        // v1.46: bandwidth_mode は実効値（自動ガードで節約に倒れることが
        // ある）なので、ボタンの選択表示には手動値を優先する。
        markBandwidthMode(data.bandwidth_mode_manual || data.bandwidth_mode || 'normal');
        markThumbQuality(data.thumb_quality || 'standard');
        // 自動帯域ガード（v1.46）
        const guard = data.bandwidth_guard || {};
        const guardEnabled = document.getElementById('ownerBandwidthGuardEnabled');
        if (guardEnabled) guardEnabled.checked = guard.enabled === true;
        const guardBudget = document.getElementById('ownerBandwidthGuardBudgetMb');
        if (guardBudget) guardBudget.value = guard.monthly_budget_mb ?? 4608;
        const guardState = document.getElementById('ownerBandwidthGuardState');
        if (guardState) {
          guardState.textContent = data.bandwidth_guard_active
            ? '今の状態：ガードが発動中で、帯域モードは自動で「節約」になっています'
            : '今の状態：ガードは発動していません';
        }
        // 緊急帯域保護モード（v1.29）
        if (emEnabled) emEnabled.checked = data.emergency === true;
        // Webプロキシ別サービス（v1.63）
        const wpEnabled = document.getElementById('ownerWebProxyEnabled');
        if (wpEnabled) wpEnabled.checked = data.web_proxy_enabled === true;
        refreshWebProxyState();
        const ann = data.announcement || {};
        if (annInput) annInput.value = ann.text || '';
        if (annEnabled) annEnabled.checked = ann.enabled === true;
        // 検索APIの優先順位（v1.27）
        const prio = Array.isArray(data.search_priority) ? data.search_priority : ['self', 'worker'];
        const prioLabels = { self: '自作API', worker: 'ねむのWorker' };
        ['ownerSearchPriority1', 'ownerSearchPriority2'].forEach((id, i) => {
          const sel = document.getElementById(id);
          if (sel && prio[i]) sel.value = prio[i];
        });
        const prioMessage = document.getElementById('ownerSearchPriorityMessage');
        if (prioMessage) prioMessage.textContent = '今の順番：' + prio.map((n) => prioLabels[n] || n).join(' → ');
        // キャッシュの保持時間（v1.30）
        const ttl = data.ttl || {};
        const ttlVideoinfo = document.getElementById('ownerTtlVideoinfoHours');
        if (ttlVideoinfo) ttlVideoinfo.value = ttl.videoinfo_hours ?? 24;
        const ttlSearch = document.getElementById('ownerTtlSearchHours');
        if (ttlSearch) ttlSearch.value = ttl.search_hours ?? 1;
        const ttlThumb = document.getElementById('ownerTtlThumbHours');
        if (ttlThumb) ttlThumb.value = Math.round((ttl.thumb_max_age ?? 86400) / 3600);
      }
    } catch (_e) { /* 表示だけなので失敗しても無視する */ }
    // キャッシュのヒット率（v1.28）
    refreshCacheStats();
    // 帯域の使用量（v1.40）
    refreshBandwidthUsage();
    // 再生の取得元履歴（v1.54）
    renderFallbackHistory();
  }

  // 帯域の使用量（v1.40）：起動からの送信量と無料枠5GBに対する割合を表示する。
  const bwLabel = document.getElementById('ownerBandwidthLabel');
  const bwRefreshBtn = document.getElementById('ownerBandwidthRefreshBtn');
  const bwUsageMessage = document.getElementById('ownerBandwidthUsageMessage');
  const showBwUsageMessage = (text) => { if (bwUsageMessage) bwUsageMessage.textContent = text; };

  function formatBytes(n) {
    if (n >= 1024 * 1024 * 1024) return (n / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
    if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' MB';
    if (n >= 1024) return (n / 1024).toFixed(1) + ' KB';
    return n + ' B';
  }

  async function refreshBandwidthUsage() {
    if (!bwLabel) return;
    try {
      const res = await fetch('/api/owner/bandwidth', { credentials: 'same-origin' });
      if (!res.ok) { bwLabel.textContent = '読み込めませんでした'; return; }
      const data = await res.json();
      const since = data.since ? new Date(data.since) : null;
      const sinceText = since
        ? since.getFullYear() + '/' + (since.getMonth() + 1) + '/' + since.getDate()
          + ' ' + String(since.getHours()).padStart(2, '0') + ':' + String(since.getMinutes()).padStart(2, '0')
        : '—';
      let text = '合計 ' + formatBytes(data.bytes ?? 0) + '（無料枠5GBの ' + (data.percent_of_free_limit ?? 0) + '%）・'
        + 'リクエスト ' + (data.requests ?? 0) + '回・' + sinceText + ' から数えた分';
      // v1.46 自動帯域ガード：月間ペースの推定と発動状態もあわせて出す。
      const pace = data.pace || {};
      if (pace.sample_ready && pace.projected_monthly_bytes != null) {
        text += ' ／ このペースだと月 ' + formatBytes(pace.projected_monthly_bytes) + ' くらい';
      } else {
        text += ' ／ 月間ペースの推定は起動後6時間たってから出ます';
      }
      // v1.47: KV に永続化された今月の累積も出す（再起動をまたいで数える）。
      const monthly = data.monthly || {};
      if (monthly.bytes != null) {
        text += ' ／ 今月の累積 ' + formatBytes(monthly.bytes)
          + (monthly.persisted ? '（KVに記録済み）' : '（記録の読み込み待ち）');
      }
      const guardInfo = data.bandwidth_guard || {};
      if (guardInfo.enabled) {
        text += ' ／ 自動ガード：予算 ' + (guardInfo.monthly_budget_mb ?? 4608) + 'MB'
          + (guardInfo.active ? '・発動中（節約モード）' : '・見守り中');
      }
      const top = Array.isArray(data.by_path) ? data.by_path : [];
      if (top.length) {
        text += ' ／ 内訳：' + top.map((e) => '/' + e.path + ' ' + formatBytes(e.bytes ?? 0)).join('・');
      }
      bwLabel.textContent = text;
    } catch (_e) {
      bwLabel.textContent = '読み込めませんでした';
    }
  }

  if (bwRefreshBtn) bwRefreshBtn.addEventListener('click', async () => {
    bwRefreshBtn.disabled = true;
    showBwUsageMessage('読み込み中…');
    await refreshBandwidthUsage();
    showBwUsageMessage('表示を更新しました');
    bwRefreshBtn.disabled = false;
  });

  // 再生の取得元履歴（v1.54）：視聴ページが localStorage に記録した
  // 取得元・成功／失敗の一覧を表示する（この端末だけ・サーバーには送らない）。
  const fbHistList = document.getElementById('ownerFallbackHistoryList');
  const fbHistRefreshBtn = document.getElementById('ownerFallbackHistoryRefreshBtn');
  const fbHistClearBtn = document.getElementById('ownerFallbackHistoryClearBtn');
  const fbHistMessage = document.getElementById('ownerFallbackHistoryMessage');
  function renderFallbackHistory() {
    if (!fbHistList) return;
    let arr = [];
    try {
      const raw = localStorage.getItem('choco_fallback_history');
      const parsed = raw ? JSON.parse(raw) : [];
      arr = Array.isArray(parsed) ? parsed : [];
    } catch (_e) { arr = []; }
    if (!arr.length) {
      fbHistList.textContent = 'まだ記録がありません';
      return;
    }
    const lines = arr.slice(0, 30).map((e) => {
      const d = new Date(e.t || 0);
      const ts = d.getFullYear() + '/' + (d.getMonth() + 1) + '/' + d.getDate()
        + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
      return ts + '・' + (e.s || 'auto') + '・' + (e.ok ? '成功' : '失敗') + (e.v ? '・' + e.v : '');
    });
    fbHistList.textContent = lines.join('\n');
    fbHistList.style.whiteSpace = 'pre-line';
  }
  if (fbHistRefreshBtn) fbHistRefreshBtn.addEventListener('click', () => {
    renderFallbackHistory();
    if (fbHistMessage) fbHistMessage.textContent = '表示を更新しました';
  });
  if (fbHistClearBtn) fbHistClearBtn.addEventListener('click', () => {
    try { localStorage.removeItem('choco_fallback_history'); } catch (_e) {}
    renderFallbackHistory();
    if (fbHistMessage) fbHistMessage.textContent = '履歴を消しました';
  });

  // refreshStatus から呼ばれる：owner のときだけ表示して情報を読み込む。
  window.__refreshOwnerPanel = function (isOwner) {
    extraRows.hidden = !isOwner;
    if (isOwner) {
      refreshOwnerInfo();
      // 個人ユーザー一覧も最初から読み込む（以前は「更新」を押すまで
      // 空に見えていた）。
      if (typeof loadUsers === 'function') loadUsers();
      if (typeof loadChatAdmin === 'function') loadChatAdmin();
    }
  };

  if (bwRow) {
    bwRow.querySelectorAll('button[data-mode]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const mode = btn.getAttribute('data-mode');
        btn.disabled = true;
        showBwMessage('変更中…');
        try {
          const res = await fetch('/api/owner/site-config', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ bandwidth_mode: mode }),
          });
          const data = await res.json().catch(() => ({}));
          if (res.ok && data.ok) {
            markBandwidthMode(mode);
            showBwMessage('帯域モードを変えました（全員に適用されます）');
          } else {
            showBwMessage(data.message || '変更に失敗しました');
          }
        } catch (_e) {
          showBwMessage('認証サーバーに接続できませんでした');
        } finally {
          btn.disabled = false;
        }
      });
    });
  }

  const thumbRow = document.getElementById('ownerThumbRow');
  const thumbMessage = document.getElementById('ownerThumbMessage');
  const showThumbMessage = (text) => { if (thumbMessage) thumbMessage.textContent = text; };

  function markThumbQuality(quality) {
    if (!thumbRow) return;
    const labels = { high: '高画質', standard: '標準', economy: '節約' };
    thumbRow.querySelectorAll('button[data-quality]').forEach((btn) => {
      const q = btn.getAttribute('data-quality');
      btn.textContent = (q === quality ? '✓ ' : '') + (labels[q] || q);
    });
  }

  if (thumbRow) {
    thumbRow.querySelectorAll('button[data-quality]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const quality = btn.getAttribute('data-quality');
        btn.disabled = true;
        showThumbMessage('変更中…');
        try {
          const res = await fetch('/api/owner/site-config', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ thumb_quality: quality }),
          });
          const data = await res.json().catch(() => ({}));
          if (res.ok && data.ok) {
            markThumbQuality(quality);
            showThumbMessage('サムネイル画質を変えました（全員に適用されます）');
          } else {
            showThumbMessage(data.message || '変更に失敗しました');
          }
        } catch (_e) {
          showThumbMessage('認証サーバーに接続できませんでした');
        } finally {
          btn.disabled = false;
        }
      });
    });
  }

  function wireSecretChange(inputId, btnId, messageId, endpoint, bodyOf, confirmText, doneText) {
    const input = document.getElementById(inputId);
    const btn = document.getElementById(btnId);
    const messageEl = document.getElementById(messageId);
    if (!input || !btn) return;
    const showMessage = (text) => { if (messageEl) messageEl.textContent = text; };
    btn.addEventListener('click', async () => {
      const value = (input.value || '').trim();
      if (value.length < 4 || value.length > 64) {
        showMessage('4〜64文字で入力してください');
        return;
      }
      if (confirmText && !window.confirm(confirmText)) return;
      btn.disabled = true;
      showMessage('変更中…');
      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(bodyOf(value)),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.ok) {
          input.value = '';
          showMessage(doneText(data));
        } else {
          showMessage(data.message || '変更に失敗しました');
        }
      } catch (_e) {
        showMessage('認証サーバーに接続できませんでした');
      } finally {
        btn.disabled = false;
      }
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') btn.click();
    });
  }

  wireSecretChange(
    'ownerLoginPasswordInput', 'ownerLoginPasswordBtn', 'ownerLoginPasswordMessage',
    '/api/owner/set-login-password',
    (v) => ({ newPassword: v }),
    'ログインパスワードを変えます。古いパスワードは使えなくなり、全員ログアウトされます。よろしいですか？',
    () => {
      setTimeout(() => { window.location.href = '/login'; }, 1500);
      return 'パスワードを変えました。全員ログアウトされるのでログイン画面へ移動します。';
    },
  );
  wireSecretChange(
    'ownerVipPassphraseInput', 'ownerVipPassphraseBtn', 'ownerVipPassphraseMessage',
    '/api/owner/set-passphrase',
    (v) => ({ role: 'vip', newPassphrase: v }),
    null,
    (data) => 'VIP合言葉を変えました（' + (data.revoked ?? 0) + '件のVIPを解除しました）。',
  );
  wireSecretChange(
    'ownerOwnerPassphraseInput', 'ownerOwnerPassphraseBtn', 'ownerOwnerPassphraseMessage',
    '/api/owner/set-passphrase',
    (v) => ({ role: 'owner', newPassphrase: v }),
    'owner合言葉を変えると、このブラウザの owner も解除されます。新しい合言葉で入り直してください。よろしいですか？',
    (data) => 'owner合言葉を変えました（' + (data.revoked ?? 0) + '件のownerを解除しました）。新しい合言葉で入り直してください。',
  );

  const wpColorInput = document.getElementById('ownerWallpaperColorInput');
  const wpColorBtn = document.getElementById('ownerWallpaperColorBtn');
  const wpImageInput = document.getElementById('ownerWallpaperImageInput');
  const wpImageBtn = document.getElementById('ownerWallpaperImageBtn');
  const wpClearBtn = document.getElementById('ownerWallpaperClearBtn');
  const wpMessage = document.getElementById('ownerWallpaperMessage');
  const showWpMessage = (text) => { if (wpMessage) wpMessage.textContent = text; };

  // キャッシュのヒット率と削除（v1.28）：Worker が数えた HIT／MISS を表示する。
  const cacheLabel = document.getElementById('ownerCacheStatsLabel');
  const cacheRefreshBtn = document.getElementById('ownerCacheRefreshBtn');
  const cacheClearBtn = document.getElementById('ownerCacheClearBtn');
  const cacheMessage = document.getElementById('ownerCacheMessage');
  const showCacheMessage = (text) => { if (cacheMessage) cacheMessage.textContent = text; };

  function formatCacheStats(data) {
    const stats = data.stats || {};
    const entries = data.entries || {};
    const parts = [];
    const kinds = [
      ['videoinfo', '動画情報'],
      ['player', 'ストリーム取得'],
      ['search', '検索結果'],
    ];
    let totalHit = 0;
    let totalMiss = 0;
    for (const [key, label] of kinds) {
      const s = stats[key] || {};
      const hit = Number(s.hit) || 0;
      const miss = Number(s.miss) || 0;
      const stale = Number(s.stale) || 0;
      totalHit += hit;
      totalMiss += miss;
      const rate = (hit + miss) > 0 ? Math.round((hit / (hit + miss)) * 100) : null;
      const entry = entries[key] || {};
      const entryText = typeof entry.count === 'number'
        ? (entry.complete ? '保存 ' + entry.count + '件' : '保存 1000件以上')
        : '保存件数不明';
      let line = label + '：ヒット ' + hit + '回／ミス ' + miss + '回';
      line += rate === null ? '（まだ記録なし' : '（ヒット率 ' + rate + '%';
      if (stale > 0) line += '・期限切れのまま返した ' + stale + '回';
      line += '・' + entryText + '）';
      parts.push(line);
    }
    const totalRate = (totalHit + totalMiss) > 0
      ? Math.round((totalHit / (totalHit + totalMiss)) * 100) : null;
    let text = parts.join(' ／ ');
    text += totalRate === null ? ' ／ 合計ヒット率：まだ記録なし' : ' ／ 合計ヒット率 ' + totalRate + '%';
    if (stats.since) {
      const since = new Date(stats.since * 1000);
      text += '（' + since.getFullYear() + '/' + (since.getMonth() + 1) + '/' + since.getDate()
        + ' ' + String(since.getHours()).padStart(2, '0') + ':' + String(since.getMinutes()).padStart(2, '0')
        + ' から数えた分）';
    }
    return text;
  }

  async function refreshCacheStats() {
    if (!cacheLabel) return;
    try {
      const res = await fetch('/api/owner/cache-stats', { credentials: 'same-origin' });
      if (!res.ok) {
        cacheLabel.textContent = '読み込めませんでした';
        return;
      }
      const data = await res.json();
      cacheLabel.textContent = formatCacheStats(data);
    } catch (_e) {
      cacheLabel.textContent = '読み込めませんでした';
    }
  }

  if (cacheRefreshBtn) cacheRefreshBtn.addEventListener('click', async () => {
    cacheRefreshBtn.disabled = true;
    showCacheMessage('読み込み中…');
    await refreshCacheStats();
    showCacheMessage('表示を更新しました');
    cacheRefreshBtn.disabled = false;
  });

  if (cacheClearBtn) cacheClearBtn.addEventListener('click', async () => {
    if (!window.confirm('キャッシュを全部削除しますか？保存しておいた動画情報・ストリーム取得・検索結果が消え、次からは取り直しになります。ヒット率の数え直しも最初からになります。')) {
      return;
    }
    cacheClearBtn.disabled = true;
    showCacheMessage('削除中…');
    try {
      const res = await fetch('/api/owner/cache/clear', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        showCacheMessage('キャッシュを削除しました（合計 ' + (data.total ?? 0) + '件）。ヒット率の数え直しも最初からになります');
        await refreshCacheStats();
      } else {
        showCacheMessage(data.message || '削除に失敗しました');
      }
    } catch (_e) {
      showCacheMessage('認証サーバーに接続できませんでした');
    } finally {
      cacheClearBtn.disabled = false;
    }
  });

  // 検索APIの優先順位（v1.27）：1番目・2番目を owner が決める。
  const prioSaveBtn = document.getElementById('ownerSearchPrioritySaveBtn');
  const prioMessage = document.getElementById('ownerSearchPriorityMessage');
  const showPrioMessage = (text) => { if (prioMessage) prioMessage.textContent = text; };
  if (prioSaveBtn) prioSaveBtn.addEventListener('click', async () => {
    const prio = ['ownerSearchPriority1', 'ownerSearchPriority2']
      .map((id) => { const sel = document.getElementById(id); return sel ? sel.value : ''; });
    if (new Set(prio).size !== 2) {
      showPrioMessage('同じものを2回選ぶことはできません。2つとも違うものを選んでください');
      return;
    }
    prioSaveBtn.disabled = true;
    showPrioMessage('保存中…');
    try {
      const res = await fetch('/api/owner/site-config', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ search_priority: prio }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        const labels = { self: '自作API', worker: 'ねむのWorker' };
        showPrioMessage('検索APIの優先順位を変えました（今の順番：' + prio.map((n) => labels[n] || n).join(' → ') + '）。次回の検索から反映されます');
      } else {
        showPrioMessage(data.message || '保存に失敗しました');
      }
    } catch (_e) {
      showPrioMessage('認証サーバーに接続できませんでした');
    } finally {
      prioSaveBtn.disabled = false;
    }
  });

  // キャッシュの保持時間（v1.30）：動画情報・検索結果・サムネイルの3つを owner が決める。
  const ttlSaveBtn = document.getElementById('ownerTtlSaveBtn');
  const ttlMessage = document.getElementById('ownerTtlMessage');
  const showTtlMessage = (text) => { if (ttlMessage) ttlMessage.textContent = text; };
  if (ttlSaveBtn) ttlSaveBtn.addEventListener('click', async () => {
    const readHours = (id) => { const el = document.getElementById(id); return el ? Number(el.value) : NaN; };
    const videoinfoHours = readHours('ownerTtlVideoinfoHours');
    const searchHours = readHours('ownerTtlSearchHours');
    const thumbHours = readHours('ownerTtlThumbHours');
    if (!Number.isInteger(videoinfoHours) || videoinfoHours < 1 || videoinfoHours > 72) {
      showTtlMessage('動画情報の保持時間は1〜72時間で入力してください');
      return;
    }
    if (!Number.isInteger(searchHours) || searchHours < 1 || searchHours > 24) {
      showTtlMessage('検索結果の保持時間は1〜24時間で入力してください');
      return;
    }
    if (!Number.isInteger(thumbHours) || thumbHours < 1 || thumbHours > 168) {
      showTtlMessage('サムネイルの保持時間は1〜168時間で入力してください');
      return;
    }
    ttlSaveBtn.disabled = true;
    showTtlMessage('保存中…');
    try {
      const res = await fetch('/api/owner/site-config', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ttl: { videoinfo_hours: videoinfoHours, search_hours: searchHours, thumb_max_age: thumbHours * 3600 } }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        showTtlMessage('キャッシュの保持時間を変えました（動画情報 ' + videoinfoHours + '時間・検索結果 ' + searchHours + '時間・サムネイル ' + thumbHours + '時間）。今ある保存データはそのまま残ります');
      } else {
        showTtlMessage(data.message || '保存に失敗しました');
      }
    } catch (_e) {
      showTtlMessage('認証サーバーに接続できませんでした');
    } finally {
      ttlSaveBtn.disabled = false;
    }
  });

  // 自動帯域ガード（v1.46）：オン／オフと月の予算を owner が決める。
  const guardSaveBtn = document.getElementById('ownerBandwidthGuardSaveBtn');
  const guardMessage = document.getElementById('ownerBandwidthGuardMessage');
  const showGuardMessage = (text) => { if (guardMessage) guardMessage.textContent = text; };
  if (guardSaveBtn) guardSaveBtn.addEventListener('click', async () => {
    const enabledEl = document.getElementById('ownerBandwidthGuardEnabled');
    const budgetEl = document.getElementById('ownerBandwidthGuardBudgetMb');
    const enabled = !!(enabledEl && enabledEl.checked);
    const budgetMb = parseInt(budgetEl ? budgetEl.value : '', 10);
    if (!Number.isFinite(budgetMb) || budgetMb < 256 || budgetMb > 5120) {
      showGuardMessage('月の予算は256〜5120MBで入力してください');
      return;
    }
    guardSaveBtn.disabled = true;
    showGuardMessage('保存中…');
    try {
      const res = await fetch('/api/owner/site-config', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bandwidth_guard: { enabled, monthly_budget_mb: budgetMb } }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        showGuardMessage(enabled
          ? '自動帯域ガードをオンにしました（予算 ' + budgetMb + 'MB を超えるペースになると自動で節約モードになります）'
          : '自動帯域ガードをオフにしました');
        refreshBandwidthUsage();
      } else {
        showGuardMessage(data.message || '保存に失敗しました');
      }
    } catch (_e) {
      showGuardMessage('認証サーバーに接続できませんでした');
    } finally {
      guardSaveBtn.disabled = false;
    }
  });

  // 緊急帯域保護モード（v1.29）：オン／オフを owner が切り替える。
  if (emSaveBtn) emSaveBtn.addEventListener('click', async () => {
    const enabled = !!(emEnabled && emEnabled.checked);
    emSaveBtn.disabled = true;
    showEmMessage('保存中…');
    try {
      const res = await fetch('/api/owner/site-config', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ emergency: enabled }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        showEmMessage(enabled ? '緊急帯域保護モードをオンにしました（全員が最低画質になり、free のダウンロードと先読みが止まります）' : '緊急帯域保護モードをオフにしました');
      } else {
        showEmMessage(data.message || '保存に失敗しました');
      }
    } catch (_e) {
      showEmMessage('認証サーバーに接続できませんでした');
    } finally {
      emSaveBtn.disabled = false;
    }
  });

  // Webプロキシ別サービス（v1.63）：トグル保存と現在の状態表示。
  const webProxySaveBtn = document.getElementById('ownerWebProxySaveBtn');
  const webProxyMessage = document.getElementById('ownerWebProxyMessage');
  const showWebProxyMessage = (text) => { if (webProxyMessage) webProxyMessage.textContent = text; };
  async function refreshWebProxyState() {
    const el = document.getElementById('ownerWebProxyState');
    if (!el) return;
    try {
      const res = await fetch('/api/owner/web-proxy', { credentials: 'same-origin' });
      const data = await res.json().catch(() => ({}));
      if (!data.ok) { el.textContent = ''; return; }
      const reasons = {
        not_configured: '別サービスの接続設定（環境変数）が未設定のため、入口は出ていません',
        disabled: 'オフのため入口は出ていません',
        bandwidth_guard: '帯域保護のため自動停止中です',
      };
      el.textContent = '今の状態：' + (data.available
        ? '有効（VIP以上のサイドバーに入口が出ています）'
        : (reasons[data.reason] || '停止中です'));
      const blockedEl = document.getElementById('ownerBlockedDomains');
      if (blockedEl && Array.isArray(data.blocked_domains)
          && document.activeElement !== blockedEl) {
        blockedEl.value = data.blocked_domains.join('\n');
      }
      const blockedMsg = document.getElementById('ownerBlockedDomainsMessage');
      if (blockedMsg && Array.isArray(data.blocked_domains)) {
        blockedMsg.textContent = '現在の有効リスト：' + data.blocked_domains.length
          + '件' + (data.blocked_domains_is_default ? '（既定）' : '（owner設定）');
      }
    } catch (_e) { el.textContent = ''; }
  }
  if (webProxySaveBtn) webProxySaveBtn.addEventListener('click', async () => {
    const webProxyEnabledEl = document.getElementById('ownerWebProxyEnabled');
    const enabled = !!(webProxyEnabledEl && webProxyEnabledEl.checked);
    webProxySaveBtn.disabled = true;
    showWebProxyMessage('保存中…');
    try {
      const res = await fetch('/api/owner/site-config', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ web_proxy_enabled: enabled }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        showWebProxyMessage(enabled
          ? 'Webプロキシをオンにしました（接続設定が入っていれば入口が出ます）'
          : 'Webプロキシをオフにしました（新しい入場は止まります）');
        refreshWebProxyState();
      } else {
        showWebProxyMessage(data.message || '保存に失敗しました');
      }
    } catch (_e) {
      showWebProxyMessage('認証サーバーに接続できませんでした');
    } finally {
      webProxySaveBtn.disabled = false;
    }
  });

  // 動画配信ブロックリスト（v2.32）：保存と既定リセット。
  const blockedSaveBtn = document.getElementById('ownerBlockedDomainsSaveBtn');
  const blockedResetBtn = document.getElementById('ownerBlockedDomainsResetBtn');
  async function saveBlockedDomains(value, doneMessage) {
    const msg = document.getElementById('ownerBlockedDomainsMessage');
    if (msg) msg.textContent = '保存中…';
    try {
      const res = await fetch('/api/owner/site-config', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ web_proxy_blocked_domains: value }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        if (msg) msg.textContent = doneMessage;
        refreshWebProxyState();
      } else if (msg) {
        msg.textContent = data.message || '保存に失敗しました';
      }
    } catch (_e) {
      if (msg) msg.textContent = '認証サーバーに接続できませんでした';
    }
  }
  if (blockedSaveBtn) blockedSaveBtn.addEventListener('click', async () => {
    const blockedEl = document.getElementById('ownerBlockedDomains');
    const lines = (blockedEl ? blockedEl.value : '')
      .split(/[\n,]+/).map((v) => v.trim()).filter(Boolean);
    blockedSaveBtn.disabled = true;
    try {
      await saveBlockedDomains(lines,
        '保存しました。1分ほどで別サービスにも反映されます');
    } finally {
      blockedSaveBtn.disabled = false;
    }
  });
  if (blockedResetBtn) blockedResetBtn.addEventListener('click', async () => {
    blockedResetBtn.disabled = true;
    try {
      await saveBlockedDomains(null, '既定のブロックリストに戻しました');
    } finally {
      blockedResetBtn.disabled = false;
    }
  });

  if (annSaveBtn) annSaveBtn.addEventListener('click', async () => {
    const text = (annInput ? annInput.value : '').trim();
    const enabled = !!(annEnabled && annEnabled.checked);
    if (text.length > 200) {
      showAnnMessage('文面は200文字までです');
      return;
    }
    if (enabled && !text) {
      showAnnMessage('表示するには文面を入れてください');
      return;
    }
    annSaveBtn.disabled = true;
    showAnnMessage('保存中…');
    try {
      const res = await fetch('/api/owner/site-config', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ announcement: { text, enabled } }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        showAnnMessage(enabled ? 'お知らせバナーを表示しました（ホームと検索ページに出ます）' : 'お知らせバナーを非表示にしました');
      } else {
        showAnnMessage(data.message || '保存に失敗しました');
      }
    } catch (_e) {
      showAnnMessage('認証サーバーに接続できませんでした');
    } finally {
      annSaveBtn.disabled = false;
    }
  });

  async function setWallpaper(wallpaper) {
    showWpMessage('変更中…');
    try {
      const res = await fetch('/api/owner/site-config', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ wallpaper }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        showWpMessage(wallpaper ? '固定壁紙を変えました（自分で壁紙を設定していない人全員に表示されます）' : '固定壁紙をやめました');
      } else {
        showWpMessage(data.message || '変更に失敗しました');
      }
    } catch (_e) {
      showWpMessage('認証サーバーに接続できませんでした');
    }
  }

  if (wpColorBtn) wpColorBtn.addEventListener('click', () => {
    setWallpaper({ type: 'color', value: (wpColorInput && wpColorInput.value) || '#0e7490' });
  });
  if (wpImageBtn) wpImageBtn.addEventListener('click', () => {
    const url = (wpImageInput && wpImageInput.value || '').trim();
    if (!/^https?:\/\//.test(url)) {
      showWpMessage('画像のURL（https://…）を入力してください');
      return;
    }
    setWallpaper({ type: 'image', value: url });
  });
  if (wpClearBtn) wpClearBtn.addEventListener('click', () => {
    if (wpImageInput) wpImageInput.value = '';
    setWallpaper(null);
  });

  /* アクセス制限（v1.51・owner 専用）。
   * 公開／非公開の切替、IPブロックの追加・解除、個人アカウント例外。
   * データは Worker の KV にあり、ここは /api/owner/access-control の
   * 中継を叩くだけ。IPをブロックするときは、学校などの共有IPでは
   * 同じIPの全員がブロックされる旨を必ず確認ダイアログで警告する。 */
  const acPublicStateEl = document.getElementById('ownerSitePublicState');
  const acPublicToggleBtn = document.getElementById('ownerSitePublicToggleBtn');
  const acPublicMessageEl = document.getElementById('ownerSitePublicMessage');
  const acRefreshBtn = document.getElementById('ownerAccessRefreshBtn');
  const acBlockIpInput = document.getElementById('ownerBlockIpInput');
  const acBlockIpNoteInput = document.getElementById('ownerBlockIpNoteInput');
  const acBlockIpAddBtn = document.getElementById('ownerBlockIpAddBtn');
  const acBlockedListEl = document.getElementById('ownerBlockedIpList');
  const acBlockIpMessageEl = document.getElementById('ownerBlockIpMessage');
  const acExemptEnabled = document.getElementById('ownerIpExemptEnabled');
  const acExemptSaveBtn = document.getElementById('ownerIpExemptSaveBtn');
  const acExemptMessageEl = document.getElementById('ownerIpExemptMessage');
  const showAcPublicMessage = (text) => { if (acPublicMessageEl) acPublicMessageEl.textContent = text; };
  const showAcBlockMessage = (text) => { if (acBlockIpMessageEl) acBlockIpMessageEl.textContent = text; };
  const showAcExemptMessage = (text) => { if (acExemptMessageEl) acExemptMessageEl.textContent = text; };
  let acState = null; // { site_public, blocked_ips, ip_block_personal_exempt }

  async function postAccessControl(payload) {
    const res = await fetch('/api/owner/access-control', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.message || '失敗しました');
    return data;
  }

  function renderAccessControl() {
    if (!acState) return;
    const isPublic = acState.site_public !== false;
    if (acPublicStateEl) {
      acPublicStateEl.textContent = isPublic
        ? '今の状態：公開中（通常通り閲覧できます）'
        : '今の状態：非公開中（owner 以外は閲覧できません）';
    }
    if (acPublicToggleBtn) {
      acPublicToggleBtn.textContent = isPublic ? '非公開にする' : '公開に戻す';
    }
    if (acExemptEnabled) acExemptEnabled.checked = acState.ip_block_personal_exempt === true;
    if (!acBlockedListEl) return;
    acBlockedListEl.textContent = '';
    const list = Array.isArray(acState.blocked_ips) ? acState.blocked_ips : [];
    if (!list.length) {
      const empty = document.createElement('div');
      empty.className = 'settings-row-desc';
      empty.textContent = 'ブロック中のIP・範囲はありません';
      acBlockedListEl.appendChild(empty);
      return;
    }
    list.forEach((entry) => {
      const row = document.createElement('div');
      row.className = 'wallpaper-custom-row';
      const label = document.createElement('span');
      label.className = 'settings-row-desc';
      const added = entry.added_at ? formatUserDate(entry.added_at) : '';
      label.textContent = entry.ip
        + (String(entry.ip || '').includes('/') ? '（範囲）' : '')
        + (entry.note ? `（${entry.note}）` : '')
        + (added ? `／追加：${added}` : '');
      row.appendChild(label);
      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'settings-danger-btn wallpaper-apply-btn';
      removeBtn.textContent = '解除する';
      removeBtn.addEventListener('click', async () => {
        if (!window.confirm(`${entry.ip} のブロックを解除します。よろしいですか？`)) return;
        removeBtn.disabled = true;
        try {
          acState = await postAccessControl({ remove_blocked_ip: entry.ip });
          renderAccessControl();
          showAcBlockMessage(`${entry.ip} のブロックを解除しました`);
        } catch (e) { showAcBlockMessage(e.message); } finally { removeBtn.disabled = false; }
      });
      row.appendChild(removeBtn);
      acBlockedListEl.appendChild(row);
    });
  }

  async function loadAccessControl() {
    if (!acPublicStateEl && !acBlockedListEl) return;
    try {
      const res = await fetch('/api/owner/access-control', { credentials: 'same-origin' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        showAcPublicMessage(data.message || 'アクセス制限の読み込みに失敗しました');
        return;
      }
      acState = data;
      renderAccessControl();
    } catch (_e) {
      showAcPublicMessage('認証サーバーに接続できませんでした');
    }
  }

  /* IPブロックの追加。共有IPの警告を必ず出してから実行する。
   * extraWarning にはユーザー一覧からの導線で数えた同IPの他ユーザー数
   * などの追加文を渡す。 */
  async function blockIpWithConfirm(ip, note, extraWarning) {
    const isRange = ip.includes('/') || ip.endsWith('.');
    const warning = `${ip} をブロックします。\n\n`
      + '注意：このIPは共有IP（学校など）の可能性があり、その場合は同じIPの全員がブロックされて見られなくなります。\n'
      + (isRange ? 'これは範囲指定です。範囲内のすべてのIPアドレスがブロックされます。\n' : '')
      + (extraWarning ? extraWarning + '\n' : '')
      + '特定の個人だけを切りたい場合は、ユーザー管理でその人を「停止する」のが本筋です。\n\n'
      + '本当にブロックしますか？';
    if (!window.confirm(warning)) return false;
    acState = await postAccessControl({ add_blocked_ip: { ip, note: note || '' } });
    renderAccessControl();
    return true;
  }

  if (acRefreshBtn) acRefreshBtn.addEventListener('click', loadAccessControl);
  if (acPublicToggleBtn) {
    acPublicToggleBtn.addEventListener('click', async () => {
      if (!acState) { await loadAccessControl(); if (!acState) return; }
      const nextPublic = acState.site_public === false;
      const confirmText = nextPublic
        ? 'サイトを公開に戻します。全員が通常通り閲覧できるようになります。よろしいですか？'
        : 'サイトを非公開にします。owner 以外は閲覧できなくなります（ログイン画面には到達できます）。よろしいですか？';
      if (!window.confirm(confirmText)) return;
      acPublicToggleBtn.disabled = true;
      try {
        acState = await postAccessControl({ site_public: nextPublic });
        renderAccessControl();
        showAcPublicMessage(nextPublic ? '公開に戻しました' : '非公開にしました（owner だけ閲覧できます）');
      } catch (e) { showAcPublicMessage(e.message); } finally { acPublicToggleBtn.disabled = false; }
    });
  }
  if (acBlockIpAddBtn) {
    acBlockIpAddBtn.addEventListener('click', async () => {
      const ip = (acBlockIpInput && acBlockIpInput.value || '').trim();
      if (!ip) { showAcBlockMessage('IPアドレス／範囲を入力してください'); return; }
      const note = (acBlockIpNoteInput && acBlockIpNoteInput.value || '').trim();
      acBlockIpAddBtn.disabled = true;
      try {
        if (await blockIpWithConfirm(ip, note, '')) {
          if (acBlockIpInput) acBlockIpInput.value = '';
          if (acBlockIpNoteInput) acBlockIpNoteInput.value = '';
          showAcBlockMessage(`${ip} をブロックしました`);
        }
      } catch (e) { showAcBlockMessage(e.message); } finally { acBlockIpAddBtn.disabled = false; }
    });
  }
  if (acExemptSaveBtn) {
    acExemptSaveBtn.addEventListener('click', async () => {
      acExemptSaveBtn.disabled = true;
      try {
        acState = await postAccessControl({
          ip_block_personal_exempt: !!(acExemptEnabled && acExemptEnabled.checked),
        });
        renderAccessControl();
        showAcExemptMessage(acState.ip_block_personal_exempt
          ? '個人アカウント例外をオンにしました（ブロック中のIPでも個人ログイン済みの人は閲覧できます）'
          : '個人アカウント例外をオフにしました（ブロック中のIPからは個人アカウントでも閲覧できません）');
      } catch (e) { showAcExemptMessage(e.message); } finally { acExemptSaveBtn.disabled = false; }
    });
  }

  /* ユーザー管理（v1.78・owner 専用）。
   * 個人ユーザーの一覧・作成・レベル変更・停止・個別ログアウト・
   * パスワード再発行。データは Worker の KV にあり、ここは
   * /api/owner/users 系の中継を叩くだけ。名前などの表示は textContent
   * で入れる（HTML として解釈させない）。
   * パスワードは作成・再発行の応答で一度だけ返ってくるので、その場で
   * 表示して owner に本人へ渡してもらう（再表示はできない）。 */
  const userListEl = document.getElementById('ownerUserList');
  const userCountEl = document.getElementById('ownerUserCount');
  const userRefreshBtn = document.getElementById('ownerUserRefreshBtn');
  const userCreateBtn = document.getElementById('ownerUserCreateBtn');
  const userNameInput = document.getElementById('ownerUserNameInput');
  const userPasswordInput = document.getElementById('ownerUserPasswordInput');
  const userLevelSelect = document.getElementById('ownerUserLevelSelect');
  const userCreatedEl = document.getElementById('ownerUserCreated');
  const userMessageEl = document.getElementById('ownerUserMessage');
  const showUserMessage = (text) => { if (userMessageEl) userMessageEl.textContent = text; };
  const USER_LEVEL_NAMES = { 0: '一般', 1: 'VIP', 2: 'SVIP' };

  function formatUserDate(iso) {
    if (!iso) return 'まだログインしていません';
    try {
      const d = new Date(iso);
      if (isNaN(d.getTime())) return '';
      return d.toLocaleString('ja-JP', { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    } catch (_e) { return ''; }
  }

  async function postUserApi(path, payload) {
    const res = await fetch(path, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.message || '失敗しました');
    return data;
  }

  function showCreatedPassword(name, password) {
    if (!userCreatedEl) return;
    userCreatedEl.textContent = '';
    const label = document.createElement('div');
    label.textContent = `${name} さんの個人パスワード（この一度だけ表示します。本人に渡してください）：`;
    const pw = document.createElement('div');
    pw.style.fontWeight = 'bold';
    pw.style.fontSize = '18px';
    pw.style.userSelect = 'all';
    pw.textContent = password;
    userCreatedEl.appendChild(label);
    userCreatedEl.appendChild(pw);
  }

  // 一覧読み込み時の全ユーザー（同IPの他ユーザー数を数えるために保持）。
  let loadedUsers = [];

  function countOtherUsersOnIp(user, ip) {
    return loadedUsers.filter((other) => {
      if (!other || other.id === user.id) return false;
      if (other.lastIp === ip) return true;
      return Array.isArray(other.ipHistory)
        && other.ipHistory.some((h) => h && h.ip === ip);
    }).length;
  }

  function renderUserItem(user) {
    const wrap = document.createElement('div');
    wrap.className = 'settings-row settings-row--col';
    wrap.style.marginBottom = '10px';

    const head = document.createElement('div');
    head.className = 'settings-row-info';
    const headLabel = document.createElement('div');
    headLabel.className = 'settings-row-label';
    headLabel.textContent = `${user.name || ''}（${USER_LEVEL_NAMES[user.level] || '一般'}${user.disabled ? '・停止中' : ''}）`;
    head.appendChild(headLabel);
    const headDesc = document.createElement('div');
    headDesc.className = 'settings-row-desc';
    const views = (user.viewToday === null || user.viewToday === undefined) ? '—' : String(user.viewToday);
    headDesc.textContent = `最終ログイン：${formatUserDate(user.lastLoginAt)}／最終アクセス：${user.lastSeenAt ? formatUserDate(user.lastSeenAt) : '記録なし'}／ログイン ${user.loginCount ?? 0} 回／今日の視聴 ${views} 回／今日のDL ${user.dlToday ?? '—'} 回`;
    head.appendChild(headDesc);
    // v1.51: 最終接続IPと直近の接続IP履歴を名前の近くに表示する。
    const ipDesc = document.createElement('div');
    ipDesc.className = 'settings-row-desc';
    if (user.lastIp) {
      const history = Array.isArray(user.ipHistory) ? user.ipHistory : [];
      const past = history.filter((h) => h && h.ip && h.ip !== user.lastIp)
        .map((h) => h.ip);
      ipDesc.textContent = `最終接続IP：${user.lastIp}`
        + (user.lastIpAt ? `（${formatUserDate(user.lastIpAt)}）` : '')
        + (past.length ? `／過去のIP：${past.join('、')}` : '');
    } else {
      ipDesc.textContent = '最終接続IP：まだ記録がありません';
    }
    head.appendChild(ipDesc);
    // 2026-12-21 owner要望: 端末情報（UA）と国コードも表示する。
    if (user.lastUa || user.lastCountry) {
      const uaDesc = document.createElement('div');
      uaDesc.className = 'settings-row-desc';
      uaDesc.textContent = '端末：' + (user.lastUa || '不明')
        + (user.lastCountry ? `／国：${user.lastCountry}` : '');
      head.appendChild(uaDesc);
    }
    wrap.appendChild(head);

    const row = document.createElement('div');
    row.className = 'wallpaper-custom-row';
    const levelSelect = document.createElement('select');
    levelSelect.className = 'settings-text-input';
    [0, 1, 2].forEach((lv) => {
      const opt = document.createElement('option');
      opt.value = String(lv);
      opt.textContent = USER_LEVEL_NAMES[lv];
      if (lv === user.level) opt.selected = true;
      levelSelect.appendChild(opt);
    });
    row.appendChild(levelSelect);

    const levelBtn = document.createElement('button');
    levelBtn.type = 'button';
    levelBtn.className = 'settings-danger-btn wallpaper-apply-btn';
    levelBtn.textContent = 'レベル変更';
    levelBtn.addEventListener('click', async () => {
      levelBtn.disabled = true;
      try {
        await postUserApi('/api/owner/users/update', { id: user.id, level: Number(levelSelect.value) });
        showUserMessage(`${user.name} さんのレベルを ${USER_LEVEL_NAMES[Number(levelSelect.value)]} に変えました`);
        await loadUsers();
      } catch (e) { showUserMessage(e.message); } finally { levelBtn.disabled = false; }
    });
    row.appendChild(levelBtn);

    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'settings-danger-btn wallpaper-apply-btn';
    toggleBtn.textContent = user.disabled ? '再開する' : '停止する（閲覧不可）';
    toggleBtn.addEventListener('click', async () => {
      if (!user.disabled && !window.confirm(`${user.name} さんのアカウントを停止します。停止した瞬間から、その人は個人アカウントでは閲覧できなくなります（ログイン中のセッションもその場で無効になります）。よろしいですか？`)) return;
      toggleBtn.disabled = true;
      try {
        await postUserApi('/api/owner/users/update', { id: user.id, disabled: !user.disabled });
        showUserMessage(user.disabled ? `${user.name} さんを再開しました` : `${user.name} さんを停止しました（個人アカウントでは閲覧できません）`);
        await loadUsers();
      } catch (e) { showUserMessage(e.message); } finally { toggleBtn.disabled = false; }
    });
    row.appendChild(toggleBtn);

    const revokeBtn = document.createElement('button');
    revokeBtn.type = 'button';
    revokeBtn.className = 'settings-danger-btn wallpaper-apply-btn';
    revokeBtn.textContent = 'ログアウト';
    revokeBtn.addEventListener('click', async () => {
      if (!window.confirm(`${user.name} さんだけをログアウトさせます。よろしいですか？`)) return;
      revokeBtn.disabled = true;
      try {
        await postUserApi('/api/owner/users/revoke', { id: user.id });
        showUserMessage(`${user.name} さんをログアウトさせました`);
      } catch (e) { showUserMessage(e.message); } finally { revokeBtn.disabled = false; }
    });
    row.appendChild(revokeBtn);

    const resetPasswordInput = document.createElement('input');
    resetPasswordInput.type = 'text';
    resetPasswordInput.className = 'settings-text-input';
    resetPasswordInput.placeholder = '新しいパスワード（任意・空欄なら自動生成）';
    resetPasswordInput.maxLength = 64;
    resetPasswordInput.autocomplete = 'off';
    row.appendChild(resetPasswordInput);

    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'settings-danger-btn wallpaper-apply-btn';
    resetBtn.textContent = 'パスワード再発行';
    resetBtn.addEventListener('click', async () => {
      const password = (resetPasswordInput.value || '').trim();
      if (password && password.length < 4) {
        showUserMessage('パスワードは4文字以上で入力してください（空欄なら自動生成します）');
        return;
      }
      if (!window.confirm(`${user.name} さんのパスワードを再発行します。古いパスワードは使えなくなり、その人はログアウトされます。よろしいですか？`)) return;
      resetBtn.disabled = true;
      try {
        const payload = { id: user.id };
        if (password) payload.password = password;
        const data = await postUserApi('/api/owner/users/reset-password', payload);
        resetPasswordInput.value = '';
        showCreatedPassword(user.name, data.password);
        showUserMessage('新しいパスワードを表示しました。本人に渡してください');
      } catch (e) { showUserMessage(e.message); } finally { resetBtn.disabled = false; }
    });
    row.appendChild(resetBtn);

    // v1.51: その人の最終接続IPをワンタップでブロックリストへ追加する。
    // 共有IPの警告に、同IPから接続した他の個人ユーザーの人数を含める。
    if (user.lastIp) {
      const blockIpBtn = document.createElement('button');
      blockIpBtn.type = 'button';
      blockIpBtn.className = 'settings-danger-btn wallpaper-apply-btn';
      blockIpBtn.textContent = 'このIPをブロック';
      blockIpBtn.addEventListener('click', async () => {
        const others = countOtherUsersOnIp(user, user.lastIp);
        const extra = others > 0
          ? `記録上、同じIPから接続した他の個人ユーザーが ${others} 人います。その人たちもブロックされます。`
          : '記録上、同じIPから接続した他の個人ユーザーはいません。ただし記録にない人も同じIPを使っている可能性があります。';
        blockIpBtn.disabled = true;
        try {
          if (await blockIpWithConfirm(user.lastIp, `${user.name || ''} の接続IP`, extra)) {
            showUserMessage(`${user.lastIp} をブロックしました（解除は下の「アクセス制限」から）`);
          }
        } catch (e) { showUserMessage(e.message); } finally { blockIpBtn.disabled = false; }
      });
      row.appendChild(blockIpBtn);
    }

    const deleteBtn = document.createElement('button');
    deleteBtn.type = 'button';
    deleteBtn.className = 'settings-danger-btn wallpaper-apply-btn';
    deleteBtn.textContent = 'ユーザーを削除';
    deleteBtn.addEventListener('click', async () => {
      if (!window.confirm(`${user.name} さんを削除します。削除するとログインできなくなり、ログイン中のセッションも無効になります。視聴・ダウンロード回数などの関連データも消えます。削除は取り消せません。よろしいですか？`)) return;
      deleteBtn.disabled = true;
      try {
        await postUserApi('/api/owner/users/delete', { id: user.id });
        showUserMessage(`${user.name} さんを削除しました`);
        await loadUsers();
      } catch (e) { showUserMessage(e.message); } finally { deleteBtn.disabled = false; }
    });
    row.appendChild(deleteBtn);

    wrap.appendChild(row);
    return wrap;
  }

  async function loadUsers() {
    if (!userListEl) return;
    showUserMessage('読み込み中…');
    try {
      const res = await fetch('/api/owner/users', { credentials: 'same-origin' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        showUserMessage(data.message || '一覧の読み込みに失敗しました');
        return;
      }
      const users = Array.isArray(data.users) ? data.users : [];
      loadedUsers = users;
      userListEl.textContent = '';
      users.forEach((user) => userListEl.appendChild(renderUserItem(user)));
      if (userCountEl) userCountEl.textContent = users.length ? `${users.length} 人` : 'まだいません';
      showUserMessage(users.length ? '' : 'まだ個人ユーザーはいません。下のフォームから作成できます');
    } catch (_e) {
      showUserMessage('認証サーバーに接続できませんでした');
    }
  }

  if (userRefreshBtn) userRefreshBtn.addEventListener('click', loadUsers);
  if (userCreateBtn) {
    userCreateBtn.addEventListener('click', async () => {
      const name = (userNameInput && userNameInput.value || '').trim();
      if (!name) { showUserMessage('名前を入力してください'); return; }
      const password = (userPasswordInput && userPasswordInput.value || '').trim();
      if (password && password.length < 4) {
        showUserMessage('パスワードは4文字以上で入力してください（空欄なら自動生成します）');
        return;
      }
      const level = userLevelSelect ? Number(userLevelSelect.value) : 1;
      userCreateBtn.disabled = true;
      showUserMessage('作成中…');
      try {
        const payload = { name, level };
        if (password) payload.password = password;
        const data = await postUserApi('/api/owner/users', payload);
        if (userNameInput) userNameInput.value = '';
        if (userPasswordInput) userPasswordInput.value = '';
        showCreatedPassword(name, data.password);
        showUserMessage(`${name} さんを作成しました。表示されているパスワードを本人に渡してください`);
        await loadUsers();
      } catch (e) {
        showUserMessage(e.message);
      } finally {
        userCreateBtn.disabled = false;
      }
    });
  }

  /* チャット管理（v2.54・owner 専用）。
   * 閉鎖・写真許可・連投間隔・保持件数・お知らせ文の設定と、
   * メッセージの個別削除・全削除。一覧の文章は textContent で入れる。 */
  const chatState = document.getElementById('ownerChatState');
  const chatClosedEl = document.getElementById('ownerChatClosed');
  const chatReadOnlyEl = document.getElementById('ownerChatReadOnly');
  const chatPostRoleEl = document.getElementById('ownerChatPostRole');
  const chatPinnedEl = document.getElementById('ownerChatPinned');
  const chatUnpinBtn = document.getElementById('ownerChatUnpinBtn');
  const chatMutedListEl = document.getElementById('ownerChatMutedList');
  const chatImagesEl = document.getElementById('ownerChatImagesAllowed');
  const chatRateEl = document.getElementById('ownerChatRateSeconds');
  const chatKeepEl = document.getElementById('ownerChatKeepMessages');
  const chatNoticeEl = document.getElementById('ownerChatNotice');
  const chatSaveBtn = document.getElementById('ownerChatConfigSaveBtn');
  const chatRefreshBtn = document.getElementById('ownerChatRefreshBtn');
  const chatClearBtn = document.getElementById('ownerChatClearBtn');
  const chatCountEl = document.getElementById('ownerChatCount');
  const chatListEl = document.getElementById('ownerChatList');
  const chatMessageEl = document.getElementById('ownerChatMessage');
  const showChatMessage = (text) => { if (chatMessageEl) chatMessageEl.textContent = text; };

  function renderChatAdmin(data) {
    const cfg = data.config || {};
    const postRoleLabel = cfg.postRole === 'owner' ? 'ownerだけ'
      : cfg.postRole === 'vip' ? 'VIP以上' : '全員';
    if (chatState) {
      chatState.textContent = '今の状態：' + (cfg.closed ? '閉鎖中' : '開いています')
        + (cfg.readOnly ? '／投稿は一時停止中' : '')
        + '／投稿できるのは' + postRoleLabel
        + '／写真投稿は' + (cfg.imagesAllowed ? '許可' : '禁止')
        + '／連投間隔 ' + (cfg.rateSeconds ?? 3) + '秒'
        + '／保持 ' + (cfg.keepMessages ?? 200) + '件';
    }
    if (chatClosedEl) chatClosedEl.checked = cfg.closed === true;
    if (chatReadOnlyEl) chatReadOnlyEl.checked = cfg.readOnly === true;
    if (chatPostRoleEl) chatPostRoleEl.value = cfg.postRole || 'free';
    if (chatPinnedEl) {
      chatPinnedEl.textContent = cfg.pinned
        ? '固定メッセージ：' + (cfg.pinned.name || '') + '「' + (cfg.pinned.text || '') + '」'
        : '固定メッセージ：なし';
    }
    if (chatUnpinBtn) chatUnpinBtn.disabled = !cfg.pinned;
    if (chatMutedListEl) {
      chatMutedListEl.textContent = '';
      const muted = Array.isArray(cfg.mutedNames) ? cfg.mutedNames : [];
      if (muted.length === 0) {
        const none = document.createElement('div');
        none.className = 'settings-row-desc';
        none.textContent = '投稿禁止中の人はいません';
        chatMutedListEl.appendChild(none);
      }
      muted.forEach((name) => {
        const row = document.createElement('div');
        row.className = 'wallpaper-custom-row';
        const label = document.createElement('span');
        label.className = 'settings-row-desc';
        label.textContent = name;
        const unmuteBtn = document.createElement('button');
        unmuteBtn.className = 'settings-danger-btn';
        unmuteBtn.type = 'button';
        unmuteBtn.textContent = '禁止を解除';
        unmuteBtn.addEventListener('click', async () => {
          unmuteBtn.disabled = true;
          try {
            const res = await fetch('/api/owner/chat/mute', {
              method: 'POST',
              credentials: 'same-origin',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ name, muted: false }),
            });
            const result = await res.json().catch(() => ({}));
            if (res.ok && result.ok) { showChatMessage('投稿禁止を解除しました'); loadChatAdmin(); }
            else showChatMessage(result.message || '解除に失敗しました');
          } catch (_e) {
            showChatMessage('認証サーバーに接続できませんでした');
          } finally {
            unmuteBtn.disabled = false;
          }
        });
        row.appendChild(label);
        row.appendChild(unmuteBtn);
        chatMutedListEl.appendChild(row);
      });
    }
    if (chatImagesEl) chatImagesEl.checked = cfg.imagesAllowed !== false;
    if (chatRateEl) chatRateEl.value = cfg.rateSeconds ?? 3;
    if (chatKeepEl) chatKeepEl.value = cfg.keepMessages ?? 200;
    if (chatNoticeEl) chatNoticeEl.value = cfg.notice || '';
    if (chatCountEl) chatCountEl.textContent = '保存中 ' + (data.count ?? 0) + ' 件';
    if (!chatListEl) return;
    chatListEl.textContent = '';
    const messages = Array.isArray(data.messages) ? data.messages : [];
    if (messages.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'settings-row-desc';
      empty.textContent = 'メッセージはありません';
      chatListEl.appendChild(empty);
      return;
    }
    messages.forEach((m) => {
      const row = document.createElement('div');
      row.className = 'settings-row settings-row--col';
      row.style.marginBottom = '8px';
      const head = document.createElement('div');
      head.className = 'settings-row-label';
      const when = m.ts ? new Date(m.ts).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
      head.textContent = (m.name || '') + '（' + (m.role || 'free') + '）' + when + (m.image ? '・写真つき' : '');
      row.appendChild(head);
      if (m.text) {
        const body = document.createElement('div');
        body.className = 'settings-row-desc';
        body.style.whiteSpace = 'pre-wrap';
        body.textContent = m.text;
        row.appendChild(body);
      }
      const actionRow = document.createElement('div');
      actionRow.className = 'wallpaper-custom-row';
      const delBtn = document.createElement('button');
      delBtn.className = 'settings-danger-btn';
      delBtn.type = 'button';
      delBtn.textContent = '削除';
      delBtn.addEventListener('click', async () => {
        if (!window.confirm('このメッセージを削除しますか？取り消せません。')) return;
        delBtn.disabled = true;
        try {
          const res = await fetch('/api/owner/chat/delete', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: m.id }),
          });
          const result = await res.json().catch(() => ({}));
          if (res.ok && result.ok) { showChatMessage('削除しました'); loadChatAdmin(); }
          else showChatMessage(result.message || '削除に失敗しました');
        } catch (_e) {
          showChatMessage('認証サーバーに接続できませんでした');
        } finally {
          delBtn.disabled = false;
        }
      });
      actionRow.appendChild(delBtn);
      // v2.58: 固定と投稿禁止（owner 専用）。
      if (m.text) {
        const pinBtn = document.createElement('button');
        pinBtn.className = 'settings-danger-btn';
        pinBtn.type = 'button';
        pinBtn.textContent = '固定する';
        pinBtn.addEventListener('click', async () => {
          pinBtn.disabled = true;
          try {
            const res = await fetch('/api/owner/chat/pin', {
              method: 'POST',
              credentials: 'same-origin',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ id: m.id }),
            });
            const result = await res.json().catch(() => ({}));
            if (res.ok && result.ok) { showChatMessage('固定しました'); loadChatAdmin(); }
            else showChatMessage(result.message || '固定に失敗しました');
          } catch (_e) {
            showChatMessage('認証サーバーに接続できませんでした');
          } finally {
            pinBtn.disabled = false;
          }
        });
        actionRow.appendChild(pinBtn);
      }
      if (m.name && m.name !== 'owner' && m.role !== 'owner') {
        const muteBtn = document.createElement('button');
        muteBtn.className = 'settings-danger-btn';
        muteBtn.type = 'button';
        muteBtn.textContent = '投稿禁止にする';
        muteBtn.addEventListener('click', async () => {
          if (!window.confirm('「' + m.name + '」を投稿禁止にしますか？閲覧はできます。')) return;
          muteBtn.disabled = true;
          try {
            const res = await fetch('/api/owner/chat/mute', {
              method: 'POST',
              credentials: 'same-origin',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ name: m.name, muted: true }),
            });
            const result = await res.json().catch(() => ({}));
            if (res.ok && result.ok) { showChatMessage('投稿禁止にしました'); loadChatAdmin(); }
            else showChatMessage(result.message || '投稿禁止に失敗しました');
          } catch (_e) {
            showChatMessage('認証サーバーに接続できませんでした');
          } finally {
            muteBtn.disabled = false;
          }
        });
        actionRow.appendChild(muteBtn);
      }
      row.appendChild(actionRow);
      chatListEl.appendChild(row);
    });
  }

  async function loadChatAdmin() {
    if (!chatState) return;
    try {
      const res = await fetch('/api/owner/chat', { credentials: 'same-origin' });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) renderChatAdmin(data);
      else chatState.textContent = data.message || '読み込めませんでした';
    } catch (_e) {
      chatState.textContent = '認証サーバーに接続できませんでした';
    }
  }

  if (chatSaveBtn) {
    chatSaveBtn.addEventListener('click', async () => {
      chatSaveBtn.disabled = true;
      showChatMessage('保存中…');
      try {
        const res = await fetch('/api/owner/chat/config', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            closed: !!(chatClosedEl && chatClosedEl.checked),
            readOnly: !!(chatReadOnlyEl && chatReadOnlyEl.checked),
            postRole: (chatPostRoleEl && chatPostRoleEl.value) || 'free',
            imagesAllowed: !!(chatImagesEl && chatImagesEl.checked),
            rateSeconds: Number(chatRateEl && chatRateEl.value),
            keepMessages: Number(chatKeepEl && chatKeepEl.value),
            notice: (chatNoticeEl && chatNoticeEl.value) || '',
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.ok) {
          showChatMessage('保存しました（最大30秒で全員に反映されます）');
          loadChatAdmin();
        } else {
          showChatMessage(data.message || '保存に失敗しました');
        }
      } catch (_e) {
        showChatMessage('認証サーバーに接続できませんでした');
      } finally {
        chatSaveBtn.disabled = false;
      }
    });
  }
  if (chatRefreshBtn) chatRefreshBtn.addEventListener('click', loadChatAdmin);
  if (chatUnpinBtn) {
    chatUnpinBtn.addEventListener('click', async () => {
      chatUnpinBtn.disabled = true;
      try {
        const res = await fetch('/api/owner/chat/pin', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: null }),
        });
        const result = await res.json().catch(() => ({}));
        if (res.ok && result.ok) { showChatMessage('固定を外しました'); loadChatAdmin(); }
        else showChatMessage(result.message || '固定解除に失敗しました');
      } catch (_e) {
        showChatMessage('認証サーバーに接続できませんでした');
      } finally {
        chatUnpinBtn.disabled = false;
      }
    });
  }
  if (chatClearBtn) {
    chatClearBtn.addEventListener('click', async () => {
      if (!window.confirm('チャットのメッセージと写真を全部消しますか？取り消せません。')) return;
      chatClearBtn.disabled = true;
      showChatMessage('削除中…');
      try {
        const res = await fetch('/api/owner/chat/clear', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.ok) { showChatMessage('全部消しました'); loadChatAdmin(); }
        else showChatMessage(data.message || '全削除に失敗しました');
      } catch (_e) {
        showChatMessage('認証サーバーに接続できませんでした');
      } finally {
        chatClearBtn.disabled = false;
      }
    });
  }

  /* 要望・お問い合わせ（v1.25・owner 専用）。
   * 一覧は /api/owner/feedback 経由（Render が owner Cookie をつけて Worker へ）。
   * 要望の文章は textContent で入れる（HTML として解釈させない）。 */
  const fbList = document.getElementById('ownerFeedbackList');
  const fbCount = document.getElementById('ownerFeedbackCount');
  const fbRefreshBtn = document.getElementById('ownerFeedbackRefreshBtn');
  const fbMessage = document.getElementById('ownerFeedbackMessage');
  const showFbMessage = (text) => { if (fbMessage) fbMessage.textContent = text; };

  function formatFeedbackDate(iso) {
    try {
      const d = new Date(iso);
      if (isNaN(d.getTime())) return '';
      return d.toLocaleString('ja-JP', { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    } catch (_e) { return ''; }
  }

  function renderFeedbackItem(item) {
    const wrap = document.createElement('div');
    wrap.className = 'settings-row settings-row--col';
    wrap.style.marginBottom = '10px';

    const head = document.createElement('div');
    head.className = 'settings-row-info';
    const headLabel = document.createElement('div');
    headLabel.className = 'settings-row-label';
    headLabel.textContent = (item.read ? '既読' : '未読') + '・' + formatFeedbackDate(item.createdAt);
    head.appendChild(headLabel);
    wrap.appendChild(head);

    const textEl = document.createElement('div');
    textEl.className = 'settings-row-desc';
    textEl.style.whiteSpace = 'pre-wrap';
    textEl.style.color = 'var(--text-primary, #e2e8f0)';
    textEl.textContent = item.text || '';
    wrap.appendChild(textEl);

    if (item.reply) {
      const replyLabel = document.createElement('div');
      replyLabel.className = 'settings-row-label';
      replyLabel.style.marginTop = '8px';
      replyLabel.textContent = '返信（' + formatFeedbackDate(item.repliedAt) + '）';
      wrap.appendChild(replyLabel);
      const replyEl = document.createElement('div');
      replyEl.className = 'settings-row-desc';
      replyEl.style.whiteSpace = 'pre-wrap';
      replyEl.textContent = item.reply;
      wrap.appendChild(replyEl);
    }

    const replyRow = document.createElement('div');
    replyRow.className = 'wallpaper-custom-row';
    const replyInput = document.createElement('textarea');
    replyInput.className = 'settings-text-input';
    replyInput.rows = 2;
    replyInput.maxLength = 1000;
    replyInput.placeholder = '返信を書く（owner だけが見られます）';
    replyInput.value = item.reply || '';
    replyRow.appendChild(replyInput);
    const replyBtn = document.createElement('button');
    replyBtn.className = 'settings-danger-btn wallpaper-apply-btn';
    replyBtn.type = 'button';
    replyBtn.textContent = '返信する';
    replyRow.appendChild(replyBtn);
    wrap.appendChild(replyRow);

    const actionRow = document.createElement('div');
    actionRow.className = 'wallpaper-custom-row';
    if (!item.read) {
      const readBtn = document.createElement('button');
      readBtn.className = 'settings-danger-btn';
      readBtn.type = 'button';
      readBtn.textContent = '既読にする';
      readBtn.addEventListener('click', async () => {
        readBtn.disabled = true;
        try {
          const res = await fetch('/api/owner/feedback/read', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: item.id }),
          });
          if (res.ok) { showFbMessage('既読にしました'); refreshFeedback(); }
          else showFbMessage('既読に失敗しました');
        } catch (_e) {
          showFbMessage('認証サーバーに接続できませんでした');
        } finally {
          readBtn.disabled = false;
        }
      });
      actionRow.appendChild(readBtn);
    }
    wrap.appendChild(actionRow);

    replyBtn.addEventListener('click', async () => {
      const reply = (replyInput.value || '').trim();
      if (!reply || reply.length > 1000) {
        showFbMessage('返信は1〜1000文字で入力してください');
        return;
      }
      replyBtn.disabled = true;
      showFbMessage('返信中…');
      try {
        const res = await fetch('/api/owner/feedback/reply', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: item.id, reply }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.ok) {
          showFbMessage('返信しました（owner だけが見られます）');
          refreshFeedback();
        } else {
          showFbMessage(data.message || '返信に失敗しました');
        }
      } catch (_e) {
        showFbMessage('認証サーバーに接続できませんでした');
      } finally {
        replyBtn.disabled = false;
      }
    });

    return wrap;
  }

  async function refreshFeedback() {
    if (!fbList) return;
    showFbMessage('読み込み中…');
    try {
      const res = await fetch('/api/owner/feedback', { credentials: 'same-origin' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        showFbMessage(data.message || '要望の読み込みに失敗しました');
        return;
      }
      const items = Array.isArray(data.items) ? data.items : [];
      const unread = items.filter((it) => !it.read).length;
      if (fbCount) fbCount.textContent = items.length ? ('全' + items.length + '件（未読' + unread + '件）') : '';
      fbList.textContent = '';
      if (!items.length) {
        showFbMessage('まだ要望は届いていません');
        return;
      }
      showFbMessage('');
      items.forEach((item) => { fbList.appendChild(renderFeedbackItem(item)); });
    } catch (_e) {
      showFbMessage('認証サーバーに接続できませんでした');
    }
  }

  if (fbRefreshBtn) fbRefreshBtn.addEventListener('click', refreshFeedback);
  // owner パネルを開いたときにも一覧を読み込む。
  const _origRefreshOwnerInfo = refreshOwnerInfo;
  refreshOwnerInfo = function () { _origRefreshOwnerInfo(); refreshFeedback(); loadAccessControl(); };
}


function initBlocker() {
  const listEl = document.getElementById('blockerList');
  const chInput = document.getElementById('blockerChannelInput');
  const kwInput = document.getElementById('blockerKeywordInput');
  const chBtn = document.getElementById('blockerChannelAddBtn');
  const kwBtn = document.getElementById('blockerKeywordAddBtn');
  if (!listEl || !window.AbeBlocker) return;

  function render() {
    const data = AbeBlocker.load();
    listEl.textContent = '';
    if (!data.channels.length && !data.keywords.length) {
      listEl.textContent = 'まだ何も登録されていません';
      return;
    }
    const makeRow = (label, onRemove) => {
      const row = document.createElement('div');
      row.className = 'wallpaper-custom-row';
      const span = document.createElement('span');
      span.textContent = label;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'settings-danger-btn wallpaper-apply-btn';
      btn.textContent = '解除';
      btn.addEventListener('click', () => { onRemove(); render(); });
      row.appendChild(span);
      row.appendChild(btn);
      return row;
    };
    data.channels.forEach((c, i) => {
      listEl.appendChild(makeRow('チャンネル: ' + (c.name || c.id), () => AbeBlocker.removeChannel(i)));
    });
    data.keywords.forEach((k, i) => {
      listEl.appendChild(makeRow('キーワード: ' + k, () => AbeBlocker.removeKeyword(i)));
    });
  }

  if (chBtn) chBtn.addEventListener('click', () => {
    const v = (chInput.value || '').trim();
    if (!v) return;
    // UCで始まる24文字前後はチャンネルID、それ以外は名前として扱う
    if (/^UC[A-Za-z0-9_-]{20,}$/.test(v)) AbeBlocker.addChannel(v, '');
    else AbeBlocker.addChannel('', v);
    chInput.value = '';
    render();
  });
  if (kwBtn) kwBtn.addEventListener('click', () => {
    const v = (kwInput.value || '').trim();
    if (!v) return;
    AbeBlocker.addKeyword(v);
    kwInput.value = '';
    render();
  });
  render();
}


/* ===== v2.43 設定検索・端末データ使用量・変更履歴（UI配線） =====
   純粋関数は core/settings-tools.js。端末内処理のみで通信は増えない。 */
function initSettingsTools() {
  initSettingsSearch();
  initStorageUsage();
  initSettingsChangeLog();
}

function initSettingsSearch() {
  const input = document.getElementById('settingsSearchInput');
  const clearBtn = document.getElementById('settingsSearchClearBtn');
  const countEl = document.getElementById('settingsSearchCount');
  const emptyEl = document.getElementById('settingsSearchEmpty');
  const body = document.querySelector('.settings-body');
  if (!input || !body) return;
  const tabLabel = {};
  document.querySelectorAll('.settings-tab').forEach(t => {
    tabLabel[t.dataset.tab] = t.textContent.trim();
  });
  const rows = [...body.querySelectorAll('.settings-row')];
  /* 元から隠れている行（owner専用・条件表示）は検索でも出さない */
  const searchable = rows.filter(r => !r.closest('[hidden]'));
  const rowText = new Map(searchable.map(r => {
    const panel = r.closest('.settings-tab-panel');
    const tab = panel ? (tabLabel[panel.dataset.panel] || '') : '';
    return [r, tab + ' ' + r.textContent];
  }));
  let timer = null;
  function apply() {
    const q = input.value;
    const searching = abeSettingsTerms(q).length > 0;
    body.classList.toggle('settings-searching', searching);
    if (clearBtn) clearBtn.hidden = !input.value;
    let hit = 0;
    for (const r of searchable) {
      const match = !searching || abeSettingsMatches(rowText.get(r), q);
      r.classList.toggle('settings-row--filtered', !match);
      if (searching && match) hit++;
    }
    body.querySelectorAll('.settings-section').forEach(sec => {
      const any = [...sec.querySelectorAll('.settings-row')]
        .some(r => !r.classList.contains('settings-row--filtered') && !r.closest('[hidden]'));
      sec.classList.toggle('settings-section--filtered', searching && !any);
    });
    body.querySelectorAll('.settings-tab-panel').forEach(panel => {
      const any = [...panel.querySelectorAll('.settings-row')]
        .some(r => !r.classList.contains('settings-row--filtered') && !r.closest('[hidden]'));
      panel.style.display = (searching && !any) ? 'none' : '';
    });
    if (countEl) countEl.textContent = searching ? hit + '件の設定が見つかりました' : '';
    if (emptyEl) emptyEl.hidden = !(searching && hit === 0);
  }
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(apply, 120);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && input.value) {
      e.stopPropagation();
      input.value = '';
      apply();
    }
  });
  if (clearBtn) clearBtn.addEventListener('click', () => {
    input.value = '';
    apply();
    input.focus();
  });
}

function initStorageUsage() {
  const listEl = document.getElementById('storageUsageList');
  const refreshBtn = document.getElementById('storageUsageRefreshBtn');
  if (!listEl) return;
  /* 既存の削除導線があるカテゴリだけ、そのボタンを押す形で連携する */
  const deleteBtnFor = {
    '視聴履歴': 'clearHistBtn',
    'お気に入り・あとで見る': 'clearFavBtn',
    'プレイリスト': 'clearPlaylistsBtn',
    '登録チャンネル': 'clearSubsBtn',
    '設定・表示': 'resetSettingsBtn',
  };
  function render() {
    const entries = [];
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k != null) entries.push({ key: k, value: localStorage.getItem(k) || '' });
      }
    } catch (_) {}
    const usage = abeStorageUsage(entries);
    listEl.textContent = '';
    const total = document.createElement('div');
    total.textContent = '合計 約' + abeFormatBytes(usage.total)
      + '（' + entries.length + '種類のデータ）';
    listEl.appendChild(total);
    for (const cat of usage.categories) {
      const row = document.createElement('div');
      row.className = 'storage-usage-row';
      const name = document.createElement('span');
      name.className = 'storage-usage-name';
      name.textContent = cat.name;
      const bar = document.createElement('span');
      bar.className = 'storage-usage-bar';
      const fill = document.createElement('span');
      fill.className = 'storage-usage-fill';
      fill.style.display = 'block';
      fill.style.width = Math.max(cat.percent, 1) + '%';
      bar.appendChild(fill);
      const size = document.createElement('span');
      size.className = 'storage-usage-size';
      size.textContent = '約' + abeFormatBytes(cat.bytes) + '（' + cat.percent + '%）';
      row.append(name, bar, size);
      const btnId = deleteBtnFor[cat.name];
      const target = btnId && document.getElementById(btnId);
      if (target && cat.bytes > 0) {
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'settings-danger-btn';
        del.textContent = '削除…';
        del.addEventListener('click', () => { target.click(); setTimeout(render, 300); });
        row.appendChild(del);
      }
      listEl.appendChild(row);
    }
  }
  window.__abeRefreshStorageUsage = render;
  if (refreshBtn) refreshBtn.addEventListener('click', render);
  render();
}

const ABE_SETTINGS_LOG_KEY = 'abe_settings_change_log_v1';
function initSettingsChangeLog() {
  const listEl = document.getElementById('settingsChangeLogList');
  const clearBtn = document.getElementById('settingsChangeLogClearBtn');
  const body = document.querySelector('.settings-body');
  function load() {
    try { return abeSettingsLogParse(localStorage.getItem(ABE_SETTINGS_LOG_KEY)); }
    catch (_) { return []; }
  }
  function render() {
    if (!listEl) return;
    const list = load();
    listEl.textContent = '';
    if (!list.length) { listEl.textContent = 'まだ記録がありません'; return; }
    for (const item of list) {
      const row = document.createElement('div');
      row.className = 'settings-changelog-row';
      const label = document.createElement('span');
      label.textContent = item.label;
      const when = document.createElement('span');
      when.textContent = new Date(item.at).toLocaleString('ja-JP',
        { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
      row.append(label, when);
      listEl.appendChild(row);
    }
  }
  if (body) body.addEventListener('change', (e) => {
    const el = e.target;
    if (!el || !el.closest) return;
    /* パスワード・自由入力・ファイル・owner管理操作は記録しない */
    if (el.closest('[data-panel="owner"]')) return;
    const type = (el.getAttribute && el.getAttribute('type')) || '';
    if (['password', 'text', 'number', 'file', 'color', 'url', 'search'].includes(type)) return;
    const row = el.closest('.settings-row');
    const labelEl = row && row.querySelector('.settings-row-label');
    if (!labelEl) return;
    const secret = (typeof isSecretMode === 'function') && isSecretMode();
    const next = abeSettingsLogPush(load(),
      { label: labelEl.textContent.trim(), at: Date.now() }, secret);
    if (!secret) {
      try { localStorage.setItem(ABE_SETTINGS_LOG_KEY, JSON.stringify(next)); } catch (_) {}
      render();
    }
  });
  if (clearBtn) clearBtn.addEventListener('click', () => {
    try { localStorage.removeItem(ABE_SETTINGS_LOG_KEY); } catch (_) {}
    render();
  });
  render();
}

})();
