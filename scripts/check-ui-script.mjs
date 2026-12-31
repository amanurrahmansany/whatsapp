import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Linter } from 'eslint';
import globals from 'globals';
import { renderDashboardHtml } from '../src/ui.js';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = renderDashboardHtml({ apiKeyRequired: false });
if (!html.includes('/assets/styles.css') || !html.includes('/assets/app.js')) {
  throw new Error('public/index.html must reference /assets/styles.css and /assets/app.js');
}

const scriptPath = path.join(rootDir, 'public', 'app.js');
const scriptCode = await fs.readFile(scriptPath, 'utf8');
new Function(scriptCode);

const linter = new Linter({ configType: 'flat' });
const messages = linter.verify(scriptCode, [
  {
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'script',
      globals: {
        ...globals.browser,
      },
    },
    rules: {
      'no-undef': 'error',
      'no-dupe-keys': 'error',
      'no-dupe-args': 'error',
      'no-unreachable': 'error',
      'valid-typeof': 'error',
      'use-isnan': 'error',
      'no-var': 'error',
      'eqeqeq': ['error', 'always', { null: 'ignore' }],
    },
  },
]);

const errors = messages.filter((m) => m.severity === 2);
if (errors.length > 0) {
  for (const err of errors) {
    console.error(`[UI Script Bug] public/app.js:${err.line}:${err.column} - ${err.message} (${err.ruleId})`);
  }
  process.exit(1);
}

console.log('UI public/app.js syntax + browser static check OK');
