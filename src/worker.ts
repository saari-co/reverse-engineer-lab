import handler, { createScheduledHandler, PluginBridge } from '@emdash-cms/cloudflare/worker';
import { canonicalRedirectResponse } from './lib/seo';
export { PluginBridge };
const fetch: NonNullable<typeof handler.fetch> = (request: Request, env: unknown, context: unknown) => {
  const redirect = canonicalRedirectResponse(new URL(request.url));
  if (redirect) return redirect;
  return handler.fetch!(request, env, context);
};
export default { ...handler, fetch, scheduled: createScheduledHandler() };
