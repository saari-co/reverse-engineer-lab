import { defineMiddleware } from 'astro:middleware';
import { canonicalRedirectResponse } from './lib/seo';
export const onRequest = defineMiddleware(async (ctx, next) => {
  const redirect = canonicalRedirectResponse(ctx.url);
  if (redirect) return redirect;
  const response = await next();
  response.headers.set('X-Content-Type-Options', 'nosniff');
  response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  if (ctx.url.protocol === 'https:') response.headers.set('Strict-Transport-Security', 'max-age=31536000');
  if (ctx.url.pathname === '/submit' || ctx.url.searchParams.has('q') || ctx.url.searchParams.has('type')) response.headers.set('X-Robots-Tag', 'noindex, follow');
  if (ctx.url.pathname.startsWith('/_emdash')) response.headers.set('X-Robots-Tag', 'noindex, nofollow');
  return response;
});
