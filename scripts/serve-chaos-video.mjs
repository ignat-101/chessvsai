// Small standalone preview for the film. Byte ranges are required for Safari/QuickTime seeking.
import http from 'node:http';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../brand/chaos-site');
const files = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/video.mp4', ['video.mp4', 'video/mp4']],
  ['/video-mac.mov', ['video-mac.mov', 'video/quicktime']],
  ['/poster.jpg', ['poster.jpg', 'image/jpeg']],
]);
const port = Number(process.env.PORT || 3010);
http.createServer(async (req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { Allow: 'GET, HEAD' }).end(); return; }
  let pathname;
  try { pathname = decodeURIComponent(new URL(req.url, 'http://preview').pathname); } catch { res.writeHead(400).end(); return; }
  const item = files.get(pathname);
  if (!item) { res.writeHead(404).end(); return; }
  const file = path.join(root, item[0]);
  let info;
  try { info = await stat(file); } catch { res.writeHead(404).end(); return; }
  const headers = { 'Content-Type': item[1], 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' };
  let start = 0, end = info.size - 1, status = 200;
  if (req.headers.range) {
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
    if (!range || (!range[1] && !range[2])) { res.writeHead(416, { ...headers, 'Content-Range': `bytes */${info.size}` }).end(); return; }
    if (!range[1]) { const suffix = Number(range[2]); start = Math.max(0, info.size - suffix); }
    else { start = Number(range[1]); if (range[2]) end = Math.min(Number(range[2]), end); }
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= info.size) { res.writeHead(416, { ...headers, 'Content-Range': `bytes */${info.size}` }).end(); return; }
    status = 206; headers['Content-Range'] = `bytes ${start}-${end}/${info.size}`;
  }
  headers['Content-Length'] = end - start + 1;
  res.writeHead(status, headers);
  if (req.method === 'HEAD') { res.end(); return; }
  createReadStream(file, { start, end }).on('error', () => res.destroy()).pipe(res);
}).listen(port, '0.0.0.0', () => console.log(`Video website listening on port ${port}`));
