/** Cloudflare Pages Function: /api/winds. The logic lives in server/winds.ts so it can run in tests and local dev. */
import { handleWinds } from '../../server/winds.ts';

interface Context {
  request: Request;
  waitUntil(promise: Promise<unknown>): void;
}

const KEEP_SECONDS = 6 * 3600;

export const onRequest = (context: Context): Promise<Response> => {
  const store = (caches as unknown as { default: Cache }).default;
  const keyUrl = (key: string) => new URL(`/__noaa/${encodeURIComponent(key)}`, context.request.url).toString();
  return handleWinds(context.request, {
    fetch: (input, init) => fetch(input, init),
    now: Date.now,
    cache: {
      get: async (key) => (await store.match(keyUrl(key)))?.arrayBuffer(),
      put: async (key, body) => {
        const response = new Response(body, { headers: { 'cache-control': `public, max-age=${KEEP_SECONDS}` } });
        context.waitUntil(store.put(keyUrl(key), response).catch(() => undefined));
      },
    },
  });
};
