import assert from 'node:assert/strict';

const origin = new URL(process.argv[2] || 'http://127.0.0.1:4324').origin;
const namedEntities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decodeXml(value) {
  return value.replace(/&#x([0-9a-f]+);|&#(\d+);|&(amp|lt|gt|quot|apos);/gi, (entity, hex, decimal, name) => {
    if (hex) return String.fromCodePoint(Number.parseInt(hex, 16));
    if (decimal) return String.fromCodePoint(Number.parseInt(decimal, 10));
    return namedEntities[name.toLowerCase()];
  });
}

function sameOrigin(value) {
  const url = new URL(value, origin);
  if (url.origin !== origin || url.username || url.password) return null;
  return url;
}

const queue = ['/'];
const seen = new Set();
while (queue.length) {
  const path = queue.shift();
  if (seen.has(path)) continue;
  seen.add(path);
  assert(path.startsWith('/') && !path.includes('\\') && !/[\r\n]/.test(path), path);
  assert(!/%2f/i.test(path), path);
  const target = sameOrigin(path);
  assert(target, path);
  const response = await fetch(target, { redirect: 'manual' });
  assert.equal(response.status, 200, path);
  const html = await response.text();
  assert(!html.includes('There is no page at this address'), path);
  if (path === '/') assert(html.includes('data-content-source="emdash"'), path);
  for (const match of html.matchAll(/href="([^"]+)"/g)) {
    const raw = match[1].replaceAll('&amp;', '&');
    if (raw.startsWith('#')) continue;
    const linked = new URL(raw, origin);
    if (linked.origin !== origin || linked.pathname.startsWith('/_emdash') || linked.pathname.startsWith('/_astro')) continue;
    queue.push(linked.pathname + linked.search);
  }
}

const admin = await fetch(new URL('/_emdash/api/plugins/rea-catalog/admin', origin), {
  method: 'POST',
  redirect: 'manual',
  headers: { 'Content-Type': 'application/json', 'X-EmDash-Request': '1' },
  body: JSON.stringify({ type: 'page_load', page: '/review' }),
});
const adminLocation = admin.headers.get('location');
const adminUrl = admin.status === 302 && adminLocation ? new URL(adminLocation, origin) : null;
const adminProtected = [401, 403].includes(admin.status) || Boolean(
  adminUrl && adminUrl.protocol === 'https:' && !adminUrl.username && !adminUrl.password &&
  adminUrl.hostname.endsWith('.cloudflareaccess.com') && !adminUrl.hostname.endsWith('.'),
);
assert(adminProtected, `anonymous admin status ${admin.status}`);
await admin.body?.cancel();

const sitemapResponse = await fetch(new URL('/sitemap.xml', origin), { redirect: 'manual' });
assert.equal(sitemapResponse.status, 200);
const xml = await sitemapResponse.text();
const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => decodeXml(match[1].trim()));
for (const value of locs) {
  assert(!/%2f/i.test(value), value);
  const loc = sameOrigin(value);
  assert(loc, `off-origin sitemap loc ${value}`);
  const page = await fetch(loc, { redirect: 'manual' });
  assert.equal(page.status, 200, value);
  await page.body?.cancel();
}

const robotsResponse = await fetch(new URL('/robots.txt', origin), { redirect: 'manual' });
assert.equal(robotsResponse.status, 200);
const robots = await robotsResponse.text();
const sitemapLines = [...robots.matchAll(/^Sitemap:\s*(\S+)\s*$/gm)].map((match) => match[1]);
for (const value of sitemapLines) {
  const listed = sameOrigin(value);
  assert(listed, `off-origin robots sitemap ${value}`);
  assert.equal(listed.pathname, '/sitemap.xml', value);
  assert.equal(listed.search, '');
  assert.equal(listed.hash, '');
}
const closed = robots.includes('Disallow: /\n') || robots.endsWith('Disallow: /');
if (closed) {
  assert.equal(sitemapLines.length, 0);
  assert.equal(locs.length, 0);
} else {
  assert.equal(sitemapLines.length, 1);
  assert.equal(sitemapLines[0], `${origin}/sitemap.xml`);
  assert(robots.includes('Disallow: /_emdash/'));
  assert(locs.length > 0);
}

console.log(JSON.stringify({ passed: true, origin, routes: [...seen], anonymousAdmin: admin.status, sitemap: true, robots: true }, null, 2));
