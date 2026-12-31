import fs from 'node:fs';

const templates = new Map();

function renderPage(page, appName = 'WhatsApp Gateway', loginMode = '') {
  const url = new URL('../public/' + page + '.html', import.meta.url);
  const modified = fs.statSync(url).mtimeMs;
  let template = templates.get(page);
  if (template?.modified !== modified) {
    template = { modified, html: fs.readFileSync(url, 'utf8') };
    templates.set(page, template);
  }

  // The name occurs in text nodes and double-quoted title attributes.
  const name = appName.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
  const [first, ...rest] = name.split(/\s+/);
  const slots = { APP_NAME: name, BRAND_FIRST: first, BRAND_REST: rest.join(' '), LOGIN_MODE: loginMode };
  return template.html.replace(/__GATEWAY_(APP_NAME|BRAND_FIRST|BRAND_REST|LOGIN_MODE)__/g, (_, key) => slots[key]);
}

export function renderLoginHtml(appName, mode) {
  return renderPage('login', appName, mode);
}

export function renderDashboardHtml({ buildId = '', appName } = {}) {
  const html = renderPage('index', appName);
  if (!buildId) return html;
  const q = encodeURIComponent(String(buildId));
  return html
    .replace('/assets/styles.css', `/assets/styles.css?v=${q}`)
    .replace('/assets/app.js', `/assets/app.js?v=${q}`);
}
