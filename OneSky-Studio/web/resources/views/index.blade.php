<!doctype html>
<html lang="en" data-theme="light">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>OneSky Studio</title>
  <link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='%232b59d9'%3E%3Cpath d='M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z'/%3E%3C/svg%3E" />
  <script>
    // Before the first paint, so the page does not flash in the other colours.
    try { if (localStorage.getItem('wa_theme') === 'dark') document.documentElement.dataset.theme = 'dark'; } catch { /* Storage is blocked */ }
  </script>
  <link rel="stylesheet" href="/assets/styles.css" />
<link rel="stylesheet" href="/assets/studio.css?v={{ $version }}" />
</head>
<body>
  <div class="wa-shell" id="waShell">
    <!-- 1. FAR-LEFT SLIM WHATSAPP ICON RAIL -->
    <aside class="wa-rail" aria-label="Main navigation">
      <div class="wa-rail-group">
        <button type="button" class="wa-brand-btn" title="OneSky Studio" onclick="switchTab('chats')">
          @include('mark')
          <span class="wa-brand-text">
            <span class="wa-brand-name">OneSky Studio</span>
            <span class="wa-brand-ver mono" id="appVersionBadge">v1.2.17</span>
          </span>
        </button>

        <button type="button" class="nav-btn admin-only hidden" data-tab="dashboard" title="Dashboard" onclick="switchTab('dashboard')">
          <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="20" x2="20" y2="20"></line><rect x="5" y="11" width="3" height="6"></rect><rect x="10.5" y="5" width="3" height="12"></rect><rect x="16" y="8" width="3" height="9"></rect></svg>
          <span class="nav-label">Dashboard</span>
        </button>
        <button type="button" class="nav-btn master-only hidden" data-tab="master" title="Broadcasts and schedules of every admin" onclick="switchTab('master')">
          <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 2 7 12 12 22 7 12 2"></polygon><polyline points="2 17 12 22 22 17"></polyline><polyline points="2 12 12 17 22 12"></polyline></svg>
          <span class="nav-label">Master panel</span>
        </button>
        <div class="nav-heading">Messages</div>
        <button type="button" class="nav-btn active" data-tab="chats" title="Chats" onclick="switchTab('chats')">
          <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path></svg>
          <span class="nav-label">Chats</span>
          <span class="rail-badge zero" id="navUnreadChatsBadge">0</span>
        </button>
        <button type="button" class="nav-btn" data-tab="broadcast" title="Broadcast" onclick="switchTab('broadcast')">
          <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 11l18-5v12L3 14v-3z"></path><path d="M11.6 16.8a3 3 0 1 1-5.8-1.6"></path></svg>
          <span class="nav-label">Broadcast</span>
          <span class="rail-badge zero" id="navSelectedGroupsBadge">0</span>
        </button>
        <button type="button" class="nav-btn" data-tab="scheduler" title="Scheduler" onclick="switchTab('scheduler')">
          <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"></circle><polyline points="12 7 12 12 15 14"></polyline></svg>
          <span class="nav-label">Schedule</span>
          <span class="rail-badge zero" id="navSchedulesBadge">0</span>
        </button>
        <button type="button" class="nav-btn" data-tab="queue" title="Queue" onclick="switchTab('queue')">
          <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="6" x2="20" y2="6"></line><line x1="4" y1="12" x2="20" y2="12"></line><line x1="4" y1="18" x2="13" y2="18"></line></svg>
          <span class="nav-label">Queue</span>
          <span class="rail-badge zero" id="navQueueBadge">0</span>
        </button>
        <button type="button" class="nav-btn" data-tab="templates" title="Message templates" onclick="switchTab('templates')">
          <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"></rect><line x1="7" y1="9" x2="17" y2="9"></line><line x1="7" y1="13" x2="13" y2="13"></line></svg>
          <span class="nav-label">Templates</span>
        </button>
        <div class="nav-heading">Groups</div>
        <button type="button" class="nav-btn" data-tab="member-add" title="Add members" onclick="switchTab('member-add')">
          <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"></path><circle cx="9" cy="7" r="4"></circle><line x1="19" y1="8" x2="19" y2="14"></line><line x1="22" y1="11" x2="16" y2="11"></line></svg>
          <span class="nav-label">Add members</span>
          <span class="rail-badge zero" id="navMemberAddBadge">0</span>
        </button>
        <div class="nav-heading admin-only hidden">Reports</div>
        <button type="button" class="nav-btn admin-only hidden" data-tab="sentlog" title="Sent messages by user" onclick="switchTab('sentlog')">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"></line><polygon points="22 2 15 22 11 13 2 9 22 2"></polygon></svg>
          <span class="nav-label">Sent log</span>
        </button>
        <button type="button" class="nav-btn master-only hidden" data-tab="audit" title="Audit log" onclick="switchTab('audit')">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="8" y1="13" x2="16" y2="13"></line><line x1="8" y1="17" x2="14" y2="17"></line></svg>
          <span class="nav-label">Audit log</span>
        </button>
        <div class="nav-heading" id="navAdminHeading">Account</div>
        <button type="button" class="nav-btn admin-only hidden" data-tab="connection" title="WhatsApp connection" onclick="switchTab('connection')">
          <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1"></rect><rect x="14" y="3" width="7" height="7" rx="1"></rect><rect x="3" y="14" width="7" height="7" rx="1"></rect><path d="M14 14h3v3h-3z"></path><path d="M21 14v7h-7"></path></svg>
          <span class="nav-label">Connection</span>
          <span class="nav-status" id="navConnectionDot"></span>
        </button>
        <button type="button" class="nav-btn" data-tab="users" title="Users" onclick="switchTab('users')">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path><circle cx="9" cy="7" r="4"></circle><path d="M23 21v-2a4 4 0 0 0-3-3.87"></path><path d="M16 3.13a4 4 0 0 1 0 7.75"></path></svg>
          <span class="nav-label">Users</span>
        </button>
      </div>

      <div class="wa-rail-foot">
        <button type="button" class="nav-btn" id="themeBtn" onclick="toggleTheme()">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"></circle><path d="M12 3a9 9 0 0 1 0 18z" fill="currentColor"></path></svg>
          <span class="nav-label" id="themeLabel"></span>
        </button>
        <div class="wa-account hidden" id="accountBox">
          <button type="button" class="wa-rail-avatar" id="sidebarRailAvatar" title="WhatsApp account" onclick="switchTab('connection')">
            <span id="sidebarAvatarInitial"></span>
            <img id="sidebarAvatarImg" class="wa-rail-avatar-img" alt="" />
            <span class="pulse-dot" id="sidebarPulseDot"></span>
          </button>
          <span class="wa-account-text">
            <span class="wa-account-name" id="accountName"></span>
            <span class="wa-account-role" id="accountRole"></span>
          </span>
          <button type="button" class="wa-signout" id="signOutBtn" title="Sign out" aria-label="Sign out" onclick="signOut()">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"></path><polyline points="16 17 21 12 16 7"></polyline><line x1="21" y1="12" x2="9" y2="12"></line></svg>
          </button>
        </div>
      </div>
    </aside>

    <!-- 2. MIDDLE CHATS & GROUPS SIDEBAR -->
    <section class="wa-chat-sidebar" aria-label="Chats and groups list">
      <div class="wa-sidebar-header">
        <div class="wa-sidebar-title-wrap">
          <h1 class="wa-sidebar-title" id="chatListTitle">Chats</h1>
        </div>
        <div class="wa-header-actions">
          <button type="button" class="wa-icon-btn" id="syncDataBtn" title="Sync" onclick="syncWhatsAppData()">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="23 4 23 10 17 10"></polyline><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"></path></svg>
          </button>
          <button type="button" class="wa-icon-btn primary-circle" id="newMessageBtn" title="New message" onclick="openDirectSingleChat()">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
          </button>
        </div>
      </div>

      <div class="wa-search-wrap">
        <div class="wa-search-box">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
          <input id="groupSearchInput" type="text" placeholder="Search" oninput="renderGroupList()" />
        </div>
      </div>

      <!-- WhatsApp Native Filter Bar (All / Unread / Groups / corporate / Dropdown) -->
      <div class="wa-filter-wrap" id="waFilterWrap">
        <div class="wa-filter-bar-row">
          <div class="wa-filter-bar" id="groupFilterBar"></div>
          <button type="button" id="groupFilterDropdownBtn" class="wa-filter-drop-btn" title="Lists" aria-label="Filter lists dropdown" onclick="toggleFilterDropdown(event)">▾</button>
        </div>
        <div class="wa-filter-menu hidden" id="groupFilterDropdownMenu"></div>
      </div>

      <div class="wa-sync-strip hidden" id="waSyncStatusBar"></div>

      <!-- Compact Automation Strip (Shown cleanly in Broadcast/Member Add or Select Mode; hidden in pure Live Chat mode) -->
      <div class="wa-auto-strip hidden" id="sidebarAutoStrip">
        <div class="wa-auto-bar">
          <label class="wa-sel-badge" title="Select groups">
            <input id="selectModeToggle" type="checkbox" onchange="toggleSelectMode(this.checked)" />
            <span class="wa-sel-text">
              <strong id="selectedGroupCount">0 selected</strong>
              <span class="wa-sel-slash">/</span>
              <span id="totalGroupCount">0</span>
            </span>
          </label>
          <div class="wa-btn-cluster">
            <button type="button" class="wa-mini-btn green-soft" onclick="selectVisibleGroups(true)">Select All</button>
            <button type="button" class="wa-mini-btn" onclick="selectVisibleGroups(false)">Clear</button>
            <button type="button" class="wa-mini-btn" onclick="copySmartGroupNames()" title="Copy group names">Copy</button>
            <button type="button" class="wa-mini-icon-btn sm" id="syncWaListsBtn" onclick="syncWhatsAppLists()" title="Sync WhatsApp Custom Lists" aria-label="Sync WhatsApp Lists">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"></polyline><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"></path></svg>
            </button>
          </div>
        </div>

        <div class="wa-note-bar">
          <select id="noteSelect" class="wa-mini-select" onchange="onSelectNoteDropdown()" aria-label="Saved group notes">
            <option value="">Saved notes</option>
          </select>
          <button type="button" id="editActiveNoteBarBtn" class="wa-mini-icon-btn hidden" onclick="openEditNoteEditor()" title="Edit note" aria-label="Edit Note">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"></path><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path></svg>
          </button>
          <button type="button" id="deleteActiveNoteBarBtn" class="wa-mini-icon-btn danger hidden" onclick="deleteSelectedNote()" title="Delete note" aria-label="Delete Note">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path><path d="M10 11v6"></path><path d="M14 11v6"></path><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"></path></svg>
          </button>
          <button type="button" class="wa-mini-btn note-new-btn" onclick="openNewNoteEditor()">+ New Note</button>
        </div>

        <div class="note-pills hidden" id="notePills"></div>
        <div class="wa-strip-toast msg" id="groupCopyMsg"></div>
        <div class="wa-strip-toast msg" id="noteStatusMsg"></div>

        <div class="note-editor hidden" id="noteEditorPanel">
          <div class="note-editor-head">
            <span class="note-editor-title" id="noteEditorTitle">New note</span>
            <button type="button" class="note-editor-close" onclick="closeNoteEditor()" title="Close" aria-label="Close note editor">×</button>
          </div>
          <input id="noteNameInput" class="note-editor-input" type="text" maxlength="100" placeholder="Name" />
          <div class="note-editor-subhead">
            <label for="noteContentInput">Groups</label>
            <div class="note-editor-quick">
              <button type="button" class="wa-mini-btn green-soft" onclick="selectAllGroupsIntoNote()">Select All Groups</button>
              <button type="button" class="wa-mini-btn" onclick="fillNoteFromChecked()">Use Checked</button>
            </div>
          </div>
          <textarea id="noteContentInput" class="note-editor-textarea" placeholder="Corporate Group A&#10;VIP Support Group"></textarea>
          <label class="note-editor-kw">
            <input id="noteKeywordModeInput" type="checkbox" />
            <span>Match by keyword</span>
          </label>
          <div class="note-editor-foot">
            <button type="button" id="deleteNoteBtn" class="wa-mini-btn danger-soft hidden" onclick="deleteActiveNote()">Delete Note</button>
            <div class="note-editor-foot-right">
              <button type="button" class="wa-mini-btn" onclick="closeNoteEditor()">Cancel</button>
              <button type="button" class="wa-mini-btn primary-solid" onclick="saveNote()">Save Note</button>
            </div>
          </div>
        </div>
      </div>

      <!-- Unified Scrollable Chat & Group List -->
      <div class="wa-chat-list" id="groupList">
        <div class="msg" style="padding:16px; text-align:center;">Loading...</div>
      </div>
    </section>

    <!-- 3. RIGHT MAIN WORKSPACE -->
    <main class="wa-main">
      <div id="quickQrBanner" class="wa-alert-strip hidden">
        <div>
          <strong>WhatsApp is not connected.</strong> <span id="quickQrStatusText"></span>
        </div>
        <button type="button" class="green small admin-only hidden" onclick="switchTab('connection')">Connect</button>
      </div>

      <!-- TAB 0 (DEFAULT): LIVE WHATSAPP DESKTOP CONVERSATION -->
      <section id="tab-chats" class="tab-section">
        <header class="wa-chat-header">
          <div class="wa-chat-header-left">
            <button type="button" class="wa-icon-btn wa-mobile-back" title="Back to Chats" onclick="closeMobileMainPane()">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="15 18 9 12 15 6"></polyline></svg>
            </button>
            <div class="wa-avatar sm c0" id="activeChatAvatar"></div>
            <div style="min-width:0;">
              <div class="wa-active-title" id="activeChatTitle">No chat selected</div>
              <div class="wa-active-sub" id="activeChatSubtitle"></div>
            </div>
          </div>
          <div class="wa-chat-header-right">
            <span id="connBadge" class="wa-status-chip">CHECKING</span>
            <button type="button" class="wa-icon-btn" title="Search in chat" onclick="toggleInChatSearch()">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
            </button>
            <button type="button" class="wa-icon-btn" title="Add members" onclick="openMemberAddForActiveChat()">
              <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"></path><circle cx="9" cy="7" r="4"></circle><line x1="19" y1="8" x2="19" y2="14"></line><line x1="22" y1="11" x2="16" y2="11"></line></svg>
            </button>
            <button type="button" class="wa-icon-btn" title="Refresh" onclick="refreshAll()">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="23 4 23 10 17 10"></polyline><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"></path></svg>
            </button>
          </div>
        </header>

        <div class="wa-inchat-search hidden" id="inChatSearchBar">
          <input id="inChatSearchInput" type="text" placeholder="Search in chat" oninput="renderLiveChatMessages()" />
          <button type="button" class="secondary small" onclick="toggleInChatSearch(false)">✕</button>
        </div>

        <div class="wa-canvas-wrap" ondragover="onDropZoneDragOver(event, this)" ondragleave="onDropZoneDragLeave(this)" ondrop="onDropZoneDrop(event, 'chat', this)">
          <div class="wa-messages-scroll" id="chatMessagesList">
            <div class="wa-empty-canvas">Select a chat</div>
          </div>

          <button type="button" id="chatScrollBottomBtn" class="wa-scroll-bottom-btn hidden" onclick="scrollLiveChatToBottom()" title="Latest messages" aria-label="Scroll to latest messages">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"></polyline></svg>
            <span id="chatScrollUnreadBadge" class="wa-scroll-unread-badge hidden">0</span>
          </button>
        </div>

        <form class="wa-composer-bar" onsubmit="sendActiveChatMessage(event)">
          <div id="chatReplyBar" class="wa-reply-strip hidden">
            <div class="wa-reply-strip-main" onclick="if (replyTargetMessage) jumpToChatMessage(replyTargetMessage)" title="Go to message">
              <div class="wa-quoted-head" id="chatReplySender">Replying to...</div>
              <div class="wa-quoted-text" id="chatReplyText"></div>
            </div>
            <img id="chatReplyThumb" class="wa-quoted-thumb hidden" alt="Quoted preview" />
            <button type="button" class="wa-icon-btn" title="Cancel reply" onclick="clearChatReply()">✕</button>
          </div>
          <div id="chatEmojiBar" class="wa-emoji-pop hidden">
            <button type="button" class="wa-emoji-btn" onclick="insertChatEmoji('👍')">👍</button>
            <button type="button" class="wa-emoji-btn" onclick="insertChatEmoji('✅')">✅</button>
            <button type="button" class="wa-emoji-btn" onclick="insertChatEmoji('🙏')">🙏</button>
            <button type="button" class="wa-emoji-btn" onclick="insertChatEmoji('😊')">😊</button>
            <button type="button" class="wa-emoji-btn" onclick="insertChatEmoji('❤️')">❤️</button>
            <button type="button" class="wa-emoji-btn" onclick="insertChatEmoji('😂')">😂</button>
            <button type="button" class="wa-emoji-btn" onclick="insertChatEmoji('🔥')">🔥</button>
            <button type="button" class="wa-emoji-btn" onclick="insertChatEmoji('⚠️')">⚠️</button>
            <button type="button" class="wa-emoji-btn" onclick="insertChatEmoji('🔧')">🔧</button>
            <button type="button" class="wa-emoji-btn" onclick="insertChatEmoji('📄')">📄</button>
            <button type="button" class="wa-emoji-btn" onclick="insertChatEmoji('📞')">📞</button>
            <button type="button" class="wa-emoji-btn" onclick="insertChatEmoji('🔔')">🔔</button>
          </div>
          <div class="wa-schedule-bar hidden" id="chatScheduleFields">
            <label for="chatScheduleTime">Send at</label>
            <input id="chatScheduleTime" type="datetime-local" />
            <select id="chatScheduleRepeat" aria-label="Repeat">
              <option value="once">Once</option>
              <option value="daily">Daily</option>
              <option value="weekly">Weekly</option>
              <option value="monthly">Monthly</option>
            </select>
            <button type="button" class="secondary small" onclick="toggleChatSchedule('chat', false)">Cancel</button>
          </div>
          <div id="chatMediaPreview" class="media-preview hidden" style="margin-top:0;"></div>
          <div class="wa-composer-row">
            <input id="chatMediaInput" type="file" multiple class="hidden" accept="image/*,video/*,audio/*,.pdf,.doc,.docx,.xls,.xlsx,.csv,.txt,.zip" onchange="handleMediaFileChange('chat', this)" />
            <button type="button" class="wa-icon-btn" title="Emoji" onclick="toggleChatEmojiBar()">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><path d="M8 14s1.5 2 4 2 4-2 4-2"></path><line x1="9" y1="9" x2="9.01" y2="9"></line><line x1="15" y1="9" x2="15.01" y2="9"></line></svg>
            </button>
            <button type="button" class="wa-icon-btn" title="Attach files" onclick="document.getElementById('chatMediaInput').click()">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"></path></svg>
            </button>
            <button type="button" class="wa-icon-btn" title="Templates" onclick="openTemplatePicker('chatMessageInput')">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"></rect><line x1="7" y1="9" x2="17" y2="9"></line><line x1="7" y1="13" x2="13" y2="13"></line></svg>
            </button>
            <button type="button" class="wa-icon-btn" id="chatScheduleBtn" title="Schedule" aria-expanded="false" onclick="toggleChatSchedule('chat')">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>
            </button>
            <textarea id="chatMessageInput" class="wa-composer-input" rows="1" placeholder="Type a message" oninput="autoResizeTextarea(this)" onkeydown="handleChatInputKeydown(event)"></textarea>
            <button type="submit" class="wa-send-circle" id="chatSendBtn" title="Send message">
              <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"></line><polygon points="22 2 15 22 11 13 2 9 22 2"></polygon></svg>
            </button>
          </div>
          <div class="msg" id="chatSendStatus" style="margin:0;"></div>
        </form>
      </section>

      <!-- TAB 1: GROUP BROADCAST COMPOSER -->
      <section id="tab-broadcast" class="tab-section hidden">
        <header class="wa-panel-header">
          <div style="display:flex; align-items:center; gap:10px;">
            <button type="button" class="wa-icon-btn wa-mobile-back" title="Back" onclick="closeMobileMainPane()">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="15 18 9 12 15 6"></polyline></svg>
            </button>
            <div>
              <h2>Broadcast</h2>
            </div>
          </div>
          <div style="display:flex; align-items:center; gap:8px;">
            <span class="pill status-sent" id="broadcastTargetChip">0 selected</span>
          </div>
        </header>

        <div class="wa-panel-scroll">
          <div class="wa-studio-split">
            <div class="card">
              <form onsubmit="submitBroadcast(event)">
                <label for="groupMsgInput">Message</label>
                <div class="composer-wrap">
                  <div class="composer-toolbar">
                    <div class="fmt-group">
                      <button type="button" class="fmt-btn" onclick="wrapGroupText('*')" title="Bold">B</button>
                      <button type="button" class="fmt-btn" onclick="wrapGroupText('_')" title="Italic"><i>I</i></button>
                      <button type="button" class="fmt-btn" onclick="wrapGroupText('~')" title="Strikethrough"><s>S</s></button>
                    </div>
                    <button type="button" class="secondary small" style="margin-right: auto" onclick="openTemplatePicker('groupMsgInput')">Templates</button>
                    <span class="muted mono" id="groupCharCount" style="font-size:11px;">0 chars</span>
                  </div>
                  <textarea id="groupMsgInput" oninput="updateGroupCharCount()"></textarea>
                </div>

                <label for="groupMediaInput">Attachments</label>
                <div class="dropzone" ondragover="onDropZoneDragOver(event, this)" ondragleave="onDropZoneDragLeave(this)" ondrop="onDropZoneDrop(event, 'group', this)">
                  <input id="groupMediaInput" type="file" multiple accept="image/*,video/*,audio/*,.pdf,.doc,.docx,.xls,.xlsx,.csv,.txt,.zip" onchange="handleMediaFileChange('group', this)" />
                </div>
                <div id="groupMediaPreview" class="media-preview hidden"></div>

                <div class="form-options">
                  <div class="segmented" role="radiogroup" aria-label="When to send">
                    <label><input type="radio" name="groupWhen" value="now" checked onchange="updateBroadcastOptions()" /><span>Send now</span></label>
                    <label><input type="radio" name="groupWhen" value="later" id="groupWhenLater" onchange="updateBroadcastOptions()" /><span>Schedule</span></label>
                  </div>
                  <label class="check-line" id="groupCustomDelayLine"><input type="checkbox" id="groupCustomDelay" onchange="updateBroadcastOptions()" /> Custom interval</label>
                </div>

                <div class="delay-grid hidden" id="groupScheduleFields">
                  <div>
                    <label for="groupScheduleTimeInput">Date and time</label>
                    <input id="groupScheduleTimeInput" type="datetime-local" />
                  </div>
                  <div>
                    <label for="groupScheduleRepeatInput">Repeat</label>
                    <select id="groupScheduleRepeatInput">
                      <option value="once">Once</option>
                      <option value="daily">Daily</option>
                      <option value="weekly">Weekly</option>
                      <option value="monthly">Monthly</option>
                    </select>
                  </div>
                </div>

                <div class="delay-grid hidden" id="groupDelayFields">
                  <div>
                    <label for="groupMinDelayInput">Min interval (seconds)</label>
                    <input id="groupMinDelayInput" type="number" step="0.5" min="0" max="3600" oninput="updateGroupCountersAndEstimate()" />
                  </div>
                  <div>
                    <label for="groupMaxDelayInput">Max interval (seconds)</label>
                    <input id="groupMaxDelayInput" type="number" step="0.5" min="0" max="3600" oninput="updateGroupCountersAndEstimate()" />
                  </div>
                </div>

                <div class="info-banner" id="groupEstimateBanner"></div>

                <div class="row">
                  <button type="submit" class="green" id="groupSubmitBtn">Send</button>
                </div>
                <div class="msg" id="groupSendResult"></div>
              </form>
            </div>

            <div>
              <div class="card" id="broadcastGroupsCard">
                <div class="card-header">
                  <h3>Selected groups</h3>
                  <span class="muted" id="activeNoteCardCount" style="font-size:12px;">0 selected</span>
                </div>
                <div class="note-pills" id="broadcastSelectedPreview"></div>
                <div class="msg" id="broadcastNoteHint">No groups selected.</div>
              </div>
              <div class="card">
                <div class="card-header">
                  <h3>Queue</h3>
                  <button type="button" class="secondary small" onclick="switchTab('queue')">Open queue</button>
                </div>
                <div class="muted" id="broadcastQueueText">Nothing waiting.</div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <!-- TAB 2: SAFE MEMBER ADD -->
      <section id="tab-member-add" class="tab-section hidden">
        <header class="wa-panel-header">
          <div style="display:flex; align-items:center; gap:10px;">
            <button type="button" class="wa-icon-btn wa-mobile-back" title="Back" onclick="closeMobileMainPane()">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="15 18 9 12 15 6"></polyline></svg>
            </button>
            <div>
              <h2>Add members</h2>
            </div>
          </div>
          <span class="pill status-queued" id="addMembersSelectedCount">0 selected</span>
        </header>

        <div class="wa-panel-scroll">
          <div class="card">
            <div class="info-banner" id="addMembersTargetInfo" style="margin-top:0;">No groups selected.</div>
            <div class="msg" id="addMembersQuotaInfo"></div>
            <form onsubmit="addMembersToSelectedGroups(event)">
              <label for="addMembersPhonesInput">Phone numbers (one per line)</label>
              <textarea id="addMembersPhonesInput" placeholder="01712345678&#10;01812345678" oninput="updateMemberAddEstimate()"></textarea>

              <div class="delay-grid">
                <div>
                  <label for="addMemberMinDelayInput">Min interval (seconds)</label>
                  <input id="addMemberMinDelayInput" type="number" min="5" max="600" value="15" oninput="updateMemberAddEstimate()" />
                </div>
                <div>
                  <label for="addMemberMaxDelayInput">Max interval (seconds)</label>
                  <input id="addMemberMaxDelayInput" type="number" min="5" max="600" value="30" oninput="updateMemberAddEstimate()" />
                </div>
                <div>
                  <label for="addMemberDailyLimitInput">Daily limit</label>
                  <input id="addMemberDailyLimitInput" type="number" min="1" max="500" value="250" oninput="updateMemberAddEstimate()" />
                </div>
                <div>
                  <label for="addMemberCooldownEveryInput">Pause after (adds)</label>
                  <input id="addMemberCooldownEveryInput" type="number" min="0" max="50" value="5" oninput="updateMemberAddEstimate()" />
                </div>
                <div>
                  <label for="addMemberCooldownSecInput">Pause length (seconds)</label>
                  <input id="addMemberCooldownSecInput" type="number" min="0" max="600" value="45" oninput="updateMemberAddEstimate()" />
                </div>
              </div>

              <label style="display:flex; align-items:center; gap:8px; cursor:pointer; margin-top:10px;">
                <input id="addMemberAutoInviteCheckbox" type="checkbox" checked style="width:auto;" />
                <span>Send an invite when privacy settings block adding</span>
              </label>

              <div class="info-banner" id="addMembersEstimateBanner"></div>

              <div class="row">
                <button type="submit" class="green" id="startAddMembersBtn">Start</button>
                <button type="button" class="secondary hidden" id="resumeAddMembersBtn" onclick="resumeAddMembersBatch()">Resume</button>
                <button type="button" class="danger hidden" id="stopAddMembersBtn" onclick="stopAddMembersBatch()">Stop</button>
                <button type="button" class="secondary" onclick="saveMemberAddSettings(false)">Save settings</button>
                <button type="button" class="secondary" onclick="fetchSelectedGroupInvite()">Get invite link</button>
              </div>
            </form>
            <div class="msg" id="addMembersInviteBox"></div>
            <div class="msg" id="addMembersResult"></div>
          </div>
        </div>
      </section>

      <!-- TAB 3: SCHEDULER -->
      <section id="tab-scheduler" class="tab-section hidden">
        <header class="wa-panel-header">
          <div>
            <h2>Schedule</h2>
          </div>
          <div style="display:flex; gap:8px;">
            <button type="button" class="secondary small" onclick="refreshFeeds()">Refresh</button>
          </div>
        </header>

        <div class="wa-panel-scroll">
          <div class="card">
            <div id="schedulesList" class="feed-list">
              <div class="msg">No scheduled messages.</div>
            </div>
          </div>
        </div>
      </section>

      <!-- TAB 4: WHATSAPP-NATIVE DIRECT SINGLE SEND & DELIVERY ACTIVITY -->
      <section id="tab-inbox" class="tab-section hidden">
        <div class="wa-direct-layout">
          <!-- Center Column: Direct Unsaved-Number Chat Canvas -->
          <div class="wa-direct-chat-pane">
            <header class="wa-direct-header">
              <div class="wa-direct-header-left">
                <button type="button" class="wa-icon-btn wa-mobile-back" title="Back to Chats" onclick="closeMobileMainPane()">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="15 18 9 12 15 6"></polyline></svg>
                </button>
                <h2 class="direct-title">New message</h2>
                <div class="wa-avatar sm c0" id="directRecipientAvatar">+88</div>
                <div class="wa-recipient-pill">
                  <span class="wa-recipient-prefix">To:</span>
                  <input id="phoneInput" type="text" autocomplete="off" placeholder="01712345678" oninput="onDirectPhoneInput()" onkeydown="handleDirectPhoneKeydown(event)" />
                </div>
                <button type="button" class="wa-direct-check-btn" onclick="checkSingleNumber()">Check</button>
                <span class="wa-verify-pill hidden" id="singleCheckResult" title="WhatsApp verification status"></span>
              </div>

              <div class="wa-direct-header-right">
                <button type="button" class="wa-icon-btn" id="directDrawerToggleBtn" title="Activity" onclick="toggleDirectDrawer()">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"></rect><line x1="15" y1="3" x2="15" y2="21"></line></svg>
                </button>
                <button type="button" class="wa-icon-btn" title="Refresh" onclick="refreshFeeds()">
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="23 4 23 10 17 10"></polyline><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"></path></svg>
                </button>
              </div>
            </header>

            <div class="wa-canvas-wrap" ondragover="onDropZoneDragOver(event, this)" ondragleave="onDropZoneDragLeave(this)" ondrop="onDropZoneDrop(event, 'single', this)">
              <div class="wa-messages-scroll wa-direct-scroll" id="directMessagesList"></div>
            </div>

            <!-- Native Attachment Chips Bar -->
            <div id="singleMediaPreview" class="wa-direct-media-bar hidden"></div>

            <!-- Native WhatsApp Bottom Composer -->
            <form class="wa-composer-bar wa-direct-composer" onsubmit="sendSingle(event)">
              <div id="directEmojiBar" class="wa-emoji-pop hidden">
                <button type="button" class="wa-emoji-btn" onclick="insertDirectEmoji('👍')">👍</button>
                <button type="button" class="wa-emoji-btn" onclick="insertDirectEmoji('✅')">✅</button>
                <button type="button" class="wa-emoji-btn" onclick="insertDirectEmoji('🙏')">🙏</button>
                <button type="button" class="wa-emoji-btn" onclick="insertDirectEmoji('😊')">😊</button>
                <button type="button" class="wa-emoji-btn" onclick="insertDirectEmoji('📄')">📄</button>
                <button type="button" class="wa-emoji-btn" onclick="insertDirectEmoji('📞')">📞</button>
                <button type="button" class="wa-emoji-btn" onclick="insertDirectEmoji('🔔')">🔔</button>
                <button type="button" class="wa-emoji-btn" onclick="insertDirectEmoji('⚡')">⚡</button>
              </div>
              <div class="wa-schedule-bar hidden" id="singleScheduleFields">
                <label for="singleScheduleTime">Send at</label>
                <input id="singleScheduleTime" type="datetime-local" />
                <select id="singleScheduleRepeat" aria-label="Repeat">
                  <option value="once">Once</option>
                  <option value="daily">Daily</option>
                  <option value="weekly">Weekly</option>
                  <option value="monthly">Monthly</option>
                </select>
                <button type="button" class="secondary small" onclick="toggleChatSchedule('single', false)">Cancel</button>
              </div>
              <div class="wa-composer-row">
                <input id="singleMediaInput" type="file" multiple class="hidden" accept="image/*,video/*,audio/*,.pdf,.doc,.docx,.xls,.xlsx,.csv,.txt,.zip" onchange="handleMediaFileChange('single', this)" />
                <button type="button" class="wa-icon-btn" title="Attach files" onclick="document.getElementById('singleMediaInput').click()">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"></path></svg>
                </button>
                <button type="button" class="wa-icon-btn" title="Emoji" onclick="toggleDirectEmojiBar()">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><path d="M8 14s1.5 2 4 2 4-2 4-2"></path><line x1="9" y1="9" x2="9.01" y2="9"></line><line x1="15" y1="9" x2="15.01" y2="9"></line></svg>
                </button>
                <button type="button" class="wa-icon-btn" title="Templates" onclick="openTemplatePicker('msgInput')">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"></rect><line x1="7" y1="9" x2="17" y2="9"></line><line x1="7" y1="13" x2="13" y2="13"></line></svg>
                </button>
                <button type="button" class="wa-icon-btn" id="singleScheduleBtn" title="Schedule" aria-expanded="false" onclick="toggleChatSchedule('single')">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>
                </button>
                <textarea id="msgInput" class="wa-composer-input" rows="1" placeholder="Type a message" oninput="autoResizeTextarea(this)" onkeydown="handleDirectMsgKeydown(event)"></textarea>
                <button type="submit" class="wa-send-circle" id="directSendBtn" title="Send Message">
                  <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"></line><polygon points="22 2 15 22 11 13 2 9 22 2"></polygon></svg>
                </button>
              </div>
              <div class="msg wa-direct-status hidden" id="sendResult"></div>
            </form>
          </div>

          <!-- Right Slim Delivery & Inbox Activity Drawer -->
          <aside class="wa-activity-drawer hidden" id="directActivityDrawer" aria-label="Delivery and Inbox activity">
            <header class="wa-drawer-header">
              <h3>Activity</h3>
              <button type="button" class="wa-icon-btn" title="Refresh" onclick="refreshFeeds()">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="23 4 23 10 17 10"></polyline><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"></path></svg>
              </button>
            </header>

            <div class="wa-drawer-tabs" role="tablist">
              <button type="button" class="wa-drawer-tab active" id="drawerTabDelivery" onclick="setActivityDrawerTab('delivery')">Sent</button>
              <button type="button" class="wa-drawer-tab" id="drawerTabIncoming" onclick="setActivityDrawerTab('incoming')">Received (<span id="drawerIncomingCount">0</span>)</button>
            </div>

            <div class="wa-drawer-delivery-pane" id="drawerDeliveryPane">
              <div class="wa-drawer-filters" id="jobsFilterBar">
                <button type="button" class="wa-filter-pill active" onclick="setJobsFilter('all', this)">All</button>
                <button type="button" class="wa-filter-pill" onclick="setJobsFilter('sent', this)">Sent</button>
                <button type="button" class="wa-filter-pill" onclick="setJobsFilter('queued', this)">Queued</button>
                <button type="button" class="wa-filter-pill" onclick="setJobsFilter('failed', this)">Failed</button>
              </div>
              <div id="recentJobsList" class="wa-drawer-scroll">
                <div class="msg" style="padding:14px;">No messages sent.</div>
              </div>
            </div>

            <div class="wa-drawer-incoming-pane" id="drawerIncomingPane">
              <div class="wa-drawer-incoming-head">
                <span>Received</span>
                <button type="button" class="wa-mini-link" id="drawerExpandIncomingBtn" onclick="setActivityDrawerTab('incoming')">View All</button>
              </div>
              <div id="inboxList" class="wa-drawer-incoming-list">
                <div class="msg" style="padding:10px 14px;">No incoming messages.</div>
              </div>
            </div>
          </aside>
        </div>
      </section>

      <!-- MASTER PANEL -->
      <section id="tab-master" class="tab-section hidden">
        <header class="wa-panel-header">
          <h2>Master panel</h2>
          <div class="header-actions">
            <div class="segmented" role="radiogroup" aria-label="Show">
              <label><input type="radio" name="masterView" value="queues" checked onchange="renderMasterPanel()" /><span>Broadcasts</span></label>
              <label><input type="radio" name="masterView" value="schedules" id="masterSchedules" onchange="renderMasterPanel()" /><span>Schedules</span></label>
            </div>
            <select id="masterAdmin" class="header-select" aria-label="Admin" onchange="renderMasterPanel()"></select>
          </div>
        </header>
        <div class="wa-panel-scroll">
          
<div class="stat-tiles">
            <div class="stat-tile"><span class="stat-label">Connected</span><span class="stat-value" id="masterConnected">0</span></div>
            <div class="stat-tile"><span class="stat-label">Broadcast messages waiting</span><span class="stat-value" id="masterWaiting">0</span></div>
            <div class="stat-tile"><span class="stat-label">Schedules pending</span><span class="stat-value" id="masterPending">0</span></div>
          </div>
          <div class="msg" id="masterMsg" role="status"></div>
          <div id="masterList"></div>
        </div>
      </section>

      <!-- DASHBOARD (ADMIN) -->
      <section id="tab-dashboard" class="tab-section hidden">
        <header class="wa-panel-header">
          <h2>Dashboard</h2>
          <select id="dashRange" class="header-select" aria-label="Period" onchange="loadDashboard()">
                <option value="1">Today</option>
                <option value="7" selected>Last 7 days</option>
                <option value="30">Last 30 days</option>
          </select>
        </header>
        <div class="wa-panel-scroll">
          <div class="metrics grid gap-4">
@foreach([
 ['Sent','Messages sent','#0d9879','M3 11 21 3 13 21 10 14Z M10 14 21 3'],
 ['Recipients','Recipients','#6065d7','M15 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0 M3 21v-2a5 5 0 0 1 5-5h6a5 5 0 0 1 5 5v2'],
 ['Pending','In queue','#ce8222','M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M12 6v6l4 2'],
 ['Failed','Failed','#df586d','M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M12 7v6 M12 16v1']
] as [$id,$label,$color,$path])
<div class="metric flex items-center gap-4" style="--tone:{{$color}}">
 <svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"><path d="{{$path}}"/></svg>
 <div><div class="muted text-sm font-semibold">{{$label}}</div><strong class="text-3xl tracking-tight" id="stat{{$id}}">0</strong></div>
</div>
@endforeach
</div>
<div class="analytics grid gap-4">
 <div class="card min-w-0">
 <div class="card-header"><h3 id="dashChartTitle">Messages sent per day</h3></div>
 <div class="bar-chart" id="dashChart"></div></div>
 <div class="shortcuts flex flex-col gap-3">
 <h3>Quick actions</h3>
 @foreach(['chats'=>'Open chats','broadcast'=>'New broadcast','scheduler'=>'View schedule'] as $tab=>$label)
 <button onclick="switchTab('{{$tab}}')" class="flex justify-between items-center">{{$label}} <span>&#8599;</span></button>
 @endforeach
 <div class="mt-auto text-sm">Daily queue usage <strong class="block text-xl" id="statDaily">0</strong></div>
 </div>
</div>
<div class="card">
<div class="card-header"><h3>Team activity</h3><button class="secondary" onclick="switchTab('sentlog')">Sent log &rarr;</button></div>
<div class="table-wrap">
              <table class="data-table">
                <thead><tr><th>User</th><th class="num">Sent</th><th class="num">Failed</th><th>Sent from</th><th>Last message</th><th><span class="sr-only">Actions</span></th></tr></thead>
                <tbody id="dashUserRows"></tbody>
              </table>
            </div>
          </div>
          <div class="msg" id="dashMsg" role="status"></div>
        </div>
      </section>

      <!-- SENT LOG (ADMIN) -->
      <section id="tab-sentlog" class="tab-section hidden">
        <header class="wa-panel-header">
          <h2>Sent log</h2>
          <button type="button" class="secondary small" onclick="loadSentLog()">Refresh</button>
        </header>
        <div class="wa-panel-scroll">
          <div class="card">
            <div class="table-toolbar">
              <input id="sentSearch" type="text" placeholder="Search recipient or message" aria-label="Search sent messages" oninput="onSentSearch()" />
              <select id="sentUser" aria-label="User" onchange="loadSentLog(0)"><option value="">All users</option></select>
              <select id="sentSource" aria-label="Sent from" onchange="loadSentLog(0)">
                <option value="">All sources</option>
                <option>Chat</option>
                <option>Direct</option>
                <option>Broadcast</option>
                <option>Schedule</option>
                <option>Forward</option>
                <option>API</option>
              </select>
              <select id="sentResult" aria-label="Result" onchange="loadSentLog(0)">
                <option value="all">All results</option>
                <option value="sent">Sent</option>
                <option value="failed">Failed</option>
              </select>
              <select id="sentDays" aria-label="Period" onchange="loadSentLog(0)">
                <option value="1">Today</option>
                <option value="7" selected>Last 7 days</option>
                <option value="30">Last 30 days</option>
              </select>
            </div>
            <div class="table-wrap">
              <table class="data-table">
                <thead><tr><th>Time</th><th>User</th><th>To</th><th>Message</th><th>Sent from</th><th>Result</th></tr></thead>
                <tbody id="sentRows"></tbody>
              </table>
            </div>
            <div class="table-pager">
              <span class="muted" id="sentRange"></span>
              <button type="button" class="secondary small" id="sentPrev" onclick="moveSentPage(-1)">Previous</button>
              <button type="button" class="secondary small" id="sentNext" onclick="moveSentPage(1)">Next</button>
            </div>
          </div>
        </div>
      </section>

      <!-- QUEUE -->
      <section id="tab-queue" class="tab-section hidden">
        <header class="wa-panel-header">
          <div class="title-line">
            <h2>Queue</h2>
            <span class="pill status-sent" id="queueLiveStatePill">Ready</span>
          </div>
          <div class="header-actions">
            <button type="button" class="secondary small" id="queuePauseBtn" onclick="pauseMessageQueue()">Pause all</button>
            <button type="button" class="green small" id="queueResumeBtn" onclick="resumeMessageQueue()">Resume all</button>
            <button type="button" class="danger small" id="queueClearBtn" onclick="clearMessageQueue()" disabled>Delete all</button>
          </div>
        </header>
        <div class="wa-panel-scroll">
          <div class="stat-tiles">
            <div class="stat-tile"><span class="stat-label">Waiting</span><span class="stat-value" id="qTileQueued">0</span></div>
            <div class="stat-tile"><span class="stat-label">Sent today / limit</span><span class="stat-value" id="qTileDaily">0</span></div>
            <div class="stat-tile"><span class="stat-label">Next message</span><span class="stat-value" id="queueLiveSub">-</span></div>
          </div>
          <div class="msg" id="queueMsg" role="status"></div>
          <div class="queue-list" id="queueList"></div>
        </div>
      </section>

      <!-- WHATSAPP CONNECTION -->
      <section id="tab-connection" class="tab-section hidden">
        <header class="wa-panel-header">
          <h2>Connection</h2>
          <div style="display:flex; align-items:center; gap:8px;">
            <span class="muted" id="sidebarStatusLabel" style="font-size:12px; font-weight:700;">CHECKING</span>
            <span class="muted mono" id="sidebarAccountLine" style="font-size:12px;">Not connected</span>
          </div>
        </header>
        <div class="wa-panel-scroll">
          <div class="wa-panel-grid connection-grid">
            <div class="card">
              <div class="card-header">
                <div>
                  <h3>WhatsApp connection</h3>
                  <div class="sub" id="accountInfo"></div>
                </div>
              </div>
              <div class="qr-wrap" id="qrBox">Loading...</div>
              <div id="pairingBox" class="hidden" style="margin-top:12px; padding-top:12px; border-top:1px solid var(--wa-border);">
                <label for="pairPhoneInput" style="margin-top:0;">Link with phone number</label>
                <div class="row" style="margin-top:0;">
                  <input id="pairPhoneInput" type="text" placeholder="01712345678" style="flex:1; min-width:180px;" />
                  <button type="button" class="secondary small" onclick="requestPairingCode()">Get code</button>
                </div>
                <div class="info-banner hidden" id="pairCodeResult"></div>
              </div>
              <div class="row">
                <button type="button" class="secondary" onclick="refreshAll()">Refresh</button>
                <button type="button" class="danger" onclick="logoutWa()">Unlink / new QR</button>
              </div>
            </div>

            <div class="card master-only hidden">
              <div class="card-header">
                <div>
                  <h3>Sending limits</h3>
                  <div class="sub">For each user's WhatsApp</div>
                </div>
              </div>
              <form onsubmit="saveDelaySettings(event)">
                <div class="delay-grid">
                  <div>
                    <label for="minDelaySecInput">Min interval (seconds)</label>
                    <input id="minDelaySecInput" type="number" step="0.5" min="0" max="3600" required />
                  </div>
                  <div>
                    <label for="maxDelaySecInput">Max interval (seconds)</label>
                    <input id="maxDelaySecInput" type="number" step="0.5" min="0" max="3600" required />
                  </div>
                  <div>
                    <label for="dailyLimitInput">Daily limit (0 = unlimited)</label>
                    <input id="dailyLimitInput" type="number" step="1" min="0" max="100000" required />
                  </div>
                </div>
                <div class="row">
                  <button type="submit" class="green">Save</button>
                  <span class="msg" id="delaySaveResult" style="margin-top:0;"></span>
                </div>
              </form>
            </div>

            <div class="card">
              <div class="card-header">
                <div>
                  <h3>WhatsApp data</h3>
                </div>
              </div>
              <div class="note-pills" id="settingsListsChips">
                
              </div>
              <div class="row">
                <button type="button" class="green small" id="settingsSyncAllBtn" onclick="syncWhatsAppData()">Sync all</button>
                <button type="button" class="secondary small" onclick="syncWhatsAppLists()">Sync lists</button>
              </div>
            </div>
          </div>
        </div>
      </section>

      <!-- MESSAGE TEMPLATES -->
      <section id="tab-templates" class="tab-section hidden">
        <header class="wa-panel-header">
          <h2>Templates</h2>
          <div class="wa-header-actions">
            <select id="templateOwner" class="hidden" aria-label="Admin" onchange="renderTemplates()"></select>
            <button type="button" class="green hidden" id="newTemplateBtn" onclick="openTemplateDialog()">New template</button>
          </div>
        </header>
        <div class="wa-panel-scroll">
          <div class="msg" id="templatesMsg" role="status"></div>
          <div class="template-grid" id="templateGrid"></div>
        </div>
      </section>

      <!-- TAB 6: AUDIT LOG (ADMIN) -->
      <section id="tab-audit" class="tab-section hidden">
        <header class="wa-panel-header">
          <h2>Audit log</h2>
          <button type="button" class="secondary small" onclick="loadAuditLog()">Refresh</button>
        </header>
        <div class="wa-panel-scroll">
          <div class="card">
            <div class="table-toolbar">
              <input id="auditSearch" type="text" placeholder="Search user, action, details or IP" aria-label="Search audit log" oninput="onAuditSearch()" />
              <select id="auditResult" aria-label="Result" onchange="loadAuditLog(0)">
                <option value="all">All results</option>
                <option value="ok">OK</option>
                <option value="failed">Failed</option>
              </select>
            </div>
            <div class="table-wrap">
              <table class="data-table">
                <thead><tr><th>Time</th><th>User</th><th>Action</th><th>Details</th><th>IP</th><th>Result</th></tr></thead>
                <tbody id="auditRows"></tbody>
              </table>
            </div>
            <div class="table-pager">
              <span class="muted" id="auditRange"></span>
              <button type="button" class="secondary small" id="auditPrev" onclick="moveAuditPage(-1)">Previous</button>
              <button type="button" class="secondary small" id="auditNext" onclick="moveAuditPage(1)">Next</button>
            </div>
          </div>
        </div>
      </section>

      <!-- TAB 7: USERS (ADMIN) -->
      <section id="tab-users" class="tab-section hidden">
        <header class="wa-panel-header">
          <h2 id="usersTitle">Users</h2>
          <span class="msg" id="usersMsg" role="status" style="margin-top:0;"></span>
        </header>
        <div class="wa-panel-scroll">
          <div class="card user-manager-only hidden">
            <div class="table-wrap">
              <table class="data-table">
                <thead><tr><th>Username</th><th>Role</th><th>2FA</th><th>Status</th><th class="master-only hidden">WhatsApp / works for</th><th class="master-only hidden">Can add operators</th><th>Last sign-in</th><th><span class="sr-only">Actions</span></th></tr></thead>
                <tbody id="userRows"></tbody>
              </table>
            </div>
          </div>
          <div class="card user-manager-only hidden">
            <div class="card-header"><h3 id="addUserTitle">Add user</h3></div>
            <form class="user-form" onsubmit="createUser(event)">
              <div>
                <label for="newUserName">Username</label>
                <input id="newUserName" name="username" type="text" autocomplete="off" minlength="3" maxlength="32" required />
              </div>
              <div>
                <label for="newUserPassword">Password (at least 10 characters)</label>
                <input id="newUserPassword" name="password" type="password" autocomplete="new-password" minlength="10" maxlength="128" required />
              </div>
              <div class="master-only hidden">
                <label for="newUserRole">Role</label>
                <select id="newUserRole" name="role" onchange="updateNewUserAdmin()">
                  <option value="admin">Admin</option>
                  <option value="operator">Operator</option>
                </select>
              </div>
              <div class="hidden" id="newUserAdminField">
                <label for="newUserAdmin">Works for</label>
                <select id="newUserAdmin" name="adminId"></select>
              </div>
              <button type="submit" class="green" id="addUserBtn">Add user</button>
            </form>
          </div>
          <div class="card">
            <div class="card-header"><h3>Change password</h3></div>
            <form class="user-form password-form" onsubmit="changeOwnPassword(event)">
              <div>
                <label for="currentPasswordInput">Current password</label>
                <input id="currentPasswordInput" name="currentPassword" type="password" autocomplete="current-password" required />
              </div>
              <div>
                <label for="newPasswordInput">New password (at least 10 characters)</label>
                <input id="newPasswordInput" name="newPassword" type="password" autocomplete="new-password" minlength="10" maxlength="128" required />
              </div>
              <div>
                <label for="confirmPasswordInput">Confirm new password</label>
                <input id="confirmPasswordInput" name="confirmPassword" type="password" autocomplete="new-password" minlength="10" maxlength="128" required />
              </div>
              <button type="submit" class="green">Change password</button>
            </form>
            <div class="msg" id="passwordMsg" role="status"></div>
          </div>
        </div>
      </section>
      <footer class="app-footer">© 2027 Developed by <a href="https://amanurrahmansany.github.io/Port/" target="_blank" rel="noopener noreferrer">AR-Sany</a></footer>
    </main>
  </div>

  <!-- Image Lightbox Modal -->
  <div id="imageLightboxModal" class="wa-modal-backdrop hidden" onclick="closeImageLightbox()">
    <div class="wa-lightbox-inner" onclick="event.stopPropagation()">
      <img id="lightboxImg" alt="Full media preview" />
      <div class="wa-lightbox-bar">
        <span id="lightboxCaption">Image</span>
        <a id="lightboxDownloadLink" class="secondary small" style="text-decoration:none; padding:4px 10px; border-radius:999px; background:#fff; color:#111b21;" download>Download</a>
        <button type="button" class="danger small" style="border-radius:999px;" onclick="closeImageLightbox()">Close</button>
      </div>
    </div>
  </div>

  <!-- Forward Message Modal -->
  <div id="forwardModal" class="wa-modal-backdrop hidden" onclick="closeForwardModal()">
    <div class="wa-modal-card" onclick="event.stopPropagation()">
      <div class="wa-modal-head">
        <h3>Forward Message</h3>
        <button type="button" class="wa-icon-btn" onclick="closeForwardModal()">✕</button>
      </div>
      <div class="wa-modal-body">
        <div class="info-banner" id="forwardPreviewText" style="margin-top:0; margin-bottom:10px;"></div>
        <input id="forwardSearchInput" type="text" placeholder="Search" oninput="renderForwardTargets()" style="margin-bottom:10px;" />
        <div id="forwardTargetList" style="display:flex; flex-direction:column; gap:4px;"></div>
        <div class="msg" id="forwardStatusMsg"></div>
      </div>
      <div class="wa-modal-foot">
        <button type="button" class="secondary small" onclick="closeForwardModal()">Cancel</button>
        <button type="button" class="green small" id="forwardConfirmBtn" onclick="confirmForwardMessage()">Forward Selected</button>
      </div>
    </div>
  </div>

  <dialog class="form-dialog wide" id="queueEditDialog" aria-labelledby="queueEditTitle">
    <form onsubmit="saveQueueEdit(event)">
      <h3 id="queueEditTitle">Edit message</h3>
      <div class="muted" id="queueEditInfo"></div>
      <textarea id="queueEditText" rows="8" aria-label="Message"></textarea>
      <div class="msg" id="queueEditError" role="alert"></div>
      <div class="row">
        <button type="submit" class="green" id="queueEditSave">Save</button>
        <button type="button" class="secondary" onclick="document.getElementById('queueEditDialog').close()">Cancel</button>
      </div>
    </form>
  </dialog>

  <dialog class="form-dialog wide" id="scheduleEditDialog" aria-labelledby="scheduleEditTitle">
    <form onsubmit="saveScheduleEdit(event)">
      <h3 id="scheduleEditTitle">Edit schedule</h3>
      <div class="muted" id="scheduleEditInfo"></div>
      <textarea id="scheduleEditText" rows="7" aria-label="Message"></textarea>
      <div class="delay-grid">
        <div>
          <label for="scheduleEditTime">Date and time</label>
          <input id="scheduleEditTime" type="datetime-local" required />
        </div>
        <div>
          <label for="scheduleEditRepeat">Repeat</label>
          <select id="scheduleEditRepeat">
            <option value="once">Once</option>
            <option value="daily">Daily</option>
            <option value="weekly">Weekly</option>
            <option value="monthly">Monthly</option>
          </select>
        </div>
      </div>
      <div class="msg" id="scheduleEditError" role="alert"></div>
      <div class="row">
        <button type="submit" class="green" id="scheduleEditSave">Save</button>
        <button type="button" class="secondary" onclick="document.getElementById('scheduleEditDialog').close()">Cancel</button>
      </div>
    </form>
  </dialog>

  <dialog id="templateDialog" class="form-dialog wide" aria-labelledby="templateDialogTitle">
    <form onsubmit="saveTemplate(event)">
      <h3 id="templateDialogTitle"></h3>
      <div id="templateAccountField">
        <label for="templateAccount">Admin</label>
        <select id="templateAccount"></select>
      </div>
      <label for="templateName">Name</label>
      <input id="templateName" type="text" maxlength="80" autocomplete="off" required />
      <label for="templateText">Message</label>
      <textarea id="templateText" rows="9" maxlength="4000" required></textarea>
      <div class="msg" id="templateMsg" role="alert"></div>
      <div class="row">
        <button type="submit" class="green">Save</button>
        <button type="button" class="secondary" onclick="document.getElementById('templateDialog').close()">Cancel</button>
      </div>
    </form>
  </dialog>

  <dialog id="templatePicker" class="form-dialog wide" aria-labelledby="templatePickerTitle">
    <h3 id="templatePickerTitle">Choose a template</h3>
    <input id="templateSearch" type="text" placeholder="Search" aria-label="Search templates" autocomplete="off" oninput="renderTemplatePicker()" />
    <div class="template-pick-list" id="templatePickList"></div>
    <div class="row">
      <button type="button" class="secondary" onclick="document.getElementById('templatePicker').close()">Close</button>
    </div>
  </dialog>

  <dialog id="roleDialog" class="form-dialog" aria-labelledby="roleDialogTitle">
    <form onsubmit="saveRole(event)">
      <h3 id="roleDialogTitle"></h3>
      <label for="roleSelect">Role</label>
      <select id="roleSelect" onchange="updateRoleDialog()">
        <option value="admin">Admin</option>
        <option value="operator">Operator</option>
      </select>
      <div id="roleAdminField">
        <label for="roleAdmin">Works for</label>
        <select id="roleAdmin"></select>
      </div>
      <p class="muted" id="roleNote"></p>
      <div class="msg" id="roleMsg" role="alert"></div>
      <div class="row">
        <button type="submit" class="green">Save</button>
        <button type="button" class="secondary" onclick="document.getElementById('roleDialog').close()">Cancel</button>
      </div>
    </form>
  </dialog>

  <dialog id="passwordDialog" class="form-dialog" aria-labelledby="passwordDialogTitle">
    <form id="passwordDialogForm" onsubmit="submitPasswordDialog(event)">
      <h3 id="passwordDialogTitle"></h3>
      <label for="dialogPassword">New password (at least 10 characters)</label>
      <input id="dialogPassword" name="password" type="password" autocomplete="new-password" minlength="10" maxlength="128" required />
      <div class="msg" id="passwordDialogMsg" role="alert"></div>
      <div class="row">
        <button type="submit" class="green">Save</button>
        <button type="button" class="secondary" onclick="document.getElementById('passwordDialog').close()">Cancel</button>
      </div>
    </form>
  </dialog>

  <script src="/assets/app.js" defer></script>
</body>
</html>
