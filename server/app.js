/**
 * HTTP 组合层：/api/* → 路由表；其他路径 → web/ 静态文件。
 * `createApp({db, webRoot})` 返回未监听的 http.Server（main.js 或测试负责 listen）。
 *
 * 请求信封：成功 {ok:true,data}；失败 {ok:false,error:{code,message,details?}}。
 */
import http from 'node:http';
import { buildRouter } from './api/index.js';
import { fail, ok } from './http/respond.js';
import { serveStatic } from './http/static.js';
import { AppError, notFound, validation } from './lib/errors.js';
import { readJsonBody } from './lib/http.js';

const BODY_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const NOT_FOUND_TEXT = 'Not Found';

/** URLSearchParams → 普通对象（同名参数取最后一个值）。 */
function queryObject(searchParams) {
  const query = {};
  for (const [key, value] of searchParams) query[key] = value;
  return query;
}

/** API 路径判定：`/api` 与 `/api/...` 都走路由表。 */
function isApiPath(pathname) {
  return pathname === '/api' || pathname.startsWith('/api/');
}

/** 非 API 静态资源未命中：纯文本 404（不抛异常）。 */
function respondNotFoundText(res) {
  if (res.writableEnded) return;
  res.statusCode = 404;
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Content-Length', Buffer.byteLength(NOT_FOUND_TEXT));
  res.setHeader('Cache-Control', 'no-store');
  res.end(NOT_FOUND_TEXT);
}

/** 统一 API 处理：解析 query/body/actor → 路由匹配 → 调用 handler → 信封输出。 */
async function handleApi(req, res, { db, router, url, pathname }) {
  const method = String(req.method ?? 'GET').toUpperCase();
  try {
    const query = queryObject(url.searchParams);

    let body = {};
    if (BODY_METHODS.has(method)) body = await readJsonBody(req);
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      throw validation('请求体必须是 JSON 对象', { field: 'body' });
    }

    const headerOperator = req.headers['x-operator'];
    const fallbackOperator = Array.isArray(headerOperator) ? headerOperator[0] : headerOperator;
    const actor = body.operator ?? fallbackOperator ?? '店长';

    const matched = router.match(method, pathname);
    if (matched.error === 'E_NOT_FOUND') throw notFound(`接口不存在：${method} ${pathname}`);
    if (matched.error === 'E_METHOD_NOT_ALLOWED') {
      throw new AppError('E_METHOD_NOT_ALLOWED', `方法不允许：${method} ${pathname}`);
    }

    const data = await matched.handler({
      req,
      res,
      params: matched.params ?? {},
      query,
      body,
      db,
      actor,
      method,
      path: pathname,
    });
    // CSV 等 handler 已自行结束响应（writableEnded），不再包 JSON 信封。
    if (!res.writableEnded) ok(res, data);
  } catch (err) {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    if (err instanceof AppError) {
      fail(res, err);
      return;
    }
    // 未知错误：记录到服务端日志，对客户端只返回 E_INTERNAL（不泄露堆栈）。
    console.error('[api] 未处理的错误：', err);
    fail(res, err);
  }
}

/**
 * 创建（但未监听）HTTP 服务。
 * @param {{db: import('node:sqlite').DatabaseSync, webRoot?: string}} options
 * @returns {import('node:http').Server}
 */
export function createApp({ db, webRoot } = {}) {
  if (!db) throw validation('createApp 需要 db', { field: 'db' });
  const router = buildRouter(db);

  return http.createServer(async (req, res) => {
    let url;
    try {
      url = new URL(req.url ?? '/', 'http://localhost');
    } catch {
      fail(res, validation('请求 URL 不合法'));
      return;
    }

    const pathname = url.pathname;
    if (isApiPath(pathname)) {
      await handleApi(req, res, { db, router, url, pathname });
      return;
    }

    // 静态资源：`/` → webRoot/index.html；web 目录缺失时返回文本 404，不抛异常。
    if (!serveStatic(req, res, { root: webRoot, pathname })) respondNotFoundText(res);
  });
}
