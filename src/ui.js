import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const INDEX_HTML_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../public/index.html',
);

const API_KEY_CARD_HTML = `
        <div class="card" style="padding:12px 16px;">
          <div class="row" style="margin-top:0;">
            <label for="apiKeyInput" style="margin:0; white-space:nowrap;">API Key:</label>
            <input id="apiKeyInput" type="password" placeholder="আপনার .env-এ সেট করা API_KEY লিখুন" style="flex:1; min-width:200px;" />
            <button type="button" class="secondary small" onclick="saveKey()">Save Key</button>
          </div>
        </div>`;

let cachedTemplate = null;

function getTemplate() {
  if (!cachedTemplate) {
    cachedTemplate = fs.readFileSync(INDEX_HTML_PATH, 'utf8');
  }
  return cachedTemplate;
}

/**
 * Render the built-in Obsidian Signal localhost studio dashboard HTML by
 * hydrating `public/index.html` with API-key banner visibility while static
 * CSS and client JS are served from `/assets/*`.
 * @param {{ apiKeyRequired: boolean }} options
 * @returns {string}
 */
export function renderDashboardHtml({ apiKeyRequired, buildId = '' }) {
  let html = getTemplate().replace(
    '<!--API_KEY_CARD-->',
    apiKeyRequired ? API_KEY_CARD_HTML : '',
  );
  if (buildId) {
    const q = encodeURIComponent(String(buildId));
    html = html
      .replace('/assets/styles.css', `/assets/styles.css?v=${q}`)
      .replace('/assets/app.js', `/assets/app.js?v=${q}`);
  }
  return html;
}
