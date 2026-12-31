import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { AccountManager } from '../src/accounts.js';
import { AppDb } from '../src/app-db.js';
import { AuthService } from '../src/auth.js';
import { loadConfig } from '../src/config.js';
import { MessageLog } from '../src/message-log.js';
import { TemplateStore } from '../src/templates.js';
import { createApp } from '../src/server.js';
import { totpCode, totpStep } from '../src/totp.js';

const noWhatsApp = () => ({
  start: async () => {},
  stop: async () => {},
  logout: async () => {},
  isConnected: () => false,
  getStatus: () => ({ status: 'connecting', user: null }),
  getQr: () => ({ status: 'connecting', qr: null, qrDataUrl: null }),
  getInbox: () => [],
});

test('the master manages broadcasts and schedules of every admin and assigns operators', async ({ page }) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-e2e-master-'));
  const names = {
    SETTINGS_FILE: 'settings.json', NOTES_FILE: 'notes.json', LISTS_FILE: 'lists.json', CHAT_HISTORY_FILE: 'chats.json',
    SCHEDULES_FILE: 'schedules.json', QUEUE_STATE_FILE: 'queue.json', MEMBER_ADD_LOG_FILE: 'adds.json', USERS_FILE: 'users.json',
    LOG_FILE: 'log.jsonl', AUTH_DIR: 'auth_info',
  };
  const config = loadConfig(Object.fromEntries(Object.entries(names).map(([key, name]) => [key, path.join(dir, name)])));
  const db = new AppDb();
  const auth = new AuthService({ db });
  const messageLog = new MessageLog({ db });
  const step = await auth.setup({ username: 'master', password: 'master-password' });
  const { token } = await auth.verify({ ticket: step.ticket, code: totpCode(step.secret), ip: 'test' });
  const accounts = new AccountManager({ config, auth, messageLog, gatewayFactory: noWhatsApp });
  for (const [username, count] of [['rahim', 22], ['karim', 3]]) {
    const { id } = await auth.createUser({ username, password: 'some-password', role: 'admin' });
    const { queue, scheduler } = await accounts.view(id);
    const item = (n) => ({ phone: `880171100000${n}`, jid: `880171100000${n}@s.whatsapp.net`, message: `Offer from ${username}` });
    queue.enqueueBatch(Array.from({ length: count }, (_, n) => item(n)), { sentBy: username, source: 'Broadcast' });
    queue.enqueueBatch([{ ...item(1), message: 'Private' }], { sentBy: username, source: 'Direct' });
    await scheduler.create({
      targetType: 'groups',
      targets: ['Zone A', 'Zone B', 'Zone C', 'Zone D', 'Zone E'].map((label) => ({ label, phone: '1', jid: '1@g.us' })),
      message: `Reminder from ${username}`,
      scheduledAt: new Date(Date.now() + 86_400_000).toISOString(),
      createdBy: username,
    });
  }
  const app = createApp({ accounts, config, auth, messageLog, templates: new TemplateStore({ db }) });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));

  try {
    await page.context().addCookies([{ name: 'whatsapp_gateway_session', value: token, url }]);
    await page.goto(url);
    await page.locator('.nav-btn[data-tab="master"]').click();
    const list = page.locator('#masterList');
    const rahim = page.locator('.master-account', { hasText: 'rahim' });
    await expect(page.locator('.master-account')).toHaveCount(2);
    await expect(page.locator('#masterWaiting')).toHaveText('25');
    await expect(list).not.toContainText('Private');

    // The unfolded queue belongs to the right admin and survives a refresh.
    await rahim.getByRole('button', { name: 'View messages' }).click();
    await expect(rahim.locator('.queue-detail tbody tr')).toHaveCount(22);
    await rahim.getByRole('button', { name: 'Pause' }).click();
    await expect(rahim.getByRole('button', { name: 'Resume' })).toBeVisible();
    await expect(rahim.locator('.queue-detail tbody tr')).toHaveCount(22);
    await rahim.locator('.queue-head').getByRole('button', { name: 'Edit' }).click();
    await page.locator('#queueEditText').fill('Better offer');
    await page.locator('#queueEditSave').click();
    await expect(rahim.locator('.queue-text')).toHaveText('Better offer');
    if (process.env.SHOT_DIR) await page.screenshot({ path: path.join(process.env.SHOT_DIR, 'master-queues.png') });

    page.on('dialog', (dialog) => dialog.accept());
    await page.locator('#masterAdmin').selectOption({ label: 'karim' });
    await expect(page.locator('.master-account')).toHaveCount(1);
    await list.getByRole('button', { name: 'Delete' }).click();
    await expect(page.locator('#masterWaiting')).toHaveText('22');

    await page.locator('#masterAdmin').selectOption('');
    await page.getByText('Schedules', { exact: true }).click();
    await expect(rahim).toContainText('Zone A, Zone B, Zone C +2 more');
    await rahim.getByRole('button', { name: 'Edit' }).click();
    await page.locator('#scheduleEditText').fill('New reminder');
    await page.locator('#scheduleEditSave').click();
    await expect(rahim).toContainText('New reminder');
    if (process.env.SHOT_DIR) await page.screenshot({ path: path.join(process.env.SHOT_DIR, 'master-schedules.png') });
    await page.locator('.master-account', { hasText: 'karim' }).getByRole('button', { name: 'Delete' }).click();
    await expect(page.locator('#masterPending')).toHaveText('1');

    // Templates: the master writes one for rahim and uses it in a broadcast. Text that is already there stays.
    await page.locator('.nav-btn[data-tab="templates"]').click();
    await expect(page.locator('#templatesMsg')).toHaveText('No templates.');
    await page.locator('#newTemplateBtn').click();
    await page.locator('#templateAccount').selectOption({ label: 'rahim' });
    await page.locator('#templateName').fill('Bill');
    await page.locator('#templateText').fill('Your bill is ready <b>today</b>');
    await page.locator('#templateDialog').getByRole('button', { name: 'Save' }).click();
    const card = page.locator('.template-card');
    await expect(card).toContainText('<b>today</b>');
    await expect(card).toContainText('rahim');
    await card.getByRole('button', { name: 'Edit' }).click();
    await page.locator('#templateName').fill('Bill reminder');
    await page.locator('#templateDialog').getByRole('button', { name: 'Save' }).click();
    await expect(card).toContainText('Bill reminder');
    await page.locator('#templateOwner').selectOption({ label: 'karim' });
    await expect(card).toHaveCount(0);
    await page.locator('.nav-btn[data-tab="broadcast"]').click();
    await page.locator('#groupMsgInput').fill('Hello! ');
    await page.locator('#tab-broadcast').getByRole('button', { name: 'Templates' }).click();
    await page.locator('#templateSearch').fill('REMINDER');
    await page.locator('.template-pick').click();
    await expect(page.locator('#groupMsgInput')).toHaveValue('Hello! Your bill is ready <b>today</b>');
    await expect(page.locator('#groupCharCount')).not.toHaveText('0 chars');

    // Gateway defaults to light. Both choices should persist after reload.
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.locator('#themeBtn').click();
    await page.reload();
    await expect(page.locator('#themeLabel')).toHaveText('Light mode');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await page.locator('#themeBtn').click();
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect(page.locator('#themeLabel')).toHaveText('Dark mode');

    // Users: karim becomes an operator of rahim. The master account itself cannot be changed.
    await page.locator('.nav-btn[data-tab="users"]').click();
    const row = (name) => page.locator('#userRows tr', { has: page.locator('td.strong', { hasText: name }) });
    await expect(row('master').getByRole('button', { name: 'Delete' })).toHaveCount(0);
    await row('karim').locator('.action-toggle').click();
    await row('karim').getByRole('button', { name: 'Change role' }).click();
    await page.locator('#roleSelect').selectOption('operator');
    await page.locator('#roleAdmin').selectOption({ label: 'rahim' });
    await page.locator('#roleDialog').getByRole('button', { name: 'Save' }).click();
    await expect(row('karim')).toContainText('Operator');
    await expect(row('karim')).toContainText('rahim');
    if (process.env.SHOT_DIR) await page.screenshot({ path: path.join(process.env.SHOT_DIR, 'master-users.png') });

    // The master resets the password of an admin: the old password and session stop working. An admin cannot do this.
    const signIn = async (password) => {
      const ticket = await auth.login({ username: 'rahim', password, ip: 'test' });
      return (await auth.verify({ ticket: ticket.ticket, code: totpCode(ticket.secret), ip: 'test' })).token;
    };
    const rahimCookie = { cookie: `whatsapp_gateway_session=${await signIn('some-password')}` };
    const masterId = auth.listUsers().find((u) => u.username === 'master').id;
    const refused = await fetch(`${url}/api/users/${masterId}/password`, {
      method: 'POST', headers: { ...rahimCookie, 'content-type': 'application/json' }, body: '{"password":"stolen-password"}',
    });
    expect(refused.status).toBe(403);
    await row('rahim').locator('.action-toggle').click();
    await row('rahim').getByRole('button', { name: 'Reset password' }).click();
    await page.locator('#dialogPassword').fill('brand-new-password');
    await page.locator('#passwordDialog').getByRole('button', { name: 'Save' }).click();
    await expect(page.locator('#passwordDialog')).toBeHidden();
    expect((await fetch(`${url}/api/auth/me`, { headers: rahimCookie })).status).toBe(401);
    await expect(auth.login({ username: 'rahim', password: 'some-password', ip: 'test' })).rejects.toThrow();
    expect((await auth.login({ username: 'rahim', password: 'brand-new-password', ip: 'test' })).ticket).toBeTruthy();

    // karim, now an operator, sees the templates of rahim without buttons to change them.
    const login = await auth.login({ username: 'karim', password: 'some-password', ip: 'test' });
    const operator = await auth.verify({ ticket: login.ticket, code: totpCode(login.secret), ip: 'test' });
    const context = await page.context().browser().newContext();
    await context.addCookies([{ name: 'whatsapp_gateway_session', value: operator.token, url }]);
    const operatorPage = await context.newPage();
    await operatorPage.goto(url);
    await operatorPage.locator('.nav-btn[data-tab="templates"]').click();
    await expect(operatorPage.locator('.template-card')).toContainText('Bill reminder');
    await expect(operatorPage.locator('#tab-templates').getByRole('button')).toHaveCount(0);
    await context.close();

    // The master lets rahim add operators. rahim then manages those, and nobody else.
    await expect(row('karim').getByRole('switch')).toHaveCount(0);
    await row('rahim').getByRole('switch').click();
    await expect(page.locator('#usersMsg')).toHaveText('Saved.');
    await expect(row('rahim').getByRole('switch')).toBeChecked();
    expect(await page.locator('#tab-users .table-wrap').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    if (process.env.SHOT_DIR) await page.screenshot({ path: path.join(process.env.SHOT_DIR, 'master-switch.png') });
    const adminContext = await page.context().browser().newContext();
    const again = await auth.login({ username: 'rahim', password: 'brand-new-password', ip: 'test' });
    const secret = auth.users.find((u) => u.username === 'rahim').totpSecret;
    const adminSession = await auth.verify({ ticket: again.ticket, code: totpCode(secret, totpStep() + 1), ip: 'test' });
    await adminContext.addCookies([{ name: 'whatsapp_gateway_session', value: adminSession.token, url }]);
    const adminPage = await adminContext.newPage();
    adminPage.on('dialog', (dialog) => dialog.accept());
    await adminPage.goto(url);
    await adminPage.locator('.nav-btn[data-tab="users"]').click();
    await expect(adminPage.locator('#usersTitle')).toHaveText('Operators');
    const rows = adminPage.locator('#userRows tr');
    await expect(rows).toHaveCount(1);
    await rows.locator('.action-toggle').click();
    await expect(rows.locator('.row-pop').getByRole('button')).toHaveText(['Reset password', 'Delete']);
    await expect(adminPage.locator('#newUserRole')).toBeHidden();
    await adminPage.locator('#inviteUser').click();
    await adminPage.locator('#newUserName').fill('sumon');
    await adminPage.locator('#newUserPassword').fill('sumon-password');
    await adminPage.locator('#addUserBtn').click();
    await expect(rows).toHaveCount(2);
    if (process.env.SHOT_DIR) await adminPage.screenshot({ path: path.join(process.env.SHOT_DIR, 'admin-operators.png') });
    await rows.filter({hasText:'sumon'}).locator('.action-toggle').click();
    await rows.filter({ hasText: 'sumon' }).getByRole('button', { name: 'Delete' }).click();
    await expect(rows).toHaveCount(1);
    await adminContext.close();

    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => window.switchTab('master'));
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    expect(errors).toEqual([]);
  } finally {
    app.closeStreams();
    await accounts.stop();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
