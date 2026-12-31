const KEY_STORAGE = 'rabopnik_wa_api_key';
const LEGACY_KEY_STORAGE = 'onesky_wa_api_key';
const MAX_FILE_BYTES = 50 * 1024 * 1024;
const MAX_MEDIA_FILES = 20;
const MAX_TOTAL_MEDIA_BYTES = 80 * 1024 * 1024;
const TAB_TITLES = {
  chats: 'Chats',
  broadcast: 'Broadcast & Groups',
  'member-add': 'Safe Member Add',
  scheduler: 'Scheduler',
  inbox: 'Single Send & Logs',
  settings: 'Connection & Settings',
};

let activeTab = 'chats';
let allChats = [];
let allContacts = [];
let allGroups = [];
let allAutoGroups = [];
let activeChatJid = '';
let activeChatMessages = [];
let activeChatFetchSeq = 0;
let activeChatViewLimit = 120;
const autoSyncedChatJids = new Set();
let prependingOlderScroll = false;
let forceChatScrollBottom = true;
let myOwnNormalizedJid = '';
let replyTargetMessage = null;
let forwardSourceMessage = null;
const forwardTargetJids = new Set();
let activeJobsFilter = 'all';
let allRecentJobs = [];
let allInboxMessages = [];
let activityDrawerTab = 'delivery';
let directChatHistory = [];
let directHistoryJid = '';
let directHistoryTimer = null;
let selectMode = false;
let lastChatVersion = -1;
let activeGroupFilter = { type: 'all', id: 'all', name: 'All' };
let filterDropdownOpen = false;
const selectedGroupIds = new Set();
let savedNotes = [];
let activeNoteId = '';
let editingNoteId = null;
let groupsAutoLoaded = false;
let chatsBootstrapped = false;
let lastConnStatus = '';
let groupsLoading = false;
let groupsReloadPending = false;
let delayInputsInitialized = false;
let scheduleInputsInitialized = false;
let memberAddInputsInitialized = false;
let groupDelayEdited = false;
let currentDelayRange = { minSec: 3.5, maxSec: 7.5 };
const selectedMedia = { chat: [], group: [], single: [] };
let lastKnownMemberAddBatchId = '';
let lastKnownMemberAddStatus = '';
let lastRenderedMemberAddKey = '';
let sseSource = null;
let sseConnected = false;
let refreshInFlight = false;
let pollTimer = null;

const failedAvatarJids = new Set();
const loadedAvatarJids = new Set();
let myAvatarLoadedFor = '';
let activeChatAvatarLoadedFor = '';
let lastRenderedGroupListKey = '';
let lastRenderedLiveChatKey = '';
let lastRenderedQrDataUrl = '';
let offlineErrorCount = 0;
const SESSION_UI_STATE_KEY = 'rabopnik_ui_session_v1';
const BOOT_CACHE_KEY = 'rabopnik_ui_boot_cache_v1';

function persistUiSessionState() {
  try {
    sessionStorage.setItem(SESSION_UI_STATE_KEY, JSON.stringify({
      activeTab,
      activeChatJid,
    }));
  } catch {
    // Ignore storage quota errors
  }
}

function saveBootCacheSnapshot() {
  try {
    localStorage.setItem(BOOT_CACHE_KEY, JSON.stringify({
      groups: allGroups.slice(0, 300).map((g) => ({
        id: g.id,
        subject: g.subject,
        size: g.size,
        isAdmin: Boolean(g.isAdmin),
        canAddMembers: g.canAddMembers,
        announce: Boolean(g.announce),
      })),
      chats: allChats.slice(0, 120),
      autoGroups: allAutoGroups.slice(0, 20),
    }));
  } catch {
    // Ignore storage quota errors
  }
}

function restoreUiAndCacheSynchronously() {
  try {
    const rawCache = localStorage.getItem(BOOT_CACHE_KEY);
    if (rawCache) {
      const parsed = JSON.parse(rawCache);
      if (Array.isArray(parsed?.groups)) allGroups = parsed.groups;
      if (Array.isArray(parsed?.chats)) allChats = parsed.chats;
      if (Array.isArray(parsed?.autoGroups)) allAutoGroups = parsed.autoGroups;
    }
  } catch {
    // Ignore corrupt local cache
  }
  try {
    const rawUi = sessionStorage.getItem(SESSION_UI_STATE_KEY);
    if (rawUi) {
      const ui = JSON.parse(rawUi);
      if (ui?.activeChatJid && typeof ui.activeChatJid === 'string') {
        activeChatJid = ui.activeChatJid;
      }
      if (ui?.activeTab && TAB_TITLES[ui.activeTab]) {
        activeTab = ui.activeTab;
      }
    }
  } catch {
    // Ignore storage read errors
  }
}

function buildAvatarUrl(jid) {
  if (!jid) return '';
  const k = getStoredApiKey();
  return '/api/chats/' + encodeURIComponent(jid) + '/avatar' + (k ? ('?apiKey=' + encodeURIComponent(k)) : '');
}

function attachAvatarImage(container, jid) {
  if (!container || !jid || failedAvatarJids.has(jid)) return;
  const img = document.createElement('img');
  const alreadyLoaded = loadedAvatarJids.has(jid);
  img.className = alreadyLoaded ? 'wa-avatar-img loaded instant' : 'wa-avatar-img';
  img.loading = alreadyLoaded ? 'eager' : 'lazy';
  img.alt = '';
  img.src = buildAvatarUrl(jid);
  if (img.complete && img.naturalWidth > 0) {
    loadedAvatarJids.add(jid);
    img.classList.add('loaded', 'instant');
  } else {
    img.addEventListener('load', () => {
      if (img.naturalWidth > 0) {
        loadedAvatarJids.add(jid);
        img.classList.add('loaded');
      } else {
        failedAvatarJids.add(jid);
        img.remove();
      }
    });
    img.addEventListener('error', () => {
      failedAvatarJids.add(jid);
      img.remove();
    });
  }
  container.appendChild(img);
}

const MEDIA_ICON_PATHS = {
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="M21 16l-5-5-4 4-3-3-6 6"/>',
  video: '<rect x="2" y="6" width="14" height="12" rx="2"/><polygon points="22 7 16 12 22 17 22 7"/>',
  audio: '<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="22"/>',
  document: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="14" y2="17"/>',
  location: '<path d="M12 21s7-5.6 7-11a7 7 0 1 0-14 0c0 5.4 7 11 7 11Z"/><circle cx="12" cy="10" r="2.5"/>',
  contact: '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  sticker: '<rect x="3" y="3" width="18" height="18" rx="4"/><circle cx="9" cy="10" r="1"/><circle cx="15" cy="10" r="1"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/>',
};

function createMediaIconSvg(mediaType, size = 14) {
  const kind = MEDIA_ICON_PATHS[mediaType] ? mediaType : 'document';
  const span = document.createElement('span');
  span.className = 'wa-preview-ico' + (kind === 'audio' ? ' is-audio' : '');
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = MEDIA_ICON_PATHS[kind];
  span.appendChild(svg);
  return span;
}

function getSidebarMediaLabel(mediaType, text) {
  if (!mediaType || mediaType === 'text') return text || '';
  if (mediaType === 'image') return (!text || text === '[Image]') ? 'Photo' : text;
  if (mediaType === 'video') return (!text || text === '[Video]' || text === '[Video Note]') ? (text === '[Video Note]' ? 'Video Note' : 'Video') : text;
  if (mediaType === 'audio') return text === '[Voice Note]' ? 'Voice Note' : (!text || text === '[Audio]' ? 'Audio' : text);
  if (mediaType === 'document') return String(text || '').replace(/^\[Document:\s*|\]$/g, '').trim() || 'Document';
  if (mediaType === 'sticker') return 'Sticker';
  if (mediaType === 'contact') return String(text || '').replace(/^👤\s*/, '').replace(/^\[Contacts?:\s*|\]$/gi, '').trim() || 'Contact';
  if (mediaType === 'location') return String(text || '').replace(/^📍\s*/, '').replace(/^\[Location:\s*|\]$/gi, '').trim() || 'Location';
  return text || '';
}

function setRailBadge(id, value) {
  const el = document.getElementById(id);
  if (!el) return;
  const num = Number(value) || 0;
  el.textContent = num > 99 ? '99+' : String(num);
  el.classList.toggle('zero', num <= 0);
}

function openMobileMainPane() {
  const shell = document.getElementById('waShell');
  if (shell) shell.classList.add('mobile-show-main');
}

function closeMobileMainPane() {
  const shell = document.getElementById('waShell');
  if (shell) shell.classList.remove('mobile-show-main');
}

function syncSidebarAutoStrip() {
  const strip = document.getElementById('sidebarAutoStrip');
  if (!strip) return;
  const noteEditorOpen = !document.getElementById('noteEditorPanel')?.classList.contains('hidden');
  const shouldShow = selectMode || activeTab === 'broadcast' || activeTab === 'member-add' || noteEditorOpen;
  strip.classList.toggle('hidden', !shouldShow);
}

function toggleSelectMode(enabled) {
  selectMode = Boolean(enabled);
  const cb = document.getElementById('selectModeToggle');
  if (cb) cb.checked = selectMode;
  syncSidebarAutoStrip();
  renderGroupList();
}

function switchTab(tabId) {
  if (!TAB_TITLES[tabId]) return;
  activeTab = tabId;
  document.querySelectorAll('.tab-section').forEach((el) => {
    el.classList.toggle('hidden', el.id !== ('tab-' + tabId));
  });
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-tab') === tabId);
  });
  if (tabId === 'broadcast' || tabId === 'member-add') {
    if (!selectMode) {
      selectMode = true;
      const cb = document.getElementById('selectModeToggle');
      if (cb) cb.checked = true;
    }
  } else {
    selectMode = false;
    const cb = document.getElementById('selectModeToggle');
    if (cb) cb.checked = false;
  }
  syncSidebarAutoStrip();
  persistUiSessionState();
  renderGroupFilterBar();
  renderGroupList();
  if (tabId !== 'chats') {
    openMobileMainPane();
  }
  if (tabId === 'member-add') updateMemberAddEstimate();
  if (tabId === 'inbox') {
    renderDirectChatCanvas();
  }
  if (tabId === 'settings') {
    const qBanner = document.getElementById('quickQrBanner');
    if (qBanner) qBanner.classList.add('hidden');
  }
}

function openDirectSingleChat(prefillPhone) {
  switchTab('inbox');
  const phoneEl = document.getElementById('phoneInput');
  if (phoneEl && typeof prefillPhone === 'string') {
    phoneEl.value = prefillPhone;
  }
  onDirectPhoneInput();
  if (prefillPhone) {
    const msgEl = document.getElementById('msgInput');
    if (msgEl) msgEl.focus();
  } else if (phoneEl) {
    phoneEl.focus();
  }
}

function getStoredApiKey() {
  const current = localStorage.getItem(KEY_STORAGE);
  if (current) return current;
  const legacy = localStorage.getItem(LEGACY_KEY_STORAGE);
  if (legacy) {
    localStorage.setItem(KEY_STORAGE, legacy);
    return legacy;
  }
  return '';
}

function getHeaders() {
  const h = { 'Content-Type': 'application/json' };
  const k = getStoredApiKey();
  if (k) h['x-api-key'] = k;
  return h;
}

function saveKey() {
  const el = document.getElementById('apiKeyInput');
  if (el) {
    const val = el.value.trim();
    localStorage.setItem(KEY_STORAGE, val);
    if (!val) localStorage.removeItem(LEGACY_KEY_STORAGE);
  }
  groupsAutoLoaded = false;
  delayInputsInitialized = false;
  memberAddInputsInitialized = false;
  connectEventsStream();
  loadNotes();
  loadVersionInfo();
  refreshAll();
}
if (document.getElementById('apiKeyInput')) {
  document.getElementById('apiKeyInput').value = getStoredApiKey();
}

function formatDelayText(minSec, maxSec) {
  return minSec === maxSec ? (minSec + ' সেকেন্ড') : (minSec + ' – ' + maxSec + ' সেকেন্ড');
}

function formatBytes(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
}

function updateGroupCharCount() {
  const ta = document.getElementById('groupMsgInput');
  const out = document.getElementById('groupCharCount');
  if (ta && out) out.textContent = ta.value.length + ' chars';
}

function wrapGroupText(marker) {
  const ta = document.getElementById('groupMsgInput');
  if (!ta) return;
  const start = ta.selectionStart || 0;
  const end = ta.selectionEnd || 0;
  const val = ta.value;
  const selected = val.slice(start, end) || 'text';
  ta.value = val.slice(0, start) + marker + selected + marker + val.slice(end);
  ta.focus();
  ta.setSelectionRange(start + marker.length, start + marker.length + selected.length);
  updateGroupCharCount();
}

function insertGroupSnippet(snippet) {
  const ta = document.getElementById('groupMsgInput');
  if (!ta) return;
  const start = ta.selectionStart || 0;
  const end = ta.selectionEnd || 0;
  ta.value = ta.value.slice(0, start) + snippet + ta.value.slice(end);
  ta.focus();
  ta.setSelectionRange(start + snippet.length, start + snippet.length);
  updateGroupCharCount();
}

function onDropZoneDragOver(e, el) {
  e.preventDefault();
  el.classList.add('dragover');
}

function onDropZoneDragLeave(el) {
  el.classList.remove('dragover');
}

function onDropZoneDrop(e, slot, el) {
  e.preventDefault();
  el.classList.remove('dragover');
  if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
    processPickedMediaFiles(slot, Array.from(e.dataTransfer.files));
  }
}

function detectMediaKind(file) {
  const mime = (file.type || '').toLowerCase();
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  if (['jpg', 'jpeg', 'png', 'webp', 'gif'].includes(ext)) return 'image';
  if (['mp4', 'mov', 'mkv', 'webm', 'avi'].includes(ext)) return 'video';
  if (['mp3', 'ogg', 'opus', 'wav', 'm4a'].includes(ext)) return 'audio';
  return 'document';
}

function getMediaDomIds(slot) {
  if (slot === 'group') {
    return { preview: 'groupMediaPreview', input: 'groupMediaInput', status: 'groupSendResult' };
  }
  if (slot === 'chat') {
    return { preview: 'chatMediaPreview', input: 'chatMediaInput', status: 'chatSendStatus' };
  }
  return { preview: 'singleMediaPreview', input: 'singleMediaInput', status: 'sendResult' };
}

function renderMediaPreview(slot) {
  const ids = getMediaDomIds(slot);
  const box = document.getElementById(ids.preview);
  if (!box) return;
  const items = selectedMedia[slot];
  box.innerHTML = '';
  if (!Array.isArray(items) || items.length === 0) {
    box.classList.add('hidden');
    if (slot === 'group') updateGroupCountersAndEstimate();
    return;
  }
  box.classList.remove('hidden');

  // Compact native WhatsApp attachment chips for Direct Single Send
  if (slot === 'single') {
    items.forEach((item, idx) => {
      const chip = document.createElement('div');
      chip.className = 'wa-media-chip';
      chip.title = item.fileName + ' (' + formatBytes(item.sizeBytes) + ')';

      if (item.type === 'image' && item.dataUrl) {
        const thumb = document.createElement('img');
        thumb.className = 'wa-media-chip-thumb';
        thumb.src = item.dataUrl;
        thumb.alt = item.fileName;
        chip.appendChild(thumb);
      } else {
        const icon = document.createElement('span');
        icon.textContent = item.type === 'video' ? '🎬' : (item.type === 'audio' ? '🎵' : '📎');
        chip.appendChild(icon);
      }

      const nameEl = document.createElement('span');
      nameEl.className = 'wa-media-chip-name';
      nameEl.textContent = item.fileName;

      const sizeEl = document.createElement('span');
      sizeEl.className = 'wa-media-chip-size';
      sizeEl.textContent = '(' + formatBytes(item.sizeBytes) + ')';

      const rmBtn = document.createElement('button');
      rmBtn.type = 'button';
      rmBtn.className = 'wa-media-chip-rm';
      rmBtn.title = 'Remove file';
      rmBtn.textContent = '✕';
      rmBtn.addEventListener('click', () => {
        selectedMedia[slot].splice(idx, 1);
        renderMediaPreview(slot);
      });

      chip.appendChild(nameEl);
      chip.appendChild(sizeEl);
      chip.appendChild(rmBtn);
      box.appendChild(chip);
    });

    if (items.length > 1) {
      const clearBtn = document.createElement('button');
      clearBtn.type = 'button';
      clearBtn.className = 'wa-mini-link';
      clearBtn.textContent = 'Clear (' + items.length + ')';
      clearBtn.addEventListener('click', () => clearMediaSelection(slot));
      box.appendChild(clearBtn);
    }
    return;
  }

  const totalBytes = items.reduce((sum, x) => sum + (x.sizeBytes || 0), 0);
  const header = document.createElement('div');
  header.style.display = 'flex';
  header.style.justifyContent = 'space-between';
  header.style.alignItems = 'center';
  header.style.gap = '10px';

  const summary = document.createElement('div');
  summary.className = 'feed-title';
  summary.textContent = 'সংযুক্ত ফাইল: ' + items.length + 'টি (' + formatBytes(totalBytes) + ')';

  const clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.className = 'danger small';
  clearBtn.textContent = 'Clear All Files';
  clearBtn.addEventListener('click', () => clearMediaSelection(slot));

  header.appendChild(summary);
  header.appendChild(clearBtn);
  box.appendChild(header);

  items.forEach((item, idx) => {
    const row = document.createElement('div');
    row.className = 'media-item';
    row.style.justifyContent = 'space-between';

    const left = document.createElement('div');
    left.style.display = 'flex';
    left.style.alignItems = 'center';
    left.style.gap = '10px';
    left.style.minWidth = '0';

    if (item.type === 'image') {
      const img = document.createElement('img');
      img.className = 'media-thumb';
      img.src = item.dataUrl;
      img.alt = item.fileName;
      left.appendChild(img);
    }

    const info = document.createElement('div');
    info.style.minWidth = '0';
    const title = document.createElement('div');
    title.className = 'feed-title';
    title.textContent = '[' + item.type.toUpperCase() + '] ' + item.fileName;
    const sub = document.createElement('div');
    sub.className = 'feed-body';
    sub.textContent = formatBytes(item.sizeBytes) + (item.mimetype ? (' • ' + item.mimetype) : '');
    info.appendChild(title);
    info.appendChild(sub);

    if (item.type === 'audio') {
      const pttWrap = document.createElement('label');
      pttWrap.style.margin = '4px 0 0';
      pttWrap.style.display = 'flex';
      pttWrap.style.alignItems = 'center';
      pttWrap.style.gap = '6px';
      const pttCb = document.createElement('input');
      pttCb.type = 'checkbox';
      pttCb.style.width = 'auto';
      pttCb.checked = Boolean(item.ptt);
      pttCb.addEventListener('change', () => {
        item.ptt = pttCb.checked;
      });
      const pttText = document.createElement('span');
      pttText.textContent = 'Voice Note (PTT)';
      pttWrap.appendChild(pttCb);
      pttWrap.appendChild(pttText);
      info.appendChild(pttWrap);
    }

    left.appendChild(info);

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'secondary small';
    removeBtn.textContent = '✕';
    removeBtn.title = 'Remove file';
    removeBtn.addEventListener('click', () => {
      selectedMedia[slot].splice(idx, 1);
      renderMediaPreview(slot);
    });

    row.appendChild(left);
    row.appendChild(removeBtn);
    box.appendChild(row);
  });

  if (slot === 'group') updateGroupCountersAndEstimate();
}

function clearMediaSelection(slot) {
  const ids = getMediaDomIds(slot);
  selectedMedia[slot] = [];
  const inputEl = document.getElementById(ids.input);
  if (inputEl) inputEl.value = '';
  renderMediaPreview(slot);
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('ফাইল পড়া যায়নি: ' + file.name));
    reader.readAsDataURL(file);
  });
}

async function processPickedMediaFiles(slot, pickedFiles) {
  const ids = getMediaDomIds(slot);
  const resultEl = document.getElementById(ids.status);
  const setStatus = (txt) => {
    if (slot === 'single') {
      setDirectStatus(txt);
    } else if (resultEl) {
      resultEl.textContent = txt;
    }
  };
  if (!Array.isArray(pickedFiles) || pickedFiles.length === 0) return;

  const existing = selectedMedia[slot];
  if (existing.length + pickedFiles.length > MAX_MEDIA_FILES) {
    setStatus('একসাথে সর্বোচ্চ ' + MAX_MEDIA_FILES + 'টি ফাইল যুক্ত করা যাবে।');
    return;
  }

  let runningBytes = existing.reduce((s, x) => s + (x.sizeBytes || 0), 0);
  for (const file of pickedFiles) {
    if (file.size > MAX_FILE_BYTES) {
      setStatus('"' + file.name + '" ফাইলটি 50 MB এর চেয়ে বড়।');
      return;
    }
    runningBytes += file.size;
  }
  if (runningBytes > MAX_TOTAL_MEDIA_BYTES) {
    setStatus('একসাথে মোট ফাইলের সাইজ 80 MB এর কম রাখুন।');
    return;
  }

  setStatus(pickedFiles.length + 'টি ফাইল লোড হচ্ছে...');
  try {
    const loaded = await Promise.all(
      pickedFiles.map(async (file) => ({
        type: detectMediaKind(file),
        fileName: file.name,
        mimetype: file.type || '',
        sizeBytes: file.size,
        dataUrl: await readFileAsDataUrl(file),
        ptt: false,
      }))
    );
    selectedMedia[slot].push(...loaded);
    renderMediaPreview(slot);
    setStatus('');
  } catch (err) {
    setStatus(err.message);
  }
}

async function handleMediaFileChange(slot, inputEl) {
  const pickedFiles = Array.from(inputEl.files || []);
  inputEl.value = '';
  await processPickedMediaFiles(slot, pickedFiles);
}

function parseNoteTextLines(text) {
  const seen = new Set();
  const lines = [];
  for (const raw of (text || '').split(/\r?\n/)) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    lines.push(trimmed);
  }
  return lines;
}

function matchGroupsFromNote(note) {
  const byId = new Map();
  const byName = new Map();
  for (const g of allGroups) {
    byId.set(g.id.toLowerCase(), g.id);
    const subj = (g.subject || '').trim().toLowerCase();
    if (subj) {
      if (!byName.has(subj)) byName.set(subj, []);
      byName.get(subj).push(g.id);
    }
  }

  const lines = parseNoteTextLines(note.content || '');
  const isKeywordMode = note.matchMode === 'keyword';
  const matchedIds = new Set();
  let unmatchedLines = 0;

  for (const line of lines) {
    const key = line.toLowerCase();
    if (byId.has(key)) {
      matchedIds.add(byId.get(key));
    } else if (!isKeywordMode && byName.has(key)) {
      for (const id of byName.get(key)) matchedIds.add(id);
    } else {
      let kw = '';
      if (isKeywordMode) {
        kw = key;
      } else if (key.startsWith('*') && key.endsWith('*') && key.length > 2) {
        kw = key.slice(1, -1).trim();
      } else if (key.startsWith('contains:') && key.length > 9) {
        kw = key.slice(9).trim();
      }
      if (kw) {
        let lineHits = 0;
        for (const g of allGroups) {
          if ((g.subject || '').toLowerCase().includes(kw)) {
            matchedIds.add(g.id);
            lineHits += 1;
          }
        }
        if (lineHits === 0) unmatchedLines += 1;
      } else {
        unmatchedLines += 1;
      }
    }
  }

  if (lines.length === 0 && Array.isArray(note.groupIds)) {
    for (const id of note.groupIds) {
      if (byId.has(String(id).toLowerCase())) {
        matchedIds.add(byId.get(String(id).toLowerCase()));
      }
    }
  }

  return { matchedIds, unmatchedLines };
}

function applyNoteSelection(noteId) {
  activeNoteId = noteId || '';
  renderNotesUI();
  const statusEl = document.getElementById('noteStatusMsg');
  if (!activeNoteId) {
    if (activeGroupFilter.type === 'note') {
      activeGroupFilter = { type: 'all', id: 'all', name: 'All' };
      const searchEl = document.getElementById('groupSearchInput');
      if (searchEl) searchEl.placeholder = 'গ্রুপের নাম দিয়ে খুঁজুন...';
    }
    renderGroupFilterBar();
    renderGroupList();
    if (statusEl) statusEl.textContent = '';
    return;
  }
  const note = savedNotes.find((n) => n.id === activeNoteId);
  if (!note) return;

  activeGroupFilter = { type: 'note', id: note.id, name: note.name };
  const searchEl = document.getElementById('groupSearchInput');
  if (searchEl) searchEl.placeholder = 'Search in ' + note.name + '...';

  if (allGroups.length === 0) {
    renderGroupFilterBar();
    if (statusEl) statusEl.textContent = 'গ্রুপ লোড হওয়ার পর নোটটি অটো-সিলেক্ট হবে।';
    return;
  }

  const { matchedIds, unmatchedLines } = matchGroupsFromNote(note);
  selectedGroupIds.clear();
  for (const id of matchedIds) selectedGroupIds.add(id);
  renderGroupFilterBar();
  renderGroupList();

  let msg = '✓ "' + note.name + '" — ' + matchedIds.size + 'টি গ্রুপ সিলেক্টেড';
  if (unmatchedLines > 0) {
    msg += ' (' + unmatchedLines + 'টি মিলেনি)';
  }
  if (statusEl) statusEl.textContent = msg;
}

function onSelectNoteDropdown() {
  const sel = document.getElementById('noteSelect');
  applyNoteSelection(sel.value);
}

function renderNotesUI() {
  const sel = document.getElementById('noteSelect');
  const pills = document.getElementById('notePills');
  const editBarBtn = document.getElementById('editActiveNoteBarBtn');
  const delBarBtn = document.getElementById('deleteActiveNoteBarBtn');
  if (sel) sel.innerHTML = '';

  if (sel) {
    const defaultOpt = document.createElement('option');
    defaultOpt.value = '';
    defaultOpt.textContent = savedNotes.length > 0
      ? ('সেভ করা নোট (' + savedNotes.length + ')...')
      : '-- কোনো সেভ করা নোট নেই --';
    sel.appendChild(defaultOpt);
  }

  if (pills) pills.innerHTML = '';

  for (const note of savedNotes) {
    const lineCount = parseNoteTextLines(note.content).length || (note.groupIds ? note.groupIds.length : 0);
    if (sel) {
      const opt = document.createElement('option');
      opt.value = note.id;
      opt.textContent = note.name + ' (' + lineCount + ')';
      sel.appendChild(opt);
    }

    if (pills) {
      const wrap = document.createElement('span');
      wrap.className = 'note-chip-group' + (note.id === activeNoteId ? ' active' : '');

      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'note-chip-btn';
      chip.textContent = note.name + ' (' + lineCount + ')';
      chip.title = note.name + ' নোট দিয়ে গ্রুপ সিলেক্ট করুন';
      chip.addEventListener('click', () => applyNoteSelection(note.id));

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'note-chip-del';
      delBtn.textContent = '×';
      delBtn.title = '"' + note.name + '" ডিলিট করুন';
      delBtn.setAttribute('aria-label', 'Delete ' + note.name);
      delBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        void deleteNoteById(note.id);
      });

      wrap.appendChild(chip);
      wrap.appendChild(delBtn);
      pills.appendChild(wrap);
    }
  }
  if (sel) sel.value = activeNoteId;
  const hasActiveNote = Boolean(activeNoteId && savedNotes.some((n) => n.id === activeNoteId));
  if (editBarBtn) editBarBtn.classList.toggle('hidden', !hasActiveNote);
  if (delBarBtn) delBarBtn.classList.toggle('hidden', !hasActiveNote);
}

async function loadNotes() {
  try {
    const res = await fetch('/api/group-notes', { headers: getHeaders() });
    if (!res.ok) return;
    const data = await res.json();
    savedNotes = Array.isArray(data.notes) ? data.notes : [];
    if (activeNoteId && !savedNotes.some((n) => n.id === activeNoteId)) {
      activeNoteId = '';
    }
    if (activeGroupFilter.type === 'note' && !savedNotes.some((n) => n.id === activeGroupFilter.id)) {
      activeGroupFilter = { type: 'all', id: 'all', name: 'All' };
      const searchEl = document.getElementById('groupSearchInput');
      if (searchEl) searchEl.placeholder = 'গ্রুপের নাম দিয়ে খুঁজুন...';
    }
    renderNotesUI();
    renderGroupFilterBar();
    renderGroupList();
  } catch {
    // Ignore transient errors
  }
}

function openNewNoteEditor() {
  editingNoteId = null;
  const titleEl = document.getElementById('noteEditorTitle');
  if (titleEl) titleEl.textContent = 'নতুন গ্রুপ নোট';
  const statusEl = document.getElementById('noteStatusMsg');
  if (statusEl) statusEl.textContent = '';
  document.getElementById('noteNameInput').value = '';
  const selectedNames = allGroups
    .filter((g) => selectedGroupIds.has(g.id))
    .map((g) => g.subject || g.id);
  document.getElementById('noteContentInput').value = selectedNames.join('\n');
  const kwCb = document.getElementById('noteKeywordModeInput');
  if (kwCb) kwCb.checked = false;
  document.getElementById('deleteNoteBtn').classList.add('hidden');
  document.getElementById('noteEditorPanel').classList.remove('hidden');
  syncSidebarAutoStrip();
  document.getElementById('noteNameInput').focus();
}

function openEditNoteEditor() {
  const statusEl = document.getElementById('noteStatusMsg');
  if (!activeNoteId) {
    if (statusEl) statusEl.textContent = 'এডিট করতে আগে একটি নোট সিলেক্ট করুন।';
    return;
  }
  const note = savedNotes.find((n) => n.id === activeNoteId);
  if (!note) return;
  editingNoteId = note.id;
  const titleEl = document.getElementById('noteEditorTitle');
  if (titleEl) titleEl.textContent = 'নোট এডিট: ' + (note.name || '');
  document.getElementById('noteNameInput').value = note.name || '';
  document.getElementById('noteContentInput').value = note.content || (note.groupNames || []).join('\n');
  const kwCb = document.getElementById('noteKeywordModeInput');
  if (kwCb) kwCb.checked = note.matchMode === 'keyword';
  document.getElementById('deleteNoteBtn').classList.remove('hidden');
  document.getElementById('noteEditorPanel').classList.remove('hidden');
  syncSidebarAutoStrip();
  document.getElementById('noteNameInput').focus();
}

function closeNoteEditor() {
  editingNoteId = null;
  document.getElementById('noteEditorPanel').classList.add('hidden');
  syncSidebarAutoStrip();
}

function fillNoteFromChecked() {
  const selectedNames = allGroups
    .filter((g) => selectedGroupIds.has(g.id))
    .map((g) => g.subject || g.id);
  document.getElementById('noteContentInput').value = selectedNames.join('\n');
}

async function selectAllGroupsIntoNote() {
  const statusEl = document.getElementById('noteStatusMsg');
  if (allGroups.length === 0) {
    await loadGroups(true);
  }
  if (allGroups.length === 0) {
    if (statusEl) statusEl.textContent = 'কোনো গ্রুপ লোড করা নেই — WhatsApp কানেক্ট ও সিঙ্ক করে আবার চেষ্টা করুন।';
    return;
  }
  selectAllGroups();
  const names = allGroups.map((g) => g.subject || g.id).filter(Boolean);
  const contentEl = document.getElementById('noteContentInput');
  if (contentEl) contentEl.value = names.join('\n');
  const kwCb = document.getElementById('noteKeywordModeInput');
  if (kwCb) kwCb.checked = false;
  if (statusEl) {
    statusEl.textContent = 'সবগুলো (' + names.length + 'টি) গ্রুপ ১ ক্লিকে সিলেক্ট ও নোটে যোগ হয়েছে। এখন Save Note দিন।';
  }
}

async function saveNote() {
  const statusEl = document.getElementById('noteStatusMsg');
  const name = document.getElementById('noteNameInput').value.trim();
  const content = document.getElementById('noteContentInput').value;
  const matchMode = document.getElementById('noteKeywordModeInput')?.checked ? 'keyword' : 'exact';
  if (!name) {
    statusEl.textContent = 'নোটের নাম লিখুন।';
    return;
  }

  const lines = parseNoteTextLines(content);
  const { matchedIds } = matchGroupsFromNote({ content, groupNames: lines, matchMode });
  const groupIds = Array.from(matchedIds);

  const url = editingNoteId ? ('/api/group-notes/' + encodeURIComponent(editingNoteId)) : '/api/group-notes';
  const method = editingNoteId ? 'PUT' : 'POST';

  try {
    const res = await fetch(url, {
      method,
      headers: getHeaders(),
      body: JSON.stringify({ name, content, groupNames: lines, groupIds, matchMode }),
    });
    const data = await res.json();
    if (!res.ok) {
      statusEl.textContent = 'Error: ' + (data.error || res.status);
      return;
    }
    await loadNotes();
    closeNoteEditor();
    applyNoteSelection(data.note.id);
  } catch (err) {
    statusEl.textContent = 'নোট সেভ করা যায়নি: ' + err.message;
  }
}

async function deleteNoteById(noteId) {
  if (!noteId) return;
  const targetNote = savedNotes.find((n) => n.id === noteId);
  const label = targetNote?.name ? ('"' + targetNote.name + '" ') : '';
  if (!confirm('এই ' + label + 'নোটটি ডিলিট করতে চান?')) return;
  const statusEl = document.getElementById('noteStatusMsg');
  try {
    const res = await fetch('/api/group-notes/' + encodeURIComponent(noteId), {
      method: 'DELETE',
      headers: getHeaders(),
    });
    if (!res.ok) {
      const data = await res.json();
      if (statusEl) statusEl.textContent = 'Error: ' + (data.error || res.status);
      return;
    }
    if (activeNoteId === noteId) activeNoteId = '';
    if (activeGroupFilter.type === 'note' && activeGroupFilter.id === noteId) {
      activeGroupFilter = { type: 'all', id: 'all', name: 'All' };
      const searchEl = document.getElementById('groupSearchInput');
      if (searchEl) searchEl.placeholder = 'Search or start a new chat';
    }
    if (editingNoteId === noteId) {
      closeNoteEditor();
    }
    await loadNotes();
    renderGroupFilterMenu();
    if (statusEl) statusEl.textContent = 'নোটটি ডিলিট হয়েছে।';
  } catch (err) {
    if (statusEl) statusEl.textContent = 'ডিলিট ব্যর্থ: ' + err.message;
  }
}

async function deleteActiveNote() {
  if (!editingNoteId) return;
  await deleteNoteById(editingNoteId);
}

async function deleteSelectedNote() {
  if (!activeNoteId) return;
  await deleteNoteById(activeNoteId);
}

async function copyTextToClipboard(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  document.execCommand('copy');
  document.body.removeChild(ta);
}

async function copyGroupNames(onlySelected) {
  const msgEl = document.getElementById('groupCopyMsg');
  const source = onlySelected
    ? allGroups.filter((g) => selectedGroupIds.has(g.id))
    : allGroups;
  if (source.length === 0) {
    if (msgEl) msgEl.textContent = onlySelected ? 'কপি করার জন্য আগে গ্রুপ সিলেক্ট করুন।' : 'কোনো গ্রুপ লোড করা নেই।';
    return;
  }
  const text = source.map((g) => g.subject || g.id).join('\n');
  try {
    await copyTextToClipboard(text);
    if (msgEl) msgEl.textContent = '✓ ' + source.length + 'টি গ্রুপের নাম কপি হয়েছে';
  } catch (err) {
    if (msgEl) msgEl.textContent = 'কপি করা যায়নি: ' + err.message;
  }
}

async function copySmartGroupNames() {
  await copyGroupNames(selectedGroupIds.size > 0);
}

function getActiveGroupDelayRange() {
  const minEl = document.getElementById('groupMinDelayInput');
  const maxEl = document.getElementById('groupMaxDelayInput');
  const rawMin = minEl ? Number(minEl.value) : NaN;
  const rawMax = maxEl ? Number(maxEl.value) : NaN;
  const minSec = Number.isFinite(rawMin) && rawMin >= 0 ? rawMin : currentDelayRange.minSec;
  const maxSec = Number.isFinite(rawMax) && rawMax >= 0 ? Math.max(minSec, rawMax) : Math.max(minSec, currentDelayRange.maxSec);
  return { minSec, maxSec };
}

function onGroupDelayInput() {
  groupDelayEdited = true;
  updateGroupCountersAndEstimate();
}

function formatDurationBn(totalSec) {
  const sec = Math.max(0, Math.round(totalSec));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) {
    return m > 0 ? (h + ' ঘণ্টা ' + m + ' মিনিট') : (h + ' ঘণ্টা');
  }
  if (m > 0) {
    return s > 0 ? (m + ' মিনিট ' + s + ' সেকেন্ড') : (m + ' মিনিট');
  }
  return s + ' সেকেন্ড';
}

function updateMemberAddEstimate() {
  const banner = document.getElementById('addMembersEstimateBanner');
  if (!banner) return;
  const gCount = selectedGroupIds.size;
  const rawPhones = (document.getElementById('addMembersPhonesInput')?.value || '').trim();
  const phones = rawPhones
    ? Array.from(new Set(rawPhones.split(/[\r\n,;\t]+/).map((s) => s.trim()).filter(Boolean)))
    : [];
  const pCount = phones.length;
  const minSec = Math.max(5, Number(document.getElementById('addMemberMinDelayInput')?.value) || 15);
  const maxSec = Math.max(minSec, Number(document.getElementById('addMemberMaxDelayInput')?.value) || 30);
  const cooldownEvery = Math.max(0, Number(document.getElementById('addMemberCooldownEveryInput')?.value) || 0);
  const cooldownSec = Math.max(0, Number(document.getElementById('addMemberCooldownSecInput')?.value) || 0);

  if (gCount === 0 || pCount === 0) {
    banner.textContent = 'গ্রুপ সিলেক্ট ও নাম্বার লিখলে আনুমানিক সময় দেখাবে • বর্তমান সেটিংসে ২০০টি গ্রুপে (১ নাম্বার) আনুমানিক সময়: ~' + formatDurationBn(199 * minSec + (cooldownEvery > 0 ? Math.floor(199 / cooldownEvery) * cooldownSec : 0)) + ' – ' + formatDurationBn(199 * maxSec + (cooldownEvery > 0 ? Math.floor(199 / cooldownEvery) * cooldownSec : 0)) + '।';
    return;
  }

  const selectedObjs = allGroups.filter((g) => selectedGroupIds.has(g.id));
  const eligibleGroups = selectedObjs.filter((g) => g.canAddMembers !== false && (g.canAddMembers !== undefined || g.isAdmin)).length || gCount;
  const totalOps = eligibleGroups * pCount;
  const gaps = Math.max(0, totalOps - 1);
  const cooldowns = cooldownEvery > 0 && cooldownSec > 0 && gaps > 0 ? Math.floor(gaps / cooldownEvery) : 0;
  const minTotalSec = gaps * minSec + cooldowns * cooldownSec;
  const maxTotalSec = gaps * maxSec + cooldowns * cooldownSec;
  const avgTotalSec = Math.round((minTotalSec + maxTotalSec) / 2);

  let txt = eligibleGroups + 'টি যোগ্য গ্রুপ × ' + pCount + 'টি নাম্বার = ' + totalOps + 'টি অ্যাড • আনুমানিক সময়: '
    + formatDurationBn(minTotalSec) + ' – ' + formatDurationBn(maxTotalSec) + ' (গড়ে ~' + formatDurationBn(avgTotalSec) + ')';
  if (totalOps > 50) {
    txt += ' • সতর্কতা: একদিনে ৫০+ গ্রুপে অ্যাডে WhatsApp ঝুঁকি থাকে, তাই কমপক্ষে ১৫–৩০ সেকেন্ড বিরতি ও পুরনো বিশ্বস্ত সিম ব্যবহার করুন।';
  }
  banner.textContent = txt;
}

function updateGroupCountersAndEstimate() {
  const n = selectedGroupIds.size;
  const totalEl = document.getElementById('totalGroupCount');
  if (totalEl) totalEl.textContent = String(allGroups.length);
  const selEl = document.getElementById('selectedGroupCount');
  if (selEl) selEl.textContent = n + ' টি';
  setRailBadge('navSelectedGroupsBadge', n);
  const addSelEl = document.getElementById('addMembersSelectedCount');
  if (addSelEl) addSelEl.textContent = n + ' টি সিলেক্টেড';
  const targetChip = document.getElementById('broadcastTargetChip');
  if (targetChip) targetChip.textContent = n + ' Groups Selected';
  const noteCardCount = document.getElementById('activeNoteCardCount');
  if (noteCardCount) noteCardCount.textContent = n + ' selected';
  const selPreview = document.getElementById('broadcastSelectedPreview');
  const selHint = document.getElementById('broadcastNoteHint');
  if (selPreview) {
    selPreview.innerHTML = '';
    const selectedObjs = allGroups.filter((g) => selectedGroupIds.has(g.id));
    for (const g of selectedObjs.slice(0, 8)) {
      const chip = document.createElement('span');
      chip.className = 'note-pill active';
      chip.textContent = g.subject || g.id;
      chip.title = g.subject || g.id;
      selPreview.appendChild(chip);
    }
    if (selectedObjs.length > 8) {
      const more = document.createElement('span');
      more.className = 'note-pill';
      more.textContent = '+' + (selectedObjs.length - 8) + ' more';
      selPreview.appendChild(more);
    }
    if (selHint) {
      selHint.textContent = selectedObjs.length > 0
        ? (activeNoteId ? ('অ্যাক্টিভ নোট ও ' + selectedObjs.length + 'টি গ্রুপ রেডি।') : (selectedObjs.length + 'টি গ্রুপ ব্রডকাস্টের জন্য সিলেক্টেড।'))
        : 'বাম পাশ থেকে গ্রুপ বা সেভ করা নোট সিলেক্ট করুন।';
    }
  }

  const targetInfo = document.getElementById('addMembersTargetInfo');
  if (targetInfo) {
    if (n === 0) {
      targetInfo.textContent = 'কমপক্ষে ১টি গ্রুপ সিলেক্ট করুন ("Broadcast & Groups" থেকে অথবা উপরের নোট চিপ থেকে)।';
    } else {
      const selectedObjs = allGroups.filter((g) => selectedGroupIds.has(g.id));
      const namesPreview = selectedObjs.slice(0, 3).map((g) => g.subject || g.id).join(', ') + (n > 3 ? ' +' + (n - 3) + ' more' : '');
      const restrictedNonAdminCount = selectedObjs.filter((g) => g.canAddMembers === false || (g.canAddMembers === undefined && !g.isAdmin)).length;
      targetInfo.textContent = 'টার্গেট গ্রুপ (' + n + 'টি): ' + namesPreview + (restrictedNonAdminCount > 0 ? ' • সতর্কতা: ' + restrictedNonAdminCount + 'টি গ্রুপে অ্যাডমিন অনুমতি নেই (সেফলি স্কিপ হবে)' : ' • সবগুলো গ্রুপে অ্যাড অনুমতি আছে');
    }
  }

  const est = document.getElementById('groupEstimateBanner');
  const activeRange = getActiveGroupDelayRange();
  const delayTxt = formatDelayText(activeRange.minSec, activeRange.maxSec);
  const filesCount = Array.isArray(selectedMedia.group) ? selectedMedia.group.length : 0;
  const totalMsgs = n * Math.max(1, filesCount);
  if (n === 0) {
    est.textContent = 'প্রতি মেসেজের ডিলে: ' + delayTxt + ' • ডানদিক থেকে গ্রুপ সিলেক্ট করুন।';
  } else if (totalMsgs <= 1) {
    est.textContent = 'প্রতি মেসেজের ডিলে: ' + delayTxt + ' • ১টি গ্রুপে তাৎক্ষণিক পাঠানো হবে।';
  } else {
    const gaps = totalMsgs - 1;
    const minTotal = Math.round(gaps * activeRange.minSec);
    const maxTotal = Math.round(gaps * activeRange.maxSec);
    const totalTxt = minTotal === maxTotal ? ('~' + minTotal + ' সেকেন্ড') : ('~' + minTotal + ' – ' + maxTotal + ' সেকেন্ড');
    const detailTxt = filesCount > 1 ? (n + 'টি গ্রুপ × ' + filesCount + 'টি ফাইল = ' + totalMsgs + 'টি মেসেজ') : (n + 'টি গ্রুপ');
    est.textContent = 'প্রতি মেসেজের ডিলে: ' + delayTxt + ' • ' + detailTxt + ' পাঠাতে আনুমানিক সময়: ' + totalTxt;
  }
  updateMemberAddEstimate();
}

function getInitials(name) {
  const clean = String(name || '').trim();
  if (!clean) return 'R';
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase();
}

function hashColorIndex(str, mod) {
  let h = 0;
  const s = String(str || '');
  for (let i = 0; i < s.length; i += 1) {
    h = ((h << 5) - h + s.charCodeAt(i)) | 0;
  }
  return Math.abs(h) % mod;
}

function formatChatTime(tsMs) {
  if (!tsMs) return '';
  const d = new Date(tsMs);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  if (sameDay) {
    return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).toLowerCase();
  }
  const yest = new Date(now);
  yest.setDate(now.getDate() - 1);
  const isYest = d.getFullYear() === yest.getFullYear() && d.getMonth() === yest.getMonth() && d.getDate() === yest.getDate();
  if (isYest) return 'Yesterday';
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function formatBubbleClockTime(tsMs) {
  if (!tsMs) return '';
  const d = new Date(tsMs);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).toLowerCase();
}

function formatFullTimestampTooltip(tsMs) {
  if (!tsMs) return '';
  const d = new Date(tsMs);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString([], {
    weekday: 'short',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function formatDateDivider(tsMs) {
  if (!tsMs) return 'Today';
  const d = new Date(tsMs);
  if (Number.isNaN(d.getTime())) return 'Today';
  const now = new Date();
  if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()) {
    return 'Today';
  }
  const yest = new Date(now);
  yest.setDate(now.getDate() - 1);
  if (d.getFullYear() === yest.getFullYear() && d.getMonth() === yest.getMonth() && d.getDate() === yest.getDate()) {
    return 'Yesterday';
  }
  return d.toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' });
}

function getAllUnifiedChats() {
  if (Array.isArray(allChats) && allChats.length > 0) {
    if (!Array.isArray(allGroups) || allGroups.length === 0) return allChats;
    const seen = new Set(allChats.map((c) => c.jid));
    const missingGroups = [];
    for (const g of allGroups) {
      if (!g?.id || seen.has(g.id)) continue;
      seen.add(g.id);
      missingGroups.push({
        jid: g.id,
        id: g.id,
        name: g.subject || g.id,
        isGroup: true,
        size: g.size || 0,
        isAdmin: Boolean(g.isAdmin),
        canAddMembers: g.canAddMembers,
        memberAddMode: Boolean(g.memberAddMode),
        announce: Boolean(g.announce),
        restrict: Boolean(g.restrict),
        isCommunity: Boolean(g.isCommunity),
        isCommunityAnnounce: Boolean(g.isCommunityAnnounce),
        unreadCount: 0,
        lastMessage: '',
        lastMessageSender: null,
        lastMessageFromMe: false,
        lastMessageAt: 0,
      });
    }
    return missingGroups.length > 0 ? allChats.concat(missingGroups) : allChats;
  }
  return allGroups.map((g) => ({
    jid: g.id,
    id: g.id,
    name: g.subject || g.id,
    isGroup: true,
    size: g.size || 0,
    isAdmin: Boolean(g.isAdmin),
    canAddMembers: g.canAddMembers,
    memberAddMode: Boolean(g.memberAddMode),
    announce: Boolean(g.announce),
    restrict: Boolean(g.restrict),
    isCommunity: Boolean(g.isCommunity),
    isCommunityAnnounce: Boolean(g.isCommunityAnnounce),
    unreadCount: 0,
    lastMessage: '',
    lastMessageSender: null,
    lastMessageFromMe: false,
    lastMessageAt: 0,
  }));
}

function getScopedGroupIdSet() {
  if (!activeGroupFilter || activeGroupFilter.type === 'all' || activeGroupFilter.type === 'unread' || activeGroupFilter.type === 'groups' || activeGroupFilter.type === 'admin') {
    return null;
  }
  if (activeGroupFilter.type === 'auto') {
    const ag = allAutoGroups.find((item) => item.id === activeGroupFilter.id);
    return ag ? new Set(ag.groupIds || []) : null;
  }
  if (activeGroupFilter.type === 'note') {
    const note = savedNotes.find((n) => n.id === activeGroupFilter.id);
    if (!note) return null;
    return matchGroupsFromNote(note).matchedIds;
  }
  return null;
}

function getFilteredChats() {
  const unified = getAllUnifiedChats();
  const scopedSet = getScopedGroupIdSet();
  let base = unified;
  if (activeGroupFilter.type === 'unread') {
    base = unified.filter((c) => (c.unreadCount || 0) > 0);
  } else if (activeGroupFilter.type === 'groups') {
    base = unified.filter((c) => c.isGroup);
  } else if (activeGroupFilter.type === 'admin') {
    base = unified.filter((c) => c.isGroup && (c.canAddMembers !== false && (c.canAddMembers !== undefined || c.isAdmin)));
  } else if (scopedSet) {
    base = unified.filter((c) => scopedSet.has(c.jid));
  }
  const searchInput = document.getElementById('groupSearchInput');
  const q = (searchInput ? searchInput.value : '').trim().toLowerCase();
  if (!q) return base;
  const matchedChats = base.filter((c) =>
    (c.name || '').toLowerCase().includes(q)
    || (c.jid || '').toLowerCase().includes(q)
    || (c.lastMessage || '').toLowerCase().includes(q)
  );
  if (activeGroupFilter.type === 'all' && Array.isArray(allContacts) && allContacts.length > 0) {
    const existingJids = new Set(matchedChats.map((c) => c.jid));
    for (const ct of allContacts) {
      if (!ct?.jid || existingJids.has(ct.jid)) continue;
      const hit = (ct.name || '').toLowerCase().includes(q)
        || (ct.phone || '').toLowerCase().includes(q)
        || ct.jid.toLowerCase().includes(q);
      if (hit) {
        matchedChats.push({
          jid: ct.jid,
          id: ct.jid,
          name: ct.name || ct.phone || ct.jid,
          phone: ct.phone || '',
          isGroup: false,
          isContactResult: true,
          unreadCount: 0,
          lastMessage: '',
          lastMessageAt: 0,
        });
        existingJids.add(ct.jid);
        if (matchedChats.length >= 250) break;
      }
    }
  }
  return matchedChats;
}

function getFilteredGroups() {
  return getFilteredChats()
    .filter((c) => c.isGroup)
    .map((c) => allGroups.find((g) => g.id === c.jid) || { id: c.jid, subject: c.name, size: c.size || 0 });
}

function selectGroupFilter(filterType, filterId, opts) {
  const shouldAutoSelect = !opts || opts.autoSelect !== false;
  filterDropdownOpen = false;
  const searchEl = document.getElementById('groupSearchInput');
  if (filterType === 'all') {
    activeGroupFilter = { type: 'all', id: 'all', name: 'All' };
    if (searchEl) searchEl.placeholder = 'Search or start a new chat';
    renderGroupFilterBar();
    renderGroupList();
    return;
  }
  if (filterType === 'unread') {
    activeGroupFilter = { type: 'unread', id: 'unread', name: 'Unread' };
    if (searchEl) searchEl.placeholder = 'Search unread chats...';
    renderGroupFilterBar();
    renderGroupList();
    return;
  }
  if (filterType === 'groups') {
    activeGroupFilter = { type: 'groups', id: 'groups', name: 'Groups' };
    if (searchEl) searchEl.placeholder = 'Search in Groups...';
    renderGroupFilterBar();
    renderGroupList();
    return;
  }
  if (filterType === 'admin') {
    activeGroupFilter = { type: 'admin', id: 'admin', name: 'Admin Only' };
    if (searchEl) searchEl.placeholder = 'Filter admin groups...';
    renderGroupFilterBar();
    renderGroupList();
    return;
  }

  if (filterType === 'note') {
    const note = savedNotes.find((n) => n.id === filterId);
    if (!note) return;
    activeGroupFilter = { type: 'note', id: note.id, name: note.name };
    if (searchEl) searchEl.placeholder = 'Search in ' + note.name + '...';
    if (shouldAutoSelect) {
      applyNoteSelection(note.id);
    } else {
      renderGroupFilterBar();
      renderGroupList();
    }
    return;
  }

  const ag = allAutoGroups.find((item) => item.id === filterId);
  if (!ag) return;
  activeGroupFilter = { type: 'auto', id: ag.id, name: ag.name };
  activeNoteId = '';
  renderNotesUI();
  if (searchEl) searchEl.placeholder = 'Search in ' + ag.name + '...';

  const msgEl = document.getElementById('groupCopyMsg');
  if (shouldAutoSelect) {
    selectedGroupIds.clear();
    for (const gid of (ag.groupIds || [])) {
      selectedGroupIds.add(gid);
    }
    if (msgEl) {
      msgEl.textContent = '"' + ag.name + '" থেকে ' + (ag.groupIds || []).length + 'টি গ্রুপ ফিল্টার ও সিলেক্ট হয়েছে।';
    }
  }
  renderGroupFilterBar();
  renderGroupList();
}

function toggleFilterDropdown(e) {
  if (e) e.stopPropagation();
  filterDropdownOpen = !filterDropdownOpen;
  renderGroupFilterMenu();

  const settingsLists = document.getElementById('settingsListsChips');
  if (settingsLists) {
    settingsLists.innerHTML = '';
    if (allAutoGroups.length === 0) {
      const sp = document.createElement('span');
      sp.className = 'muted';
      sp.style.fontSize = '12px';
      sp.textContent = 'এখনো কোনো WhatsApp লিস্ট পাওয়া যায়নি — Sync বাটনে ক্লিক করুন।';
      settingsLists.appendChild(sp);
    } else {
      for (const ag of allAutoGroups.slice(0, 12)) {
        const chip = document.createElement('span');
        chip.className = 'note-pill' + (ag.source === 'whatsapp_list' ? ' active' : '');
        chip.textContent = ag.name + ' (' + ag.count + ')';
        settingsLists.appendChild(chip);
      }
    }
  }
}

function appendFilterMenuItem(menu, { type, id, label, countText, isActive, onClick }) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'wa-filter-menu-item' + (isActive ? ' active' : '');
  btn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    if (onClick) onClick();
    else selectGroupFilter(type, id);
  });

  const left = document.createElement('span');
  left.className = 'wa-filter-menu-left';
  const check = document.createElement('span');
  check.className = 'wa-filter-menu-check';
  check.textContent = isActive ? '✓' : '';
  const txt = document.createElement('span');
  txt.textContent = label;
  left.appendChild(check);
  left.appendChild(txt);
  btn.appendChild(left);

  if (countText) {
    const cnt = document.createElement('span');
    cnt.className = 'wa-filter-menu-count';
    cnt.textContent = countText;
    btn.appendChild(cnt);
  }
  menu.appendChild(btn);
}

function renderGroupFilterMenu() {
  const menu = document.getElementById('groupFilterDropdownMenu');
  const dropBtn = document.getElementById('groupFilterDropdownBtn');
  if (dropBtn) dropBtn.classList.toggle('active', filterDropdownOpen);
  if (!menu) return;
  if (!filterDropdownOpen) {
    menu.classList.add('hidden');
    return;
  }
  menu.classList.remove('hidden');
  menu.innerHTML = '';

  const unreadCountChats = getAllUnifiedChats().filter((c) => (c.unreadCount || 0) > 0).length;
  appendFilterMenuItem(menu, {
    type: 'all',
    id: 'all',
    label: 'All',
    countText: String(allGroups.length),
    isActive: activeGroupFilter.type === 'all',
  });
  appendFilterMenuItem(menu, {
    type: 'unread',
    id: 'unread',
    label: 'Unread',
    countText: unreadCountChats > 0 ? String(unreadCountChats) : '',
    isActive: activeGroupFilter.type === 'unread',
  });
  appendFilterMenuItem(menu, {
    type: 'groups',
    id: 'groups',
    label: 'Groups',
    countText: String(allGroups.length),
    isActive: activeGroupFilter.type === 'groups',
  });

  const waListItems = allAutoGroups.filter((ag) => ag.source === 'whatsapp_list');
  const communityItems = allAutoGroups.filter((ag) => ag.source === 'community');
  const nameItems = allAutoGroups.filter((ag) => ag.source === 'name');

  const addSection = (title, items, filterType) => {
    if (!items || items.length === 0) return;
    const sec = document.createElement('div');
    sec.className = 'wa-filter-menu-section';
    sec.textContent = title;
    menu.appendChild(sec);
    for (const item of items) {
      const id = item.id;
      const label = item.name;
      const countText = String(item.count !== undefined ? item.count : '');
      const isActive = activeGroupFilter.type === filterType && activeGroupFilter.id === id;
      appendFilterMenuItem(menu, { type: filterType, id, label, countText, isActive });
    }
  };

  addSection('WhatsApp Lists & Labels', waListItems, 'auto');
  addSection('Communities', communityItems, 'auto');
  addSection('Auto Name Groups', nameItems, 'auto');

  if (savedNotes.length > 0) {
    const sec = document.createElement('div');
    sec.className = 'wa-filter-menu-section';
    sec.textContent = 'Saved Notes';
    menu.appendChild(sec);
    for (const note of savedNotes) {
      const isActive = activeGroupFilter.type === 'note' && activeGroupFilter.id === note.id;
      const hitCount = matchGroupsFromNote(note).matchedIds.size;
      const row = document.createElement('div');
      row.className = 'wa-filter-menu-row';
      appendFilterMenuItem(row, {
        type: 'note',
        id: note.id,
        label: note.name,
        countText: String(hitCount),
        isActive,
      });
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'wa-filter-menu-del';
      delBtn.textContent = '×';
      delBtn.title = '"' + note.name + '" ডিলিট করুন';
      delBtn.setAttribute('aria-label', 'Delete ' + note.name);
      delBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        filterDropdownOpen = false;
        renderGroupFilterMenu();
        void deleteNoteById(note.id);
      });
      row.appendChild(delBtn);
      menu.appendChild(row);
    }
  }

  const div = document.createElement('div');
  div.className = 'wa-filter-menu-divider';
  menu.appendChild(div);

  appendFilterMenuItem(menu, {
    type: 'action',
    id: 'sync-wa-lists',
    label: '↻ Sync WhatsApp Lists',
    countText: '',
    isActive: false,
    onClick: () => {
      filterDropdownOpen = false;
      renderGroupFilterMenu();
      syncWhatsAppLists();
    },
  });
  appendFilterMenuItem(menu, {
    type: 'action',
    id: 'new-list-note',
    label: '+ New list',
    countText: '',
    isActive: false,
    onClick: () => {
      filterDropdownOpen = false;
      renderGroupFilterMenu();
      openNewNoteEditor();
    },
  });
}

function renderGroupFilterBar() {
  const bar = document.getElementById('groupFilterBar');
  if (bar) {
    bar.innerHTML = '';

    const addPill = (label, isActive, onClick, title) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'wa-filter-pill' + (isActive ? ' active' : '');
      btn.textContent = label;
      if (title) btn.title = title;
      btn.addEventListener('click', onClick);
      bar.appendChild(btn);
    };

    const unreadCountChats = getAllUnifiedChats().filter((c) => (c.unreadCount || 0) > 0).length;
    if (activeTab === 'member-add') {
      const adminCount = allGroups.filter((g) => g.canAddMembers !== false && (g.canAddMembers !== undefined || g.isAdmin)).length;
      addPill(
        'Admin Only (' + adminCount + ')',
        activeGroupFilter.type === 'admin',
        () => selectGroupFilter('admin', 'admin'),
        'শুধু অ্যাডমিন অনুমতি থাকা গ্রুপ দেখান'
      );
    }
    addPill(
      'All (' + allGroups.length + ')',
      activeGroupFilter.type === 'all',
      () => selectGroupFilter('all', 'all'),
      'সব চ্যাট ও গ্রুপ দেখান'
    );
    addPill(
      unreadCountChats > 0 ? ('Unread ' + unreadCountChats) : 'Unread',
      activeGroupFilter.type === 'unread',
      () => selectGroupFilter('unread', 'unread'),
      'না পড়া চ্যাট দেখান'
    );
    addPill(
      'Groups',
      activeGroupFilter.type === 'groups',
      () => selectGroupFilter('groups', 'groups'),
      'শুধু গ্রুপ দেখান'
    );

    const waListsOnly = allAutoGroups.filter((ag) => ag.source === 'whatsapp_list');
    if (activeGroupFilter.type === 'auto') {
      const currentAg = allAutoGroups.find((ag) => ag.id === activeGroupFilter.id);
      if (currentAg) {
        const iconPrefix = currentAg.source === 'community' ? 'Community · ' : '';
        addPill(
          iconPrefix + currentAg.name + ' (' + currentAg.count + ')',
          true,
          () => selectGroupFilter('auto', currentAg.id),
          currentAg.source === 'whatsapp_list' ? 'WhatsApp List: ' + currentAg.name : 'Auto Group: ' + currentAg.name
        );
      }
    } else if (activeGroupFilter.type === 'note') {
      const activeNote = savedNotes.find((n) => n.id === activeGroupFilter.id);
      if (activeNote) {
        addPill(activeNote.name, true, () => selectGroupFilter('note', activeNote.id), 'Active Note: ' + activeNote.name);
      }
    } else if (waListsOnly.length > 0) {
      const primaryList = waListsOnly[0];
      addPill(
        primaryList.name + ' (' + primaryList.count + ')',
        false,
        () => selectGroupFilter('auto', primaryList.id),
        'WhatsApp List: ' + primaryList.name
      );
    }

    const activePill = bar.querySelector('.wa-filter-pill.active');
    if (activePill && typeof activePill.scrollIntoView === 'function') {
      activePill.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }

  renderGroupFilterMenu();

  const settingsLists = document.getElementById('settingsListsChips');
  if (settingsLists) {
    settingsLists.innerHTML = '';
    if (allAutoGroups.length === 0) {
      const sp = document.createElement('span');
      sp.className = 'muted';
      sp.style.fontSize = '12px';
      sp.textContent = 'এখনো কোনো WhatsApp লিস্ট পাওয়া যায়নি — Sync বাটনে ক্লিক করুন।';
      settingsLists.appendChild(sp);
    } else {
      for (const ag of allAutoGroups.slice(0, 12)) {
        const chip = document.createElement('span');
        chip.className = 'note-pill' + (ag.source === 'whatsapp_list' ? ' active' : '');
        chip.textContent = ag.name + ' (' + ag.count + ')';
        settingsLists.appendChild(chip);
      }
    }
  }
}

function renderGroupList() {
  const container = document.getElementById('groupList');
  if (!container) return;
  const unifiedAll = getAllUnifiedChats();
  const filtered = getFilteredChats();
  const totalEl = document.getElementById('totalGroupCount');
  if (totalEl) {
    totalEl.textContent = filtered.length !== unifiedAll.length && unifiedAll.length > 0
      ? ('দেখাচ্ছে: ' + filtered.length + ' / ' + unifiedAll.length + ' টি')
      : ('মোট গ্রুপ: ' + allGroups.length + ' টি');
  }
  const totalUnread = unifiedAll.reduce((sum, item) => sum + Math.max(0, Number(item.unreadCount) || 0), 0);
  setRailBadge('navUnreadChatsBadge', totalUnread);

  const showCheckboxes = selectMode || activeTab === 'broadcast' || activeTab === 'member-add';
  const selectedKey = showCheckboxes ? Array.from(selectedGroupIds).sort().join(',') : '';
  const listRenderKey = [
    activeTab,
    showCheckboxes ? 1 : 0,
    activeChatJid,
    activeGroupFilter.type + ':' + activeGroupFilter.id,
    selectedKey,
    unifiedAll.length,
    filtered.map((c) => `${c.jid}|${c.name || ''}|${c.lastMessageAt || 0}|${c.unreadCount || 0}|${c.lastMessageMediaType || ''}|${c.lastMessageFromMe ? 1 : 0}|${c.lastMessageSender || ''}|${c.lastMessage || ''}`).join(';'),
  ].join('||');

  if (listRenderKey === lastRenderedGroupListKey) {
    updateGroupCountersAndEstimate();
    return;
  }
  lastRenderedGroupListKey = listRenderKey;

  const prevScrollTop = container.scrollTop;
  container.innerHTML = '';
  if (unifiedAll.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'msg';
    empty.style.padding = '16px';
    empty.style.textAlign = 'center';
    empty.textContent = 'কোনো চ্যাট বা গ্রুপ পাওয়া যায়নি বা এখনো লোড হয়নি।';
    container.appendChild(empty);
    updateGroupCountersAndEstimate();
    return;
  }
  if (filtered.length === 0) {
    const none = document.createElement('div');
    none.className = 'msg';
    none.style.padding = '16px';
    none.style.textAlign = 'center';
    none.textContent = activeGroupFilter.type !== 'all'
      ? ('"' + activeGroupFilter.name + '" লিস্টে বা সার্চে কোনো চ্যাট/গ্রুপ মেলেনি।')
      : 'সার্চের সাথে মিলে এমন কোনো চ্যাট বা গ্রুপ নেই।';
    container.appendChild(none);
    updateGroupCountersAndEstimate();
    return;
  }

  const listNamesByGroupId = new Map();
  for (const ag of allAutoGroups) {
    if (ag.source !== 'whatsapp_list') continue;
    for (const gid of (ag.groupIds || [])) {
      if (!listNamesByGroupId.has(gid)) listNamesByGroupId.set(gid, []);
      listNamesByGroupId.get(gid).push(ag.name);
    }
  }

  for (const c of filtered) {
    const row = document.createElement('div');
    const isActive = activeChatJid === c.jid && activeTab === 'chats';
    const isChecked = c.isGroup && selectedGroupIds.has(c.jid);
    row.className = 'wa-chat-row' + (isActive ? ' active' : '') + (isChecked ? ' selected-group' : '');
    row.title = c.jid;

    if (showCheckboxes && c.isGroup) {
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.className = 'wa-row-check';
      cb.checked = isChecked;
      cb.addEventListener('click', (ev) => ev.stopPropagation());
      cb.addEventListener('change', () => {
        if (cb.checked) selectedGroupIds.add(c.jid);
        else selectedGroupIds.delete(c.jid);
        row.classList.toggle('selected-group', cb.checked);
        updateGroupCountersAndEstimate();
      });
      row.appendChild(cb);
    }

    const avatar = document.createElement('div');
    avatar.className = 'wa-avatar c' + hashColorIndex(c.jid, 6);
    avatar.textContent = getInitials(c.name || c.jid);
    attachAvatarImage(avatar, c.jid);
    row.appendChild(avatar);

    const body = document.createElement('div');
    body.className = 'wa-chat-body';

    const top = document.createElement('div');
    top.className = 'wa-chat-top';

    const nameEl = document.createElement('span');
    nameEl.className = 'wa-chat-name';
    nameEl.textContent = c.name || c.jid;
    top.appendChild(nameEl);

    const timeEl = document.createElement('span');
    timeEl.className = 'wa-chat-time' + ((c.unreadCount || 0) > 0 ? ' unread' : '');
    timeEl.textContent = formatChatTime(c.lastMessageAt) || (c.isGroup && c.size ? (c.size + ' mbr') : '');
    top.appendChild(timeEl);

    const bottom = document.createElement('div');
    bottom.className = 'wa-chat-bottom';

    const preview = document.createElement('span');
    preview.className = 'wa-chat-preview';
    if (c.lastMessage) {
      const hasMediaIcon = Boolean(c.lastMessageMediaType && c.lastMessageMediaType !== 'text');
      const displayMsg = getSidebarMediaLabel(c.lastMessageMediaType, c.lastMessage);
      if (c.lastMessageFromMe) {
        const prefixEl = document.createElement('span');
        prefixEl.className = 'wa-chat-preview-sender';
        prefixEl.textContent = '✓✓ You:';
        preview.appendChild(prefixEl);
      } else if (c.isGroup && c.lastMessageSender) {
        const prefixEl = document.createElement('span');
        prefixEl.className = 'wa-chat-preview-sender';
        prefixEl.textContent = '~' + c.lastMessageSender + ':';
        preview.appendChild(prefixEl);
      }
      if (hasMediaIcon) {
        preview.appendChild(createMediaIconSvg(c.lastMessageMediaType, 14));
      }
      const txtEl = document.createElement('span');
      txtEl.className = 'wa-chat-preview-txt';
      txtEl.textContent = displayMsg;
      preview.appendChild(txtEl);
    } else if (c.isGroup) {
      const parts = [(c.size || 0) + ' members'];
      if (c.isAdmin) parts.push('Admin');
      else if (c.memberAddMode) parts.push('Open Add');
      else if (c.announce) parts.push('Admins Only');
      preview.textContent = parts.join(' · ');
    } else if (c.isContactResult) {
      const fPhone = formatDisplayPhone(c.jid || c.phone);
      preview.textContent = (fPhone || c.jid.split('@')[0]) + ' · WhatsApp Contact';
    } else {
      preview.textContent = c.jid.split('@')[0];
    }
    bottom.appendChild(preview);

    const rightTags = document.createElement('span');
    rightTags.style.display = 'inline-flex';
    rightTags.style.alignItems = 'center';
    rightTags.style.gap = '4px';
    rightTags.style.flexShrink = '0';

    const waTagNames = listNamesByGroupId.get(c.jid) || [];
    for (const tagName of waTagNames.slice(0, 1)) {
      const tagEl = document.createElement('span');
      tagEl.className = 'wa-mini-tag';
      tagEl.textContent = tagName;
      rightTags.appendChild(tagEl);
    }

    if (activeTab === 'member-add' && c.isGroup) {
      const permTag = document.createElement('span');
      const eligible = c.canAddMembers !== false && (c.canAddMembers !== undefined || c.isAdmin);
      permTag.className = 'wa-mini-tag ' + (eligible ? 'admin' : 'locked');
      permTag.textContent = eligible ? 'Admin ✓' : 'Non-Admin';
      rightTags.appendChild(permTag);
    }

    if ((c.unreadCount || 0) > 0) {
      const unread = document.createElement('span');
      unread.className = 'wa-unread-pill';
      unread.textContent = String(c.unreadCount > 99 ? '99+' : c.unreadCount);
      rightTags.appendChild(unread);
    }

    bottom.appendChild(rightTags);
    body.appendChild(top);
    body.appendChild(bottom);
    row.appendChild(body);

    row.addEventListener('click', () => {
      if ((activeTab === 'broadcast' || activeTab === 'member-add') && c.isGroup) {
        if (selectedGroupIds.has(c.jid)) selectedGroupIds.delete(c.jid);
        else selectedGroupIds.add(c.jid);
        renderGroupList();
      } else {
        void openLiveChat(c.jid);
      }
    });

    container.appendChild(row);
  }
  if (prevScrollTop > 0) {
    container.scrollTop = prevScrollTop;
  }
  updateGroupCountersAndEstimate();
}

function selectAllGroups() {
  for (const g of allGroups) selectedGroupIds.add(g.id);
  renderGroupList();
}

function selectVisibleGroups(shouldSelect) {
  if (!shouldSelect) {
    selectedGroupIds.clear();
  } else {
    for (const g of getFilteredGroups()) selectedGroupIds.add(g.id);
  }
  renderGroupList();
}

function applyLoadedGroupsPayload(data) {
  const hadGroupsBefore = allGroups.length > 0;
  const incomingGroups = Array.isArray(data.groups) ? data.groups : [];
  const incomingAutoGroups = Array.isArray(data.autoGroups) ? data.autoGroups : [];
  if (incomingGroups.length > 0 || lastConnStatus === 'connected' || !hadGroupsBefore) {
    allGroups = incomingGroups;
    allAutoGroups = incomingAutoGroups;
  }
  if (Array.isArray(data.chats)) {
    allChats = data.chats;
  } else {
    allChats = [];
  }
  allContacts = Array.isArray(data.contacts) ? data.contacts : [];
  if (data.chatSummary && typeof data.chatSummary.version === 'number') {
    lastChatVersion = data.chatSummary.version;
  }
  if (
    activeGroupFilter.type === 'auto' &&
    !allAutoGroups.some((ag) => ag.id === activeGroupFilter.id)
  ) {
    activeGroupFilter = { type: 'all', id: 'all', name: 'All' };
  }
  groupsAutoLoaded = true;
  chatsBootstrapped = true;
  saveBootCacheSnapshot();
  renderGroupFilterBar();
  renderGroupList();
  renderLiveChatHeader();
  if (activeNoteId && !hadGroupsBefore) {
    applyNoteSelection(activeNoteId);
  }
}

async function loadGroups(silent = false) {
  if (groupsLoading) {
    groupsReloadPending = true;
    return;
  }
  groupsLoading = true;
  groupsReloadPending = false;
  const out = document.getElementById('groupSendResult');
  if (!silent && out) out.textContent = 'WhatsApp থেকে চ্যাট ও গ্রুপ লোড হচ্ছে...';
  try {
    const res = await fetch('/api/chats', { headers: getHeaders() });
    const data = await res.json();
    if (!res.ok) {
      if (!silent && out) out.textContent = 'Error: ' + (data.error || res.status);
      return;
    }
    applyLoadedGroupsPayload(data);
    const listCount = allAutoGroups.filter((ag) => ag.source === 'whatsapp_list').length;
    if (!silent && out) {
      out.textContent = allGroups.length + 'টি গ্রুপ' + (listCount > 0 ? (' ও ' + listCount + 'টি WhatsApp লিস্ট') : '') + ' লোড হয়েছে।';
    }
  } catch (err) {
    if (!silent && out) out.textContent = 'গ্রুপ লোড করা যায়নি: ' + err.message;
  } finally {
    groupsLoading = false;
    if (groupsReloadPending) {
      groupsReloadPending = false;
      void loadGroups(true);
    }
  }
}

function formatDisplayPhone(jidOrPhone) {
  const s = String(jidOrPhone || '').trim();
  if (!s || s.endsWith('@lid')) return '';
  const digits = s.split('@')[0].split(':')[0].replace(/\D/g, '');
  if (!digits || digits.length < 8 || digits.length > 15) return '';
  if (digits.startsWith('880') && digits.length === 13) {
    return '+880 ' + digits.slice(3, 7) + '-' + digits.slice(7);
  }
  return '+' + digits;
}

function renderLiveChatHeader() {
  const titleEl = document.getElementById('activeChatTitle');
  const subEl = document.getElementById('activeChatSubtitle');
  const avatarEl = document.getElementById('activeChatAvatar');
  if (!titleEl || !subEl || !avatarEl) return;

  if (!activeChatJid) {
    titleEl.textContent = 'RABOPNIK WhatsApp HTTP Gateway';
    subEl.textContent = 'বাম পাশ থেকে যেকোনো চ্যাট বা গ্রুপ সিলেক্ট করুন';
    if (activeChatAvatarLoadedFor !== '') {
      activeChatAvatarLoadedFor = '';
      avatarEl.textContent = 'R';
      avatarEl.className = 'wa-avatar sm c0';
    }
    return;
  }

  const chat = getAllUnifiedChats().find((c) => c.jid === activeChatJid);
  const name = chat ? (chat.name || chat.jid) : activeChatJid.split('@')[0];
  titleEl.textContent = name;
  if (activeChatAvatarLoadedFor !== activeChatJid) {
    activeChatAvatarLoadedFor = activeChatJid;
    avatarEl.textContent = getInitials(name);
    avatarEl.className = 'wa-avatar sm c' + hashColorIndex(activeChatJid, 6);
    attachAvatarImage(avatarEl, activeChatJid);
  }

  if (chat && chat.isGroup) {
    const bits = [(chat.size || 0) + ' members'];
    if (chat.isAdmin) bits.push('Admin');
    if (chat.announce) bits.push('Admins Only');
    subEl.textContent = bits.join(' · ');
  } else {
    const formattedPhone = formatDisplayPhone(activeChatJid);
    subEl.textContent = formattedPhone ? (formattedPhone + ' · WhatsApp Contact') : 'WhatsApp Contact';
  }
}

function buildChatMediaUrl(mediaId, download = false) {
  if (!mediaId) return '';
  const k = getStoredApiKey();
  const params = [];
  if (download) params.push('download=1');
  if (k) params.push('apiKey=' + encodeURIComponent(k));
  return '/api/chats/media/' + encodeURIComponent(mediaId) + (params.length > 0 ? ('?' + params.join('&')) : '');
}

function toggleInChatSearch(forceOpen) {
  const bar = document.getElementById('inChatSearchBar');
  const inp = document.getElementById('inChatSearchInput');
  if (!bar) return;
  const open = typeof forceOpen === 'boolean' ? forceOpen : bar.classList.contains('hidden');
  bar.classList.toggle('hidden', !open);
  if (open && inp) {
    inp.focus();
  } else if (inp) {
    inp.value = '';
    renderLiveChatMessages();
  }
}

function openImageLightbox(url, caption) {
  const modal = document.getElementById('imageLightboxModal');
  const img = document.getElementById('lightboxImg');
  const cap = document.getElementById('lightboxCaption');
  const dl = document.getElementById('lightboxDownloadLink');
  if (!modal || !img) return;
  img.src = url;
  if (cap) cap.textContent = caption || 'Image';
  if (dl) dl.href = url + (url.includes('?') ? '&download=1' : '?download=1');
  modal.classList.remove('hidden');
}

function closeImageLightbox() {
  const modal = document.getElementById('imageLightboxModal');
  if (modal) modal.classList.add('hidden');
}

function setChatReply(msg) {
  replyTargetMessage = msg || null;
  const bar = document.getElementById('chatReplyBar');
  const senderEl = document.getElementById('chatReplySender');
  const textEl = document.getElementById('chatReplyText');
  const thumbEl = document.getElementById('chatReplyThumb');
  if (!bar) return;
  if (!replyTargetMessage) {
    bar.classList.add('hidden');
    return;
  }
  bar.classList.remove('hidden');
  if (senderEl) {
    senderEl.textContent = 'Replying to ' + (replyTargetMessage.fromMe ? 'You' : ('~ ' + (replyTargetMessage.senderName || replyTargetMessage.senderPhone || 'Member')));
  }
  if (textEl) {
    textEl.textContent = replyTargetMessage.text || ('[' + (replyTargetMessage.mediaType || 'Message') + ']');
  }
  if (thumbEl) {
    const thumbSrc = (replyTargetMessage.mediaType === 'image' && replyTargetMessage.mediaId)
      ? buildChatMediaUrl(replyTargetMessage.mediaId, false)
      : (replyTargetMessage.thumbDataUrl || '');
    if (thumbSrc) {
      thumbEl.src = thumbSrc;
      thumbEl.classList.remove('hidden');
    } else {
      thumbEl.classList.add('hidden');
    }
  }
  const input = document.getElementById('chatMessageInput');
  if (input) input.focus();
}

function clearChatReply() {
  setChatReply(null);
}

function normalizeReactionSenderKey(jid) {
  return String(jid || 'me').trim().replace(/:\d+@/, '@');
}

async function reactToChatMessage(messageId, emoji) {
  if (!activeChatJid || !messageId) return;
  const targetMsg = (activeChatMessages || []).find((m) => m.id === messageId);
  const myReaction = targetMsg && Array.isArray(targetMsg.reactions)
    ? targetMsg.reactions.find((r) => {
        const key = normalizeReactionSenderKey(r?.senderJid);
        return key === 'me' || (myOwnNormalizedJid && key === myOwnNormalizedJid);
      })
    : null;
  const nextEmoji = myReaction && myReaction.emoji === emoji ? '' : emoji;
  try {
    const res = await fetch('/api/chats/' + encodeURIComponent(activeChatJid) + '/react', {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({ messageId, emoji: nextEmoji }),
    });
    if (!res.ok) return;
    await fetchActiveChatMessages(false);
  } catch {
    // Ignore transient reaction failures
  }
}

function openForwardModal(msg) {
  if (!msg || !activeChatJid) return;
  forwardSourceMessage = { fromJid: activeChatJid, message: msg };
  forwardTargetJids.clear();
  const modal = document.getElementById('forwardModal');
  const preview = document.getElementById('forwardPreviewText');
  const statusEl = document.getElementById('forwardStatusMsg');
  const searchEl = document.getElementById('forwardSearchInput');
  if (preview) {
    preview.textContent = (msg.mediaType && msg.mediaType !== 'text' ? ('[' + msg.mediaType.toUpperCase() + '] ') : '') + (msg.text || '').slice(0, 120);
  }
  if (statusEl) statusEl.textContent = '';
  if (searchEl) searchEl.value = '';
  renderForwardTargets();
  if (modal) modal.classList.remove('hidden');
}

function closeForwardModal() {
  forwardSourceMessage = null;
  forwardTargetJids.clear();
  const modal = document.getElementById('forwardModal');
  if (modal) modal.classList.add('hidden');
}

function renderForwardTargets() {
  const container = document.getElementById('forwardTargetList');
  if (!container) return;
  container.innerHTML = '';
  const q = (document.getElementById('forwardSearchInput')?.value || '').trim().toLowerCase();
  const list = getAllUnifiedChats().filter((c) => !q || (c.name || '').toLowerCase().includes(q) || (c.jid || '').toLowerCase().includes(q));
  for (const c of list.slice(0, 60)) {
    const label = document.createElement('label');
    label.className = 'wa-chat-row';
    label.style.margin = '0';
    label.style.padding = '7px 8px';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.className = 'wa-row-check';
    cb.checked = forwardTargetJids.has(c.jid);
    cb.addEventListener('change', () => {
      if (cb.checked) forwardTargetJids.add(c.jid);
      else forwardTargetJids.delete(c.jid);
    });
    const av = document.createElement('div');
    av.className = 'wa-avatar xs c' + hashColorIndex(c.jid, 6);
    av.textContent = getInitials(c.name || c.jid);
    attachAvatarImage(av, c.jid);
    const name = document.createElement('span');
    name.className = 'wa-chat-name';
    name.style.fontSize = '13.5px';
    name.textContent = c.name || c.jid;
    label.appendChild(cb);
    label.appendChild(av);
    label.appendChild(name);
    container.appendChild(label);
  }
}

async function confirmForwardMessage() {
  const statusEl = document.getElementById('forwardStatusMsg');
  const btn = document.getElementById('forwardConfirmBtn');
  if (!forwardSourceMessage || forwardTargetJids.size === 0) {
    if (statusEl) statusEl.textContent = 'কমপক্ষে ১টি চ্যাট বা গ্রুপ সিলেক্ট করুন।';
    return;
  }
  if (btn) btn.disabled = true;
  if (statusEl) statusEl.textContent = 'Forward করা হচ্ছে...';
  try {
    const res = await fetch('/api/chats/forward', {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({
        fromJid: forwardSourceMessage.fromJid,
        messageId: forwardSourceMessage.message.id,
        toJids: Array.from(forwardTargetJids),
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (statusEl) statusEl.textContent = 'Error: ' + (data.error || res.status);
      return;
    }
    closeForwardModal();
    const chatSt = document.getElementById('chatSendStatus');
    if (chatSt) chatSt.textContent = data.count + 'টি চ্যাটে মেসেজ Forward হয়েছে!';
    void loadGroups(true);
    void fetchActiveChatMessages(false);
  } catch (err) {
    if (statusEl) statusEl.textContent = 'Forward failed: ' + err.message;
  } finally {
    if (btn) btn.disabled = false;
  }
}

let activeChatUnreadBannerCount = 0;
let chatUnreadWhileScrolledUp = 0;
let chatAutoExpandingOlder = false;
let highlightClearTimer = null;

function appendTextWithSearchHighlight(parent, text, searchQuery) {
  if (!text) return;
  if (!searchQuery) {
    parent.appendChild(document.createTextNode(text));
    return;
  }
  const lower = text.toLowerCase();
  const qLen = searchQuery.length;
  let cursor = 0;
  while (cursor < text.length) {
    const idx = lower.indexOf(searchQuery, cursor);
    if (idx === -1) {
      parent.appendChild(document.createTextNode(text.slice(cursor)));
      break;
    }
    if (idx > cursor) {
      parent.appendChild(document.createTextNode(text.slice(cursor, idx)));
    }
    const mark = document.createElement('mark');
    mark.className = 'wa-search-mark';
    mark.textContent = text.slice(idx, idx + qLen);
    parent.appendChild(mark);
    cursor = idx + qLen;
  }
}

function appendInlineWhatsAppTokens(parent, text, searchQuery, depth = 0) {
  if (!text) return;
  if (depth > 3) {
    appendTextWithSearchHighlight(parent, text, searchQuery);
    return;
  }
  const tokenRe = /`([^`\r\n]+)`|\b((?:https?:\/\/|www\.)[^\s<>"']+)|(^|[\s(])@(\d{8,16})\b|(?<!\w)\*([^\s*](?:[^*\r\n]*[^\s*])?)\*(?!\w)|(?<!\w)_([^\s_](?:[^_\r\n]*[^\s_])?)_(?!\w)|(?<!\w)~([^\s~](?:[^~\r\n]*[^\s~])?)~(?!\w)/g;
  let lastIdx = 0;
  let match;
  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIdx) {
      appendTextWithSearchHighlight(parent, text.slice(lastIdx, match.index), searchQuery);
    }
    if (match[1] !== undefined) {
      const code = document.createElement('code');
      code.className = 'wa-code';
      appendTextWithSearchHighlight(code, match[1], searchQuery);
      parent.appendChild(code);
    } else if (match[2] !== undefined) {
      let rawUrl = match[2];
      let trailing = '';
      const trailMatch = rawUrl.match(/[.,;:!?)]+$/);
      if (trailMatch) {
        trailing = trailMatch[0];
        rawUrl = rawUrl.slice(0, -trailing.length);
      }
      const a = document.createElement('a');
      a.className = 'wa-link';
      a.href = rawUrl.startsWith('http') ? rawUrl : ('https://' + rawUrl);
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      appendTextWithSearchHighlight(a, rawUrl, searchQuery);
      a.addEventListener('click', (ev) => ev.stopPropagation());
      parent.appendChild(a);
      if (trailing) {
        appendTextWithSearchHighlight(parent, trailing, searchQuery);
      }
    } else if (match[4] !== undefined) {
      if (match[3]) {
        appendTextWithSearchHighlight(parent, match[3], searchQuery);
      }
      const digits = match[4];
      const mentionName = resolveContactLabel(digits + '@s.whatsapp.net', digits, '');
      const mention = document.createElement('span');
      mention.className = 'wa-mention';
      const label = mentionName || formatDisplayPhone(digits) || digits;
      appendTextWithSearchHighlight(mention, '@' + label, searchQuery);
      mention.title = 'Open chat with ' + label;
      mention.addEventListener('click', (ev) => {
        ev.stopPropagation();
        void openChatForPerson({ phone: digits.length <= 15 ? digits : '', name: mentionName || '' });
      });
      parent.appendChild(mention);
    } else if (match[5] !== undefined) {
      const strong = document.createElement('strong');
      appendInlineWhatsAppTokens(strong, match[5], searchQuery, depth + 1);
      parent.appendChild(strong);
    } else if (match[6] !== undefined) {
      const em = document.createElement('em');
      appendInlineWhatsAppTokens(em, match[6], searchQuery, depth + 1);
      parent.appendChild(em);
    } else if (match[7] !== undefined) {
      const s = document.createElement('s');
      appendInlineWhatsAppTokens(s, match[7], searchQuery, depth + 1);
      parent.appendChild(s);
    }
    lastIdx = tokenRe.lastIndex;
  }
  if (lastIdx < text.length) {
    appendTextWithSearchHighlight(parent, text.slice(lastIdx), searchQuery);
  }
}

function renderFormattedWhatsAppText(container, rawText, searchQuery) {
  const str = String(rawText || '');
  const blockRe = /```([\s\S]+?)```/g;
  let lastIdx = 0;
  let match;
  while ((match = blockRe.exec(str)) !== null) {
    if (match.index > lastIdx) {
      appendInlineWhatsAppTokens(container, str.slice(lastIdx, match.index), searchQuery, 0);
    }
    const block = document.createElement('code');
    block.className = 'wa-code-block';
    appendTextWithSearchHighlight(block, match[1].replace(/^\r?\n|\r?\n$/g, ''), searchQuery);
    container.appendChild(block);
    lastIdx = blockRe.lastIndex;
  }
  if (lastIdx < str.length) {
    appendInlineWhatsAppTokens(container, str.slice(lastIdx), searchQuery, 0);
  }
}

function updateChatScrollBottomBtn() {
  const listEl = document.getElementById('chatMessagesList');
  const btn = document.getElementById('chatScrollBottomBtn');
  const badge = document.getElementById('chatScrollUnreadBadge');
  if (!listEl || !btn) return;
  if (!activeChatJid) {
    btn.classList.add('hidden');
    return;
  }
  const dist = listEl.scrollHeight - listEl.scrollTop - listEl.clientHeight;
  const show = dist > 180;
  btn.classList.toggle('hidden', !show);
  if (!show) {
    chatUnreadWhileScrolledUp = 0;
  }
  if (badge) {
    badge.textContent = chatUnreadWhileScrolledUp > 99 ? '99+' : String(chatUnreadWhileScrolledUp);
    badge.classList.toggle('hidden', !show || chatUnreadWhileScrolledUp <= 0);
  }
}

function scrollLiveChatToBottom(smooth = true) {
  const listEl = document.getElementById('chatMessagesList');
  if (!listEl) return;
  chatUnreadWhileScrolledUp = 0;
  if (smooth && typeof listEl.scrollTo === 'function') {
    listEl.scrollTo({ top: listEl.scrollHeight, behavior: 'smooth' });
  } else {
    listEl.scrollTop = listEl.scrollHeight;
  }
  setTimeout(updateChatScrollBottomBtn, 220);
}

function findRenderedQuotedRow(quoted, sourceMsgId = null) {
  const listEl = document.getElementById('chatMessagesList');
  if (!listEl || !quoted) return null;
  const rows = Array.from(listEl.querySelectorAll('.wa-msg-row'));
  if (quoted.id) {
    const targetId = String(quoted.id);
    const exact = rows.find((r) => r.dataset.msgId === targetId);
    if (exact) return exact;
  }
  const qTxt = String(quoted.text || '').trim();
  if (qTxt && qTxt !== '[Message]') {
    const msgs = activeChatMessages || [];
    const srcIdx = sourceMsgId ? msgs.findIndex((x) => x.id === sourceMsgId) : msgs.length;
    const upper = srcIdx >= 0 ? srcIdx : msgs.length;
    for (let i = upper - 1; i >= 0; i -= 1) {
      const cand = msgs[i];
      if (cand?.id && String(cand.text || '').trim() === qTxt) {
        const hit = rows.find((r) => r.dataset.msgId === String(cand.id));
        if (hit) return hit;
      }
    }
  }
  return null;
}

function flashHighlightedMessageRow(targetRow) {
  if (!targetRow) return;
  document.querySelectorAll('#chatMessagesList .wa-msg-row.wa-msg-highlight').forEach((el) => {
    el.classList.remove('wa-msg-highlight');
  });
  targetRow.scrollIntoView({ behavior: 'smooth', block: 'center' });
  void targetRow.offsetWidth;
  targetRow.classList.add('wa-msg-highlight');
  if (highlightClearTimer) clearTimeout(highlightClearTimer);
  highlightClearTimer = setTimeout(() => {
    targetRow.classList.remove('wa-msg-highlight');
  }, 1900);
}

async function jumpToChatMessage(quoted, sourceMsgId = null) {
  if (!quoted || !activeChatJid) return;
  const searchInp = document.getElementById('inChatSearchInput');
  if (searchInp && searchInp.value.trim()) {
    toggleInChatSearch(false);
  }

  let targetRow = findRenderedQuotedRow(quoted, sourceMsgId);
  if (targetRow) {
    flashHighlightedMessageRow(targetRow);
    return;
  }

  const chatSt = document.getElementById('chatSendStatus');
  if (activeChatViewLimit < 1500) {
    activeChatViewLimit = 1500;
    prependingOlderScroll = true;
    await fetchActiveChatMessages(false);
    targetRow = findRenderedQuotedRow(quoted, sourceMsgId);
    if (targetRow) {
      flashHighlightedMessageRow(targetRow);
      return;
    }
  }

  if (lastConnStatus === 'connected') {
    if (chatSt) chatSt.textContent = 'মূল মেসেজটি হিস্ট্রি থেকে খোঁজা হচ্ছে...';
    await syncActiveChatHistory(null, {
      targetMessageId: sourceMsgId || activeChatMessages[0]?.id || null,
      count: 120,
      silent: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 1100));
    prependingOlderScroll = true;
    await fetchActiveChatMessages(false);
    targetRow = findRenderedQuotedRow(quoted, sourceMsgId);
    if (!targetRow) {
      await new Promise((resolve) => setTimeout(resolve, 1400));
      prependingOlderScroll = true;
      await fetchActiveChatMessages(false);
      targetRow = findRenderedQuotedRow(quoted, sourceMsgId);
    }
    if (targetRow) {
      if (chatSt) chatSt.textContent = '';
      flashHighlightedMessageRow(targetRow);
      return;
    }
  }

  if (chatSt) {
    chatSt.textContent = 'মূল মেসেজটি অনেক পুরোনো হওয়ায় বর্তমান হিস্ট্রিতে পাওয়া যায়নি — উপরে Load Older Messages চাপুন।';
    setTimeout(() => {
      if (chatSt.textContent.includes('মূল মেসেজটি অনেক পুরোনো')) {
        chatSt.textContent = '';
      }
    }, 4500);
  }
}

function toggleChatEmojiBar(forceOpen) {
  const bar = document.getElementById('chatEmojiBar');
  if (!bar) return;
  const shouldOpen = typeof forceOpen === 'boolean' ? forceOpen : bar.classList.contains('hidden');
  bar.classList.toggle('hidden', !shouldOpen);
}

function insertChatEmoji(emoji) {
  const ta = document.getElementById('chatMessageInput');
  if (!ta) return;
  const start = ta.selectionStart || 0;
  const end = ta.selectionEnd || 0;
  ta.value = ta.value.slice(0, start) + emoji + ta.value.slice(end);
  ta.focus();
  ta.setSelectionRange(start + emoji.length, start + emoji.length);
  autoResizeTextarea(ta);
  toggleChatEmojiBar(false);
}

function renderLiveChatMessages() {
  const listEl = document.getElementById('chatMessagesList');
  if (!listEl) return;

  if (!activeChatJid) {
    if (lastRenderedLiveChatKey === '__empty__') return;
    lastRenderedLiveChatKey = '__empty__';
    listEl.innerHTML = '';
    const empty = document.createElement('div');
    empty.className = 'wa-empty-canvas';
    empty.innerHTML = '<div class="wa-avatar c0" style="margin:0 auto; width:56px; height:56px; font-size:22px;">R</div>'
      + '<h2>RABOPNIK WhatsApp Desktop</h2>'
      + '<p>বাম পাশের চ্যাট বা গ্রুপে ক্লিক করে সরাসরি লাইভ মেসেজ, ছবি, PDF ও ভয়েস নোট দেখুন এবং রিপ্লাই বা ফরওয়ার্ড করুন—অথবা একসাথে অনেক গ্রুপে পাঠাতে <strong>Broadcast Mode</strong> চালু করুন।</p>'
      + '<div class="row" style="justify-content:center;">'
      + '<button type="button" class="green" onclick="switchTab(\'broadcast\')">Open Broadcast Mode</button>'
      + '<button type="button" class="secondary" onclick="switchTab(\'inbox\')">New Single Chat</button>'
      + '</div>';
    listEl.appendChild(empty);
    return;
  }

  const searchQuery = (document.getElementById('inChatSearchInput')?.value || '').trim().toLowerCase();
  const visibleMsgs = searchQuery
    ? (activeChatMessages || []).filter((m) => (m.text || '').toLowerCase().includes(searchQuery) || (m.senderName || '').toLowerCase().includes(searchQuery) || (m.fileName || '').toLowerCase().includes(searchQuery))
    : (activeChatMessages || []);

  const liveChatKey = [
    activeChatJid,
    searchQuery,
    visibleMsgs.map((m) => `${m.id}|${m.text || ''}|${m.mediaId || ''}|${m.senderJid || ''}|${m.senderPhone || ''}|${(m.reactions || []).map((r) => r.emoji).join(',')}`).join(';'),
  ].join('||');
  if (liveChatKey === lastRenderedLiveChatKey && !forceChatScrollBottom) {
    return;
  }
  lastRenderedLiveChatKey = liveChatKey;

  const prevDistFromBottom = listEl.scrollHeight - listEl.scrollTop - listEl.clientHeight;
  const prevScrollTop = listEl.scrollTop;
  const prevScrollHeight = listEl.scrollHeight;
  const keepOlderAnchor = prependingOlderScroll;
  const shouldStickToBottom = !keepOlderAnchor && (forceChatScrollBottom || prevDistFromBottom < 140);
  forceChatScrollBottom = false;
  prependingOlderScroll = false;

  listEl.innerHTML = '';

  if (visibleMsgs.length === 0) {
    const notice = document.createElement('div');
    notice.className = 'wa-date-chip';
    notice.textContent = searchQuery
      ? 'এই সার্চে কোনো মেসেজ মেলেনি'
      : 'এই চ্যাটে এখনো মেসেজ সিঙ্ক হয়নি — ফোন থেকে একটি মেসেজ এলে বা Settings > New QR রিলিংক করলে পুরো পুরোনো হিস্ট্রি দ্রুত চলে আসবে।';
    listEl.appendChild(notice);
    return;
  }

  if (!searchQuery) {
    const loadOlderBtn = document.createElement('button');
    loadOlderBtn.type = 'button';
    loadOlderBtn.id = 'loadOlderMessagesBtn';
    loadOlderBtn.className = 'wa-load-older-btn';
    loadOlderBtn.textContent = '⬇ Load Older Messages (Sync)';
    loadOlderBtn.addEventListener('click', () => void syncActiveChatHistory(loadOlderBtn));
    listEl.appendChild(loadOlderBtn);
  }

  const isGroupChat = activeChatJid.endsWith('@g.us');
  let unreadStartMsgId = null;
  if (!searchQuery && activeChatUnreadBannerCount > 0) {
    const incomingMsgs = visibleMsgs.filter((x) => !x.fromMe);
    if (incomingMsgs.length > 0) {
      const targetUnreadIdx = Math.max(0, incomingMsgs.length - activeChatUnreadBannerCount);
      unreadStartMsgId = incomingMsgs[targetUnreadIdx]?.id || null;
    }
  }

  let lastDateLabel = '';
  let prevMsg = null;
  let prevSenderKey = '';
  for (const m of visibleMsgs) {
    let brokeCluster = false;
    const dateLabel = formatDateDivider(m.timestamp);
    if (dateLabel !== lastDateLabel) {
      lastDateLabel = dateLabel;
      brokeCluster = true;
      const dateChip = document.createElement('div');
      dateChip.className = 'wa-date-chip';
      dateChip.textContent = dateLabel;
      listEl.appendChild(dateChip);
    }

    if (unreadStartMsgId && m.id === unreadStartMsgId) {
      brokeCluster = true;
      const unreadDiv = document.createElement('div');
      unreadDiv.className = 'wa-unread-divider';
      const uSpan = document.createElement('span');
      uSpan.textContent = activeChatUnreadBannerCount + (activeChatUnreadBannerCount === 1 ? ' UNREAD MESSAGE' : ' UNREAD MESSAGES');
      unreadDiv.appendChild(uSpan);
      listEl.appendChild(unreadDiv);
      unreadStartMsgId = null;
    }

    const row = document.createElement('div');
    if (m.id) row.dataset.msgId = String(m.id);

    const groupIdPrefix = activeChatJid.split('@')[0];
    const senderIsRealUser = Boolean(
      (m.senderJid && !m.senderJid.endsWith('@g.us'))
      || (m.senderPhone && m.senderPhone !== groupIdPrefix && !String(m.senderJid || '').endsWith('@g.us'))
    );
    const displaySenderPhone = senderIsRealUser ? formatDisplayPhone(m.senderJid || m.senderPhone) : '';
    const resolvedSenderName = senderIsRealUser
      ? resolveContactLabel(m.senderJid, m.senderPhone, m.senderName)
      : '';
    const cleanResolvedName = resolvedSenderName
      && resolvedSenderName !== groupIdPrefix
      && !/^\d{14,}$/.test(resolvedSenderName)
      ? resolvedSenderName
      : '';
    const safeSenderLabel = senderIsRealUser
      ? (cleanResolvedName || displaySenderPhone || (String(m.senderJid || '').endsWith('@lid') ? 'WhatsApp User' : 'Member'))
      : 'Member';

    const curSenderKey = m.fromMe
      ? '__me__'
      : (m.senderJid || m.senderPhone || safeSenderLabel || m.id || '');
    const withinClusterWindow = Boolean(
      !brokeCluster
      && prevMsg
      && Boolean(prevMsg.fromMe) === Boolean(m.fromMe)
      && curSenderKey
      && curSenderKey === prevSenderKey
      && Math.abs((m.timestamp || 0) - (prevMsg.timestamp || 0)) < 10 * 60 * 1000
    );
    const isFirstInCluster = !withinClusterWindow;
    const hasReactions = Array.isArray(m.reactions) && m.reactions.some((r) => Boolean(r?.emoji));
    row.className = 'wa-msg-row '
      + (m.fromMe ? 'out' : 'in')
      + (isFirstInCluster ? ' is-first' : ' is-cont')
      + (hasReactions ? ' has-reactions' : '');

    prevMsg = m;
    prevSenderKey = curSenderKey;

    const onClickUnattributedSender = () => {
      const chatSt = document.getElementById('chatSendStatus');
      if (chatSt) {
        chatSt.textContent = 'এই পুরোনো মেসেজটি আগের ভার্সনে সিঙ্ক হওয়ায় প্রেরকের আইডি সেভ ছিল না — নতুন মেসেজে সরাসরি প্রেরকের আইডি দেখাবে, বা Settings > New QR রিলিংক করলে পুরোনোগুলোও সিঙ্ক হয়ে যাবে।';
      }
      if (lastConnStatus === 'connected' && activeChatMessages.length >= 2 && activeChatMessages[0]?.id) {
        void syncActiveChatHistory(null, { count: 60, targetMessageId: activeChatMessages[0].id, silent: true });
      }
    };

    if (!m.fromMe && isGroupChat) {
      if (isFirstInCluster) {
        const av = document.createElement('div');
        av.className = 'wa-avatar xs c' + hashColorIndex((senderIsRealUser ? (m.senderJid || m.senderName) : '') || m.id, 6) + ' clickable';
        if (senderIsRealUser) {
          av.textContent = getInitials(safeSenderLabel || '?');
        } else {
          av.appendChild(createMediaIconSvg('contact', 15));
        }
        if (senderIsRealUser && m.senderJid && m.senderJid.includes('@')) {
          attachAvatarImage(av, m.senderJid);
        }
        if (senderIsRealUser) {
          av.title = 'Open chat with ' + safeSenderLabel;
          av.addEventListener('click', (ev) => {
            ev.stopPropagation();
            void openChatForPerson({ jid: m.senderJid, phone: m.senderPhone, name: safeSenderLabel });
          });
        } else {
          av.title = 'Sender ID not saved in older sync — click for info';
          av.addEventListener('click', (ev) => {
            ev.stopPropagation();
            onClickUnattributedSender();
          });
        }
        row.appendChild(av);
      } else {
        const spacer = document.createElement('div');
        spacer.className = 'wa-avatar-spacer';
        row.appendChild(spacer);
      }
    }

    const col = document.createElement('div');
    col.className = 'wa-bubble-col';

    const bubble = document.createElement('div');
    const isVisualMedia = ['image', 'video', 'sticker'].includes(m.mediaType) && (Boolean(m.mediaId) || Boolean(m.thumbDataUrl));
    const isContactBubble = m.mediaType === 'contact';
    bubble.className = 'wa-bubble' + (isVisualMedia ? ' has-media' : '') + (isContactBubble ? ' has-contact-card' : '');
    bubble.addEventListener('dblclick', (ev) => {
      if (ev.target && ev.target.closest && ev.target.closest('a, button, input, video, audio, .wa-quoted-card')) return;
      setChatReply(m);
    });

    if (m.forwarded) {
      const fwdTag = document.createElement('div');
      fwdTag.className = 'wa-forwarded-tag';
      fwdTag.textContent = '↪ Forwarded';
      bubble.appendChild(fwdTag);
    }

    if (!m.fromMe && isGroupChat && isFirstInCluster) {
      const head = document.createElement('div');
      head.className = 'wa-bubble-head clickable';
      const sName = document.createElement('span');
      sName.className = 'wa-sender-name sc' + hashColorIndex(safeSenderLabel || '', 5);
      sName.textContent = '~ ' + safeSenderLabel;
      head.appendChild(sName);
      if (displaySenderPhone && safeSenderLabel !== displaySenderPhone && m.senderPhone !== safeSenderLabel) {
        const sPhone = document.createElement('span');
        sPhone.className = 'wa-sender-phone mono';
        sPhone.textContent = displaySenderPhone;
        head.appendChild(sPhone);
      }
      if (senderIsRealUser) {
        head.title = 'Open chat with ' + safeSenderLabel;
        head.addEventListener('click', (ev) => {
          ev.stopPropagation();
          void openChatForPerson({ jid: m.senderJid, phone: m.senderPhone, name: safeSenderLabel });
        });
      } else {
        head.title = 'Sender ID not saved in older sync — click for info';
        head.addEventListener('click', (ev) => {
          ev.stopPropagation();
          onClickUnattributedSender();
        });
      }
      bubble.appendChild(head);
    }

    if (m.quoted) {
      const refMsg = m.quoted.id ? (activeChatMessages || []).find((x) => x.id === m.quoted.id) : null;
      const quotedFromMe = Boolean(
        refMsg?.fromMe
        || (myOwnNormalizedJid && normalizeReactionSenderKey(m.quoted.senderJid || '') === myOwnNormalizedJid)
      );
      const qFormattedPhone = formatDisplayPhone(m.quoted.senderJid || m.quoted.senderPhone);
      const qRawName = m.quoted.senderName && m.quoted.senderName !== groupIdPrefix && !/^\d{14,}$/.test(m.quoted.senderName)
        ? m.quoted.senderName
        : '';
      const qName = quotedFromMe
        ? 'You'
        : (resolveContactLabel(m.quoted.senderJid, m.quoted.senderPhone, qRawName) || qFormattedPhone || 'Message');
      const qAccentClass = quotedFromMe ? 'qc-you' : ('qc' + hashColorIndex(qName || '', 5));

      const qCard = document.createElement('div');
      qCard.className = 'wa-quoted-card ' + qAccentClass;
      qCard.setAttribute('role', 'button');
      qCard.tabIndex = 0;
      qCard.title = 'ক্লিক করে মূল মেসেজে যান';
      qCard.addEventListener('click', (ev) => {
        ev.stopPropagation();
        void jumpToChatMessage(m.quoted, m.id);
      });
      qCard.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          ev.stopPropagation();
          void jumpToChatMessage(m.quoted, m.id);
        }
      });

      const qBody = document.createElement('div');
      qBody.className = 'wa-quoted-body';
      const qHead = document.createElement('div');
      qHead.className = 'wa-quoted-head';
      const showQPhone = !quotedFromMe
        && qFormattedPhone
        && qName !== qFormattedPhone
        && !qName.includes(String(m.quoted.senderPhone || '').replace(/\D/g, '') || '__none__');
      qHead.textContent = (quotedFromMe ? 'You' : ('~ ' + qName)) + (showQPhone ? ('  ' + qFormattedPhone) : '');
      const qText = document.createElement('div');
      qText.className = 'wa-quoted-text';
      const qMediaType = m.quoted.mediaType || refMsg?.mediaType || 'text';
      if (qMediaType && qMediaType !== 'text') {
        qText.appendChild(createMediaIconSvg(qMediaType, 13));
      }
      const qSpan = document.createElement('span');
      qSpan.className = 'wa-chat-preview-txt';
      qSpan.textContent = qMediaType && qMediaType !== 'text'
        ? (getSidebarMediaLabel(qMediaType, m.quoted.text) || 'Media')
        : (m.quoted.text || '');
      qText.appendChild(qSpan);
      qBody.appendChild(qHead);
      qBody.appendChild(qText);
      qCard.appendChild(qBody);

      const qMediaId = m.quoted.mediaId || refMsg?.mediaId || null;
      const qThumbFallback = m.quoted.thumbDataUrl || refMsg?.thumbDataUrl || null;
      const qThumbSrc = (qMediaId && qMediaType === 'image')
        ? buildChatMediaUrl(qMediaId, false)
        : (['image', 'video', 'sticker'].includes(qMediaType) && qThumbFallback ? qThumbFallback : '');
      if (qThumbSrc) {
        const qThumb = document.createElement('img');
        qThumb.className = 'wa-quoted-thumb';
        qThumb.src = qThumbSrc;
        qThumb.alt = 'Quoted media';
        qCard.appendChild(qThumb);
      }
      bubble.appendChild(qCard);
    }

    const mediaUrl = m.mediaId ? buildChatMediaUrl(m.mediaId, false) : '';
    const isCaptionPlaceholder = ['[Image]', '[Video]', '[Audio]', '[Voice Note]', '[Sticker]'].includes(m.text) || (m.fileName && m.text === ('[Document: ' + m.fileName + ']'));
    let renderedMediaBlock = false;

    if ((m.mediaType === 'image' || m.mediaType === 'sticker') && mediaUrl) {
      const img = document.createElement('img');
      img.className = 'wa-bubble-img';
      img.src = mediaUrl;
      img.alt = m.fileName || 'Photo';
      img.addEventListener('click', () => openImageLightbox(mediaUrl, isCaptionPlaceholder ? (m.fileName || 'Photo') : m.text));
      bubble.appendChild(img);
      renderedMediaBlock = true;
    } else if (m.mediaType === 'video' && mediaUrl) {
      const vid = document.createElement('video');
      vid.className = 'wa-bubble-video';
      vid.src = mediaUrl;
      if (m.thumbDataUrl) vid.poster = m.thumbDataUrl;
      vid.preload = 'metadata';
      vid.playsInline = true;
      vid.controls = true;
      bubble.appendChild(vid);
      renderedMediaBlock = true;
    } else if ((m.mediaType === 'image' || m.mediaType === 'video') && m.thumbDataUrl) {
      const wrap = document.createElement('div');
      wrap.className = 'wa-media-thumb-wrap';
      const img = document.createElement('img');
      img.src = m.thumbDataUrl;
      img.alt = m.mediaType === 'video' ? 'Video preview' : 'Photo preview';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'wa-media-overlay-btn';
      btn.textContent = m.mediaType === 'video' ? '▶ Load Video' : '⬇ Load HD Photo';
      btn.addEventListener('click', () => void loadChatMessageMedia(m.id, btn));
      wrap.appendChild(img);
      wrap.appendChild(btn);
      bubble.appendChild(wrap);
      renderedMediaBlock = true;
    } else if (m.mediaType === 'document') {
      const docCard = document.createElement('div');
      docCard.className = 'wa-doc-card';
      const ext = ((m.fileName || 'DOC').split('.').pop() || 'DOC').slice(0, 4).toUpperCase();
      const dIcon = document.createElement('div');
      dIcon.className = 'wa-doc-icon';
      dIcon.textContent = ext;
      const dInfo = document.createElement('div');
      dInfo.className = 'wa-doc-info';
      const dName = document.createElement('div');
      dName.className = 'wa-doc-name';
      dName.textContent = m.fileName || 'Document';
      const dMeta = document.createElement('div');
      dMeta.className = 'wa-doc-meta';
      dMeta.textContent = (m.sizeBytes ? (formatBytes(m.sizeBytes) + ' · ') : '') + ext;
      dInfo.appendChild(dName);
      dInfo.appendChild(dMeta);
      docCard.appendChild(dIcon);
      docCard.appendChild(dInfo);
      if (mediaUrl) {
        const dl = document.createElement('a');
        dl.className = 'wa-doc-dl';
        dl.href = buildChatMediaUrl(m.mediaId, true);
        dl.download = m.fileName || 'document';
        dl.title = 'Download file';
        dl.textContent = '⬇';
        docCard.appendChild(dl);
      } else {
        const loadBtn = document.createElement('button');
        loadBtn.type = 'button';
        loadBtn.className = 'wa-media-load-btn';
        loadBtn.textContent = '⬇ Load';
        loadBtn.addEventListener('click', () => void loadChatMessageMedia(m.id, loadBtn));
        docCard.appendChild(loadBtn);
      }
      bubble.appendChild(docCard);
      renderedMediaBlock = true;
    } else if (m.mediaType === 'audio' && mediaUrl) {
      const aud = document.createElement('audio');
      aud.className = 'wa-audio-player';
      aud.src = mediaUrl;
      aud.controls = true;
      bubble.appendChild(aud);
      renderedMediaBlock = true;
    } else if (['image', 'video', 'audio', 'sticker'].includes(m.mediaType)) {
      const card = document.createElement('div');
      card.className = 'wa-media-placeholder-card';
      const left = document.createElement('div');
      left.className = 'wa-media-placeholder-left';
      const ico = document.createElement('div');
      ico.className = 'wa-media-placeholder-ico';
      ico.appendChild(createMediaIconSvg(m.mediaType, 20));
      const info = document.createElement('div');
      info.className = 'wa-doc-info';
      const label = document.createElement('div');
      label.className = 'wa-doc-name';
      label.textContent = m.mediaType === 'video'
        ? 'Video'
        : (m.mediaType === 'audio' ? (m.text === '[Voice Note]' ? 'Voice Note' : 'Audio') : 'Photo');
      const sub = document.createElement('div');
      sub.className = 'wa-doc-meta';
      sub.textContent = m.fileName || (m.mediaType.toUpperCase());
      info.appendChild(label);
      info.appendChild(sub);
      left.appendChild(ico);
      left.appendChild(info);
      const loadBtn = document.createElement('button');
      loadBtn.type = 'button';
      loadBtn.className = 'wa-media-load-btn';
      loadBtn.textContent = m.mediaType === 'video' ? '▶ Load' : '⬇ Load';
      loadBtn.addEventListener('click', () => void loadChatMessageMedia(m.id, loadBtn));
      card.appendChild(left);
      card.appendChild(loadBtn);
      bubble.appendChild(card);
      renderedMediaBlock = true;
    } else if (m.mediaType === 'contact') {
      const contactList = Array.isArray(m.contacts) && m.contacts.length > 0
        ? m.contacts
        : [{
            name: String(m.text || 'Contact')
              .replace(/^\[Contacts?:\s*/i, '')
              .replace(/^👤\s*/, '')
              .replace(/\]$/, '')
              .trim() || 'Contact',
            phones: [],
          }];

      const wrap = document.createElement('div');
      wrap.className = 'wa-contact-list';
      for (const item of contactList) {
        const card = document.createElement('div');
        card.className = 'wa-contact-card';
        const primaryPhone = item.phones?.[0] || '';
        const primaryJid = primaryPhone ? resolvePersonTargetJid({ phone: primaryPhone }) : '';

        const top = document.createElement('div');
        top.className = 'wa-contact-top clickable';
        top.title = primaryPhone ? ('Open chat with ' + (item.name || primaryPhone)) : ('Open/search chat: ' + (item.name || 'Contact'));
        const cAv = document.createElement('div');
        cAv.className = 'wa-avatar md c' + hashColorIndex(item.name || primaryPhone || 'C', 6);
        cAv.textContent = getInitials(item.name || 'C');
        if (primaryJid) {
          attachAvatarImage(cAv, primaryJid);
        }
        const cInfo = document.createElement('div');
        cInfo.className = 'wa-doc-info';
        const cName = document.createElement('div');
        cName.className = 'wa-contact-name';
        cName.textContent = item.name || 'Contact';
        cInfo.appendChild(cName);
        if (item.phones?.length > 0) {
          const cSub = document.createElement('div');
          cSub.className = 'wa-doc-meta mono';
          cSub.textContent = item.phones.join(' · ');
          cInfo.appendChild(cSub);
        }
        top.appendChild(cAv);
        top.appendChild(cInfo);
        top.addEventListener('click', (ev) => {
          ev.stopPropagation();
          void openChatForPerson({ jid: primaryJid, phone: primaryPhone, name: item.name });
        });
        card.appendChild(top);
        wrap.appendChild(card);
      }
      bubble.appendChild(wrap);
      renderedMediaBlock = true;
    } else if (m.mediaType === 'location') {
      const locCard = document.createElement('div');
      locCard.className = 'wa-doc-card';
      const lIcon = document.createElement('div');
      lIcon.className = 'wa-doc-icon wa-loc-icon';
      lIcon.appendChild(createMediaIconSvg('location', 19));
      const lInfo = document.createElement('div');
      lInfo.className = 'wa-doc-info';
      const lName = document.createElement('div');
      lName.className = 'wa-doc-name';
      lName.textContent = m.location?.name || String(m.text || 'Location').replace(/^\[Location:\s*|\]$/gi, '').replace(/^📍\s*/, '') || 'Shared Location';
      const lMeta = document.createElement('div');
      lMeta.className = 'wa-doc-meta';
      lMeta.textContent = m.location?.address || (m.location ? `${m.location.lat.toFixed(5)}, ${m.location.lng.toFixed(5)}` : 'Location');
      lInfo.appendChild(lName);
      lInfo.appendChild(lMeta);
      locCard.appendChild(lIcon);
      locCard.appendChild(lInfo);
      if (m.location) {
        const mapLink = document.createElement('a');
        mapLink.className = 'wa-doc-dl';
        mapLink.href = `https://maps.google.com/?q=${encodeURIComponent(m.location.lat + ',' + m.location.lng)}`;
        mapLink.target = '_blank';
        mapLink.rel = 'noopener noreferrer';
        mapLink.title = 'Open in Google Maps';
        mapLink.textContent = '↗';
        locCard.appendChild(mapLink);
      }
      bubble.appendChild(locCard);
      renderedMediaBlock = true;
    } else if (m.mediaType && m.mediaType !== 'text') {
      const mTag = document.createElement('div');
      mTag.className = 'wa-bubble-media-tag';
      mTag.textContent = m.fileName ? ('[' + m.mediaType.toUpperCase() + '] ' + m.fileName) : ('[' + m.mediaType.toUpperCase() + ']');
      bubble.appendChild(mTag);
      renderedMediaBlock = true;
    }

    const hideCardFallbackText = renderedMediaBlock && ['contact', 'location'].includes(m.mediaType);
    const hasBodyText = Boolean(m.text && !hideCardFallbackText && (!renderedMediaBlock || !isCaptionPlaceholder));
    const useInlineTime = hasBodyText && !isContactBubble;
    if (useInlineTime) {
      bubble.classList.add('has-inline-time');
    }
    if (hasBodyText) {
      const body = document.createElement('div');
      body.className = 'wa-bubble-text';
      renderFormattedWhatsAppText(body, m.text, searchQuery);
      if (useInlineTime) {
        const spacer = document.createElement('span');
        spacer.className = 'wa-time-spacer' + (m.fromMe ? ' out' : '');
        spacer.setAttribute('aria-hidden', 'true');
        body.appendChild(spacer);
      }
      bubble.appendChild(body);
    }

    const meta = document.createElement('div');
    meta.className = 'wa-bubble-meta';
    const tSpan = document.createElement('span');
    tSpan.textContent = formatBubbleClockTime(m.timestamp) || formatChatTime(m.timestamp) || '';
    const fullTip = formatFullTimestampTooltip(m.timestamp);
    if (fullTip) tSpan.title = fullTip;
    meta.appendChild(tSpan);
    if (m.fromMe) {
      const ticks = document.createElement('span');
      ticks.className = 'wa-ticks';
      ticks.textContent = '✓✓';
      meta.appendChild(ticks);
    }
    if (useInlineTime && bubble.lastElementChild && bubble.lastElementChild.classList.contains('wa-bubble-text')) {
      bubble.lastElementChild.appendChild(meta);
    } else {
      bubble.appendChild(meta);
    }

    if (isContactBubble) {
      const primaryContact = Array.isArray(m.contacts) && m.contacts.length > 0
        ? m.contacts[0]
        : {
            name: String(m.text || 'Contact')
              .replace(/^\[Contacts?:\s*/i, '')
              .replace(/^👤\s*/, '')
              .replace(/\]$/, '')
              .trim() || 'Contact',
            phones: [],
          };
      const primaryPhone = primaryContact?.phones?.[0] || '';
      const primaryJid = primaryPhone ? resolvePersonTargetJid({ phone: primaryPhone }) : '';

      const actions = document.createElement('div');
      actions.className = 'wa-contact-actions';

      const msgBtn = document.createElement('button');
      msgBtn.type = 'button';
      msgBtn.className = 'wa-contact-btn accent';
      msgBtn.textContent = 'Message';
      msgBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        void openChatForPerson({ jid: primaryJid, phone: primaryPhone, name: primaryContact?.name || '' });
      });

      const saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className = 'wa-contact-btn accent';
      saveBtn.textContent = primaryPhone ? 'Save contact' : 'Sync Number';
      saveBtn.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        if (!primaryPhone) {
          saveBtn.disabled = true;
          saveBtn.textContent = 'Syncing...';
          await syncActiveChatHistory(null, { targetMessageId: m.id, count: 50 });
          setTimeout(() => {
            if (!saveBtn.isConnected) return;
            saveBtn.disabled = false;
            saveBtn.textContent = 'Sync Number';
            const chatSt = document.getElementById('chatSendStatus');
            if (chatSt) {
              chatSt.textContent = 'আগের ভার্সনে আসা এই পুরোনো কনট্যাক্টের নম্বর WhatsApp পুনরায় পাঠায়নি; নতুন কোনো কনট্যাক্ট এলে নম্বরসহ সরাসরি Message/Save কাজ করবে।';
            }
          }, 2600);
          return;
        }
        const safeName = String(primaryContact?.name || 'Contact').replace(/[\r\n]+/g, ' ').trim();
        const telLines = (primaryContact.phones || []).map((p) => 'TEL;TYPE=CELL:' + p).join('\n');
        const vcf = 'BEGIN:VCARD\nVERSION:3.0\nFN:' + safeName + '\n' + telLines + '\nEND:VCARD\n';
        const blob = new Blob([vcf], { type: 'text/vcard;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = (safeName.replace(/[\\/:*?"<>|]+/g, '_') || 'contact') + '.vcf';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        try {
          await navigator.clipboard.writeText(primaryPhone);
        } catch {
          // Ignore clipboard errors
        }
        saveBtn.textContent = 'Saved ✓';
        setTimeout(() => { saveBtn.textContent = 'Save contact'; }, 1600);
      });

      actions.appendChild(msgBtn);
      actions.appendChild(saveBtn);
      bubble.appendChild(actions);
    }

    col.appendChild(bubble);

    if (Array.isArray(m.reactions) && m.reactions.length > 0) {
      const grouped = new Map();
      for (const r of m.reactions) {
        if (!r?.emoji) continue;
        grouped.set(r.emoji, (grouped.get(r.emoji) || 0) + 1);
      }
      if (grouped.size > 0) {
        const rRow = document.createElement('div');
        rRow.className = 'wa-reactions-row';
        for (const [emo, cnt] of grouped.entries()) {
          const pill = document.createElement('button');
          pill.type = 'button';
          pill.className = 'wa-react-pill';
          pill.textContent = cnt > 1 ? (emo + ' ' + cnt) : emo;
          pill.title = 'React ' + emo;
          pill.addEventListener('click', () => void reactToChatMessage(m.id, emo));
          rRow.appendChild(pill);
        }
        col.appendChild(rRow);
      }
    }

    row.appendChild(col);

    // Floating Forward button next to media + Hover Quick Actions (Reply, Forward, React)
    if (m.mediaType && m.mediaType !== 'text') {
      const fwdBtn = document.createElement('button');
      fwdBtn.type = 'button';
      fwdBtn.className = 'wa-forward-float';
      fwdBtn.title = 'Forward message';
      fwdBtn.textContent = '↪';
      fwdBtn.addEventListener('click', () => openForwardModal(m));
      row.appendChild(fwdBtn);
    }

    const actions = document.createElement('div');
    actions.className = 'wa-hover-actions';
    const replyAct = document.createElement('button');
    replyAct.type = 'button';
    replyAct.className = 'wa-hover-btn';
    replyAct.title = 'Reply';
    replyAct.textContent = '↩';
    replyAct.addEventListener('click', () => setChatReply(m));

    const fwdAct = document.createElement('button');
    fwdAct.type = 'button';
    fwdAct.className = 'wa-hover-btn';
    fwdAct.title = 'Forward';
    fwdAct.textContent = '↪';
    fwdAct.addEventListener('click', () => openForwardModal(m));

    if (m.text && !isCaptionPlaceholder) {
      const copyAct = document.createElement('button');
      copyAct.type = 'button';
      copyAct.className = 'wa-hover-btn';
      copyAct.title = 'Copy text';
      copyAct.textContent = '📋';
      copyAct.addEventListener('click', async () => {
        try {
          await copyTextToClipboard(m.text);
          copyAct.textContent = '✓';
          setTimeout(() => { copyAct.textContent = '📋'; }, 1200);
        } catch {
          // Ignore clipboard errors
        }
      });
      actions.appendChild(copyAct);
    }

    actions.appendChild(replyAct);
    actions.appendChild(fwdAct);

    for (const quickEmoji of ['👍', '❤️', '😂', '😮', '🙏']) {
      const emoAct = document.createElement('button');
      emoAct.type = 'button';
      emoAct.className = 'wa-hover-btn';
      emoAct.title = 'React ' + quickEmoji;
      emoAct.textContent = quickEmoji;
      emoAct.addEventListener('click', () => void reactToChatMessage(m.id, quickEmoji));
      actions.appendChild(emoAct);
    }

    row.appendChild(actions);

    listEl.appendChild(row);
  }
  if (shouldStickToBottom) {
    listEl.scrollTop = listEl.scrollHeight;
  } else if (keepOlderAnchor) {
    listEl.scrollTop = prevScrollTop + Math.max(0, listEl.scrollHeight - prevScrollHeight);
  } else {
    listEl.scrollTop = prevScrollTop;
  }
  updateChatScrollBottomBtn();
}

async function fetchActiveChatMessages(markRead = true) {
  if (!activeChatJid) return;
  const targetJid = activeChatJid;
  const reqSeq = ++activeChatFetchSeq;
  try {
    const url = '/api/chats/' + encodeURIComponent(targetJid) + '/messages?limit=' + activeChatViewLimit + '&markRead=' + (markRead ? '1' : '0');
    const res = await fetch(url, { headers: getHeaders() });
    if (!res.ok) return;
    const data = await res.json();
    if (reqSeq !== activeChatFetchSeq || targetJid !== activeChatJid) return;
    const incomingList = Array.isArray(data.messages) ? data.messages : [];
    const listEl = document.getElementById('chatMessagesList');
    if (listEl && !prependingOlderScroll && activeChatMessages.length > 0 && incomingList.length > activeChatMessages.length) {
      const dist = listEl.scrollHeight - listEl.scrollTop - listEl.clientHeight;
      if (dist > 180) {
        const oldIds = new Set(activeChatMessages.map((x) => x.id));
        const newlyAddedIncoming = incomingList.filter((x) => !x.fromMe && x.id && !oldIds.has(x.id)).length;
        if (newlyAddedIncoming > 0) {
          chatUnreadWhileScrolledUp += newlyAddedIncoming;
        }
      }
    }
    activeChatMessages = incomingList;
    const target = allChats.find((c) => c.jid === targetJid);
    if (markRead && target && target.unreadCount > 0) {
      target.unreadCount = 0;
      renderGroupFilterBar();
      renderGroupList();
    }
    renderLiveChatMessages();
  } catch {
    // Keep last visible messages on transient fetch error
  }
}

function resolveContactLabel(jid, phone, fallbackName) {
  const cleanFallback = String(fallbackName || '').trim();
  const cleanPhone = String(phone || '').replace(/\D/g, '');
  const match = allContacts.find((ct) =>
    (jid && ct?.jid === jid) || (cleanPhone && ct?.phone === cleanPhone)
  );
  if (match?.name && !match.name.startsWith('+')) {
    return match.name;
  }
  return cleanFallback;
}

function resolvePersonTargetJid({ jid = '', phone = '', name = '' } = {}) {
  const rawJid = String(jid || '').trim();
  if (rawJid && (rawJid.endsWith('@s.whatsapp.net') || rawJid.endsWith('@lid')) && !rawJid.endsWith('@g.us')) {
    const [userPart, domain] = rawJid.split('@');
    const cleanUser = userPart.split(':')[0];
    if (cleanUser) return `${cleanUser}@${domain}`;
  }
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length >= 8 && digits.length <= 15) {
    const normalized = digits.length === 11 && digits.startsWith('01') ? ('880' + digits.slice(1)) : digits;
    return normalized + '@s.whatsapp.net';
  }
  const cleanName = String(name || '').trim().toLowerCase();
  if (cleanName) {
    const directChats = allChats.filter((c) => !c.isGroup && c.jid && !c.jid.endsWith('@g.us'));
    const exact = directChats.find((c) => String(c.name || '').trim().toLowerCase() === cleanName);
    if (exact) return exact.jid;
    const partial = directChats.find((c) => String(c.name || '').trim().toLowerCase().includes(cleanName));
    if (partial) return partial.jid;

    const exactCt = allContacts.find((c) => String(c.name || '').trim().toLowerCase() === cleanName);
    if (exactCt?.jid) return exactCt.jid;
    const partialCt = allContacts.find((c) => String(c.name || '').trim().toLowerCase().includes(cleanName));
    if (partialCt?.jid) return partialCt.jid;
  }
  return '';
}

async function openChatForPerson({ jid = '', phone = '', name = '' } = {}) {
  const targetJid = resolvePersonTargetJid({ jid, phone, name });
  if (!targetJid) {
    const cleanName = String(name || '').trim();
    const searchEl = document.getElementById('groupSearchInput');
    if (searchEl && cleanName) {
      searchEl.value = cleanName;
      renderGroupList();
      searchEl.focus();
    }
    const statusEl = document.getElementById('chatSendStatus');
    if (statusEl) {
      statusEl.textContent = cleanName
        ? ('"' + cleanName + '"-এর নম্বর এই পুরোনো মেসেজে সেভ ছিল না — বাম পাশে চ্যাট খুঁজে বা Single Send থেকে নম্বর দিয়ে পাঠাতে পারেন।')
        : 'কনট্যাক্টটির ফোন নাম্বার পাওয়া যায়নি।';
    }
    return;
  }

  if (!allChats.some((c) => c.jid === targetJid)) {
    allChats.unshift({
      jid: targetJid,
      id: targetJid,
      name: String(name || '').trim() || formatDisplayPhone(targetJid) || targetJid.split('@')[0],
      isGroup: false,
      unreadCount: 0,
      lastMessage: '',
      lastMessageAt: 0,
    });
  }
  await openLiveChat(targetJid);
}

async function openLiveChat(jid) {
  if (!jid) return;
  const existingChat = getAllUnifiedChats().find((c) => c.jid === jid);
  activeChatUnreadBannerCount = activeChatJid === jid ? 0 : Math.max(0, Number(existingChat?.unreadCount) || 0);
  chatUnreadWhileScrolledUp = 0;
  activeChatJid = jid;
  activeChatViewLimit = 120;
  forceChatScrollBottom = true;
  persistUiSessionState();
  clearChatReply();
  toggleChatEmojiBar(false);
  toggleInChatSearch(false);
  switchTab('chats');
  openMobileMainPane();
  renderLiveChatHeader();
  renderGroupList();
  await fetchActiveChatMessages(true);
  if (
    lastConnStatus === 'connected'
    && activeChatJid === jid
    && activeChatMessages.length > 0
    && activeChatMessages.length < 35
    && !autoSyncedChatJids.has(jid)
  ) {
    autoSyncedChatJids.add(jid);
    void syncActiveChatHistory(null, { count: 80, silent: true });
  }
  const input = document.getElementById('chatMessageInput');
  if (input) input.focus();
}

function handleChatInputKeydown(ev) {
  if (ev.key === 'Enter' && !ev.shiftKey) {
    ev.preventDefault();
    void sendActiveChatMessage(ev);
  }
}

async function sendActiveChatMessage(e) {
  if (e) e.preventDefault();
  const statusEl = document.getElementById('chatSendStatus');
  const inputEl = document.getElementById('chatMessageInput');
  const sendBtn = document.getElementById('chatSendBtn');
  if (!activeChatJid) {
    if (statusEl) statusEl.textContent = 'আগে বাম পাশ থেকে একটি চ্যাট বা গ্রুপ সিলেক্ট করুন।';
    return;
  }
  const message = (inputEl ? inputEl.value : '').trim();
  const mediaList = buildMediaListForRequest('chat');
  if (!message && !mediaList) {
    return;
  }
  if (sendBtn) sendBtn.disabled = true;
  if (statusEl) statusEl.textContent = 'পাঠানো হচ্ছে...';
  try {
    const res = await fetch('/api/chats/' + encodeURIComponent(activeChatJid) + '/send', {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({
        message,
        ...(replyTargetMessage?.id ? { replyToMessageId: replyTargetMessage.id } : {}),
        ...(mediaList ? { media: mediaList } : {}),
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (statusEl) statusEl.textContent = 'Error: ' + (data.error || res.status);
      return;
    }
    if (inputEl) {
      inputEl.value = '';
      inputEl.style.height = 'auto';
    }
    activeChatUnreadBannerCount = 0;
    toggleChatEmojiBar(false);
    clearChatReply();
    clearMediaSelection('chat');
    forceChatScrollBottom = true;
    if (statusEl) statusEl.textContent = '';
    if (Array.isArray(data.messages) && data.messages.length > 0) {
      activeChatMessages = data.messages;
      renderLiveChatMessages();
    } else {
      activeChatMessages.push({
        id: 'opt-' + Date.now(),
        fromMe: true,
        text: message || (mediaList ? ('[' + mediaList.length + ' file(s)]') : ''),
        mediaType: mediaList ? mediaList[0].type : 'text',
        fileName: mediaList ? mediaList[0].fileName : null,
        timestamp: Date.now(),
        status: 'sent',
      });
      renderLiveChatMessages();
    }
    void loadGroups(true);
  } catch (err) {
    if (statusEl) statusEl.textContent = 'পাঠানো যায়নি: ' + err.message;
  } finally {
    if (sendBtn) sendBtn.disabled = false;
  }
}

function openMemberAddForActiveChat() {
  if (activeChatJid && activeChatJid.endsWith('@g.us')) {
    selectedGroupIds.add(activeChatJid);
  }
  switchTab('member-add');
  renderGroupList();
}

function openScheduleForActiveChat() {
  if (activeChatJid && activeChatJid.endsWith('@g.us')) {
    selectedGroupIds.add(activeChatJid);
    switchTab('broadcast');
    renderGroupList();
    const el = document.getElementById('groupScheduleTimeInput');
    if (el) el.focus();
  } else if (activeChatJid) {
    switchTab('inbox');
    const phoneEl = document.getElementById('phoneInput');
    if (phoneEl) phoneEl.value = activeChatJid;
    onDirectPhoneInput();
    toggleDirectScheduleStrip(true);
    const el = document.getElementById('singleScheduleTimeInput');
    if (el) el.focus();
  } else {
    switchTab('scheduler');
  }
}

let syncStatusHideTimer = null;

function showSyncStatusBar(text, { isError = false, autoHideMs = 0 } = {}) {
  const bar = document.getElementById('waSyncStatusBar');
  if (!bar) return;
  if (syncStatusHideTimer) {
    clearTimeout(syncStatusHideTimer);
    syncStatusHideTimer = null;
  }
  if (!text) {
    bar.classList.add('hidden');
    bar.textContent = '';
    return;
  }
  bar.textContent = text;
  bar.classList.toggle('error', Boolean(isError));
  bar.classList.remove('hidden');
  if (autoHideMs > 0) {
    syncStatusHideTimer = setTimeout(() => {
      bar.classList.add('hidden');
    }, autoHideMs);
  }
}

async function syncWhatsAppData() {
  const btn = document.getElementById('syncDataBtn');
  const setBtn = document.getElementById('settingsSyncAllBtn');
  if (btn) {
    btn.disabled = true;
    btn.classList.add('wa-spin');
  }
  if (setBtn) setBtn.disabled = true;
  showSyncStatusBar('WhatsApp চ্যাট, গ্রুপ ও হিস্ট্রি সিঙ্ক হচ্ছে...');
  try {
    const res = await fetch('/api/chats/sync', { method: 'POST', headers: getHeaders() });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 503 || /not connected|reconnecting/i.test(data.error || '')) {
        void refreshAll();
      }
      const errTxt = res.status === 404
        ? 'পুরোনো সার্ভার চালু আছে — Start-RABOPNIK-WhatsApp.bat দিয়ে রিস্টার্ট করুন।'
        : (res.status === 503
          ? 'WhatsApp সাময়িকভাবে রিকানেক্ট হচ্ছে — কয়েক সেকেন্ড পর আবার Sync চাপুন।'
          : ('Sync failed: ' + (data.error || res.status)));
      showSyncStatusBar(errTxt, { isError: true, autoHideMs: 7000 });
      return;
    }
    applyLoadedGroupsPayload(data);
    if (activeChatJid) {
      await fetchActiveChatMessages(false);
    }
    const s = data.sync || {};
    const parts = [
      (s.groupsCount ?? allGroups.length) + 'টি গ্রুপ',
      (data.chats ? data.chats.length : 0) + 'টি চ্যাট',
    ];
    if (s.resolvedLids > 0) parts.push(s.resolvedLids + 'টি নাম্বার রিজলভ');
    if (s.historyRequested > 0) parts.push(s.historyRequested + 'টি চ্যাটের পুরোনো হিস্ট্রি রিকোয়েস্ট হয়েছে');
    showSyncStatusBar('✓ সিঙ্ক সম্পন্ন: ' + parts.join(' · '), { autoHideMs: 7000 });
  } catch (err) {
    showSyncStatusBar('Sync error: ' + err.message, { isError: true, autoHideMs: 6000 });
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.classList.remove('wa-spin');
    }
    if (setBtn) setBtn.disabled = false;
  }
}

async function loadChatMessageMedia(messageId, btnEl) {
  if (!activeChatJid || !messageId) return;
  const chatSt = document.getElementById('chatSendStatus');
  const origTxt = btnEl ? btnEl.textContent : '';
  if (btnEl) {
    btnEl.disabled = true;
    btnEl.textContent = '⏳ Loading...';
  }
  try {
    const res = await fetch(
      '/api/chats/' + encodeURIComponent(activeChatJid) + '/messages/' + encodeURIComponent(messageId) + '/download',
      { method: 'POST', headers: getHeaders() },
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (chatSt) chatSt.textContent = 'Media error: ' + (data.error || res.status);
      return;
    }
    if (data.downloaded) {
      if (chatSt) chatSt.textContent = '';
      await fetchActiveChatMessages(false);
    } else if (data.info && chatSt) {
      chatSt.textContent = data.info;
    }
  } catch (err) {
    if (chatSt) chatSt.textContent = 'Media load failed: ' + err.message;
  } finally {
    if (btnEl && btnEl.isConnected) {
      btnEl.disabled = false;
      btnEl.textContent = origTxt;
    }
  }
}

async function syncActiveChatHistory(btnEl, { targetMessageId = null, count = 80, silent = false } = {}) {
  if (!activeChatJid) return;
  const chatSt = document.getElementById('chatSendStatus');
  const prevLen = activeChatMessages.length;
  activeChatViewLimit = Math.min(1500, activeChatViewLimit + Math.max(80, Number(count) || 80));
  if (btnEl) {
    btnEl.disabled = true;
    btnEl.textContent = '⏳ পুরোনো মেসেজ সিঙ্ক হচ্ছে...';
  }
  try {
    const res = await fetch('/api/chats/' + encodeURIComponent(activeChatJid) + '/sync', {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({
        count,
        viewLimit: activeChatViewLimit,
        force: !silent,
        ...(targetMessageId ? { targetMessageId } : {}),
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (!silent && chatSt) {
        chatSt.textContent = res.status === 404
          ? 'পুরোনো সার্ভার চালু আছে — Start-RABOPNIK-WhatsApp.bat দিয়ে সার্ভার রিস্টার্ট করুন।'
          : ('Sync error: ' + (data.error || res.status));
      }
      return;
    }
    if (data.jid && data.jid !== activeChatJid) {
      activeChatJid = data.jid;
      renderLiveChatHeader();
    }
    if (data.requested) {
      if (!silent && chatSt) chatSt.textContent = 'ফোন থেকে পুরোনো মেসেজ সিঙ্ক হচ্ছে...';
      setTimeout(() => {
        prependingOlderScroll = !silent;
        void fetchActiveChatMessages(false);
      }, 1000);
      setTimeout(() => {
        prependingOlderScroll = !silent;
        void fetchActiveChatMessages(false);
      }, 2800);
    } else if (!silent && data.message && chatSt) {
      chatSt.textContent = data.message;
    }
    if (Array.isArray(data.messages) && data.messages.length > 0) {
      if (!silent && data.messages.length > prevLen) {
        prependingOlderScroll = true;
      }
      activeChatMessages = data.messages;
      renderLiveChatMessages();
    }
  } catch (err) {
    if (!silent && chatSt) chatSt.textContent = 'History sync failed: ' + err.message;
  } finally {
    if (btnEl) {
      btnEl.disabled = false;
      btnEl.textContent = '⬇ Load Older Messages (Sync)';
    }
  }
}

async function syncWhatsAppLists() {
  const msgEl = document.getElementById('groupCopyMsg');
  const btn = document.getElementById('syncWaListsBtn');
  if (btn) btn.disabled = true;
  if (msgEl) msgEl.textContent = 'WhatsApp থেকে Custom Lists ও Labels সিঙ্ক হচ্ছে...';
  try {
    const res = await fetch('/api/groups/sync-lists', { method: 'POST', headers: getHeaders() });
    const data = await res.json();
    if (!res.ok) {
      if (msgEl) msgEl.textContent = 'Error: ' + (data.error || res.status);
      return;
    }
    applyLoadedGroupsPayload(data);
    const waListCount = allAutoGroups.filter((ag) => ag.source === 'whatsapp_list').length;
    if (msgEl) {
      msgEl.textContent = waListCount > 0
        ? ('WhatsApp থেকে ' + waListCount + 'টি লিস্ট/লেবেল ও মোট ' + allAutoGroups.length + 'টি অটো-গ্রুপ পাওয়া গেছে!')
        : ('সিঙ্ক সম্পন্ন হয়েছে (' + allAutoGroups.length + 'টি অটো-গ্রুপ দেখাচ্ছে)।');
    }
  } catch (err) {
    if (msgEl) msgEl.textContent = 'সিঙ্ক করা যায়নি: ' + err.message;
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function saveDelaySettings(e) {
  e.preventDefault();
  const out = document.getElementById('delaySaveResult');
  const minSec = Number(document.getElementById('minDelaySecInput').value);
  const maxSec = Number(document.getElementById('maxDelaySecInput').value);
  const dailyLimit = Number(document.getElementById('dailyLimitInput').value);
  if (!Number.isFinite(minSec) || !Number.isFinite(maxSec) || minSec < 0 || maxSec < 0) {
    out.textContent = 'সঠিক সেকেন্ড সংখ্যা লিখুন।';
    return;
  }
  const fixedMaxSec = Math.max(minSec, maxSec);
  out.textContent = 'সেভ হচ্ছে...';
  try {
    const res = await fetch('/api/settings', {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({
        minDelaySeconds: minSec,
        maxDelaySeconds: fixedMaxSec,
        dailyLimit,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      out.textContent = 'Error: ' + (data.error || res.status);
      return;
    }
    const s = data.settings;
    document.getElementById('minDelaySecInput').value = s.minDelaySeconds;
    document.getElementById('maxDelaySecInput').value = s.maxDelaySeconds;
    document.getElementById('dailyLimitInput').value = s.dailyLimit;
    document.getElementById('groupMinDelayInput').value = s.minDelaySeconds;
    document.getElementById('groupMaxDelayInput').value = s.maxDelaySeconds;
    groupDelayEdited = false;
    currentDelayRange = { minSec: s.minDelaySeconds, maxSec: s.maxDelaySeconds };
    out.textContent = 'সেভ হয়েছে (' + formatDelayText(s.minDelaySeconds, s.maxDelaySeconds) + ')';
    refreshAll();
  } catch (err) {
    out.textContent = 'সেভ করা যায়নি: ' + err.message;
  }
}

function buildMediaListForRequest(slot) {
  const items = selectedMedia[slot];
  if (!Array.isArray(items) || items.length === 0) return null;
  return items.map((m) => ({
    type: m.type,
    fileName: m.fileName,
    mimetype: m.mimetype,
    dataUrl: m.dataUrl,
    ptt: Boolean(m.ptt),
  }));
}

async function sendToSelectedGroups(e) {
  e.preventDefault();
  const out = document.getElementById('groupSendResult');
  const submitBtn = e.target?.querySelector?.('button[type="submit"]') || null;
  const groupIds = Array.from(selectedGroupIds);
  if (groupIds.length === 0) {
    out.textContent = 'অনুগ্রহ করে কমপক্ষে একটি গ্রুপ সিলেক্ট করুন।';
    return;
  }
  const message = document.getElementById('groupMsgInput').value.trim();
  const mediaList = buildMediaListForRequest('group');
  if (!message && !mediaList) {
    out.textContent = 'মেসেজ লিখুন অথবা ফাইল সিলেক্ট করুন।';
    return;
  }
  const range = getActiveGroupDelayRange();
  if (submitBtn) submitBtn.disabled = true;
  out.textContent = groupIds.length + 'টি গ্রুপে মেসেজ কিউ করা হচ্ছে...';
  try {
    const res = await fetch('/api/send-groups', {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({
        groupIds,
        message,
        ...(mediaList ? { media: mediaList } : {}),
        minDelaySeconds: range.minSec,
        maxDelaySeconds: range.maxSec,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      out.textContent = 'Error: ' + (data.error || res.status);
      return;
    }
    out.textContent = 'সফল! ' + (data.groupCount || groupIds.length) + 'টি গ্রুপে মোট ' + data.count + 'টি মেসেজ/ফাইল কিউ হয়েছে (প্রতি ' + formatDelayText(range.minSec, range.maxSec) + ' পর পর যাবে)।';
    clearMediaSelection('group');
    refreshAll();
  } catch (err) {
    out.textContent = 'Request failed: ' + err.message;
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
}

function formatLocalDateTimeInput(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + 'T' + pad(date.getHours()) + ':' + pad(date.getMinutes());
}

function initScheduleDefaults() {
  if (scheduleInputsInitialized) return;
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(10, 0, 0, 0);
  const defaultVal = formatLocalDateTimeInput(tomorrow);
  const groupEl = document.getElementById('groupScheduleTimeInput');
  const singleEl = document.getElementById('singleScheduleTimeInput');
  if (groupEl && !groupEl.value) groupEl.value = defaultVal;
  if (singleEl && !singleEl.value) singleEl.value = defaultVal;
  scheduleInputsInitialized = true;
}

async function scheduleSelectedGroups() {
  const out = document.getElementById('groupSendResult');
  const groupIds = Array.from(selectedGroupIds);
  if (groupIds.length === 0) {
    out.textContent = 'শিডিউল করতে আগে কমপক্ষে একটি গ্রুপ সিলেক্ট করুন।';
    return;
  }
  const message = document.getElementById('groupMsgInput').value.trim();
  const mediaList = buildMediaListForRequest('group');
  if (!message && !mediaList) {
    out.textContent = 'মেসেজ লিখুন অথবা ফাইল সিলেক্ট করুন।';
    return;
  }
  const rawTime = document.getElementById('groupScheduleTimeInput').value;
  const parsedDate = rawTime ? new Date(rawTime) : null;
  if (!parsedDate || Number.isNaN(parsedDate.getTime())) {
    out.textContent = 'সঠিক তারিখ ও সময় সিলেক্ট করুন।';
    return;
  }
  const repeat = document.getElementById('groupScheduleRepeatInput').value || 'once';
  const range = getActiveGroupDelayRange();
  const targetLabels = {};
  for (const g of allGroups) {
    if (selectedGroupIds.has(g.id)) targetLabels[g.id] = g.subject || g.id;
  }
  out.textContent = 'শিডিউল সেভ হচ্ছে...';
  try {
    const res = await fetch('/api/schedules', {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({
        targetType: 'groups',
        groupIds,
        targetLabels,
        message,
        ...(mediaList ? { media: mediaList } : {}),
        scheduledAt: parsedDate.toISOString(),
        repeat,
        minDelaySeconds: range.minSec,
        maxDelaySeconds: range.maxSec,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      out.textContent = 'Error: ' + (data.error || res.status);
      return;
    }
    out.textContent = 'শিডিউল সেভ হয়েছে! ' + groupIds.length + 'টি গ্রুপে ' + new Date(data.schedule.scheduledAt).toLocaleString() + ' সময় মেসেজ যাবে।';
    clearMediaSelection('group');
    refreshFeeds();
  } catch (err) {
    out.textContent = 'Request failed: ' + err.message;
  }
}

function renderAddMembersStatus(statusData) {
  if (!statusData) return;
  if (!memberAddInputsInitialized) {
    const minEl = document.getElementById('addMemberMinDelayInput');
    const maxEl = document.getElementById('addMemberMaxDelayInput');
    const cdEveryEl = document.getElementById('addMemberCooldownEveryInput');
    const cdSecEl = document.getElementById('addMemberCooldownSecInput');
    const limEl = document.getElementById('addMemberDailyLimitInput');
    if (minEl && statusData.minDelaySeconds >= 5) minEl.value = statusData.minDelaySeconds;
    if (maxEl && statusData.maxDelaySeconds >= 5) maxEl.value = statusData.maxDelaySeconds;
    if (cdEveryEl && statusData.cooldownEvery !== undefined) cdEveryEl.value = statusData.cooldownEvery;
    if (cdSecEl && statusData.cooldownSeconds !== undefined) cdSecEl.value = statusData.cooldownSeconds;
    if (limEl && statusData.dailyAddLimit !== undefined) limEl.value = statusData.dailyAddLimit;
    memberAddInputsInitialized = true;
    updateMemberAddEstimate();
  }

  const limitLabel = statusData.dailyAddLimit > 0 ? statusData.dailyAddLimit : '∞';
  const navQuotaBadge = document.getElementById('navQuotaBadge');
  if (navQuotaBadge) navQuotaBadge.textContent = (statusData.dailyAddCount || 0) + '/' + limitLabel;

  const quotaEl = document.getElementById('addMembersQuotaInfo');
  if (quotaEl) {
    quotaEl.textContent = 'আজকের নিরাপদ অ্যাড কোটা: ' + (statusData.dailyAddCount || 0) + ' / ' + limitLabel + ' জন • একবারে ১ জন করে বিরতি দিয়ে অ্যাড হবে।';
  }

  const stopBtn = document.getElementById('stopAddMembersBtn');
  const startBtn = document.getElementById('startAddMembersBtn');
  const resumeBtn = document.getElementById('resumeAddMembersBtn');
  const batch = statusData.activeBatch;
  const isRunning = Boolean(statusData.running && batch && batch.status === 'running');
  const canResume = Boolean(!isRunning && batch && batch.canResume && batch.remainingGroupCount > 0);

  if (stopBtn) stopBtn.classList.toggle('hidden', !isRunning);
  if (startBtn) startBtn.disabled = isRunning;
  if (resumeBtn) {
    resumeBtn.classList.toggle('hidden', !canResume);
    if (canResume) {
      resumeBtn.textContent = 'Resume Remaining (' + batch.remainingGroupCount + ' Groups)';
    }
  }

  if (!batch) return;

  if (batch.id === lastKnownMemberAddBatchId && lastKnownMemberAddStatus === 'running' && batch.status !== 'running') {
    loadGroups();
  }
  lastKnownMemberAddBatchId = batch.id;
  lastKnownMemberAddStatus = batch.status;

  const renderKey = [
    batch.id,
    batch.status,
    batch.processedOperations,
    batch.nextActionInSeconds,
    batch.lastError || '',
  ].join('|');
  if (renderKey === lastRenderedMemberAddKey) return;
  lastRenderedMemberAddKey = renderKey;

  const out = document.getElementById('addMembersResult');
  if (!out) return;
  const prevFeedList = out.querySelector('.feed-list');
  const prevScrollTop = prevFeedList ? prevFeedList.scrollTop : 0;
  out.innerHTML = '';

  const pct = batch.totalOperations > 0 ? Math.min(100, Math.round(((batch.processedOperations || 0) / batch.totalOperations) * 100)) : 0;
  const summary = document.createElement('div');
  summary.className = 'info-banner';
  summary.style.marginTop = '0';
  let summaryText = 'অবস্থা: ' + batch.status.toUpperCase()
    + ' • সম্পন্ন: ' + (batch.processedOperations || 0) + ' / ' + (batch.totalOperations || 0) + ' (' + pct + '%)'
    + ' • Added: ' + (batch.addedCount || 0)
    + ', Already: ' + (batch.alreadyCount || 0)
    + (batch.invitedCount ? (', Invited: ' + batch.invitedCount) : '')
    + ', Failed: ' + (batch.failedCount || 0);
  if (isRunning && batch.currentGroupName) {
    summaryText += ' • চলছে: ' + batch.currentGroupName + ' (' + (batch.currentPhone || '') + ')';
  }
  if (isRunning && batch.nextActionInSeconds > 0) {
    summaryText += ' • পরবর্তী ধাপ: ~' + batch.nextActionInSeconds + ' সেকেন্ড পর' + (batch.inCooldown ? ' (Cool-down বিশ্রাম)' : '');
  }
  if (batch.lastError) summaryText += ' — ' + batch.lastError;
  summary.textContent = summaryText;

  const track = document.createElement('div');
  track.className = 'progress-track';
  const fill = document.createElement('div');
  fill.className = 'progress-fill';
  fill.style.width = pct + '%';
  track.appendChild(fill);
  summary.appendChild(track);
  out.appendChild(summary);

  if (Array.isArray(batch.privacy403Phones) && batch.privacy403Phones.length > 0) {
    const privRow = document.createElement('div');
    privRow.className = 'row';
    privRow.style.marginTop = '8px';
    const privSpan = document.createElement('span');
    privSpan.className = 'feed-body';
    privSpan.textContent = 'Privacy (403) কারণে ' + batch.privacy403Phones.length + 'টি নাম্বার সরাসরি অ্যাড করা যায়নি: ';
    const copy403Btn = document.createElement('button');
    copy403Btn.type = 'button';
    copy403Btn.className = 'secondary small';
    copy403Btn.textContent = 'Copy 403 Numbers';
    copy403Btn.addEventListener('click', async () => {
      await copyTextToClipboard(batch.privacy403Phones.join('\n'));
      copy403Btn.textContent = 'Copied ✓';
    });
    privRow.appendChild(privSpan);
    privRow.appendChild(copy403Btn);
    out.appendChild(privRow);
  }

  const listWrap = document.createElement('div');
  listWrap.className = 'feed-list';
  listWrap.style.maxHeight = '420px';

  const groupMap = new Map(allGroups.map((g) => [g.id, g.subject || g.id]));
  for (const r of (batch.groups || [])) {
    if (!Array.isArray(r.members) || r.members.length === 0) continue;
    const block = document.createElement('div');
    block.className = 'feed-item';
    block.style.display = 'block';

    const title = document.createElement('div');
    title.className = 'feed-title';
    title.textContent = (groupMap.get(r.groupId) || r.subject || r.groupId)
      + ' — Added: ' + r.addedCount
      + ', Already: ' + r.alreadyInGroupCount
      + (r.invitedCount ? (', Invited: ' + r.invitedCount) : '')
      + ', Failed: ' + r.failedCount;
    block.appendChild(title);

    for (const m of r.members) {
      const line = document.createElement('div');
      line.className = 'feed-body';
      line.textContent = m.phone + ': ' + m.message + ' (' + m.status + ')';
      block.appendChild(line);
    }
    listWrap.appendChild(block);
  }
  out.appendChild(listWrap);
  if (prevScrollTop > 0) {
    listWrap.scrollTop = prevScrollTop;
  }
}

async function saveMemberAddSettings(silent = false) {
  const out = document.getElementById('addMembersInviteBox');
  const minSec = Math.max(5, Number(document.getElementById('addMemberMinDelayInput').value) || 15);
  const maxSec = Math.max(minSec, Number(document.getElementById('addMemberMaxDelayInput').value) || 30);
  const cooldownEvery = Math.max(0, Number(document.getElementById('addMemberCooldownEveryInput').value) || 0);
  const cooldownSeconds = Math.max(0, Number(document.getElementById('addMemberCooldownSecInput').value) || 0);
  const dailyLimit = Math.max(0, Number(document.getElementById('addMemberDailyLimitInput').value) || 0);
  try {
    const res = await fetch('/api/groups/add-members/settings', {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({
        minDelaySeconds: minSec,
        maxDelaySeconds: maxSec,
        cooldownEvery,
        cooldownSeconds,
        dailyLimit,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      if (!silent && out) out.textContent = 'Error: ' + (data.error || res.status);
      return false;
    }
    updateMemberAddEstimate();
    if (!silent && out) {
      out.textContent = 'সেভ হয়েছে! দৈনিক অ্যাড লিমিট: ' + (data.settings.dailyLimit > 0 ? data.settings.dailyLimit : 'অসীম') + ', বিরতি: ' + data.settings.minDelaySeconds + '–' + data.settings.maxDelaySeconds + ' সেকেন্ড।';
      refreshFeeds();
    }
    return true;
  } catch (err) {
    if (!silent && out) out.textContent = 'Request failed: ' + err.message;
    return false;
  }
}

async function addMembersToSelectedGroups(e) {
  e.preventDefault();
  const out = document.getElementById('addMembersResult');
  const groupIds = Array.from(selectedGroupIds);
  if (groupIds.length === 0) {
    out.textContent = 'আগে কমপক্ষে ১টি গ্রুপ সিলেক্ট করুন ("Broadcast & Groups" বা উপরের নোট থেকে)।';
    return;
  }
  const phonesRaw = document.getElementById('addMembersPhonesInput').value.trim();
  if (!phonesRaw) {
    out.textContent = 'মেম্বারের ফোন নাম্বার লিখুন।';
    return;
  }
  const minSec = Math.max(5, Number(document.getElementById('addMemberMinDelayInput').value) || 15);
  const maxSec = Math.max(minSec, Number(document.getElementById('addMemberMaxDelayInput').value) || 30);
  const cooldownEvery = Math.max(0, Number(document.getElementById('addMemberCooldownEveryInput').value) || 0);
  const cooldownSeconds = Math.max(0, Number(document.getElementById('addMemberCooldownSecInput').value) || 0);
  const sendInviteOn403 = Boolean(document.getElementById('addMemberAutoInviteCheckbox').checked);

  const startBtn = document.getElementById('startAddMembersBtn');
  if (startBtn) startBtn.disabled = true;
  await saveMemberAddSettings(true);

  const targetLabels = {};
  for (const g of allGroups) {
    if (selectedGroupIds.has(g.id)) targetLabels[g.id] = g.subject || g.id;
  }

  lastRenderedMemberAddKey = '';
  out.textContent = groupIds.length + 'টি গ্রুপে নিরাপদ অ্যান্টি-ব্যান কিউ শুরু হচ্ছে...';
  try {
    const res = await fetch('/api/groups/add-members/start', {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({
        groupIds,
        targetLabels,
        phones: phonesRaw,
        minDelaySeconds: minSec,
        maxDelaySeconds: maxSec,
        cooldownEvery,
        cooldownSeconds,
        sendInviteOn403,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      out.textContent = 'Error: ' + (data.error || res.status);
      return;
    }
    refreshFeeds();
  } catch (err) {
    out.textContent = 'Request failed: ' + err.message;
  } finally {
    if (startBtn && (!lastKnownMemberAddStatus || lastKnownMemberAddStatus !== 'running')) {
      startBtn.disabled = false;
    }
  }
}

async function stopAddMembersBatch() {
  try {
    await fetch('/api/groups/add-members/stop', { method: 'POST', headers: getHeaders() });
    refreshFeeds();
  } catch (err) {
    alert('Stop failed: ' + err.message);
  }
}

async function resumeAddMembersBatch() {
  const out = document.getElementById('addMembersResult');
  try {
    const res = await fetch('/api/groups/add-members/resume', { method: 'POST', headers: getHeaders() });
    const data = await res.json();
    if (!res.ok) {
      if (out) out.textContent = 'Error: ' + (data.error || res.status);
      return;
    }
    lastRenderedMemberAddKey = '';
    refreshFeeds();
  } catch (err) {
    if (out) out.textContent = 'Resume failed: ' + err.message;
  }
}

async function fetchSelectedGroupInvite() {
  const out = document.getElementById('addMembersInviteBox');
  const groupIds = Array.from(selectedGroupIds);
  if (groupIds.length === 0) {
    out.textContent = 'ইনভাইট লিংক দেখতে একটি গ্রুপ সিলেক্ট করুন।';
    return;
  }
  const targetId = groupIds[0];
  out.textContent = 'ইনভাইট লিংক আনা হচ্ছে...';
  try {
    const res = await fetch('/api/groups/' + encodeURIComponent(targetId) + '/invite', { headers: getHeaders() });
    const data = await res.json();
    if (!res.ok) {
      out.textContent = 'Error: ' + (data.error || res.status);
      return;
    }
    out.innerHTML = '';
    const row = document.createElement('div');
    row.className = 'row';
    row.style.marginTop = '4px';
    const span = document.createElement('span');
    span.textContent = data.url ? ('Invite Link: ' + data.url) : 'Invite link পাওয়া যায়নি।';
    row.appendChild(span);
    if (data.url) {
      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'secondary small';
      copyBtn.textContent = 'Copy Link';
      copyBtn.addEventListener('click', async () => {
        await copyTextToClipboard(data.url);
        copyBtn.textContent = 'Copied ✓';
      });
      row.appendChild(copyBtn);
    }
    out.appendChild(row);
  } catch (err) {
    out.textContent = 'Request failed: ' + err.message;
  }
}

function setDirectStatus(text) {
  const out = document.getElementById('sendResult');
  if (!out) return;
  const trimmed = String(text || '').trim();
  out.textContent = trimmed;
  out.classList.toggle('hidden', !trimmed);
}

function normalizeDirectKey(raw) {
  const s = String(raw || '').trim();
  if (!s) return { raw: '', digits: '', jid: '', display: '' };
  if (s.includes('@')) {
    const digits = s.split('@')[0].replace(/\D/g, '');
    return { raw: s, digits, jid: s, display: digits ? ('+' + digits) : s };
  }
  let digits = s.replace(/\D/g, '');
  if (digits.startsWith('01') && digits.length === 11) {
    digits = '880' + digits.slice(1);
  } else if (digits.startsWith('1') && digits.length === 10) {
    digits = '880' + digits;
  }
  const jid = digits.length >= 10 ? (digits + '@s.whatsapp.net') : '';
  const display = digits ? ('+' + digits) : s;
  return { raw: s, digits, jid, display };
}

function autoResizeTextarea(el) {
  if (!el) return;
  el.style.height = 'auto';
  el.style.height = Math.min(el.scrollHeight, 110) + 'px';
}

function handleDirectPhoneKeydown(ev) {
  if (ev.key === 'Enter') {
    ev.preventDefault();
    const msgEl = document.getElementById('msgInput');
    if (msgEl) msgEl.focus();
  }
}

function handleDirectMsgKeydown(ev) {
  if (ev.key === 'Enter' && !ev.shiftKey) {
    ev.preventDefault();
    void sendSingle(ev);
  }
}

function toggleDirectEmojiBar(forceOpen) {
  const bar = document.getElementById('directEmojiBar');
  if (!bar) return;
  const shouldOpen = typeof forceOpen === 'boolean' ? forceOpen : bar.classList.contains('hidden');
  bar.classList.toggle('hidden', !shouldOpen);
}

function insertDirectEmoji(emoji) {
  const ta = document.getElementById('msgInput');
  if (!ta) return;
  const start = ta.selectionStart || 0;
  const end = ta.selectionEnd || 0;
  ta.value = ta.value.slice(0, start) + emoji + ta.value.slice(end);
  ta.focus();
  ta.setSelectionRange(start + emoji.length, start + emoji.length);
  autoResizeTextarea(ta);
  toggleDirectEmojiBar(false);
}

function toggleDirectScheduleStrip(forceOpen) {
  const strip = document.getElementById('directScheduleStrip');
  if (!strip) return;
  const open = typeof forceOpen === 'boolean' ? forceOpen : strip.classList.contains('hidden');
  strip.classList.toggle('hidden', !open);
  const hBtn = document.getElementById('directScheduleHeaderBtn');
  const cBtn = document.getElementById('directScheduleComposerBtn');
  if (hBtn) hBtn.classList.toggle('active-soft', open);
  if (cBtn) cBtn.classList.toggle('active-soft', open);
}

function setSingleRepeat(val) {
  const safeVal = ['once', 'daily', 'weekly', 'monthly'].includes(val) ? val : 'once';
  const sel = document.getElementById('singleScheduleRepeatInput');
  if (sel) sel.value = safeVal;
  document.querySelectorAll('#singleRepeatPills .wa-repeat-pill').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-repeat') === safeVal);
  });
}

function toggleDirectDrawer(forceOpen) {
  const drawer = document.getElementById('directActivityDrawer');
  if (!drawer) return;
  const open = typeof forceOpen === 'boolean' ? forceOpen : drawer.classList.contains('hidden');
  drawer.classList.toggle('hidden', !open);
  const btn = document.getElementById('directDrawerToggleBtn');
  if (btn) btn.classList.toggle('active-soft', open);
}

function setActivityDrawerTab(tab) {
  activityDrawerTab = tab === 'incoming' ? 'incoming' : 'delivery';
  const tabDel = document.getElementById('drawerTabDelivery');
  const tabInc = document.getElementById('drawerTabIncoming');
  const paneDel = document.getElementById('drawerDeliveryPane');
  const paneInc = document.getElementById('drawerIncomingPane');
  const expandBtn = document.getElementById('drawerExpandIncomingBtn');

  if (tabDel) tabDel.classList.toggle('active', activityDrawerTab === 'delivery');
  if (tabInc) tabInc.classList.toggle('active', activityDrawerTab === 'incoming');
  if (paneDel) paneDel.classList.toggle('hidden', activityDrawerTab !== 'delivery');
  if (paneInc) paneInc.classList.toggle('expanded', activityDrawerTab === 'incoming');
  if (expandBtn) expandBtn.classList.toggle('hidden', activityDrawerTab === 'incoming');
}

async function fetchDirectChatHistory(jid) {
  if (!jid) {
    directHistoryJid = '';
    directChatHistory = [];
    renderDirectChatCanvas();
    return;
  }
  directHistoryJid = jid;
  try {
    const res = await fetch('/api/chats/' + encodeURIComponent(jid) + '/messages?limit=30&markRead=0', {
      headers: getHeaders(),
    });
    if (!res.ok) return;
    const data = await res.json();
    if (directHistoryJid !== jid) return;
    directChatHistory = Array.isArray(data.messages) ? data.messages : [];
    renderDirectChatCanvas();
  } catch {
    // Keep existing local timeline on transient fetch error
  }
}

function onDirectPhoneInput() {
  const phoneEl = document.getElementById('phoneInput');
  const avEl = document.getElementById('directRecipientAvatar');
  const verifyEl = document.getElementById('singleCheckResult');
  const raw = phoneEl ? phoneEl.value.trim() : '';
  const norm = normalizeDirectKey(raw);

  if (avEl) {
    if (!raw) {
      avEl.textContent = '+88';
      avEl.className = 'wa-avatar sm c0';
    } else if (norm.digits.length >= 2) {
      avEl.textContent = norm.digits.slice(-2);
      avEl.className = 'wa-avatar sm c' + hashColorIndex(norm.digits, 6);
    } else {
      avEl.textContent = getInitials(raw);
      avEl.className = 'wa-avatar sm c' + hashColorIndex(raw, 6);
    }
  }
  if (verifyEl) {
    verifyEl.textContent = '';
    verifyEl.className = 'wa-verify-pill hidden';
  }

  renderDirectChatCanvas();
  renderRecentJobs(allRecentJobs);

  if (directHistoryTimer) clearTimeout(directHistoryTimer);
  if (!norm.jid) {
    directHistoryJid = '';
    directChatHistory = [];
    return;
  }
  directHistoryTimer = setTimeout(() => {
    void fetchDirectChatHistory(norm.jid);
  }, 260);
}

function renderDirectChatCanvas(scrollToBottom = false) {
  const listEl = document.getElementById('directMessagesList');
  if (!listEl) return;
  const phoneEl = document.getElementById('phoneInput');
  const rawPhone = phoneEl ? phoneEl.value.trim() : '';
  const target = normalizeDirectKey(rawPhone);
  const prevDistFromBottom = listEl.scrollHeight - listEl.scrollTop - listEl.clientHeight;
  const prevScrollTop = listEl.scrollTop;
  const shouldStick = scrollToBottom || prevDistFromBottom < 140;

  listEl.innerHTML = '';

  const sysPill = document.createElement('div');
  sysPill.className = 'wa-direct-system-pill';
  sysPill.textContent = target.display
    ? ('Direct Chat to ' + target.display + ' · Unsaved numbers work without adding to contacts')
    : 'যেকোনো নতুন নাম্বার উপরে লিখে সরাসরি মেসেজ, ছবি, PDF বা ভিডিও পাঠান — কন্টাক্টে সেভ করার দরকার নেই';
  listEl.appendChild(sysPill);

  if (!target.raw) {
    const empty = document.createElement('div');
    empty.className = 'wa-direct-empty-card';
    empty.innerHTML =
      '<div class="wa-avatar c0" style="margin:0 auto; width:46px; height:46px; font-size:16px;">+88</div>'
      + '<h3>Direct Unsaved-Number Chat</h3>'
      + '<p>উপরে যেকোনো ফোন নাম্বার লিখুন (যেমন: <strong>01712345678</strong>) অথবা ডান পাশের <strong>Delivery &amp; Inbox</strong> থেকে যেকোনো লগ বা ইনকামিং মেসেজে ক্লিক করুন।</p>';

    const quickRow = document.createElement('div');
    quickRow.className = 'row';
    quickRow.style.justifyContent = 'center';

    const attachBtn = document.createElement('button');
    attachBtn.type = 'button';
    attachBtn.className = 'secondary small';
    attachBtn.textContent = '📎 Attach Files';
    attachBtn.addEventListener('click', () => {
      document.getElementById('singleMediaInput')?.click();
    });

    const focusBtn = document.createElement('button');
    focusBtn.type = 'button';
    focusBtn.className = 'green small';
    focusBtn.textContent = 'Enter Phone Number';
    focusBtn.addEventListener('click', () => {
      document.getElementById('phoneInput')?.focus();
    });

    quickRow.appendChild(focusBtn);
    quickRow.appendChild(attachBtn);
    empty.appendChild(quickRow);
    listEl.appendChild(empty);
    return;
  }

  // Merge real chat store messages + matching inbox messages + matching recent delivery jobs
  const timeline = [];
  const matchesTarget = (cand) => {
    if (!cand) return false;
    const cn = normalizeDirectKey(cand);
    if (target.jid && cn.jid && cn.jid === target.jid) return true;
    if (target.digits && cn.digits && cn.digits === target.digits) return true;
    return String(cand).toLowerCase() === target.raw.toLowerCase();
  };

  if (directHistoryJid && matchesTarget(directHistoryJid)) {
    for (const m of directChatHistory) {
      timeline.push({
        id: m.id,
        fromMe: Boolean(m.fromMe),
        text: m.text || '',
        mediaType: m.mediaType || 'text',
        mediaId: m.mediaId || null,
        fileName: m.fileName || null,
        sizeBytes: m.sizeBytes || null,
        timestamp: Number(m.timestamp) || Date.now(),
        status: m.fromMe ? (m.status || 'sent') : 'received',
        error: null,
        source: 'chat',
      });
    }
  }

  for (const m of allInboxMessages) {
    if (!matchesTarget(m.from || m.fromPhone)) continue;
    if (timeline.some((x) => !x.fromMe && x.id && m.id && x.id === m.id)) continue;
    timeline.push({
      id: m.id || ('in-' + m.timestamp),
      fromMe: false,
      text: m.text || '',
      mediaType: m.mediaType || 'text',
      mediaId: null,
      fileName: null,
      sizeBytes: null,
      timestamp: Number(m.timestamp) || Date.now(),
      status: 'received',
      error: null,
      source: 'inbox',
    });
  }

  for (const j of allRecentJobs) {
    if (!matchesTarget(j.jid || j.phone)) continue;
    const jTs = Date.parse(j.sentAt || j.createdAt || '') || Date.now();
    const jText = j.message || '';
    const alreadyInChat = timeline.some(
      (x) => x.fromMe && x.source === 'chat' && x.text === jText && Math.abs(x.timestamp - jTs) < 15000,
    );
    if (alreadyInChat) continue;
    timeline.push({
      id: j.id,
      fromMe: true,
      text: jText,
      mediaType: j.media ? (j.media.kind || 'document') : 'text',
      mediaId: null,
      fileName: j.media ? j.media.fileName : null,
      sizeBytes: null,
      timestamp: jTs,
      status: j.status || 'queued',
      error: j.error || null,
      source: 'job',
    });
  }

  timeline.sort((a, b) => a.timestamp - b.timestamp);

  if (timeline.length === 0) {
    const emptyThread = document.createElement('div');
    emptyThread.className = 'wa-date-chip';
    emptyThread.textContent = target.display + ' — নিচে মেসেজ বা ফাইল দিয়ে সরাসরি পাঠান অথবা শিডিউল করুন';
    listEl.appendChild(emptyThread);
    return;
  }

  for (const item of timeline) {
    const row = document.createElement('div');
    row.className = 'wa-msg-row ' + (item.fromMe ? 'out' : 'in');

    const col = document.createElement('div');
    col.className = 'wa-bubble-col';

    const bubble = document.createElement('div');
    bubble.className = 'wa-bubble';

    const mediaUrl = item.mediaId ? buildChatMediaUrl(item.mediaId, false) : '';
    if (item.mediaType === 'image' && mediaUrl) {
      const img = document.createElement('img');
      img.className = 'wa-bubble-img';
      img.src = mediaUrl;
      img.alt = item.fileName || 'Photo';
      img.addEventListener('click', () => openImageLightbox(mediaUrl, item.text || item.fileName || 'Photo'));
      bubble.appendChild(img);
    } else if (item.mediaType === 'video' && mediaUrl) {
      const vid = document.createElement('video');
      vid.className = 'wa-bubble-video';
      vid.src = mediaUrl;
      vid.preload = 'metadata';
      vid.playsInline = true;
      vid.controls = true;
      bubble.appendChild(vid);
    } else if (item.mediaType === 'audio' && mediaUrl) {
      const aud = document.createElement('audio');
      aud.className = 'wa-audio-player';
      aud.src = mediaUrl;
      aud.controls = true;
      bubble.appendChild(aud);
    } else if (item.mediaType && item.mediaType !== 'text') {
      const docCard = document.createElement('div');
      docCard.className = 'wa-doc-card';
      const ext = ((item.fileName || item.mediaType).split('.').pop() || item.mediaType).slice(0, 4).toUpperCase();
      const dIcon = document.createElement('div');
      dIcon.className = 'wa-doc-icon';
      dIcon.textContent = ext;
      const dInfo = document.createElement('div');
      dInfo.className = 'wa-doc-info';
      const dName = document.createElement('div');
      dName.className = 'wa-doc-name';
      dName.textContent = item.fileName || ('[' + item.mediaType.toUpperCase() + ']');
      const dMeta = document.createElement('div');
      dMeta.className = 'wa-doc-meta';
      dMeta.textContent = (item.sizeBytes ? (formatBytes(item.sizeBytes) + ' · ') : '') + item.mediaType.toUpperCase();
      dInfo.appendChild(dName);
      dInfo.appendChild(dMeta);
      docCard.appendChild(dIcon);
      docCard.appendChild(dInfo);
      if (mediaUrl) {
        const dl = document.createElement('a');
        dl.className = 'wa-doc-dl';
        dl.href = buildChatMediaUrl(item.mediaId, true);
        dl.download = item.fileName || 'file';
        dl.title = 'Download';
        dl.textContent = '⬇';
        docCard.appendChild(dl);
      }
      bubble.appendChild(docCard);
    }

    if (item.text) {
      const body = document.createElement('div');
      body.className = 'wa-bubble-text';
      body.textContent = item.text;
      bubble.appendChild(body);
    }

    if (item.error) {
      const errEl = document.createElement('div');
      errEl.className = 'wa-direct-bubble-err';
      errEl.textContent = '⚠ ' + item.error;
      bubble.appendChild(errEl);
    }

    const meta = document.createElement('div');
    meta.className = 'wa-bubble-meta';
    const timeStr = formatChatTime(item.timestamp) || '';
    const tSpan = document.createElement('span');
    if (item.status === 'queued' || item.status === 'sending') {
      tSpan.textContent = 'Queued · ' + timeStr + ' 🕒';
    } else if (item.status === 'failed') {
      tSpan.textContent = 'Failed · ' + timeStr;
    } else {
      tSpan.textContent = timeStr;
    }
    meta.appendChild(tSpan);

    if (item.fromMe && item.status === 'sent') {
      const ticks = document.createElement('span');
      ticks.className = 'wa-ticks';
      ticks.textContent = '✓✓';
      meta.appendChild(ticks);
    }
    bubble.appendChild(meta);
    col.appendChild(bubble);
    row.appendChild(col);
    listEl.appendChild(row);
  }
  if (shouldStick) {
    listEl.scrollTop = listEl.scrollHeight;
  } else {
    listEl.scrollTop = prevScrollTop;
  }
}

async function checkSingleNumber() {
  const out = document.getElementById('singleCheckResult');
  const phone = document.getElementById('phoneInput').value.trim();
  if (!phone) {
    out.className = 'wa-verify-pill invalid';
    out.textContent = 'নাম্বার দিন';
    out.title = 'নাম্বার দিন';
    return;
  }
  out.className = 'wa-verify-pill';
  out.textContent = 'চেক হচ্ছে...';
  try {
    const res = await fetch('/api/check-number', {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({ phone }),
    });
    const data = await res.json();
    if (!res.ok) {
      out.className = 'wa-verify-pill invalid';
      out.textContent = 'Error: ' + (data.error || res.status);
      out.title = out.textContent;
      return;
    }
    if (data.exists) {
      out.className = 'wa-verify-pill verified';
      out.textContent = '✓ WhatsApp আছে';
      out.title = 'WhatsApp আছে (+' + String(data.phone || '').replace(/^\+/, '') + ')';
    } else {
      out.className = 'wa-verify-pill invalid';
      out.textContent = '✗ WhatsApp নেই';
      out.title = 'WhatsApp অ্যাকাউন্ট পাওয়া যায়নি';
    }
  } catch (err) {
    out.className = 'wa-verify-pill invalid';
    out.textContent = 'Check failed: ' + err.message;
    out.title = out.textContent;
  }
}

async function sendSingle(e) {
  if (e) e.preventDefault();
  const phoneEl = document.getElementById('phoneInput');
  const msgEl = document.getElementById('msgInput');
  const sendBtn = document.getElementById('directSendBtn');
  const phone = phoneEl ? phoneEl.value.trim() : '';
  const message = msgEl ? msgEl.value.trim() : '';
  const mediaList = buildMediaListForRequest('single');
  if (!phone) {
    setDirectStatus('ফোন নাম্বার লিখুন।');
    if (phoneEl) phoneEl.focus();
    return;
  }
  if (!message && !mediaList) {
    setDirectStatus('মেসেজ লিখুন অথবা ফাইল সিলেক্ট করুন।');
    if (msgEl) msgEl.focus();
    return;
  }
  if (sendBtn) sendBtn.disabled = true;
  setDirectStatus('পাঠানো হচ্ছে...');
  try {
    const res = await fetch('/api/send', {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({
        phone,
        message,
        ...(mediaList ? { media: mediaList } : {}),
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setDirectStatus('Error: ' + (data.error || res.status));
      return;
    }
    setDirectStatus(
      data.count > 1
        ? ('Queued ' + data.count + ' files! Batch ID: ' + data.batchId)
        : ('Queued! Job ID: ' + data.job.id + ' (' + data.job.jid + ')'),
    );
    if (msgEl) {
      msgEl.value = '';
      autoResizeTextarea(msgEl);
    }
    clearMediaSelection('single');
    renderDirectChatCanvas(true);
    await refreshAll();
    const norm = normalizeDirectKey(phone);
    if (norm.jid) {
      void fetchDirectChatHistory(norm.jid);
    }
  } catch (err) {
    setDirectStatus('Request failed: ' + err.message);
  } finally {
    if (sendBtn) sendBtn.disabled = false;
  }
}

async function scheduleSingleMessage() {
  const phoneEl = document.getElementById('phoneInput');
  const msgEl = document.getElementById('msgInput');
  const phone = phoneEl ? phoneEl.value.trim() : '';
  const message = msgEl ? msgEl.value.trim() : '';
  const mediaList = buildMediaListForRequest('single');
  if (!phone) {
    setDirectStatus('ফোন নাম্বার লিখুন।');
    if (phoneEl) phoneEl.focus();
    return;
  }
  if (!message && !mediaList) {
    setDirectStatus('মেসেজ লিখুন অথবা ফাইল সিলেক্ট করুন।');
    if (msgEl) msgEl.focus();
    return;
  }
  const rawTime = document.getElementById('singleScheduleTimeInput').value;
  const parsedDate = rawTime ? new Date(rawTime) : null;
  if (!parsedDate || Number.isNaN(parsedDate.getTime())) {
    setDirectStatus('সঠিক তারিখ ও সময় সিলেক্ট করুন।');
    return;
  }
  const repeat = document.getElementById('singleScheduleRepeatInput').value || 'once';
  setDirectStatus('শিডিউল সেভ হচ্ছে...');
  try {
    const res = await fetch('/api/schedules', {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({
        targetType: 'single',
        phone,
        message,
        ...(mediaList ? { media: mediaList } : {}),
        scheduledAt: parsedDate.toISOString(),
        repeat,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setDirectStatus('Error: ' + (data.error || res.status));
      return;
    }
    setDirectStatus('শিডিউল সেভ হয়েছে! ' + phone + ' নাম্বারে ' + new Date(data.schedule.scheduledAt).toLocaleString() + ' সময় মেসেজ যাবে।');
    if (msgEl) {
      msgEl.value = '';
      autoResizeTextarea(msgEl);
    }
    clearMediaSelection('single');
    refreshFeeds();
  } catch (err) {
    setDirectStatus('Request failed: ' + err.message);
  }
}

function renderInboxList(messages) {
  allInboxMessages = Array.isArray(messages) ? messages : [];
  setRailBadge('navInboxBadge', allInboxMessages.length);
  const incCountEl = document.getElementById('drawerIncomingCount');
  if (incCountEl) incCountEl.textContent = String(allInboxMessages.length);

  const container = document.getElementById('inboxList');
  if (!container) return;
  container.innerHTML = '';
  if (allInboxMessages.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'msg';
    empty.style.margin = '4px 6px';
    empty.textContent = 'কোনো ইনকামিং মেসেজ নেই।';
    container.appendChild(empty);
    if (activeTab === 'inbox') renderDirectChatCanvas();
    return;
  }
  for (const m of allInboxMessages) {
    const item = document.createElement('div');
    item.className = 'wa-incoming-row';

    const left = document.createElement('div');
    left.className = 'wa-incoming-info';

    const title = document.createElement('div');
    title.className = 'wa-incoming-name';
    title.textContent = (m.pushName || m.fromPhone) + (m.isGroup ? ' (Group)' : '');

    const body = document.createElement('div');
    body.className = 'wa-incoming-text';
    body.textContent = m.text || '';

    left.appendChild(title);
    left.appendChild(body);

    const btnWrap = document.createElement('div');
    btnWrap.className = 'wa-incoming-actions';

    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'wa-inc-btn';
    openBtn.textContent = 'Open';
    openBtn.addEventListener('click', () => {
      void openLiveChat(m.from);
    });

    const replyBtn = document.createElement('button');
    replyBtn.type = 'button';
    replyBtn.className = 'wa-inc-btn reply';
    replyBtn.textContent = 'Reply';
    replyBtn.addEventListener('click', () => {
      openDirectSingleChat(m.from);
    });

    btnWrap.appendChild(openBtn);
    btnWrap.appendChild(replyBtn);
    item.appendChild(left);
    item.appendChild(btnWrap);
    container.appendChild(item);
  }
  if (activeTab === 'inbox') renderDirectChatCanvas();
}

function setJobsFilter(status, btnEl) {
  activeJobsFilter = status || 'all';
  document.querySelectorAll('#jobsFilterBar .wa-filter-pill').forEach((b) => {
    b.classList.toggle('active', b === btnEl);
  });
  renderRecentJobs(allRecentJobs);
}

function renderRecentJobs(jobs) {
  allRecentJobs = Array.isArray(jobs) ? jobs : [];
  const container = document.getElementById('recentJobsList');
  if (!container) return;
  container.innerHTML = '';
  const visible = activeJobsFilter === 'all'
    ? allRecentJobs
    : allRecentJobs.filter((j) => j.status === activeJobsFilter);
  if (visible.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'msg';
    empty.style.padding = '12px';
    empty.textContent = activeJobsFilter === 'all' ? 'এখনো কোনো মেসেজ পাঠানো হয়নি।' : ('"' + activeJobsFilter + '" স্ট্যাটাসের কোনো লগ নেই।');
    container.appendChild(empty);
    if (activeTab === 'inbox') renderDirectChatCanvas();
    return;
  }

  const currentPhoneVal = (document.getElementById('phoneInput')?.value || '').trim();
  const currentTarget = normalizeDirectKey(currentPhoneVal);

  for (const j of visible) {
    const jobTarget = j.phone || j.jid || '';
    const jobNorm = normalizeDirectKey(jobTarget);
    const isTargetMatch = Boolean(currentTarget.digits && jobNorm.digits && currentTarget.digits === jobNorm.digits);

    const row = document.createElement('div');
    row.className = 'wa-job-row' + (isTargetMatch ? ' active-target' : '');
    row.title = 'Click to view or reply to ' + jobTarget;
    row.addEventListener('click', () => {
      openDirectSingleChat(jobTarget);
    });

    const circle = document.createElement('div');
    const stClass = j.status === 'sent' ? 'sent' : (j.status === 'failed' ? 'failed' : 'queued');
    circle.className = 'wa-job-circle ' + stClass;
    circle.textContent = stClass === 'sent' ? '✓' : (stClass === 'failed' ? '!' : '🕒');

    const body = document.createElement('div');
    body.className = 'wa-job-body';

    const top = document.createElement('div');
    top.className = 'wa-job-top';

    const title = document.createElement('div');
    title.className = 'wa-job-title';
    const kindTag = j.media ? ('[' + j.media.kind.toUpperCase() + '] ') : '[TEXT] ';
    title.textContent = kindTag + jobTarget;

    const timeEl = document.createElement('span');
    timeEl.className = 'wa-job-time';
    timeEl.textContent = formatChatTime(j.sentAt || j.createdAt) || '';

    top.appendChild(title);
    top.appendChild(timeEl);

    const bottom = document.createElement('div');
    bottom.className = 'wa-job-bottom';

    const preview = document.createElement('div');
    preview.className = 'wa-job-preview' + (j.error ? ' is-error' : '');
    const textPreview = j.media ? (j.media.fileName + (j.message ? ' — ' + j.message : '')) : (j.message || '');
    preview.textContent = j.error ? ('Error: ' + j.error) : textPreview.slice(0, 72);

    const badge = document.createElement('span');
    badge.className = 'wa-job-badge ' + stClass;
    badge.textContent = stClass === 'sent' ? 'sent ✓✓' : (j.status || 'queued');

    bottom.appendChild(preview);
    bottom.appendChild(badge);
    body.appendChild(top);
    body.appendChild(bottom);
    row.appendChild(circle);
    row.appendChild(body);
    container.appendChild(row);
  }
  if (activeTab === 'inbox') renderDirectChatCanvas();
}

function renderSchedulesList(schedules) {
  const pendingCount = Array.isArray(schedules) ? schedules.filter((x) => x.status === 'pending').length : 0;
  setRailBadge('navSchedulesBadge', pendingCount);

  const container = document.getElementById('schedulesList');
  container.innerHTML = '';
  if (!Array.isArray(schedules) || schedules.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'msg';
    empty.style.margin = '8px';
    empty.textContent = 'কোনো শিডিউল করা মেসেজ নেই।';
    container.appendChild(empty);
    return;
  }
  const repeatLabels = { once: 'একবার', daily: 'প্রতিদিন', weekly: 'প্রতি সপ্তাহে', monthly: 'প্রতি মাসে' };
  for (const s of schedules) {
    const item = document.createElement('div');
    item.className = 'feed-item';

    const left = document.createElement('div');
    left.style.flex = '1';
    left.style.minWidth = '200px';

    const targetNames = Array.isArray(s.targets) ? s.targets.map((t) => t.label || t.phone || t.jid) : [];
    const previewTargets = targetNames.slice(0, 3).join(', ') + (targetNames.length > 3 ? (' +' + (targetNames.length - 3) + ' আরও') : '');
    const title = document.createElement('div');
    title.className = 'feed-title';
    title.textContent = (s.targetType === 'groups' ? ('[GROUPS ' + targetNames.length + 'টি] ') : '[SINGLE] ') + previewTargets;

    const timeLine = document.createElement('div');
    timeLine.className = 'feed-body mono';
    const whenStr = new Date(s.scheduledAt).toLocaleString();
    const repStr = repeatLabels[s.repeat] || s.repeat || 'once';
    timeLine.textContent = 'সময়: ' + whenStr + ' • ' + repStr + (s.runCount ? (' • পাঠানো হয়েছে: ' + s.runCount + ' বার') : '');

    const body = document.createElement('div');
    body.className = 'feed-body';
    const mediaCount = Array.isArray(s.mediaSummary) ? s.mediaSummary.length : 0;
    const mediaPrefix = mediaCount > 0 ? ('[' + mediaCount + ' ফাইল] ') : '';
    body.textContent = mediaPrefix + ((s.message || '').slice(0, 90) || '(মিডিয়া ফাইল)');

    left.appendChild(title);
    left.appendChild(timeLine);
    left.appendChild(body);
    if (s.lastError) {
      const errLine = document.createElement('div');
      errLine.className = 'feed-body';
      errLine.style.color = '#fbbf24';
      errLine.textContent = s.lastError;
      left.appendChild(errLine);
    }

    const actions = document.createElement('div');
    actions.style.display = 'flex';
    actions.style.alignItems = 'center';
    actions.style.gap = '6px';
    actions.style.flexWrap = 'wrap';

    const st = document.createElement('span');
    const pillStatus = s.status === 'completed' ? 'sent' : (s.status === 'failed' ? 'failed' : 'queued');
    st.className = 'pill status-' + pillStatus;
    st.textContent = s.status || 'pending';
    actions.appendChild(st);

    const runBtn = document.createElement('button');
    runBtn.type = 'button';
    runBtn.className = 'secondary small';
    runBtn.textContent = 'Run Now';
    runBtn.addEventListener('click', () => runScheduleNow(s.id));
    actions.appendChild(runBtn);

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'danger small';
    delBtn.textContent = 'Delete';
    delBtn.addEventListener('click', () => deleteScheduleItem(s.id));
    actions.appendChild(delBtn);

    item.appendChild(left);
    item.appendChild(actions);
    container.appendChild(item);
  }
}

async function runScheduleNow(id) {
  try {
    const res = await fetch('/api/schedules/' + encodeURIComponent(id) + '/run', {
      method: 'POST',
      headers: getHeaders(),
    });
    const data = await res.json();
    if (!res.ok) {
      alert('Error: ' + (data.error || res.status));
      return;
    }
    refreshAll();
  } catch (err) {
    alert('Request failed: ' + err.message);
  }
}

async function deleteScheduleItem(id) {
  if (!confirm('এই শিডিউলটি মুছে ফেলতে চান?')) return;
  try {
    const res = await fetch('/api/schedules/' + encodeURIComponent(id), {
      method: 'DELETE',
      headers: getHeaders(),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      alert('Error: ' + (data.error || res.status));
      return;
    }
    refreshFeeds();
  } catch (err) {
    alert('Request failed: ' + err.message);
  }
}

async function refreshFeeds() {
  try {
    const [inboxRes, jobsRes, schedRes, memberAddRes] = await Promise.all([
      fetch('/api/inbox?limit=15', { headers: getHeaders() }),
      fetch('/api/jobs?limit=15', { headers: getHeaders() }),
      fetch('/api/schedules', { headers: getHeaders() }),
      fetch('/api/groups/add-members/status', { headers: getHeaders() }),
    ]);
    if (inboxRes.ok) {
      const inboxData = await inboxRes.json();
      renderInboxList(inboxData.messages || []);
    }
    if (jobsRes.ok) {
      const jobsData = await jobsRes.json();
      renderRecentJobs(jobsData.jobs || []);
    }
    if (schedRes.ok) {
      const schedData = await schedRes.json();
      renderSchedulesList(schedData.schedules || []);
    }
    if (memberAddRes.ok) {
      const memberAddData = await memberAddRes.json();
      renderAddMembersStatus(memberAddData);
    }
  } catch {
    // Ignore transient polling errors
  }
}

async function applyStatusState(data, preloadedQrDataUrl) {
  const conn = data.connection || {};
  const q = data.queue || {};
  const badge = document.getElementById('connBadge');
  const statusStr = (conn.status || 'unknown').toUpperCase();
  if (badge) {
    badge.textContent = statusStr;
    badge.className = 'wa-status-chip ' + (conn.status || '');
  }

  const sideDot = document.getElementById('sidebarPulseDot');
  const sideLabel = document.getElementById('sidebarStatusLabel');
  if (sideDot) sideDot.className = 'pulse-dot ' + (conn.status || '');
  if (sideLabel) sideLabel.textContent = statusStr;

  if (document.getElementById('stQueued')) document.getElementById('stQueued').textContent = (q.queued || 0) + (q.sending || 0);
  if (document.getElementById('stSent')) document.getElementById('stSent').textContent = q.sent || 0;
  if (document.getElementById('stFailed')) document.getElementById('stFailed').textContent = q.failed || 0;
  const limitTxt = q.dailyLimit > 0 ? q.dailyLimit : '∞';
  if (document.getElementById('stDaily')) document.getElementById('stDaily').textContent = '(' + (q.dailySent || 0) + ' / ' + limitTxt + ')';

  const queuedCount = (q.queued || 0) + (q.sending || 0);
  const sentCount = q.sent || 0;
  const totalRun = queuedCount + sentCount;
  const pct = totalRun > 0 ? Math.min(100, Math.round((sentCount / totalRun) * 100)) : 0;
  const ring = document.getElementById('queueProgressRing');
  const ringPct = document.getElementById('queueProgressPct');
  const qPill = document.getElementById('queueLiveStatePill');
  const qHead = document.getElementById('queueLiveHeadline');
  const qSub = document.getElementById('queueLiveSub');
  if (ring) ring.style.setProperty('--pct', String(pct));
  if (ringPct) ringPct.textContent = pct + '%';
  if (document.getElementById('qTileQueued')) document.getElementById('qTileQueued').textContent = String(queuedCount);
  if (document.getElementById('qTileSent')) document.getElementById('qTileSent').textContent = String(sentCount);
  if (document.getElementById('qTileDaily')) document.getElementById('qTileDaily').textContent = (q.dailySent || 0) + '/' + limitTxt;
  if (qPill) {
    if (q.manualPaused || q.pausedReason) {
      qPill.textContent = 'Paused';
      qPill.className = 'pill status-failed';
    } else if (queuedCount > 0) {
      qPill.textContent = 'Active';
      qPill.className = 'pill status-queued';
    } else {
      qPill.textContent = 'Ready';
      qPill.className = 'pill status-sent';
    }
  }
  if (qHead) {
    qHead.textContent = queuedCount > 0 ? ('Sending ' + sentCount + ' / ' + totalRun) : 'কোনো কিউ চলমান নেই';
  }
  if (qSub) {
    qSub.textContent = q.pausedReason
      ? q.pausedReason
      : (q.nextSendInSeconds > 0 ? ('Next message in ~' + q.nextSendInSeconds + 's') : 'নিরাপদ র‍্যান্ডম ডিলে রেডি');
  }

  const minSec = q.minDelaySeconds ?? 3.5;
  const maxSec = q.maxDelaySeconds ?? 7.5;
  currentDelayRange = { minSec, maxSec };

  if (!delayInputsInitialized) {
    if (document.getElementById('minDelaySecInput')) document.getElementById('minDelaySecInput').value = minSec;
    if (document.getElementById('maxDelaySecInput')) document.getElementById('maxDelaySecInput').value = maxSec;
    if (document.getElementById('dailyLimitInput')) document.getElementById('dailyLimitInput').value = q.dailyLimit ?? 500;
    delayInputsInitialized = true;
  }
  if (!groupDelayEdited) {
    if (document.getElementById('groupMinDelayInput')) document.getElementById('groupMinDelayInput').value = minSec;
    if (document.getElementById('groupMaxDelayInput')) document.getElementById('groupMaxDelayInput').value = maxSec;
  }

  const topNext = document.getElementById('topNextSendPill');
  if (topNext) {
    topNext.textContent = q.pausedReason
      ? 'PAUSED'
      : (q.nextSendInSeconds > 0 ? ('~' + q.nextSendInSeconds + 's') : formatDelayText(minSec, maxSec));
  }

  let delayBanner = 'বর্তমান ডিলে: প্রতি ' + formatDelayText(minSec, maxSec) + ' পর মেসেজ যাবে';
  if (q.pausedReason) {
    delayBanner = q.pausedReason + (q.nextSendInSeconds > 0 ? (' (~' + q.nextSendInSeconds + 's)') : '');
  } else if (q.nextSendInSeconds && q.nextSendInSeconds > 0) {
    delayBanner += ' • পরবর্তী মেসেজ যাবে: ~' + q.nextSendInSeconds + ' সেকেন্ড পর';
  } else if (q.lastDelayMs !== null && q.lastDelayMs !== undefined) {
    delayBanner += ' • সর্বশেষ বিরতি ছিল: ' + (q.lastDelayMs / 1000).toFixed(1) + ' সেকেন্ড';
  }
  if (document.getElementById('delayLiveBanner')) document.getElementById('delayLiveBanner').textContent = delayBanner;
  updateGroupCountersAndEstimate();

  const info = document.getElementById('accountInfo');
  const sideAccount = document.getElementById('sidebarAccountLine');
  const qrBox = document.getElementById('qrBox');
  const pairingBox = document.getElementById('pairingBox');
  const quickQrBanner = document.getElementById('quickQrBanner');
  const quickQrText = document.getElementById('quickQrStatusText');

  if (conn.status === 'connected') {
    const user = conn.user || {};
    myOwnNormalizedJid = user.id ? normalizeReactionSenderKey(user.id) : '';
    const accTxt = (user.name || 'WhatsApp') + (user.id ? ' (' + user.id + ')' : '');
    if (info) info.textContent = 'Connected: ' + accTxt;
    if (sideAccount) sideAccount.textContent = user.id ? user.id.split('@')[0] : 'Connected';
    const avInitial = document.getElementById('sidebarAvatarInitial');
    if (avInitial) avInitial.textContent = getInitials(user.name || 'R').slice(0, 1);
    const avImg = document.getElementById('sidebarAvatarImg');
    if (avImg && user.id && myAvatarLoadedFor !== user.id) {
      myAvatarLoadedFor = user.id;
      const k = getStoredApiKey();
      avImg.classList.remove('loaded');
      avImg.onload = () => {
        if (avImg.naturalWidth > 0) avImg.classList.add('loaded');
      };
      avImg.onerror = () => {
        avImg.classList.remove('loaded');
      };
      avImg.src = '/api/me/avatar' + (k ? ('?apiKey=' + encodeURIComponent(k)) : '');
    }
    qrBox.innerHTML = '<div style="color:#006d3a;font-weight:700;">WhatsApp কানেক্টেড আছে!</div><div class="sub">টেক্সট, ছবি, ভিডিও বা ডকুমেন্ট (PDF/Excel) পাঠাতে পারবেন।</div>';
    pairingBox.classList.add('hidden');
    document.getElementById('pairCodeResult').classList.add('hidden');
    if (quickQrBanner) quickQrBanner.classList.add('hidden');
    if (!groupsAutoLoaded || lastConnStatus !== 'connected') {
      loadGroups(true);
    }
  } else if (conn.status === 'qr') {
    groupsAutoLoaded = false;
    if (sideAccount) sideAccount.textContent = 'QR Scan Required';
    pairingBox.classList.remove('hidden');
    info.textContent = 'WhatsApp > Linked Devices > Link a Device দিয়ে QR স্ক্যান করুন অথবা নিচে ফোন নাম্বার দিয়ে কোড নিন।';
    if (quickQrBanner) quickQrBanner.classList.toggle('hidden', activeTab === 'settings');
    if (quickQrText) quickQrText.textContent = 'WhatsApp লিংক করতে "Open QR / Connect Now" বাটনে ক্লিক করে QR স্ক্যান করুন।';
    let qrDataUrl = preloadedQrDataUrl || null;
    if (!qrDataUrl) {
      const qrRes = await fetch('/api/qr', { headers: getHeaders() });
      const qrData = await qrRes.json();
      qrDataUrl = qrData.qrDataUrl || null;
    }
    if (qrDataUrl && qrDataUrl !== lastRenderedQrDataUrl) {
      lastRenderedQrDataUrl = qrDataUrl;
      qrBox.innerHTML = '<img alt="WhatsApp QR Code" src="' + qrDataUrl + '" />';
    } else if (!qrDataUrl && !qrBox.querySelector('img')) {
      qrBox.textContent = 'QR তৈরি হচ্ছে...';
    }
    if (!chatsBootstrapped) {
      loadGroups(true);
    }
  } else {
    groupsAutoLoaded = false;
    if (sideAccount) sideAccount.textContent = conn.status || 'disconnected';
    if (conn.status === 'logged_out' || conn.status === 'connecting' || conn.status === 'disconnected') {
      pairingBox.classList.remove('hidden');
    }
    if (quickQrBanner) quickQrBanner.classList.toggle('hidden', activeTab === 'settings');
    if (quickQrText) {
      quickQrText.textContent = conn.lastError && /conflict|replaced/i.test(conn.lastError)
        ? 'অন্য একটি পুরোনো গেটওয়ে একই WhatsApp সেশনে চালু আছে — Start-RABOPNIK-WhatsApp.bat দিয়ে রিস্টার্ট করুন।'
        : ('বর্তমান অবস্থা: ' + (conn.status || 'connecting') + ' — "Open QR / Connect Now" ক্লিক করে কানেক্ট করুন।');
    }
    info.textContent = conn.lastError ? ('Last error: ' + conn.lastError) : '';
    qrBox.textContent = conn.status === 'logged_out'
      ? 'সেশন লগআউট হয়েছে — নতুন QR পেতে "New QR / Logout" চাপুন।'
      : ('স্ট্যাটাস: ' + (conn.status || 'connecting') + ' — অনুগ্রহ করে অপেক্ষা করুন...');
    if (!chatsBootstrapped) {
      loadGroups(true);
    }
  }
  lastConnStatus = conn.status || '';
}

function handleIncomingChatSummary(chatSummary) {
  if (!chatSummary || typeof chatSummary.version !== 'number') return;
  setRailBadge('navUnreadChatsBadge', chatSummary.totalUnread || 0);
  if (chatSummary.version !== lastChatVersion) {
    lastChatVersion = chatSummary.version;
    void loadGroups(true);
    if (activeChatJid) {
      void fetchActiveChatMessages(activeTab === 'chats');
    }
    if (activeTab === 'inbox' && directHistoryJid) {
      void fetchDirectChatHistory(directHistoryJid);
    }
  }
}

async function refreshAll() {
  if (refreshInFlight) return;
  refreshInFlight = true;
  try {
    const res = await fetch('/api/status', { headers: getHeaders() });
    if (res.status === 401) {
      document.getElementById('connBadge').textContent = 'API Key Required';
      document.getElementById('qrBox').textContent = 'উপরে সঠিক API_KEY দিয়ে Save Key চাপুন।';
      return;
    }
    const data = await res.json();
    offlineErrorCount = 0;
    await applyStatusState(data, null);
    if (data.chatSummary) {
      handleIncomingChatSummary(data.chatSummary);
    }
    await refreshFeeds();
  } catch {
    offlineErrorCount += 1;
    if (offlineErrorCount >= 2) {
      if (document.getElementById('connBadge')) {
        document.getElementById('connBadge').textContent = 'OFFLINE';
        document.getElementById('connBadge').className = 'wa-status-chip disconnected';
      }
      if (document.getElementById('sidebarPulseDot')) document.getElementById('sidebarPulseDot').className = 'pulse-dot disconnected';
      if (document.getElementById('sidebarStatusLabel')) document.getElementById('sidebarStatusLabel').textContent = 'OFFLINE';
    }
  } finally {
    refreshInFlight = false;
  }
}

function scheduleNextPoll() {
  if (pollTimer) clearTimeout(pollTimer);
  const intervalMs = sseConnected ? 15000 : 3000;
  pollTimer = setTimeout(async () => {
    if (!document.hidden) {
      await refreshAll();
    }
    scheduleNextPoll();
  }, intervalMs);
}

function connectEventsStream() {
  if (typeof EventSource !== 'function') return;
  if (sseSource) {
    sseSource.close();
    sseSource = null;
  }
  sseConnected = false;
  const k = getStoredApiKey();
  const url = '/api/events' + (k ? ('?apiKey=' + encodeURIComponent(k)) : '');
  const es = new EventSource(url);
  sseSource = es;

  es.addEventListener('open', () => {
    sseConnected = true;
  });

  es.addEventListener('snapshot', (ev) => {
    sseConnected = true;
    try {
      const payload = JSON.parse(ev.data);
      void applyStatusState(
        { connection: payload.connection, queue: payload.queue },
        payload.qrDataUrl || null
      );
      if (Array.isArray(payload.inbox)) renderInboxList(payload.inbox);
      if (Array.isArray(payload.jobs)) renderRecentJobs(payload.jobs);
      if (Array.isArray(payload.schedules)) renderSchedulesList(payload.schedules);
      if (payload.memberAdd) renderAddMembersStatus(payload.memberAdd);
      if (payload.update) renderAutoUpdaterState(payload.update);
      if (payload.chatSummary) {
        handleIncomingChatSummary(payload.chatSummary);
      }
    } catch {
      // Ignore malformed SSE event payload
    }
  });

  es.addEventListener('error', () => {
    sseConnected = false;
  });
}

async function requestPairingCode() {
  const box = document.getElementById('pairCodeResult');
  const phone = document.getElementById('pairPhoneInput').value.trim();
  if (!phone) {
    box.textContent = 'অনুগ্রহ করে আপনার WhatsApp ফোন নাম্বার দিন।';
    box.classList.remove('hidden');
    return;
  }
  box.textContent = 'পেয়ারিং কোড তৈরি হচ্ছে...';
  box.classList.remove('hidden');
  try {
    const res = await fetch('/api/pair-code', {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({ phone }),
    });
    const data = await res.json();
    if (!res.ok) {
      box.textContent = 'Error: ' + (data.error || res.status);
      return;
    }
    box.textContent = 'Pairing Code: ' + data.formattedCode + ' — আপনার ফোনে WhatsApp > Linked Devices > Link a Device > Link with phone number instead-এ কোডটি বসান।';
  } catch (err) {
    box.textContent = 'Request failed: ' + err.message;
  }
}

async function pauseMessageQueue() {
  try {
    await fetch('/api/queue/pause', { method: 'POST', headers: getHeaders() });
    refreshAll();
  } catch {
    // Ignore transient pause errors
  }
}

async function resumeMessageQueue() {
  try {
    await fetch('/api/queue/resume', { method: 'POST', headers: getHeaders() });
    refreshAll();
  } catch {
    // Ignore transient resume errors
  }
}

async function logoutWa() {
  if (!confirm('নতুন QR কোড জেনারেট করতে চান? (বর্তমান সেশন রিসেট হবে)')) return;
  try {
    const res = await fetch('/api/logout', { method: 'POST', headers: getHeaders() });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      alert('Logout error: ' + (data.error || res.status));
      return;
    }
    allChats = [];
    allGroups = [];
    allAutoGroups = [];
    activeChatJid = '';
    activeChatMessages = [];
    activeChatAvatarLoadedFor = '';
    lastRenderedGroupListKey = '';
    lastRenderedLiveChatKey = '';
    lastRenderedQrDataUrl = '';
    try {
      localStorage.removeItem(BOOT_CACHE_KEY);
      sessionStorage.removeItem(SESSION_UI_STATE_KEY);
    } catch {
      // Ignore storage cleanup errors
    }
    activeGroupFilter = { type: 'all', id: 'all', name: 'All' };
    filterDropdownOpen = false;
    selectedGroupIds.clear();
    groupsAutoLoaded = false;
    document.getElementById('pairCodeResult').classList.add('hidden');
    renderGroupFilterBar();
    renderGroupList();
    renderLiveChatHeader();
    renderLiveChatMessages();
    switchTab('settings');
    refreshAll();
  } catch (err) {
    alert('Logout failed: ' + err.message);
  }
}

function renderAutoUpdaterState(upState) {
  if (!upState) return;
  const autoBadge = document.getElementById('autoUpdateBadge');
  const msgEl = document.getElementById('updateStatusMsg');
  const applyBtn = document.getElementById('applyUpdateBtn');
  if (autoBadge) {
    autoBadge.textContent = upState.enabled === false ? 'Auto-Update: OFF' : 'Auto-Update: ON';
    autoBadge.className = upState.enabled === false ? 'pill status-queued' : 'pill status-sent';
  }
  if (!msgEl) return;
  if (upState.state === 'installing') {
    msgEl.textContent = 'নতুন আপডেট v' + (upState.latestVersion || '') + ' অটো ইনস্টল হচ্ছে... সার্ভার রিস্টার্ট হবে।';
    if (applyBtn) applyBtn.classList.add('hidden');
  } else if (upState.state === 'deferred_busy') {
    msgEl.textContent = 'নতুন আপডেট v' + (upState.latestVersion || '') + ' পাওয়া গেছে — চলমান মেসেজ/অ্যাড শেষ হলেই অটো ইনস্টল হবে।';
    if (applyBtn) applyBtn.classList.remove('hidden');
  } else if (upState.state === 'available') {
    msgEl.textContent = 'নতুন ভার্সন পাওয়া গেছে: v' + (upState.latestVersion || '');
    if (applyBtn) applyBtn.classList.remove('hidden');
  } else if (upState.state === 'error' && upState.lastError) {
    msgEl.textContent = 'আপডেট চেক ব্যর্থ হয়েছে: ' + upState.lastError;
  } else if (upState.state === 'up_to_date') {
    msgEl.textContent = 'অটো-আপডেট চালু আছে • সর্বশেষ ভার্সন চলছে (v' + (upState.currentVersion || '1.0.0') + ')।';
    if (applyBtn) applyBtn.classList.add('hidden');
  }
}

async function loadVersionInfo() {
  const versionBadge = document.getElementById('appVersionBadge');
  const versionText = document.getElementById('appVersionText');
  const buildText = document.getElementById('appBuildIdText');
  const repoBadge = document.getElementById('updateRepoBadge');
  const autoBadge = document.getElementById('autoUpdateBadge');
  try {
    const res = await fetch('/api/version', { headers: getHeaders() });
    if (!res.ok) return;
    const data = await res.json();
    const verLabel = 'v' + String(data.version || '1.0.0').replace(/^v/i, '');
    if (versionBadge) versionBadge.textContent = verLabel;
    if (versionText) versionText.textContent = verLabel;
    if (buildText) buildText.textContent = data.buildId || '-';
    if (autoBadge) {
      autoBadge.textContent = data.autoUpdate === false ? 'Auto-Update: OFF' : 'Auto-Update: ON';
      autoBadge.className = data.autoUpdate === false ? 'pill status-queued' : 'pill status-sent';
    }
    if (repoBadge) {
      if (data.updateConfigured) {
        repoBadge.textContent = data.githubRepo ? ('GitHub: ' + data.githubRepo) : 'Manifest Configured';
        repoBadge.className = 'pill status-sent';
      } else {
        repoBadge.textContent = 'GitHub Not Configured';
        repoBadge.className = 'pill status-queued';
      }
    }
    if (data.autoUpdater) {
      renderAutoUpdaterState(data.autoUpdater);
    }
  } catch {
    // Ignore transient startup failures
  }
}

async function checkAppUpdates() {
  const msgEl = document.getElementById('updateStatusMsg');
  const applyBtn = document.getElementById('applyUpdateBtn');
  if (applyBtn) applyBtn.classList.add('hidden');
  if (msgEl) msgEl.textContent = 'GitHub থেকে আপডেট চেক করা হচ্ছে...';

  try {
    const res = await fetch('/api/update/check', { method: 'POST', headers: getHeaders() });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (msgEl) msgEl.textContent = 'Update check failed: ' + (data.error || res.status);
      return;
    }
    if (!data.configured) {
      if (msgEl) {
        msgEl.textContent = '.env ফাইলে GITHUB_REPO সেট করা নেই (যেমন: yourname/rabopnik-whatsapp-gateway)।';
      }
      return;
    }
    if (data.updateAvailable) {
      if (msgEl) {
        msgEl.textContent =
          'নতুন ভার্সন পাওয়া গেছে: v' + data.latestVersion +
          ' (বর্তমান: v' + data.currentVersion + ')' +
          (data.releaseNotes ? ' — ' + data.releaseNotes.slice(0, 140) : '');
      }
      if (applyBtn) applyBtn.classList.remove('hidden');
    } else if (msgEl) {
      msgEl.textContent = 'আপনি ইতিমধ্যেই সর্বশেষ ভার্সনে আছেন (v' + data.currentVersion + ')।';
    }
  } catch (err) {
    if (msgEl) msgEl.textContent = 'Update check error: ' + err.message;
  }
}

async function applyAppUpdate() {
  const msgEl = document.getElementById('updateStatusMsg');
  const applyBtn = document.getElementById('applyUpdateBtn');
  if (!confirm('নতুন আপডেট ইনস্টল হলে Gateway কয়েক সেকেন্ডের জন্য রিস্টার্ট হবে (আপনার WhatsApp সেশন ও ডাটা নিরাপদ থাকবে)। চালিয়ে যেতে চান?')) {
    return;
  }
  if (applyBtn) applyBtn.disabled = true;
  if (msgEl) msgEl.textContent = 'আপডেট ডাউনলোড ও ইনস্টল শুরু হয়েছে... অনুগ্রহ করে অপেক্ষা করুন।';

  try {
    const res = await fetch('/api/update/apply', { method: 'POST', headers: getHeaders() });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (msgEl) msgEl.textContent = 'Update failed: ' + (data.error || res.status);
      if (applyBtn) applyBtn.disabled = false;
      return;
    }
    if (!data.updating) {
      if (msgEl) msgEl.textContent = data.message || 'Already up to date.';
      if (applyBtn) applyBtn.disabled = false;
      return;
    }
    if (msgEl) {
      msgEl.textContent = 'আপডেট চলছে... Gateway রিস্টার্ট হওয়ার পর পেজ অটো রিফ্রেশ হবে।';
    }
    setTimeout(() => {
      window.location.reload();
    }, 8000);
  } catch (err) {
    if (msgEl) msgEl.textContent = 'Update apply error: ' + err.message;
    if (applyBtn) applyBtn.disabled = false;
  }
}

document.addEventListener('keydown', (ev) => {
  if (ev.key !== 'Escape') return;
  const lb = document.getElementById('imageLightboxModal');
  if (lb && !lb.classList.contains('hidden')) {
    closeImageLightbox();
    return;
  }
  const fm = document.getElementById('forwardModal');
  if (fm && !fm.classList.contains('hidden')) {
    closeForwardModal();
    return;
  }
  const chatEmo = document.getElementById('chatEmojiBar');
  if (chatEmo && !chatEmo.classList.contains('hidden')) {
    toggleChatEmojiBar(false);
    return;
  }
  const dirEmo = document.getElementById('directEmojiBar');
  if (dirEmo && !dirEmo.classList.contains('hidden')) {
    toggleDirectEmojiBar(false);
    return;
  }
  const searchBar = document.getElementById('inChatSearchBar');
  if (searchBar && !searchBar.classList.contains('hidden')) {
    toggleInChatSearch(false);
    return;
  }
  if (replyTargetMessage) {
    clearChatReply();
  }
});

document.addEventListener('paste', (ev) => {
  const items = Array.from(ev.clipboardData?.items || []);
  const fileItems = items.filter((it) => it.kind === 'file');
  if (fileItems.length === 0) return;
  let slot = '';
  if (activeTab === 'chats' && activeChatJid) slot = 'chat';
  else if (activeTab === 'broadcast') slot = 'group';
  else if (activeTab === 'inbox') slot = 'single';
  if (!slot) return;

  const files = [];
  const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, '');
  for (const item of fileItems) {
    const f = item.getAsFile();
    if (!f) continue;
    if (!f.name || f.name === 'image.png' || f.name === 'blob') {
      const ext = (f.type && f.type.split('/')[1] ? f.type.split('/')[1].split(';')[0] : 'png').replace(/[^a-z0-9]/gi, '') || 'png';
      files.push(new File([f], `screenshot-${stamp}.${ext}`, { type: f.type || 'image/png' }));
    } else {
      files.push(f);
    }
  }
  if (files.length > 0) {
    ev.preventDefault();
    void processPickedMediaFiles(slot, files);
  }
});

const chatMessagesScrollEl = document.getElementById('chatMessagesList');
if (chatMessagesScrollEl) {
  chatMessagesScrollEl.addEventListener('scroll', () => {
    updateChatScrollBottomBtn();
    const searchQuery = (document.getElementById('inChatSearchInput')?.value || '').trim();
    if (
      activeChatJid
      && !searchQuery
      && !chatAutoExpandingOlder
      && chatMessagesScrollEl.scrollTop < 60
      && activeChatMessages.length >= activeChatViewLimit
      && activeChatViewLimit < 1500
    ) {
      chatAutoExpandingOlder = true;
      activeChatViewLimit = Math.min(1500, activeChatViewLimit + 150);
      prependingOlderScroll = true;
      void fetchActiveChatMessages(false).finally(() => {
        chatAutoExpandingOlder = false;
      });
    }
  }, { passive: true });
}

document.addEventListener('click', (ev) => {
  if (!filterDropdownOpen) return;
  const wrap = document.getElementById('waFilterWrap');
  if (wrap && !wrap.contains(ev.target)) {
    filterDropdownOpen = false;
    renderGroupFilterMenu();
  }
});

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    refreshAll();
    if (!sseConnected) connectEventsStream();
  }
});

window.addEventListener('pagehide', () => {
  if (sseSource) {
    sseSource.close();
    sseSource = null;
  }
  sseConnected = false;
});

restoreUiAndCacheSynchronously();
initScheduleDefaults();
if (activeTab && activeTab !== 'chats') {
  switchTab(activeTab);
} else {
  syncSidebarAutoStrip();
}
renderGroupFilterBar();
renderGroupList();
if (activeChatJid && activeTab === 'chats') {
  renderLiveChatHeader();
  openMobileMainPane();
  void fetchActiveChatMessages(false);
} else {
  renderLiveChatMessages();
}
renderDirectChatCanvas();
loadNotes();
loadVersionInfo();
connectEventsStream();
refreshAll();
scheduleNextPoll();
