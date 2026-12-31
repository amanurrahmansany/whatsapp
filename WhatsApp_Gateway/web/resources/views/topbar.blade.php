<header class="gateway-top flex items-center gap-3">
 <button class="tool" id="collapseMenu" aria-label="Toggle navigation" title="Toggle navigation">{!! $icon('panel-left') !!}</button>
 <span class="trail">Workspace</span>{!! $icon('chevron-right') !!}<strong id="pageTrail">Chats</strong>
 <button id="openSearch" class="tool ml-auto" title="Search workspace" aria-label="Search workspace">{!! $icon('search') !!}<span>Search workspace</span><kbd>Ctrl K</kbd></button>
 <button class="tool" onclick="openDirectSingleChat()" title="New message" aria-label="Write a message">{!! $icon('square-pen') !!}</button>
 <button class="tool" id="themeBtn" onclick="toggleTheme()">{!! $icon('moon') !!}{!! $icon('sun') !!}<span class="sr-only" id="themeLabel"></span></button>
 <button class="tool" id="activityBtn" popovertarget="activityPop" aria-label="Notifications" title="Notifications">{!! $icon('bell') !!}<i></i></button>
 <button class="tool" id="profileBtn" popovertarget="profilePop" aria-label="Profile"><b id="profileInitial"></b>{!! $icon('chevron-down') !!}</button>
</header>
<div id="profilePop" class="mini-pop" popover>
 <button onclick="switchTab('users')">{!! $icon('user-round') !!} My account</button>
 <button onclick="signOut()">{!! $icon('log-out') !!} Sign out</button>
</div>
<div id="activityPop" class="mini-pop" popover>
 <h3>Workspace activity</h3>
 @foreach(['chats'=>['Unread chats','UnreadChats'],'queue'=>['In queue','Queue'],'scheduler'=>['Scheduled','Schedules']] as $tab=>[$label,$id])
 <button onclick="switchTab('{{$tab}}')">{{$label}}<b id="alert{{$id}}">0</b></button>
 @endforeach
</div>
<dialog id="findPage" class="gateway-dialog" aria-label="Search workspace">
 <div class="flex items-center gap-3">{!! $icon('search') !!}<input aria-label="Search pages" id="pageQuery" placeholder="Find a page or action…" autofocus><kbd>Esc</kbd></div>
 <div id="pageResults"></div>
</dialog>
<button class="scrim" aria-label="Close navigation"></button>