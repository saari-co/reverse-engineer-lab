import { register } from 'node:module';
import { spawn } from 'node:child_process';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalOrigin } from '../src/lib/catalog.ts';
import { createPlugin } from '../src/lib/plugin.ts';
import { canonicalRedirect } from '../src/lib/seo.ts';
import { publicLink } from '../src/lib/validation.ts';

register(new URL('./helpers/resolve-astro-middleware.mjs', import.meta.url).href, {
  parentURL: import.meta.url,
});

const reviewId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

interface ReviewRecord {
  status: 'pending' | 'approving' | 'approved' | 'denied';
  contentId: string;
  createdAt?: string;
  data?: { links?: string[] };
  reason?: string;
  reviewedAt?: string;
}

interface StoredReview {
  value: ReviewRecord;
  revision: string;
}

function memoryStore(initial: ReviewRecord) {
  let revision = 'r0';
  let value = structuredClone(initial);
  let serial = 0;
  return {
    snapshot(): ReviewRecord {
      return structuredClone(value);
    },
    async getVersioned(): Promise<StoredReview> {
      return { value: structuredClone(value), revision };
    },
    async compareAndSet(_id: string, expected: string | null, next: ReviewRecord) {
      if (expected !== revision) return { applied: false as const };
      revision = `r${++serial}`;
      value = structuredClone(next);
      return { applied: true as const, revision };
    },
    async put(_id: string, next: ReviewRecord) {
      revision = `r${++serial}`;
      value = structuredClone(next);
    },
    async query() {
      return { items: [] as Array<{ id: string; data: ReviewRecord }>, hasMore: false };
    },
  };
}

interface AdminCtx {
  input: {
    type: 'form_submit';
    action_id: string;
    values: { decision: 'approve' | 'deny'; reason: string };
  };
  storage: { submissions: ReturnType<typeof memoryStore> };
  content: {
    getVersioned: (collection: string, id: string) => Promise<{ item: { status: string }; _rev: string } | null>;
    publish: (collection: string, id: string, options: { _rev: string }) => Promise<{ item: { status: string }; _rev: string }>;
  };
}

function adminHandler() {
  const plugin = createPlugin() as unknown as {
    routes: { admin: { handler: (ctx: AdminCtx) => Promise<{ toast?: { type: string; message: string } }> } };
  };
  return plugin.routes.admin.handler;
}

function reviewInput(decision: 'approve' | 'deny', reason = ''): AdminCtx['input'] {
  return { type: 'form_submit', action_id: `decide:${reviewId}`, values: { decision, reason } };
}

const pending: ReviewRecord = {
  status: 'pending',
  contentId: 'content-1',
  createdAt: '2026-01-01T00:00:00.000Z',
  data: { links: ['https://github.com/morluto/rea'] },
};

function withCredentials(value: string, username: string, password: string) {
  const url = new URL(value);
  url.username = username;
  url.password = password;
  return url;
}

function withCatalogOrigin(value: string | undefined, run: () => void) {
  const previous = process.env.CATALOG_ORIGIN;
  if (value === undefined) delete process.env.CATALOG_ORIGIN;
  else process.env.CATALOG_ORIGIN = value;
  try {
    run();
  } finally {
    if (previous === undefined) delete process.env.CATALOG_ORIGIN;
    else process.env.CATALOG_ORIGIN = previous;
  }
}

type Middleware = (ctx: { url: URL }, next: () => Promise<Response>) => Promise<Response>;

async function loadMiddleware(): Promise<Middleware> {
  const loaded = await import('../src/middleware.ts') as { onRequest: Middleware };
  return loaded.onRequest;
}

function listen(handler: (req: IncomingMessage, res: ServerResponse) => void) {
  const server = createServer((req, res) => {
    req.resume();
    handler(req, res);
  });
  server.listen(0, '127.0.0.1');
  return once(server, 'listening').then(() => {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('listener has no port');
    return {
      origin: `http://127.0.0.1:${address.port}`,
      close: () => new Promise<void>((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
      }),
    };
  });
}

function runVerify(origin: string) {
  return new Promise<{ code: number; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, ['bin/verify-site.mjs', origin], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    const timer = setTimeout(() => child.kill(), 8000);
    child.on('error', reject);
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, stderr });
    });
  });
}

test('public links reject trailing-dot local, reserved and metadata hosts', () => {
  for (const url of [
    'https://localhost.',
    'https://localhost...',
    'https://localhost%2e/secret',
    'https://foo.localhost.',
    'https://foo.local.',
    'https://foo.internal.',
    'https://foo.test.',
    'https://foo.example.',
    'https://foo.invalid.',
    'https://metadata.google.internal.',
    'https://metadata.google.internal%2E/computeMetadata/v1/',
  ]) assert.equal(publicLink(url), false, url);
  assert.equal(publicLink('https://github.com/morluto/rea'), true);
  assert.equal(publicLink('https://github.com./morluto/rea'), true);
  assert.equal(publicLink('https://example.com:443/docs'), true);
});

test('canonical redirects strip credentials, ports and trailing dots without looping', () => {
  assert.equal(canonicalRedirect(new URL('https://reverseengineerlab.com/a'))?.href ?? null, null);
  assert.equal(canonicalRedirect(new URL('https://reverseengineerlab.com:443/a'))?.href ?? null, null);
  assert.equal(canonicalRedirect(new URL('https://reverseengineerlab.com.attacker.test/a')), null);
  assert.equal(
    canonicalRedirect(withCredentials('http://www.reverseengineerlab.com/a?x=1#h', 'user', 'pass'))?.href,
    'https://reverseengineerlab.com/a?x=1#h',
  );
  assert.equal(
    canonicalRedirect(withCredentials('https://reverseengineerlab.com/secret', 'user', 'pass'))?.href,
    'https://reverseengineerlab.com/secret',
  );
  assert.equal(
    canonicalRedirect(new URL('http://reverseengineerlab.com./a?x=1'))?.href,
    'https://reverseengineerlab.com/a?x=1',
  );
  assert.equal(
    canonicalRedirect(new URL('https://www.reverseengineerlab.com.:8443/a'))?.href,
    'https://reverseengineerlab.com/a',
  );
});

test('catalog origin rejects local, address, metadata and trailing-dot values', () => {
  withCatalogOrigin(undefined, () => assert.equal(canonicalOrigin(), null));
  withCatalogOrigin('https://reverseengineerlab.com', () => {
    assert.equal(canonicalOrigin(), 'https://reverseengineerlab.com');
  });
  withCatalogOrigin('https://example.com:8443/', () => {
    assert.equal(canonicalOrigin(), 'https://example.com:8443');
  });
  for (const value of [
    'https://metadata.google.internal/',
    'https://localhost/',
    'https://127.0.0.1/',
    'https://[::1]/',
    'https://example.com./',
    'http://reverseengineerlab.com/',
  ]) {
    withCatalogOrigin(value, () => assert.throws(() => canonicalOrigin(), /HTTPS origin/));
  }
  withCatalogOrigin(withCredentials('https://reverseengineerlab.com/', 'user', 'pass').href, () => {
    assert.throws(() => canonicalOrigin(), /HTTPS origin/);
  });
});

test('middleware keeps admin nofollow ahead of query filters and canonicalizes unsafe URLs', async () => {
  const onRequest = await loadMiddleware();
  const admin = await onRequest(
    { url: new URL('https://reverseengineerlab.com/_emdash/admin?q=1') },
    async () => new Response('ok'),
  );
  assert.equal(admin.headers.get('x-robots-tag'), 'noindex, nofollow');
  const filteredAdmin = await onRequest(
    { url: new URL('https://reverseengineerlab.com/_emdash/review?type=pending') },
    async () => new Response('ok'),
  );
  assert.equal(filteredAdmin.headers.get('x-robots-tag'), 'noindex, nofollow');
  const submit = await onRequest(
    { url: new URL('https://reverseengineerlab.com/submit?q=1') },
    async () => new Response('ok'),
  );
  assert.equal(submit.headers.get('x-robots-tag'), 'noindex, follow');

  let called = false;
  const credentialed = await onRequest(
    { url: withCredentials('https://reverseengineerlab.com/a', 'user', 'pass') },
    async () => {
      called = true;
      return new Response('should not render');
    },
  );
  assert.equal(called, false);
  assert.equal(credentialed.status, 308);
  assert.equal(credentialed.headers.get('location'), 'https://reverseengineerlab.com/a');
  assert.equal(credentialed.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(credentialed.headers.get('strict-transport-security'), 'max-age=31536000');

  const dotted = await onRequest(
    { url: new URL('http://reverseengineerlab.com./a?x=1') },
    async () => new Response('should not render'),
  );
  assert.equal(dotted.status, 308);
  assert.equal(dotted.headers.get('location'), 'https://reverseengineerlab.com/a?x=1');
  assert.equal(dotted.headers.get('strict-transport-security'), null);
  assert.equal(dotted.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
});

test('missing submission content returns the review to pending instead of sticking in approving', async () => {
  for (const status of ['pending', 'approving'] as const) {
    const store = memoryStore({ ...pending, status });
    let published = 0;
    await adminHandler()({
      input: reviewInput('approve'),
      storage: { submissions: store },
      content: {
        async getVersioned() {
          return null;
        },
        async publish() {
          published += 1;
          return { item: { status: 'published' }, _rev: 'rev-2' };
        },
      },
    });
    assert.equal(store.snapshot().status, 'pending', status);
    assert.equal(published, 0, status);
  }
});

test('approval does not publish or resurrect a row that changed before publication', async () => {
  const store = memoryStore({ ...pending });
  let published = 0;
  await adminHandler()({
    input: reviewInput('approve'),
    storage: { submissions: store },
    content: {
      async getVersioned() {
        await store.put(reviewId, { ...store.snapshot(), status: 'denied', reason: 'concurrent' });
        return { item: { status: 'draft' }, _rev: 'rev-1' };
      },
      async publish() {
        published += 1;
        return { item: { status: 'published' }, _rev: 'rev-2' };
      },
    },
  });
  assert.equal(store.snapshot().status, 'denied');
  assert.equal(store.snapshot().reason, 'concurrent');
  assert.equal(published, 0);
});

test('a normal approval publishes once and denial of a pending row still records the reason', async () => {
  const approving = memoryStore({ ...pending });
  let published = 0;
  const approved = await adminHandler()({
    input: reviewInput('approve'),
    storage: { submissions: approving },
    content: {
      async getVersioned() {
        return { item: { status: 'draft' }, _rev: 'rev-1' };
      },
      async publish() {
        published += 1;
        return { item: { status: 'published' }, _rev: 'rev-2' };
      },
    },
  });
  assert.equal(approving.snapshot().status, 'approved');
  assert.equal(published, 1);
  assert.equal(approved.toast?.type, 'success');

  const denying = memoryStore({ ...pending });
  await adminHandler()({
    input: reviewInput('deny', 'Insufficient public evidence'),
    storage: { submissions: denying },
    content: {
      async getVersioned() {
        return null;
      },
      async publish() {
        throw new Error('deny must not publish');
      },
    },
  });
  assert.equal(denying.snapshot().status, 'denied');
  assert.equal(denying.snapshot().reason, 'Insufficient public evidence');

  const busy = memoryStore({ ...pending, status: 'approving' });
  const blocked = await adminHandler()({
    input: reviewInput('deny', 'stop'),
    storage: { submissions: busy },
    content: {
      async getVersioned() {
        return null;
      },
      async publish() {
        throw new Error('deny must not publish');
      },
    },
  });
  assert.equal(busy.snapshot().status, 'approving');
  assert.equal(blocked.toast?.type, 'error');
});

test('verify-site rejects masked redirects, off-origin sitemap URLs and cleartext access redirects', async () => {
  const masked = await listen((req, res) => {
    const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    if (path === '/') {
      res.writeHead(302, { Location: '/stolen' });
      res.end();
      return;
    }
    if (path === '/stolen') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<html data-content-source="emdash"></html>');
      return;
    }
    if (path === '/sitemap.xml') {
      res.writeHead(200, { 'content-type': 'application/xml' });
      res.end('<?xml version="1.0" encoding="UTF-8"?><urlset></urlset>');
      return;
    }
    if (path === '/robots.txt') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('User-agent: *\nDisallow: /\n');
      return;
    }
    if (path === '/_emdash/api/plugins/rea-catalog/admin') {
      res.writeHead(401);
      res.end('no');
      return;
    }
    res.writeHead(404);
    res.end('missing');
  });
  try {
    const result = await runVerify(masked.origin);
    assert.notEqual(result.code, 0, result.stderr);
  } finally {
    await masked.close();
  }

  const evil = await listen((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('off-origin');
  });
  const open = await listen((req, res) => {
    const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    if (path === '/') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<html data-content-source="emdash"></html>');
      return;
    }
    if (path === '/sitemap.xml') {
      res.writeHead(200, { 'content-type': 'application/xml' });
      res.end(`<?xml version="1.0" encoding="UTF-8"?><urlset><url><loc>${evil.origin}/pwn</loc></url></urlset>`);
      return;
    }
    if (path === '/robots.txt') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end(`Sitemap: ${evil.origin}/pwn\n`);
      return;
    }
    if (path === '/_emdash/api/plugins/rea-catalog/admin') {
      res.writeHead(401);
      res.end('no');
      return;
    }
    res.writeHead(404);
    res.end('missing');
  });
  try {
    const result = await runVerify(open.origin);
    assert.notEqual(result.code, 0, result.stderr);
  } finally {
    await open.close();
    await evil.close();
  }

  const cleartext = await listen((req, res) => {
    const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    if (path === '/') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<html data-content-source="emdash"></html>');
      return;
    }
    if (path === '/sitemap.xml') {
      res.writeHead(200, { 'content-type': 'application/xml' });
      res.end('<?xml version="1.0" encoding="UTF-8"?><urlset></urlset>');
      return;
    }
    if (path === '/robots.txt') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('User-agent: *\nDisallow: /\n');
      return;
    }
    if (path === '/_emdash/api/plugins/rea-catalog/admin') {
      res.writeHead(302, { Location: 'http://team.cloudflareaccess.com/cdn-cgi/access/login' });
      res.end();
      return;
    }
    res.writeHead(404);
    res.end('missing');
  });
  try {
    const result = await runVerify(cleartext.origin);
    assert.notEqual(result.code, 0, result.stderr);
  } finally {
    await cleartext.close();
  }
});

test('verify-site accepts a closed preview and a same-origin sitemap', async () => {
  const preview = await listen((req, res) => {
    const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    if (path === '/') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<html data-content-source="emdash"></html>');
      return;
    }
    if (path === '/sitemap.xml') {
      res.writeHead(200, { 'content-type': 'application/xml' });
      res.end('<?xml version="1.0" encoding="UTF-8"?><urlset></urlset>');
      return;
    }
    if (path === '/robots.txt') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('User-agent: *\nDisallow: /\n');
      return;
    }
    if (path === '/_emdash/api/plugins/rea-catalog/admin') {
      res.writeHead(401);
      res.end('no');
      return;
    }
    res.writeHead(404);
    res.end('missing');
  });
  let catalogHost = '';
  const catalog = await listen((req, res) => {
    const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    if (path === '/') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<html data-content-source="emdash"></html>');
      return;
    }
    if (path === '/sitemap.xml') {
      res.writeHead(200, { 'content-type': 'application/xml' });
      res.end(`<?xml version="1.0" encoding="UTF-8"?><urlset><url><loc>${catalogHost}/</loc></url></urlset>`);
      return;
    }
    if (path === '/robots.txt') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end(`User-agent: *\nDisallow: /_emdash/\nSitemap: ${catalogHost}/sitemap.xml\n`);
      return;
    }
    if (path === '/_emdash/api/plugins/rea-catalog/admin') {
      res.writeHead(403);
      res.end('no');
      return;
    }
    res.writeHead(404);
    res.end('missing');
  });
  catalogHost = catalog.origin;
  try {
    const closed = await runVerify(preview.origin);
    assert.equal(closed.code, 0, closed.stderr);
    const indexed = await runVerify(catalog.origin);
    assert.equal(indexed.code, 0, indexed.stderr);
  } finally {
    await preview.close();
    await catalog.close();
  }
});
