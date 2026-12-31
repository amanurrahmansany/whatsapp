<div class="user-manager-only hidden">
 <div class="team-stats grid gap-4">
 @foreach(['total'=>['Total users','users-round'],'active'=>['Active users','user-round-check'],'protected'=>['2FA enabled','shield-check'],'disabled'=>['Disabled','user-round-x']] as $key=>[$label,$symbol])
 <article class="flex items-center gap-4"><span class="stamp">{!! $icon($symbol) !!}</span><div>{{$label}}<b id="team-{{$key}}">0</b></div></article>
 @endforeach
 </div>
 <div class="card directory">
 <div class="directory-tools flex items-center gap-3">
 <h3>Team members</h3><button id="showColumns" class="tool" aria-label="Show all columns" aria-pressed="false">{!! $icon('columns-3') !!}</button>
 <label class="finder">{!! $icon('search') !!}<input type="search" id="teamSearch" aria-label="Search users" placeholder="Search users…"></label>
 <select id="teamRole" class="master-only hidden" aria-label="Filter role"><option value="">All roles</option><option>Master</option><option>Admin</option><option>Operator</option></select>
 <select id="teamStatus" aria-label="Filter status"><option value="">All statuses</option><option>Active</option><option>Disabled</option></select>
 </div>
 <div class="table-wrap"><table class="data-table">
 <thead><tr><th>User</th><th>Role</th><th>Status</th><th>2FA</th><th class="master-only hidden">Device / Admin</th><th class="master-only hidden" title="Can add operators">Add operators</th><th>Last sign-in</th><th aria-label="Actions"></th></tr></thead>
 <tbody id="userRows"></tbody></table></div>
 <div class="directory-foot flex items-center gap-2"><span id="teamRange" class="mr-auto"></span>
 <button class="tool" id="teamPrev" aria-label="Previous users">{!! $icon('chevron-left') !!}</button><b id="teamPage">1</b><button class="tool" id="teamNext" aria-label="Next users">{!! $icon('chevron-right') !!}</button></div>
 </div>
</div>
<template id="moreActions"><button class="tool action-toggle" aria-label="Manage user">{!! $icon('ellipsis') !!}</button></template>
