// Minimal static file server for the dApp, rooted at this repo directory.
// Serves index.html at '/', correct mime types, rejects '..' path traversal,
// and only serves the allowlisted paths the page needs — the rest of the repo
// tree (src/, test/, research/, node_modules/) is not exposed, even in dev.
// Run via: bun run serve

const ROOT = import.meta.dir;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

function extname(path: string): string {
  const i = path.lastIndexOf('.');
  return i === -1 ? '' : path.slice(i).toLowerCase();
}

Bun.serve({
  port: 8000,
  async fetch(req) {
    const url = new URL(req.url);
    let path: string;
    try {
      path = decodeURIComponent(url.pathname);
    } catch {
      return new Response('Bad Request', { status: 400 }); // malformed percent-encoding
    }
    if (path === '/') path = '/index.html';
    // Reject any path that would escape the repo root.
    if (path.split('/').includes('..')) {
      return new Response('Forbidden', { status: 403 });
    }
    // Allowlist: the page, its stylesheet, and the built/vendored JS only.
    if (
      path !== '/index.html' &&
      path !== '/style.css' &&
      !path.startsWith('/dist/') &&
      !path.startsWith('/vendor/')
    ) {
      return new Response('Not Found', { status: 404 });
    }
    const file = Bun.file(ROOT + path);
    if (!(await file.exists())) {
      return new Response('Not Found', { status: 404 });
    }
    return new Response(file, {
      headers: { 'Content-Type': MIME[extname(path)] ?? 'application/octet-stream' },
    });
  },
});

console.log('Serving on http://localhost:8000');
