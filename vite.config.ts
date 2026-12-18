import { defineConfig, type Plugin } from 'vite';
import { handleWinds } from './server/winds.ts';

/** Serves /api/winds during local development, the way the Cloudflare function does in production. */
function localWinds(): Plugin {
  const kept = new Map<string, ArrayBuffer>();
  return {
    name: 'local-winds',
    configureServer(server) {
      server.middlewares.use('/api/winds', (req, res) => {
        const request = new Request(new URL(req.originalUrl ?? '/', 'http://localhost'), { method: req.method ?? 'GET' });
        handleWinds(request, {
          fetch,
          now: Date.now,
          cache: { get: async (key) => kept.get(key), put: async (key, body) => void kept.set(key, body) },
        })
          .then(async (response) => {
            res.writeHead(response.status, Object.fromEntries(response.headers));
            res.end(await response.text());
          })
          .catch(() => res.writeHead(500).end());
      });
    },
  };
}

const pages = ['index', 'guide', 'faq', 'disclaimer', 'terms', 'privacy'];

export default defineConfig({
  plugins: [localWinds()],
  build: { rollupOptions: { input: pages.map((page) => `${page}.html`) } },
});
