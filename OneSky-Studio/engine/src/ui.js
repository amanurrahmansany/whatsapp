import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const INDEX_HTML_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../public/index.html',
);

let cachedTemplate = null;

function getTemplate() {
  if (!cachedTemplate) {
    cachedTemplate = fs.readFileSync(INDEX_HTML_PATH, 'utf8');
  }
  return cachedTemplate;
}

/**
 * Render the dashboard page. CSS and client JS are served from `/assets/*`.
 * @param {{ buildId?: string }} [options]
 * @returns {string}
 */
export function renderDashboardHtml({ buildId = '' } = {}) {
  if (!buildId) return getTemplate();
  const q = encodeURIComponent(String(buildId));
  return getTemplate()
    .replace('/assets/styles.css', `/assets/styles.css?v=${q}`)
    .replace('/assets/app.js', `/assets/app.js?v=${q}`);
}
