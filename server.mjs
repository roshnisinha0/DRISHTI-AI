import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PUBLIC_DIR = path.join(__dirname, 'public');
const TRANSFORMERS_DIST_DIR = path.join(
  __dirname,
  'node_modules',
  '@huggingface',
  'transformers',
  'dist'
);
const ORT_DIST_DIR = path.join(__dirname, 'node_modules', 'onnxruntime-web', 'dist');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

async function resolveRequestPath(urlPath) {
  const cleanUrl = decodeURIComponent(urlPath.split('?')[0]);
  if (cleanUrl.startsWith('/vendor/transformers/')) {
    const rel = cleanUrl.replace('/vendor/transformers/', '');
    for (const baseDir of [TRANSFORMERS_DIST_DIR, ORT_DIST_DIR]) {
      const resolved = path.resolve(baseDir, rel);
      if (!resolved.startsWith(baseDir)) continue;
      const stat = await fs.stat(resolved).catch(() => null);
      if (stat && stat.isFile()) return resolved;
    }
    return null;
  }

  const relPublic = cleanUrl === '/' ? 'index.html' : cleanUrl.replace(/^\/+/, '');
  const resolved = path.resolve(PUBLIC_DIR, relPublic);
  if (!resolved.startsWith(PUBLIC_DIR)) return null;
  return resolved;
}

export function createServer() {
  return http.createServer(async (req, res) => {
    try {
      const targetPath = await resolveRequestPath(req.url || '/');
      if (!targetPath) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }

      const stat = await fs.stat(targetPath).catch(() => null);
      if (!stat || !stat.isFile()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
      }

      const ext = path.extname(targetPath).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      const data = await fs.readFile(targetPath);

      res.writeHead(200, {
        'Content-Type': contentType,
        'Cache-Control': ext === '.wasm' ? 'public, max-age=86400' : 'no-cache',
      });
      res.end(data);
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(`Server error: ${err.message}`);
    }
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  const port = Number(process.env.PORT) || 8080;
  const host = process.env.HOST || '127.0.0.1';
  const server = createServer();
  server.listen(port, host, () => {
    console.log(`Drishti AI server running at http://${host}:${port}`);
    console.log('Camera & Web Speech API work directly on localhost.');
  });
}
