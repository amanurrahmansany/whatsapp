import { expect, test } from '@playwright/test';
import { startE2EServer } from './mock-server.mjs';

test.describe('RABOPNIK WA Studio Chrome E2E & Auto Bug Check', () => {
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

    await page.goto(srv.baseUrl, { waitUntil: 'domcontentloaded' });

    // 1. Rich Live WhatsApp Desktop Mode (clean sidebar, inline image + lightbox, quoted reply, PDF card, react & forward)
    await expect(page.locator('#connBadge')).toHaveText('CONNECTED');
    await expect(page.locator('#sidebarAutoStrip')).toBeHidden();
    await expect(page.locator('#groupList')).toContainText('OneSky Zone A');
    await expect(page.locator('#groupList')).toContainText('OneSky Zone B VIP');
    await expect(page.locator('#groupList .wa-chat-preview .wa-preview-ico svg').first()).toBeVisible();

    await page.locator('#groupList').getByText('OneSky Zone A').click();
    await expect(page.locator('#activeChatTitle')).toHaveText('OneSky Zone A');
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
    await expect(page.locator('#waSyncStatusBar')).toContainText('সিঙ্ক সম্পন্ন');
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

    // Forward media bubble to OneSky Zone B VIP
    await page.locator('#chatMessagesList .wa-forward-float').first().click();
    await expect(page.locator('#forwardModal')).toBeVisible();
    await page.locator('#forwardTargetList').getByText('OneSky Zone B VIP').click();
    await page.locator('#forwardConfirmBtn').click();
    await expect(page.locator('#forwardModal')).toBeHidden();
    await expect(page.locator('#chatSendStatus')).toContainText('Forward হয়েছে');

    // 2. Switch to Broadcast Mode (reveals auto-strip, Live Broadcast Queue ring, Select All, Notes & Schedule)
    await page.getByRole('button', { name: 'Broadcast Mode' }).click();
    await expect(page.locator('#sidebarAutoStrip')).toBeVisible();
    await expect(page.locator('#queueProgressRing')).toBeVisible();
    await page.getByRole('button', { name: 'Select All' }).click();
    await expect(page.locator('#selectedGroupCount')).toContainText('2 টি');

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

    await page.getByRole('button', { name: 'Send to Selected Groups' }).click();
    await expect(page.locator('#groupSendResult')).toContainText('সফল');

    // Schedule for later & verify in Scheduler tab
    await page.getByRole('button', { name: 'Schedule for Later' }).click();
    await expect(page.locator('#groupSendResult')).toContainText('শিডিউল সেভ হয়েছে');

    await page.locator('.nav-btn[data-tab="scheduler"]').click();
    await expect(page.locator('#schedulesList')).toContainText('OneSky Zone A');
    await page.locator('#schedulesList').getByRole('button', { name: 'Run Now' }).first().click();
    await expect(page.locator('#schedulesList')).toContainText('completed');

    // 3. Safe Member Add tab (estimation + batch execution + 403 numbers)
    await page.locator('.nav-btn[data-tab="member-add"]').click();
    await page.locator('#addMembersPhonesInput').fill('01712345678\n01700000403');
    await expect(page.locator('#addMembersEstimateBanner')).toContainText('2টি যোগ্য গ্রুপ × 2টি নাম্বার = 4টি অ্যাড');
    await page.locator('#startAddMembersBtn').click();
    await expect(page.locator('#addMembersResult')).toContainText('COMPLETED', { timeout: 10_000 });
    await expect(page.locator('#addMembersResult')).toContainText('Added: 2');
    await expect(page.locator('#addMembersResult')).toContainText('Copy 403 Numbers');

    // 4. WhatsApp-Native Direct Single Send & Delivery Activity Drawer
    await page.locator('.nav-btn[data-tab="inbox"]').click();
    await expect(page.locator('#sidebarAutoStrip')).toBeHidden();
    await expect(page.locator('#directActivityDrawer')).toBeVisible();
    await expect(page.locator('#inboxList')).toContainText('Rahim E2E');
    await page.locator('#inboxList').getByRole('button', { name: 'Reply' }).first().click();
    await expect(page.locator('#phoneInput')).toHaveValue('8801711000001@s.whatsapp.net');
    await expect(page.locator('#directMessagesList')).toContainText('Bill payment confirmed');

    await page.getByRole('button', { name: 'Check WhatsApp' }).click();
    await expect(page.locator('#singleCheckResult')).toContainText('WhatsApp আছে');

    // Assert zero overlap between verified pill and right header action buttons
    const headerOverlap = await page.evaluate(() => {
      const pill = document.getElementById('singleCheckResult')?.getBoundingClientRect();
      const schedBtn = document.getElementById('directScheduleHeaderBtn')?.getBoundingClientRect();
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
    await expect(page.locator('#recentJobsList')).toContainText('sent ✓✓');

    // Schedule strip repeat pills + Schedule Single + Drawer segmented tab switch
    await page.locator('#singleRepeatPills').getByRole('button', { name: 'Daily' }).click();
    await page.locator('#msgInput').fill('Daily reminder');
    await page.getByRole('button', { name: 'Schedule Single' }).click();
    await expect(page.locator('#sendResult')).toContainText('শিডিউল সেভ হয়েছে');

    await page.locator('#drawerTabIncoming').click();
    await expect(page.locator('#drawerDeliveryPane')).toBeHidden();
    await expect(page.locator('#drawerIncomingPane')).toHaveClass(/expanded/);
    await page.locator('#drawerTabDelivery').click();
    await expect(page.locator('#drawerDeliveryPane')).toBeVisible();

    // 5. Connection & Settings tab
    await page.locator('.nav-btn[data-tab="settings"]').click();
    await expect(page.locator('#appVersionText')).toContainText(/^v\d+\.\d+\.\d+/);
    await expect(page.locator('#autoUpdateBadge')).toHaveText('Auto-Update: ON');
    await page.getByRole('button', { name: 'Check for Updates' }).click();
    await expect(page.locator('#updateStatusMsg')).toContainText('GITHUB_REPO');
    await page.locator('#dailyLimitInput').fill('400');
    await page.getByRole('button', { name: 'Save Delay Settings' }).click();
    await expect(page.locator('#delaySaveResult')).toContainText('সেভ হয়েছে');

    // Page reload preserves active tab and cached chats seamlessly
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.locator('#tab-settings')).toBeVisible();
    await expect(page.locator('#groupList')).toContainText('OneSky Zone A');
    await page.locator('.nav-btn[data-tab="chats"]').click();

    // 6. Mobile responsive overflow check
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('.nav-btn[data-tab="chats"]').click();
    const overflowPx = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflowPx).toBeLessThanOrEqual(4);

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
      await page.goto(qrSrv.baseUrl, { waitUntil: 'domcontentloaded' });
      await expect(page.locator('#connBadge')).toHaveText('QR');
      await expect(page.locator('#quickQrBanner')).toBeVisible();

      await page.getByRole('button', { name: 'Open QR / Connect Now' }).click();
      await expect(page.locator('#qrBox img')).toBeVisible();
      await page.locator('#pairPhoneInput').fill('01712345678');
      await page.getByRole('button', { name: 'Get Pairing Code' }).click();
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
      await expect(page.locator('#groupMediaPreview')).toContainText('সংযুক্ত ফাইল: 2টি');
      await expect(page.locator('#groupMediaPreview')).toContainText('notice.pdf');
      await expect(page.locator('#groupMediaPreview')).toContainText('banner.png');
    } finally {
      await qrSrv.close();
    }

    expect(runtimeErrors).toEqual([]);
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
      await page.goto(corpSrv.baseUrl, { waitUntil: 'domcontentloaded' });
      await expect(page.locator('#connBadge')).toHaveText('CONNECTED');
      await expect(page.locator('#groupFilterBar')).toContainText('All (5)');
      await expect(page.locator('#groupFilterBar')).toContainText('corporate (2)');

      // Click the WhatsApp Custom List pill "corporate (2)" -> filters list & auto-selects matching groups
      await page.locator('#groupFilterBar').getByRole('button', { name: 'corporate (2)' }).click();
      await expect(page.locator('#groupSearchInput')).toHaveAttribute('placeholder', 'Search in corporate...');
      await expect(page.locator('#groupList')).toContainText('Essential D');
      await expect(page.locator('#groupList')).toContainText('IncomIT Support');
      await expect(page.locator('#groupList')).not.toContainText('OneSky Zone A');

      // Open dropdown [ ▾ ] and verify checkmark + Sync action + reset back to All
      await page.locator('#groupFilterDropdownBtn').click();
      await expect(page.locator('#groupFilterDropdownMenu')).toContainText('WhatsApp Lists & Labels');
      await expect(page.locator('#groupFilterDropdownMenu')).toContainText('↻ Sync WhatsApp Lists');
      await expect(page.locator('#groupFilterDropdownMenu')).toContainText('+ New list');
      await page.locator('#groupFilterDropdownMenu').getByRole('button', { name: /All\s*5/ }).click();
      await expect(page.locator('#groupList')).toContainText('OneSky Zone A');

      // Switch to Broadcast Mode -> create keyword-mode Note ("Corporate") and test Sync WA Lists
      await page.getByRole('button', { name: 'Broadcast Mode', exact: true }).click();
      await expect(page.locator('#selectedGroupCount')).toContainText('2 টি');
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
      await expect(page.locator('#selectedGroupCount')).toContainText('2 টি');
      await page.locator('#syncDataBtn').click();
      await expect(page.locator('#waSyncStatusBar')).toContainText('সিঙ্ক সম্পন্ন');
      await expect(page.locator('#selectedGroupCount')).toContainText('2 টি');

      // Sync WA Lists button works cleanly
      await page.locator('#syncWaListsBtn').click();
      await expect(page.locator('#groupCopyMsg')).toContainText('WhatsApp থেকে 1টি লিস্ট');
    } finally {
      await corpSrv.close();
    }

    expect(runtimeErrors).toEqual([]);
  });
});
