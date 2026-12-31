// Recover a locked-out account from this computer: new password, authenticator cleared.
// Usage: npm run reset-user -- <username>
import crypto from 'node:crypto';
import { AppDb } from '../src/app-db.js';
import { AuditLog } from '../src/audit.js';
import { AuthService } from '../src/auth.js';
import { loadConfig } from '../src/config.js';

const username = (process.argv[2] || '').trim().toLowerCase();
const config = loadConfig();
const db = new AppDb(config.databaseFile);
const auth = new AuthService({ db, usersFile: config.usersFile });
await auth.load();
const user = auth.listUsers().find((u) => u.username === username);
if (!user) {
  const names = auth.listUsers().map((u) => u.username).join(', ') || 'none';
  console.error(`Usage: npm run reset-user -- <username>\nExisting users: ${names}`);
  process.exit(1);
}
const password = crypto.randomBytes(12).toString('base64url');
await auth.setPassword(user.id, password);
await auth.resetTwoFactor(user.id);
if (user.disabled) await auth.updateUser(user.id, { disabled: false });
const audit = new AuditLog({ db, file: config.auditLogFile });
await audit.load();
audit.record({ actor: 'command line', action: 'User password and 2FA reset', detail: username });
db.close();
console.log(`New password for ${username}: ${password}`);
console.log('Sign in with it and scan the new QR code. Restart the gateway to end sessions that are still open.');
