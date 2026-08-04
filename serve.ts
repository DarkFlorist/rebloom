// Minimal static file server for the dApp, rooted at the app/ folder (the distributable web root).
// Serves index.html at '/', correct mime types, and rejects '..' path traversal. Everything inside app/ is publishable by design — including src/*.ts, which the dist/*.js.map sourcemaps reference (serving TS sources aids production debugging) — so no allowlist is needed; the rest of the repo tree (test/, research/, node_modules/) lives outside app/ and is not exposed, even in dev.
// Run via: bun run serve

const ROOT = import.meta.dir + '/app';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ts': 'text/plain; charset=utf-8',
};

function extname(path: string): string {
  const i = path.lastIndexOf('.');
  return i === -1 ? '' : path.slice(i).toLowerCase();
}

Bun.serve({
  port: 80,
  async fetch(req) {
    const url = new URL(req.url);
    let path: string;
    try {
      path = decodeURIComponent(url.pathname);
    } catch {
      return new Response('Bad Request', { status: 400 }); // malformed percent-encoding
    }
    if (path === '/') path = '/index.html';
    // Reject any path that would escape the app/ root.
    if (path.split('/').includes('..')) {
      return new Response('Forbidden', { status: 403 });
    }
    const file = Bun.file(ROOT + path);
    if (!(await file.exists())) {
      return new Response('Not Found', { status: 404 });
    }
    return new Response(file, { headers: { 'Content-Type': MIME[extname(path)] ?? 'application/octet-stream' } });
  },
});

console.log('Serving on http://localhost');
