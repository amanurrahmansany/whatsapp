const gateway = (() => {
  const el = id => document.getElementById(id);
  const shell = el('waShell');
  const mobile = matchMedia('(max-width:900px)');
  const rail = document.querySelector('.wa-rail');
  const toggle = el('collapseMenu');
  function layout(open = false) {
    shell.classList.toggle('menu-open', mobile.matches && open);
    toggle.setAttribute('aria-expanded', mobile.matches ? open : !shell.classList.contains('compact'));
    rail.inert = mobile.matches && !open;
  }
  try { shell.classList.toggle('compact', localStorage.gatewayCompact === 'yes'); } catch {}
  layout();
  mobile.addEventListener('change', () => layout());
  toggle.onclick = () => {
    if (mobile.matches) return layout(!shell.classList.contains('menu-open'));
    shell.classList.toggle('compact');
    layout();
    try { localStorage.gatewayCompact = shell.classList.contains('compact') ? 'yes' : 'no'; } catch {}
  };
  document.querySelector('.scrim').onclick = () => layout();
  function page(tab) {
    layout();
    el('pageTrail').textContent = TAB_TITLES[tab];
    document.querySelectorAll('.mini-pop:popover-open').forEach(p => p.hidePopover());
  }
  const search = el('findPage');
  const query = el('pageQuery');
  function results() {
    const target = el('pageResults');
    target.replaceChildren();
    for (const [key, name] of Object.entries(TAB_TITLES)) {
      if (!canOpenTab(key) || !name.toLowerCase().includes(query.value.trim().toLowerCase())) continue;
      const option = document.createElement('button');
      option.textContent = name;
      option.onclick = () => {
        search.close();
        if (key === 'inbox') openDirectSingleChat();
        else switchTab(key);
      };
      target.append(option);
    }
    if (!target.children.length) target.textContent = 'No matching pages';
  }
  el('openSearch').onclick = () => {
    layout();
    query.value = '';
    results();
    search.showModal();
    query.focus();
  };
  query.oninput = results;
  query.onkeydown = event => {
    if (event.key === 'Enter') el('pageResults').querySelector('button')?.click();
  };
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') layout();
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k' && !document.querySelector('dialog[open]')) {
      event.preventDefault();
      el('openSearch').click();
    }
  });
  const badges = ['UnreadChats','Queue','Schedules'];
  function refresh() {
    for (const key of badges) el('alert'+key).textContent = el('nav'+key+'Badge').textContent;
    el('activityBtn').classList.toggle('has-alert', parseInt(el('alertUnreadChats').textContent) > 0);
  }
  const observer = new MutationObserver(refresh);
  for (const key of badges) observer.observe(el('nav'+key+'Badge'), {childList:true,subtree:true,characterData:true});
  refresh();

  el('showColumns').onclick = () => {
    const all = el('showColumns').closest('.directory').classList.toggle('all-columns');
    el('showColumns').setAttribute('aria-pressed', all);
  };
  let number = 1;
  const perPage = 10;
  function filter() {
    const all = Array.from(el('userRows').rows);
    const matches = all.filter(row => row.dataset.name.includes(el('teamSearch').value.trim().toLowerCase())
      && (!el('teamRole').value || el('teamRole').value.toLowerCase() === row.dataset.role)
      && (!el('teamStatus').value || el('teamStatus').value === row.dataset.status));
    number = Math.max(1, Math.min(number, Math.ceil(matches.length / perPage)));
    const start = (number - 1) * perPage;
    const visible = matches.slice(start, start + perPage);
    all.forEach(row => row.hidden = !visible.includes(row));
    el('teamRange').textContent = matches.length ? (start+1)+'–'+(start+visible.length)+' of '+matches.length+' users' : 'No users match these filters';
    el('teamPage').textContent = number;
    el('teamPrev').disabled = number === 1;
    el('teamNext').disabled = start + perPage >= matches.length;
  }
  for (const id of ['teamSearch','teamRole','teamStatus']) el(id).oninput = () => { number=1; filter(); };
  el('teamPrev').onclick = () => { number--; filter(); };
  el('teamNext').onclick = () => { number++; filter(); };
  function directory(users) {
    el('team-total').textContent = users.length;
    const disabled = users.filter(user => user.disabled).length;
    el('team-active').textContent = users.length-disabled;
    el('team-disabled').textContent = disabled;
    el('team-protected').textContent = users.filter(user => user.twoFactor).length;
    filter();
  }
  function actions(cell) {
    if (!cell.childElementCount) return;
    const menu = document.createElement('div');
    menu.className = 'mini-pop row-pop';
    menu.popover = 'auto';
    menu.append(...cell.children);
    const button = el('moreActions').content.firstElementChild.cloneNode(true);
    button.popoverTargetElement = menu;
    menu.addEventListener('beforetoggle', e => {
      if (e.newState !== 'open') return;
      const rect = button.getBoundingClientRect();
      menu.style.right = Math.max(10,innerWidth-rect.right)+'px';
      const above = innerHeight-rect.bottom < 240;
      menu.style.top = above ? 'auto' : rect.bottom+'px';
      menu.style.bottom = above ? innerHeight-rect.top+'px' : 'auto';
    });
    menu.onclick = () => menu.hidePopover();
    cell.append(button,menu);
  }
  const password = el('newUserPassword');
  const togglePassword = el('toggleMemberPassword');
  function showPassword(visible) {
    password.type = visible ? 'text' : 'password';
    togglePassword.setAttribute('aria-pressed', String(visible));
    togglePassword.setAttribute('aria-label', visible ? 'Hide password' : 'Show password');
  }
  togglePassword.onclick = () => showPassword(password.type === 'password');
  el('pairPhoneInput').oninput = () => el('pairCodeResult').classList.add('hidden');
  el('createMember').oninput = () => { el('memberError').textContent = ''; };
  el('createMember').onclose = () => {
    showPassword(false);
    el('memberError').textContent = '';
    el('createMember').querySelector('form').reset();
    updateNewUserAdmin();
  };
  return { page, directory, actions };
})();