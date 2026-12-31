import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkerHandler } from '../cloudflare-worker/src/index.js';

test('Cloudflare updater worker serves health and validates secret configuration', async () => {
  const handler = createWorkerHandler(async () => new Response('unexpected', { status: 500 }));
  const env = { GITHUB_REPO: 'nipun-roy/rabopnik-whatsapp-gateway' };

  const healthRes = await handler.fetch(new Request('https://upd.example.workers.dev/health'), env);
  assert.equal(healthRes.status, 200);
  const health = await healthRes.json();
  assert.equal(health.ok, true);
  assert.equal(health.tokenConfigured, false);

  const noTokenRes = await handler.fetch(new Request('https://upd.example.workers.dev/manifest.json'), env);
  assert.equal(noTokenRes.status, 500);
});

test('Cloudflare updater worker serves manifest and strips Authorization on CDN redirects', async () => {
  const seenRequests = [];
  const handler = createWorkerHandler(async (url, opts = {}) => {
    seenRequests.push({ url: String(url), headers: opts.headers || {} });
    const target = String(url);

    if (target.endsWith('/releases/latest')) {
      return new Response(JSON.stringify({
        tag_name: 'v1.2.3',
        body: 'Zero-click update',
        published_at: '2026-12-15T12:00:00Z',
        assets: [
          { name: 'RABOPNIK-WhatsApp-Gateway-Setup.zip', url: 'https://api.github.com/repos/nipun-roy/rabopnik-whatsapp-gateway/releases/assets/99' },
        ],
      }), { status: 200 });
    }

    if (target.endsWith('/releases/assets/99')) {
      return new Response(null, {
        status: 302,
        headers: { location: 'https://objects.githubusercontent.com/signed-zip-99' },
      });
    }

    if (target === 'https://objects.githubusercontent.com/signed-zip-99') {
      return new Response('PKZIPDATA', {
        status: 200,
        headers: { 'content-length': '9' },
      });
    }

    return new Response('Not Found', { status: 404 });
  });

  const env = {
    GITHUB_REPO: 'nipun-roy/rabopnik-whatsapp-gateway',
    GITHUB_TOKEN: 'secret_pat_value',
  };

  const manifestRes = await handler.fetch(new Request('https://rabopnik.workers.dev/manifest.json'), env);
  assert.equal(manifestRes.status, 200);
  assert.equal(manifestRes.headers.get('cache-control'), 'public, max-age=60');
  const manifest = await manifestRes.json();
  assert.equal(manifest.version, '1.2.3');
  assert.equal(manifest.zipUrl, 'https://rabopnik.workers.dev/download?v=1.2.3');
  assert.equal(JSON.stringify(manifest).includes('secret_pat_value'), false);

  const pageRes = await handler.fetch(
    new Request('https://rabopnik.workers.dev/', { headers: { Accept: 'text/html' } }),
    env,
  );
  assert.equal(pageRes.status, 200);
  assert.match(pageRes.headers.get('content-type'), /text\/html/i);
  const pageHtml = await pageRes.text();
  assert.match(pageHtml, /v1\.2\.3/);
  assert.match(pageHtml, /\/download\?v=1\.2\.3/);

  const dlRes = await handler.fetch(new Request('https://rabopnik.workers.dev/download'), env);
  assert.equal(dlRes.status, 200);
  assert.equal(dlRes.headers.get('content-type'), 'application/zip');
  assert.match(dlRes.headers.get('content-disposition'), /RABOPNIK-WhatsApp-Gateway-Setup\.zip/);
  assert.equal(await dlRes.text(), 'PKZIPDATA');

  const cdnReq = seenRequests.find((r) => r.url === 'https://objects.githubusercontent.com/signed-zip-99');
  assert.ok(cdnReq);
  assert.equal(cdnReq.headers.Authorization, undefined);
});

test('Cloudflare updater worker falls back to branch package.json when no release exists yet', async () => {
  const handler = createWorkerHandler(async (url) => {
    if (String(url).endsWith('/releases/latest')) {
      return new Response('Not Found', { status: 404 });
    }
    if (String(url).endsWith('/contents/package.json')) {
      return new Response(JSON.stringify({ version: '1.0.5' }), { status: 200 });
    }
    return new Response('Not Found', { status: 404 });
  });

  const res = await handler.fetch(
    new Request('https://rabopnik.workers.dev/manifest.json'),
    { GITHUB_REPO: 'nipun-roy/rabopnik-whatsapp-gateway', GITHUB_TOKEN: 'pat' },
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.source, 'github_branch');
  assert.equal(body.version, '1.0.5');
});
