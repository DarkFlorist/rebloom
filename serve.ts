// Minimal static file server for the dApp, rooted at this repo directory.
// Serves index.html at '/', correct mime types, rejects '..' path traversal.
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
    let path = decodeURIComponent(url.pathname);
    if (path === '/') path = '/index.html';
    // Reject any path that would escape the repo root.
    if (path.split('/').includes('..')) {
      return new Response('Forbidden', { status: 403 });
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
