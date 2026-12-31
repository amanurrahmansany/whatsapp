<dialog class="gateway-dialog drawer" id="createMember" aria-labelledby="addUserTitle">
  <header class="member-heading">
    <span>{!! $icon('user-round-plus') !!}</span>
    <h3 id="addUserTitle">Add user</h3>
    <button class="tool" onclick="this.closest('dialog').close()" aria-label="Close">{!! $icon('x') !!}</button>
  </header>
  <form class="user-form" onsubmit="createUser(event)">
    <div>
      <label for="newUserName">Username</label>
      <div class="field-box">
        {!! $icon('user-round') !!}
        <input id="newUserName" name="username" type="text" placeholder="Enter username" autocomplete="off" autocapitalize="none" spellcheck="false" minlength="3" maxlength="32" required autofocus aria-describedby="nameHint">
      </div>
      <small id="nameHint">3–32 characters. Start with a letter or number.</small>
    </div>
    <div>
      <label for="newUserPassword">Password</label>
      <div class="field-box">
        {!! $icon('lock-keyhole') !!}
        <input id="newUserPassword" name="password" type="password" placeholder="Create a password" autocomplete="new-password" minlength="10" maxlength="128" required aria-describedby="passwordHint">
        <button type="button" class="tool" id="toggleMemberPassword" aria-label="Show password" aria-controls="newUserPassword" aria-pressed="false">
          {!! $icon('eye') !!}{!! $icon('eye-off') !!}
        </button>
      </div>
      <small id="passwordHint">Use at least 10 characters.</small>
    </div>
    <div class="master-only hidden">
      <label for="newUserRole">Role</label>
      <div class="field-box member-select">
        {!! $icon('shield-check') !!}
        <select id="newUserRole" name="role" onchange="updateNewUserAdmin()">
          <option value="admin" data-hint="Manages a WhatsApp account">
            {!! $icon('shield-check') !!}<span>Admin</span>
          </option>
          <option value="operator" data-hint="Works under an assigned admin">
            {!! $icon('headset') !!}<span>Operator</span>
          </option>
        </select>
        {!! $icon('chevron-down') !!}
      </div>
    </div>
    <div class="hidden" id="newUserAdminField">
      <label for="newUserAdmin">Assigned admin</label>
      <div class="field-box member-select">
        {!! $icon('users-round') !!}
        <select id="newUserAdmin" name="adminId"></select>
        {!! $icon('chevron-down') !!}
      </div>
    </div>
    <div role="alert" id="memberError"></div>
    <div class="member-actions">
      <button type="button" class="secondary" onclick="this.closest('dialog').close()">Cancel</button>
      <button type="submit" class="green" id="addUserBtn">Add user</button>
    </div>
  </form>
</dialog>
