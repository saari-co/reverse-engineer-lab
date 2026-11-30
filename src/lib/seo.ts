export const SITE_ORIGIN = 'https://reverseengineerlab.com';
export const SITE_NAME = 'Reverse Engineer Lab';
const CANONICAL_HOSTS = ['reverseengineerlab.com', 'www.reverseengineerlab.com'];

export function canonicalRedirect(input: URL): URL | null {
  const hostname = input.hostname.toLowerCase().replace(/\.+$/, '');
  if (!CANONICAL_HOSTS.includes(hostname)) return null;
  const alreadyCanonical = hostname === 'reverseengineerlab.com'
    && input.hostname === 'reverseengineerlab.com'
    && input.protocol === 'https:'
    && input.port === ''
    && input.username === ''
    && input.password === '';
  if (alreadyCanonical) return null;
  const target = new URL(input.href);
  target.protocol = 'https:';
  target.hostname = 'reverseengineerlab.com';
  target.port = '';
  target.username = '';
  target.password = '';
  return target;
}

export function canonicalRedirectResponse(input: URL): Response | null {
  const target = canonicalRedirect(input);
  if (!target) return null;
  const headers = new Headers({
    Location: target.href,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
  });
  if (input.protocol === 'https:') headers.set('Strict-Transport-Security', 'max-age=31536000');
  return new Response(null, { status: 308, headers });
}
export function metaDescription(text: string, limit = 160): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (normalized.length <= limit) return normalized;
  const boundary = normalized.lastIndexOf(' ', limit - 1);
  return normalized.slice(0, boundary > 0 ? boundary : limit - 1).replace(/[ ,;:.-]+$/, '') + '…';
}
export function authorEntity(name: string) {
  return name.trim().toLowerCase() === SITE_NAME.toLowerCase()
    ? { '@type': 'Organization', '@id': SITE_ORIGIN + '/#organization', name: SITE_NAME, url: SITE_ORIGIN + '/about' }
    : { '@type': 'Person', name };
}
