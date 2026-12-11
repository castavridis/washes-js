#!/usr/bin/env node
// Zero-dependency static file server for the washes site.
//   node serve.mjs [port]        (default 8000)
// Serves the repo root so every demo/showcase/lab page and the engine
// dist build resolve at their normal relative paths.

import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { join, normalize, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const PORT = Number(process.argv[2]) || 8000;

const MIME = {
  '.html':'text/html', '.js':'text/javascript', '.mjs':'text/javascript',
  '.cjs':'text/javascript', '.css':'text/css', '.json':'application/json',
  '.svg':'image/svg+xml', '.png':'image/png', '.jpg':'image/jpeg',
  '.jpeg':'image/jpeg', '.gif':'image/gif', '.webp':'image/webp',
  '.ico':'image/x-icon', '.woff':'font/woff', '.woff2':'font/woff2',
  '.ttf':'font/ttf', '.frag':'text/plain', '.map':'application/json',
};

const server = createServer(async (req, res) => {
  try {
    let path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    // Resolve against ROOT and refuse anything that escapes it.
    let full = normalize(join(ROOT, path));
    if (!full.startsWith(ROOT)) { res.writeHead(403).end('Forbidden'); return; }

    let info = await stat(full).catch(() => null);
    if (info && info.isDirectory()) {
      // A directory URL must carry its trailing slash, or the page's own
      // relative URLs (./fx.js, ../support.js) resolve one level too high
      // and 404. Redirect like every standard static server.
      if (!path.endsWith('/')) { res.writeHead(301, { Location: path + '/' }).end(); return; }
      full = join(full, 'index.html'); info = await stat(full).catch(() => null);
    }
    if (!info) { res.writeHead(404).end('Not found: ' + path); return; }

    const body = await readFile(full);
    res.writeHead(200, {
      'Content-Type': MIME[extname(full).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    }).end(body);
  } catch (err) {
    res.writeHead(500).end('Server error: ' + err.message);
  }
});

server.listen(PORT, () => {
  const base = 'http://localhost:' + PORT;
  console.log('washes site → ' + base);
  console.log('  marbling lab : ' + base + '/showcase/labs/washes-marbling.html');
  console.log('  playground   : ' + base + '/demos/playground.html');
  console.log('  home         : ' + base + '/');
  console.log('Ctrl+C to stop.');
});
