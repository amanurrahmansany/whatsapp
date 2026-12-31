<section id="tab-connection" class="tab-section hidden" data-state="checking" data-method="qr">
  <header class="wa-panel-header">
    <h2>WhatsApp connection</h2>
    <button class="secondary" id="refreshDevice" onclick="refreshAll()">{!! $icon('refresh-cw') !!} Refresh</button>
  </header>
  <div class="wa-panel-scroll">
    <article class="card device-panel">
      <div class="device-head">
        <span class="device-symbol">{!! $icon('smartphone') !!}</span>
        <div>
          <h3 id="deviceTitle">Link a device</h3>
          <p id="accountInfo">Checking your WhatsApp session…</p>
        </div>
        <span id="sidebarStatusLabel" role="status">Checking</span>
      </div>
      <div id="linkSetup">
        <div class="link-guide">
          <div class="link-method" role="group" aria-label="Linking method">
            <button data-method="qr" aria-pressed="true">{!! $icon('qr-code') !!} QR code</button>
            <button data-method="phone" aria-pressed="false">{!! $icon('smartphone') !!} Phone number</button>
          </div>
          <ol>
            <li>Open <strong>WhatsApp</strong> on your phone.</li>
            <li>Go to <strong>Menu</strong> on Android or <strong>Settings</strong> on iPhone.</li>
            <li>Tap <strong>Linked devices</strong>, then <strong>Link a device</strong>.</li>
            <li class="scan-only">Point your phone at the QR code to scan it.</li>
            <li class="phone-only">Choose <strong>Link with phone number instead</strong> and enter the code shown here.</li>
          </ol>
        </div>
        <div class="link-display">
          <div class="scan-only">
            <div class="qr-wrap" id="qrBox">Preparing QR code…</div>
            <p id="qrCaption">Waiting for a QR code</p>
          </div>
          <form class="phone-only" id="pairingBox" onsubmit="event.preventDefault(); requestPairingCode()">
            <label for="pairPhoneInput">WhatsApp number</label>
            <div class="field-box">
              {!! $icon('phone') !!}
              <input id="pairPhoneInput" type="tel" inputmode="tel" autocomplete="tel" placeholder="01712 345678" aria-describedby="pairPhoneHint" required>
            </div>
            <small id="pairPhoneHint">Use a local number or include the country code, e.g. +880 1712 345678.</small>
            <button type="submit" class="primary">Get code {!! $icon('arrow-right') !!}</button>
            <div class="hidden" id="pairCodeResult" role="status"></div>
          </form>
        </div>
      </div>
      <div class="device-foot">
        <div>{!! $icon('shield-check') !!}<span id="linkNote">Keep your QR and pairing codes private.</span></div>
        <button type="button" class="secondary" id="unlinkDevice" onclick="logoutWa()">{!! $icon('unlink') !!} Unlink device</button>
      </div>
    </article>
    <div class="device-settings">
      <article class="card master-only hidden">
        <h3>{!! $icon('sliders-horizontal') !!} Sending limits</h3>
        <p>Applies to each WhatsApp account. Set the daily limit to 0 for unlimited sends.</p>
        <form onsubmit="saveDelaySettings(event)">
          <div class="delay-grid">
            <div><label for="minDelaySecInput">Min interval (sec)</label>
              <input id="minDelaySecInput" type="number" step="0.5" min="0" max="3600" required></div>
            <div><label for="maxDelaySecInput">Max interval (sec)</label>
              <input id="maxDelaySecInput" type="number" step="0.5" min="0" max="3600" required></div>
            <div><label for="dailyLimitInput">Daily limit</label>
              <input id="dailyLimitInput" type="number" step="1" min="0" max="100000" required></div>
          </div>
          <div class="device-actions"><button type="submit" class="primary">Save</button>
            <span id="delaySaveResult" role="status"></span></div>
        </form>
      </article>
      <article class="card sync-panel">
        <h3>{!! $icon('cloud-sync') !!} WhatsApp data</h3>
        <p id="syncHint">Link your phone to sync chats, groups and lists.</p>
        <div class="note-pills" id="settingsListsChips"></div>
        <div class="device-actions">
          <button type="button" class="secondary" id="settingsSyncAllBtn" onclick="syncWhatsAppData()">Sync all</button>
          <button type="button" class="secondary" id="settingsSyncLists" onclick="syncWhatsAppLists()">Sync lists</button>
        </div>
        <p id="deviceSyncResult" role="status"></p>
      </article>
    </div>
  </div>
</section>