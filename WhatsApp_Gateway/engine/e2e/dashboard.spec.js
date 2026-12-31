import { expect, test } from '@playwright/test';
import { totpCode } from '../src/totp.js';
import { startE2EServer } from './mock-server.mjs';

test.describe('WhatsApp Gateway Chrome E2E & Auto Bug Check', () => {
  /** @type {Awaited<ReturnType<typeof startE2EServer>>} */
  let srv;

  test.beforeEach(async () => {
    srv = await startE2EServer({ connected: true });
  });

  test.afterEach(async () => {
    await srv.close();
  });

  test('renders Full WhatsApp Desktop Mode without console/page/HTTP errors across live chat and all automation tabs', async ({ page }) => {
    const runtimeErrors = [];
    page.on('pageerror', (err) => runtimeErrors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        runtimeErrors.push(`console.error: ${msg.text()}`);
      }
    });
    page.on('response', (res) => {
      if (res.status() >= 500) {
        runtimeErrors.push(`HTTP ${res.status()} on ${res.url()}`);
      }
    });

    await srv.open(page);

    // 1. Rich Live WhatsApp Desktop Mode (clean sidebar, inline image + lightbox, quoted reply, PDF card, react & forward)
    await expect(page.locator('#connBadge')).toHaveText('CONNECTED');
    await expect(page.locator('#sidebarAutoStrip')).toBeHidden();
    await expect(page.locator('#groupList')).toContainText('Gateway Zone A');
    await expect(page.locator('#groupList')).toContainText('Gateway Zone B VIP');
    await expect(page.locator('#groupList .wa-chat-preview .wa-preview-ico svg').first()).toBeVisible();

    await page.locator('#groupList').getByText('Gateway Zone A').click();
    await expect(page.locator('#activeChatTitle')).toHaveText('Gateway Zone A');
    await expect(page.locator('#groupList .wa-avatar-img.loaded').first()).toBeVisible();
    await expect(page.locator('#activeChatAvatar .wa-avatar-img.loaded')).toBeVisible();
    await expect(page.locator('#chatMessagesList .wa-avatar-img.loaded').first()).toBeVisible();
    await expect(page.locator('#chatMessagesList .wa-bubble-img')).toBeVisible();
    await expect(page.locator('#chatMessagesList .wa-quoted-card')).toContainText('Fayed Hasan');
    await expect(page.locator('#chatMessagesList .wa-doc-card')).toContainText('Monthly_Capacity_Report.pdf');

    // Clicking a quoted reply card jumps smoothly to the original message and highlights it
    await page.locator('#chatMessagesList .wa-quoted-card').first().click();
    await expect(page.locator('#chatMessagesList .wa-msg-row.wa-msg-highlight')).toBeVisible();

    // Full Data Sync button + Load Older Messages (on-demand chat history sync)
    await page.locator('#syncDataBtn').click();
    await expect(page.locator('#waSyncStatusBar')).toContainText('Synced');
    await page.locator('#loadOlderMessagesBtn').click();
    await expect(page.locator('#chatMessagesList')).toContainText('Older synced history message from phone');

    // Lightbox open & close via Escape key on inline image
    await page.locator('#chatMessagesList .wa-bubble-img').first().click();
    await expect(page.locator('#imageLightboxModal')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#imageLightboxModal')).toBeHidden();

    // Reply + Emoji reaction + Forward flow
    await page.locator('#chatMessagesList .wa-msg-row').first().hover();
    await page.locator('#chatMessagesList .wa-msg-row').first().locator('button[title="React 👍"]').click();
    await expect(page.locator('#chatMessagesList .wa-react-pill')).toContainText('👍');

    await page.locator('#chatMessagesList .wa-msg-row').first().hover();
    await page.locator('#chatMessagesList .wa-msg-row').first().locator('button[title="Reply"]').click();
    await expect(page.locator('#chatReplyBar')).toBeVisible();
    await page.locator('#chatMessageInput').fill('noted');
    await page.locator('#chatSendBtn').click();
    await expect(page.locator('#chatMessagesList')).toContainText('noted');

    // Forward media bubble to Gateway Zone B VIP
    await page.locator('#chatMessagesList .wa-forward-float').first().click();
    await expect(page.locator('#forwardModal')).toBeVisible();
    await page.locator('#forwardTargetList').getByText('Gateway Zone B VIP').click();
    await page.locator('#forwardConfirmBtn').click();
    await expect(page.locator('#forwardModal')).toBeHidden();
    await expect(page.locator('#chatSendStatus')).toContainText('Forwarded to 1 chat');

    // 2. Switch to Broadcast Mode (reveals auto-strip, Live Broadcast Queue ring, Select All, Notes & Schedule)
    await page.locator('.nav-btn[data-tab="broadcast"]').click();
    await expect(page.locator('#sidebarAutoStrip')).toBeVisible();
    await expect(page.locator('#chatListTitle')).toHaveText('Select groups');
    await expect(page.locator('#groupScheduleTimeInput')).toBeHidden();
    await page.getByRole('button', { name: 'Select All' }).click();
    await expect(page.locator('#selectedGroupCount')).toContainText('2 selected');

    // Create & save a Note from selected groups
    await page.getByRole('button', { name: '+ New Note' }).click();
    await page.locator('#noteNameInput').fill('Zone E2E');
    await page.getByRole('button', { name: 'Save Note' }).click();
    await expect(page.locator('#noteStatusMsg')).toContainText('Zone E2E');

    // Compose formatted message and send broadcast
    await page.locator('#groupMsgInput').fill('Notice');
    await page.locator('#groupMsgInput').selectText();
    await page.getByRole('button', { name: 'B', exact: true }).click();
    await expect(page.locator('#groupMsgInput')).toHaveValue('*Notice*');

    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.locator('#groupSendResult')).toContainText('Queued');

    // Schedule for later & verify in Scheduler tab
    await page.locator('#tab-broadcast').getByText('Schedule', { exact: true }).click();
    await expect(page.locator('#groupScheduleTimeInput')).toBeVisible();
    await page.locator('#tab-broadcast').getByRole('button', { name: 'Schedule', exact: true }).click();
    await expect(page.locator('#groupSendResult')).toContainText('Scheduled for');

    await page.locator('.nav-btn[data-tab="scheduler"]').click();
    await expect(page.locator('#schedulesList')).toContainText('Gateway Zone A');
    await page.locator('#schedulesList').getByRole('button', { name: 'Edit' }).click();
    await page.locator('#scheduleEditText').fill('Edited schedule');
    await page.locator('#scheduleEditTime').fill('2099-01-01T10:00');
    await page.locator('#scheduleEditRepeat').selectOption('weekly');
    await page.locator('#scheduleEditSave').click();
    await expect(page.locator('#scheduleEditDialog')).toBeHidden();
    await expect(page.locator('#schedulesList')).toContainText('Edited schedule');
    await expect(page.locator('#schedulesList')).toContainText('Weekly');
    await page.locator('#schedulesList').getByRole('button', { name: 'Edit' }).click();
    await page.locator('#scheduleEditRepeat').selectOption('once');
    await page.locator('#scheduleEditSave').click();
    await expect(page.locator('#schedulesList')).toContainText('Once');
    await page.locator('#schedulesList').getByRole('button', { name: 'Run now' }).first().click();
    await expect(page.locator('#schedulesList')).toContainText('completed');
    await expect(page.locator('#schedulesList').getByRole('button')).toHaveCount(0);

    // Broadcast is for groups only. Chats and New message have their own schedule bar.
    await expect(page.locator('#tab-scheduler header').getByRole('button')).toHaveText(['Refresh']);
    await page.locator('.nav-btn[data-tab="broadcast"]').click();
    await expect(page.locator('#tab-broadcast')).not.toContainText('One chat');
    await page.locator('.nav-btn[data-tab="chats"]').click();
    for (const [jid, text] of [['120363012345678901@g.us', 'Group reminder'], ['8801711000009@s.whatsapp.net', 'Personal reminder']]) {
      /* global openChatForPerson, openLiveChat */
      await page.evaluate((id) => (id.endsWith('@g.us') ? openLiveChat(id) : openChatForPerson({ jid: id, name: 'Karim' })), jid);
      await expect(page.locator('#chatScheduleFields')).toBeHidden();
      await page.locator('#chatScheduleBtn').click();
      await page.locator('#chatMessageInput').fill(text);
      await page.locator('#chatScheduleTime').fill('2020-01-01T10:00');
      await page.locator('#chatSendBtn').click();
      await expect(page.locator('#chatSendStatus')).toHaveText('Choose a time in the future.');
      await page.locator('#chatScheduleTime').fill('2099-01-01T10:00');
      if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/chat-schedule.png` });
      await page.locator('#chatSendBtn').click();
      await expect(page.locator('#chatSendStatus')).toContainText('Scheduled for');
      await expect(page.locator('#chatMessageInput')).toHaveValue('');
      await expect(page.locator('#chatScheduleFields')).toBeHidden();
    }
    await page.locator('#newMessageBtn').click();
    await page.locator('#phoneInput').fill('01712345678');
    await page.locator('#singleScheduleBtn').click();
    await page.locator('#msgInput').fill('First bill');
    await page.locator('#singleScheduleRepeat').selectOption('monthly');
    if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/new-schedule.png` });
    await page.locator('#directSendBtn').click();
    await expect(page.locator('#sendResult')).toContainText('Scheduled for');
    await page.locator('.nav-btn[data-tab="scheduler"]').click();
    for (const text of ['Group reminder', 'Personal reminder', 'Karim', '8801712345678', 'Monthly']) {
      await expect(page.locator('#schedulesList')).toContainText(text);
    }

    // 3. Safe Member Add tab (estimation + batch execution + 403 numbers)
    await page.locator('.nav-btn[data-tab="member-add"]').click();
    await page.locator('#addMembersPhonesInput').fill('01712345678\n01700000403');
    await expect(page.locator('#addMembersEstimateBanner')).toContainText('2 groups × 2 numbers = 4 adds');
    await page.locator('#startAddMembersBtn').click();
    await expect(page.locator('#addMembersResult')).toContainText('COMPLETED', { timeout: 10_000 });
    await expect(page.locator('#addMembersResult')).toContainText('Added: 2');
    await expect(page.locator('#addMembersResult')).toContainText('Copy 403 Numbers');

    // 4. WhatsApp-Native Direct Single Send & Delivery Activity Drawer
    await page.locator('.nav-btn[data-tab="chats"]').click();
    await page.locator('#newMessageBtn').click();
    await expect(page.locator('#sidebarAutoStrip')).toBeHidden();
    await expect(page.locator('.nav-btn[data-tab="chats"]')).toHaveClass(/active/);
    await expect(page.locator('#groupList')).toBeVisible();
    await page.locator('#directDrawerToggleBtn').click();
    await expect(page.locator('#directActivityDrawer')).toBeVisible();
    await expect(page.locator('#inboxList')).toContainText('Rahim E2E');
    await page.locator('#inboxList').getByRole('button', { name: 'Reply' }).first().click();
    await expect(page.locator('#phoneInput')).toHaveValue('8801711000001@s.whatsapp.net');
    await expect(page.locator('#directMessagesList')).toContainText('Bill payment confirmed');

    await page.getByRole('button', { name: 'Check', exact: true }).click();
    await expect(page.locator('#singleCheckResult')).toContainText('On WhatsApp');

    // Assert zero overlap between verified pill and right header action buttons
    const headerOverlap = await page.evaluate(() => {
      const pill = document.getElementById('singleCheckResult')?.getBoundingClientRect();
      const schedBtn = document.getElementById('directDrawerToggleBtn')?.getBoundingClientRect();
      if (!pill || !schedBtn) return 0;
      return Math.round(pill.right - schedBtn.left);
    });
    expect(headerOverlap).toBeLessThanOrEqual(0);

    // Attach file chip + send direct WhatsApp message & verify outgoing bubble + Delivery Status drawer
    await page.locator('#singleMediaInput').setInputFiles([
      {
        name: 'banner.png',
        mimeType: 'image/png',
        buffer: Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082', 'hex'),
      },
    ]);
    await expect(page.locator('#singleMediaPreview .wa-media-chip')).toContainText('banner.png');
    await page.locator('#msgInput').fill('Direct invoice ready');
    await page.locator('#directSendBtn').click();
    await expect(page.locator('#directMessagesList')).toContainText('Direct invoice ready');
    await expect(page.locator('#recentJobsList')).toContainText('sent');

    await page.locator('#drawerTabIncoming').click();
    await expect(page.locator('#drawerDeliveryPane')).toBeHidden();
    await expect(page.locator('#drawerIncomingPane')).toHaveClass(/expanded/);
    await page.locator('#drawerTabDelivery').click();
    await expect(page.locator('#drawerDeliveryPane')).toBeVisible();

    // Queue page: each queue has its own controls
    srv.queue.pause();
    for (const name of ['First', 'Second', 'Third']) {
      srv.queue.enqueueBatch(
        [1, 2].map((n) => ({ phone: '880171100000' + n, jid: '880171100000' + n + '@s.whatsapp.net', message: name + ' notice' })),
        { sentBy: 'admin', source: 'Broadcast' },
      );
    }
    await page.locator('.nav-btn[data-tab="queue"]').click();
    const queueCards = page.locator('#queueList .queue-card');
    await expect(queueCards).toHaveCount(3);
    await expect(page.locator('#qTileQueued')).toHaveText('6');
    await queueCards.filter({ hasText: 'Third' }).getByRole('button', { name: 'Send first' }).click();
    await expect(queueCards.first()).toContainText('Third notice');
    await queueCards.filter({ hasText: 'Second' }).getByRole('button', { name: 'Pause' }).click();
    await expect(queueCards.filter({ hasText: 'Second' })).toContainText('Paused');
    await queueCards.filter({ hasText: 'Second' }).getByRole('button', { name: 'View messages' }).click();
    await expect(page.locator('.queue-detail tbody tr')).toHaveCount(2);
    await page.locator('.queue-detail').getByRole('button', { name: 'Delete' }).first().click();
    await expect(page.locator('.queue-detail tbody tr')).toHaveCount(1);
    page.once('dialog', (dialog) => dialog.accept());
    await queueCards.filter({ hasText: 'First notice' }).locator('.queue-head').getByRole('button', { name: 'Delete' }).click();
    await expect(queueCards).toHaveCount(2);
    await queueCards.filter({ hasText: 'Third' }).getByRole('button', { name: 'Edit' }).click();
    await expect(page.locator('#queueEditText')).toHaveValue('Third notice');
    await page.locator('#queueEditText').fill('Edited notice');
    await page.locator('#queueEditSave').click();
    await expect(page.locator('#queueEditDialog')).toBeHidden();
    await expect(queueCards.first()).toContainText('Edited notice');
    await page.locator('.queue-detail').getByRole('button', { name: 'Edit' }).click();
    await expect(page.locator('#queueEditText')).toHaveValue('Second notice');
    await page.getByRole('button', { name: 'Cancel' }).click();
    await page.getByRole('button', { name: 'Resume all' }).click();
    await expect(queueCards).toHaveCount(1);
    await expect(queueCards).toContainText('Second notice');
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: 'Delete all' }).click();
    await expect(page.locator('#queueList')).toHaveText('No messages waiting.');
    await expect(page.locator('#queueClearBtn')).toBeDisabled();
    expect(srv.gateway.sent.filter((m) => /notice$/.test(m.content.text)).map((m) => m.content.text)).toEqual(['Edited notice', 'Edited notice']);

    // 5. Connection page holds the sending limits; there is no Settings page
    await expect(page.locator('.nav-btn[data-tab="settings"]')).toHaveCount(0);
    await expect(page.locator('#appVersionBadge')).toHaveText(/^v\d+\.\d+\.\d+/);
    await page.locator('.nav-btn[data-tab="connection"]').click();
    await page.locator('#dailyLimitInput').fill('400');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.locator('#delaySaveResult')).toContainText('Saved');

    // Page reload preserves active tab and cached chats seamlessly
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.locator('#tab-connection')).toBeVisible();
    await expect(page.locator('#groupList')).toContainText('Gateway Zone A');
    await page.locator('.nav-btn[data-tab="chats"]').click();

    // 6. Mobile responsive overflow check
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('#collapseMenu').click();
    await page.locator('.nav-btn[data-tab="chats"]').click();
    const overflowPx = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflowPx).toBeLessThanOrEqual(4);

    // 7. Unlinking leaves nothing in Chats or Broadcast
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.locator('.nav-btn[data-tab="broadcast"]').click();
    await page.locator('#groupMsgInput').fill('Draft');
    await page.locator('.nav-btn[data-tab="connection"]').click();
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: /Unlink/ }).click();
    await expect(page.locator('#connBadge')).toHaveText('QR');
    await page.locator('.nav-btn[data-tab="broadcast"]').click();
    await expect(page.locator('#groupMsgInput')).toHaveValue('');
    await expect(page.locator('#broadcastTargetChip')).toHaveText('0 selected');
    await expect(page.locator('#groupList')).not.toContainText('Gateway');
    await expect(page.locator('#tab-broadcast, #sidebarAutoStrip')).not.toContainText(['Zone E2E', 'Zone E2E']);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('.nav-btn[data-tab="chats"]').click();
    await expect(page.locator('#connBadge')).toHaveText('QR');
    await expect(page.locator('#groupList')).not.toContainText('Gateway');
    await expect(page.locator('#groupList')).not.toContainText('8801');

    expect(runtimeErrors).toEqual([]);
  });

  test('handles QR pairing flow, note edit/delete, multi-file upload, and schedule deletion cleanly', async ({ page }) => {
    const qrSrv = await startE2EServer({ connected: false });
    const runtimeErrors = [];
    page.on('pageerror', (err) => runtimeErrors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        runtimeErrors.push(`console.error: ${msg.text()}`);
      }
    });
    page.on('response', (res) => {
      if (res.status() >= 500) {
        runtimeErrors.push(`HTTP ${res.status()} on ${res.url()}`);
      }
    });

    try {
      await qrSrv.open(page);
      await expect(page.locator('#connBadge')).toHaveText('QR');
      await expect(page.locator('#quickQrBanner')).toBeVisible();

      await expect(page.locator('.wa-rail [data-tab="connection"]')).toHaveCount(1);
      await expect(page.locator('.device-link, #deviceLabel, #tab-dashboard .shortcuts')).toHaveCount(0);
      await page.locator('[data-tab="connection"]').click();
      await expect(page.locator('#tab-connection')).toBeVisible();
      await expect(page.locator('#qrBox img')).toBeVisible();
      await expect(page.locator('.app-footer a')).toHaveAttribute('href', 'https://amanurrahmansany.github.io/Port/');
      await page.getByRole('button', {name:'Phone number',exact:true}).click();
      await expect(page.locator('#qrBox')).toBeHidden();
      await page.locator('#pairPhoneInput').fill('01712345678');
      await page.getByRole('button', { name: 'Get code' }).click();
      await expect(page.locator('#pairCodeResult')).toContainText('E2EC-5678');

      // Multi-file upload preview on Broadcast tab
      await page.locator('.nav-btn[data-tab="broadcast"]').click();
      await page.locator('#groupMediaInput').setInputFiles([
        {
          name: 'notice.pdf',
          mimeType: 'application/pdf',
          buffer: Buffer.from('%PDF-1.4 mock'),
        },
        {
          name: 'banner.png',
          mimeType: 'image/png',
          buffer: Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082', 'hex'),
        },
      ]);
      await expect(page.locator('#groupMediaPreview')).toContainText('2 files');
      await expect(page.locator('#groupMediaPreview')).toContainText('notice.pdf');
      await expect(page.locator('#groupMediaPreview')).toContainText('banner.png');
      expect(runtimeErrors).toEqual([]);
    } finally {
      await qrSrv.close();
    }
  });

  test('displays WhatsApp Custom Lists (corporate), filter dropdown, and keyword auto-notes cleanly', async ({ page }) => {
    const corpSrv = await startE2EServer({ connected: true, includeCorporateList: true });
    const runtimeErrors = [];
    page.on('pageerror', (err) => runtimeErrors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        runtimeErrors.push(`console.error: ${msg.text()}`);
      }
    });
    page.on('response', (res) => {
      if (res.status() >= 500) {
        runtimeErrors.push(`HTTP ${res.status()} on ${res.url()}`);
      }
    });

    try {
      await corpSrv.open(page);
      await expect(page.locator('#connBadge')).toHaveText('CONNECTED');
      await expect(page.locator('#groupFilterBar')).toContainText('All (5)');
      await expect(page.locator('#groupFilterBar')).toContainText('corporate (2)');

      // Click the WhatsApp Custom List pill "corporate (2)" -> filters list & auto-selects matching groups
      await page.locator('#groupFilterBar').getByRole('button', { name: 'corporate (2)' }).click();
      await expect(page.locator('#groupSearchInput')).toHaveAttribute('placeholder', 'Search in corporate...');
      await expect(page.locator('#groupList')).toContainText('Essential D');
      await expect(page.locator('#groupList')).toContainText('IncomIT Support');
      await expect(page.locator('#groupList')).not.toContainText('Gateway Zone A');

      // Open dropdown [ ▾ ] and verify checkmark + Sync action + reset back to All
      await page.locator('#groupFilterDropdownBtn').click();
      await expect(page.locator('#groupFilterDropdownMenu')).toContainText('WhatsApp Lists & Labels');
      await expect(page.locator('#groupFilterDropdownMenu')).toContainText('Sync WhatsApp Lists');
      await expect(page.locator('#groupFilterDropdownMenu')).toContainText('+ New list');
      await page.locator('#groupFilterDropdownMenu').getByRole('button', { name: /All\s*5/ }).click();
      await expect(page.locator('#groupList')).toContainText('Gateway Zone A');

      // Switch to Broadcast Mode -> create keyword-mode Note ("Corporate") and test Sync WA Lists
      await page.locator('.nav-btn[data-tab="broadcast"]').click();
      await expect(page.locator('#selectedGroupCount')).toContainText('2 selected');
      await page.getByRole('button', { name: '+ New Note' }).click();
      await page.locator('#noteNameInput').fill('Corp Keyword');
      await page.locator('#noteContentInput').fill('corporate');
      await page.locator('#noteKeywordModeInput').check();
      await page.getByRole('button', { name: 'Save Note' }).click();
      await expect(page.locator('#noteStatusMsg')).toContainText('Corp Keyword');
      await expect(page.locator('#groupList')).toContainText('Corporate Client Dhaka');
      await expect(page.locator('#groupList')).not.toContainText('Essential D');

      // Manual checkbox change after Note selection is preserved across background refreshes
      await page.locator('#groupFilterDropdownBtn').click();
      await page.locator('#groupFilterDropdownMenu').getByRole('button', { name: /All\s*5/ }).click();
      await page.locator('#groupList .wa-chat-row', { hasText: 'Essential D' }).click();
      await expect(page.locator('#selectedGroupCount')).toContainText('2 selected');
      await page.locator('#syncDataBtn').click();
      await expect(page.locator('#waSyncStatusBar')).toContainText('Synced');
      await expect(page.locator('#selectedGroupCount')).toContainText('2 selected');

      // Sync WA Lists button works cleanly
      await page.locator('#syncWaListsBtn').click();
      await expect(page.locator('#groupCopyMsg')).toContainText('1 lists synced');
      expect(runtimeErrors).toEqual([]);
    } finally {
      await corpSrv.close();
    }
  });

  test('first setup, authenticator sign-in, user management, audit log and sign out', async ({ page }) => {
    const fresh = await startE2EServer({ signedIn: false });
    try {
      await page.goto(fresh.baseUrl);
      await expect(page).toHaveURL(/\/login$/);
      await expect(page.locator('#passwordTitle')).toHaveText('Create master account');
      await page.locator('#username').fill('boss');
      await page.locator('#password').fill('a-long-password');
      await page.locator('#confirmPassword').fill('a-long-password');
      await page.locator('#passwordSubmit').click();
      await expect(page.locator('#enrollQr')).toBeVisible();
      const secret = (await page.locator('#enrollSecret').textContent()).replace(/\s/g, '');
      await page.locator('#code').fill('000000');
      await page.getByRole('button', { name: 'Verify' }).click();
      await expect(page.locator('#authError')).toHaveText('Incorrect code.');
      await page.locator('#code').fill(totpCode(secret));
      await page.getByRole('button', { name: 'Verify' }).click();
      await expect(page.locator('#recoveryStep')).toBeVisible();
      const codes = (await page.locator('#recoveryCodes').textContent()).split('\n');
      expect(codes).toHaveLength(8);
      await page.locator('#finish').click();
      await expect(page.locator('#accountName')).toHaveText('boss');
      await expect(page.locator('#tab-dashboard')).toBeVisible();

      await page.locator('.nav-btn[data-tab="users"]').click();
      await page.locator('#inviteUser').click();
      await page.locator('#newUserName').fill('rahim');
      await page.locator('#newUserPassword').fill('operator-password');
      await page.locator('#newUserRole').selectOption('operator');
      await expect(page.locator('#newUserAdmin')).toBeVisible();
      await page.locator('#createMember').getByRole('button', { name: 'Add user' }).click();
      await expect(page.locator('#userRows')).toContainText('rahim');
      await expect(page.locator('#usersMsg')).toHaveText('User rahim created.');

      await page.locator('.nav-btn[data-tab="audit"]').click();
      await expect(page.locator('#auditRows')).toContainText('User created');
      await page.locator('#auditResult').selectOption('failed');
      await expect(page.locator('#auditRows tr')).toHaveCount(1);
      await expect(page.locator('#auditRows')).toContainText('Sign-in failed');

      await page.locator('#profileBtn').click();
      await page.locator('#profilePop').getByRole('button', { name: 'Sign out' }).click();
      await expect(page.locator('#passwordTitle')).toHaveText('Sign in');
      await page.locator('#username').fill('boss');
      await page.locator('#password').fill('a-long-password');
      await page.locator('#passwordSubmit').click();
      await page.locator('#recoveryToggle').click();
      await page.locator('#code').fill(codes[0]);
      await page.getByRole('button', { name: 'Verify' }).click();
      await expect(page.locator('#accountRole')).toHaveText('Master');

      // An operator can change their own password but sees no user management.
      await page.locator('#profileBtn').click();
      await page.locator('#profilePop').getByRole('button', { name: 'Sign out' }).click();
      await page.locator('#username').fill('rahim');
      await page.locator('#password').fill('operator-password');
      await page.locator('#passwordSubmit').click();
      await expect(page.locator('#enrollQr')).toBeVisible();
      const operatorSecret = (await page.locator('#enrollSecret').textContent()).replace(/\s/g, '');
      await page.locator('#code').fill(totpCode(operatorSecret));
      await page.getByRole('button', { name: 'Verify' }).click();
      await page.locator('#finish').click();
      await expect(page.locator('#accountRole')).toHaveText('Operator');
      await page.locator('.nav-btn[data-tab="users"]').click();
      await expect(page.locator('#userRows')).toBeHidden();
      await expect(page.locator('#newUserName')).toBeHidden();
      for (const tab of ['dashboard', 'sentlog', 'connection', 'master', 'audit']) {
        await expect(page.locator(`.nav-btn[data-tab="${tab}"]`)).toBeHidden();
      }
      await page.locator('#currentPasswordInput').fill('operator-password');
      await page.locator('#newPasswordInput').fill('operator-password-2');
      await page.locator('#confirmPasswordInput').fill('operator-password-2');
      await page.getByRole('button', { name: 'Change password' }).click();
      await expect(page.locator('#passwordMsg')).toHaveText('Password changed.');

      // A broadcast by the operator shows up under their name in the reports of the master. A chat message does not.
      await page.locator('.nav-btn[data-tab="chats"]').click();
      await page.locator('#newMessageBtn').click();
      await page.locator('#phoneInput').fill('01711000001');
      await page.locator('#msgInput').fill('Private');
      await page.locator('#tab-inbox form button[type="submit"]').click();
      await expect(page.locator('#recentJobsList')).toContainText('8801711000001');
      await page.locator('.nav-btn[data-tab="broadcast"]').click();
      await page.locator('#groupList .wa-chat-row', { hasText: 'Gateway Zone A' }).click();
      await page.locator('#groupMsgInput').fill('Your bill is ready');
      await page.locator('#groupSubmitBtn').click();
      await expect(page.locator('#groupSendResult')).toContainText('Queued');
      await page.locator('#profileBtn').click();
      await page.locator('#profilePop').getByRole('button', { name: 'Sign out' }).click();
      await page.locator('#username').fill('boss');
      await page.locator('#password').fill('a-long-password');
      await page.locator('#passwordSubmit').click();
      await page.locator('#recoveryToggle').click();
      await page.locator('#code').fill(codes[1]);
      await page.getByRole('button', { name: 'Verify' }).click();
      const operatorRow = page.locator('#dashUserRows tr', { hasText: 'rahim' });
      await expect(operatorRow).toContainText('Broadcast 1');
      await operatorRow.getByRole('button', { name: 'View messages' }).click();
      await expect(page.locator('#sentRows tr')).toHaveCount(1);
      await expect(page.locator('#sentRows')).toContainText('Your bill is ready');
      await expect(page.locator('#sentRows')).toContainText('rahim');
    } finally {
      await fresh.close();
    }
  });
});
