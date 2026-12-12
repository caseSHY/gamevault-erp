/**
 * 静态文件服务：仅 GET/HEAD，根路径映射到 index.html，阻断目录穿越。
 */
import { createReadStream, statSync } from 'node:fs';
import path from 'node:path';

const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
});

const NOT_FOUND_BODY = 'Not Found';

function respondNotFound(res) {
  if (res.writableEnded) return true;
  res.statusCode = 404;
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Content-Length', Buffer.byteLength(NOT_FOUND_BODY));
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(NOT_FOUND_BODY);
  return true;
}

/**
 * 提供静态文件。
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {{root:string, pathname?:string}} options
 * @returns {boolean} true 表示已处理（含 404），false 表示未命中且未响应
 */
export function serveStatic(req, res, { root, pathname = '/' } = {}) {
  if (!root) return false;
  const method = String(req?.method ?? 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') return false;

  const rawPathname = String(pathname ?? '/');
  const withoutQuery = rawPathname.split('?')[0];

  let decoded;
  try {
    decoded = decodeURIComponent(withoutQuery || '/');
  } catch {
    return respondNotFound(res);
  }
  // 目录穿越：解码后仍含 ..、反斜杠或 NUL 一律 404
  if (decoded.includes('\0') || decoded.includes('\\')) return respondNotFound(res);
  const segments = decoded.split('/').filter((segment) => segment !== '' && segment !== '.');
  if (segments.some((segment) => segment === '..')) return respondNotFound(res);

  const rootDir = path.resolve(root);
  const relativePath = segments.length === 0 ? 'index.html' : segments.join(path.sep);
  const filePath = path.resolve(rootDir, relativePath);
  if (filePath !== rootDir && !filePath.startsWith(rootDir + path.sep)) {
    return respondNotFound(res);
  }

  let stats;
  try {
    stats = statSync(filePath);
  } catch {
    return false;
  }
  if (!stats.isFile()) return false;

  res.statusCode = 200;
  res.setHeader('Content-Type', MIME_TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream');
  res.setHeader('Content-Length', stats.size);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (method === 'HEAD') {
    res.end();
    return true;
  }

  const stream = createReadStream(filePath);
  stream.on('error', () => {
    if (!res.headersSent) respondNotFound(res);
    else res.destroy();
  });
  stream.pipe(res);
  return true;
}
