/**
 * 静态文件：根路径、MIME、缓存头、目录穿越 404、GET/HEAD 限制。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { serveStatic } from '../../server/http/static.js';

const HOME_HTML = '<!doctype html><h1>GameVault</h1>';
const APP_JS = 'export const answer = 42;';
const APP_CSS = 'body { margin: 0; }';

/** 用原始 req.url 发请求，避免 fetch/URL 自动归一化掉 .. */
function rawRequest(port, rawPath, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: rawPath, method },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () =>
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        );
      },
    );
    req.on('error', reject);
    req.end();
  });
}

async function startStaticServer(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'gamevault-static-'));
  mkdirSync(path.join(root, 'js'), { recursive: true });
  mkdirSync(path.join(root, 'css'), { recursive: true });
  writeFileSync(path.join(root, 'index.html'), HOME_HTML);
  writeFileSync(path.join(root, 'js', 'app.js'), APP_JS);
  writeFileSync(path.join(root, 'css', 'app.css'), APP_CSS);
  writeFileSync(path.join(root, 'secret.txt'), 'TOP SECRET');

  const server = http.createServer((req, res) => {
    // 与真实 app 相同：pathname 直接取 req.url（不经过 URL 归一化）
    const pathname = req.url.split('?')[0];
    if (!serveStatic(req, res, { root, pathname })) {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end('not found');
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    rmSync(root, { recursive: true, force: true });
  });
  return { port, root };
}

test('GET / 返回 index.html，带 no-store 与 html MIME', async (t) => {
  const { port } = await startStaticServer(t);
  const res = await rawRequest(port, '/');
  assert.equal(res.status, 200);
  assert.equal(res.body, HOME_HTML);
  assert.match(res.headers['content-type'], /text\/html/);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
});

test('GET /js/app.js 返回 JS MIME，/css/app.css 返回 CSS MIME', async (t) => {
  const { port } = await startStaticServer(t);

  const js = await rawRequest(port, '/js/app.js');
  assert.equal(js.status, 200);
  assert.equal(js.body, APP_JS);
  assert.match(js.headers['content-type'], /text\/javascript/);
  assert.equal(js.headers['cache-control'], 'no-store');

  const css = await rawRequest(port, '/css/app.css');
  assert.equal(css.status, 200);
  assert.equal(css.body, APP_CSS);
  assert.match(css.headers['content-type'], /text\/css/);
});

test('GET /missing.js 未命中由调用方返回 404', async (t) => {
  const { port } = await startStaticServer(t);
  const res = await rawRequest(port, '/missing.js');
  assert.equal(res.status, 404);
  assert.equal(res.body, 'not found');
});

test('目录穿越（明文/编码/反斜杠）返回 404，不泄露 secret.txt', async (t) => {
  const { port } = await startStaticServer(t);
  for (const rawPath of [
    '/../secret.txt',
    '/%2e%2e/secret.txt',
    '/..%2Fsecret.txt',
    '/js/../../secret.txt',
    '/%2e%2e%2fsecret.txt',
    '/..\\secret.txt',
  ]) {
    const res = await rawRequest(port, rawPath);
    assert.equal(res.status, 404, `路径 ${rawPath} 应 404`);
    assert.equal(res.body.includes('TOP SECRET'), false, `路径 ${rawPath} 不应泄露文件`);
  }
});

test('目录请求未命中（由调用方 404）', async (t) => {
  const { port } = await startStaticServer(t);
  const res = await rawRequest(port, '/js/');
  assert.equal(res.status, 404);
});

test('HEAD 返回头部但无响应体', async (t) => {
  const { port } = await startStaticServer(t);
  const res = await rawRequest(port, '/', 'HEAD');
  assert.equal(res.status, 200);
  assert.equal(res.body, '');
  assert.equal(Number(res.headers['content-length']), Buffer.byteLength(HOME_HTML));
});

test('非 GET/HEAD 方法不处理静态文件', async (t) => {
  const { port } = await startStaticServer(t);
  const res = await rawRequest(port, '/index.html', 'POST');
  assert.equal(res.status, 404);
});

test('serveStatic：缺少 root 或方法不支持时返回 false', () => {
  assert.equal(serveStatic({ method: 'GET' }, {}, { pathname: '/' }), false);
  assert.equal(serveStatic({ method: 'POST' }, {}, { root: '/tmp', pathname: '/' }), false);
});
