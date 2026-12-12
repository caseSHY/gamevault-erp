/**
 * 极简路由：按路径段匹配，支持 `:param`；尾斜杠归一化，query 由调用方解析。
 */
import { AppError } from '../lib/errors.js';

/** 归一化路径：去掉 query/hash、补前导斜杠、去掉尾斜杠（根路径除外）。 */
function normalizePath(input) {
  if (typeof input !== 'string' || input === '') return '/';
  let pathname = input;
  const queryIndex = pathname.indexOf('?');
  if (queryIndex >= 0) pathname = pathname.slice(0, queryIndex);
  const hashIndex = pathname.indexOf('#');
  if (hashIndex >= 0) pathname = pathname.slice(0, hashIndex);
  if (!pathname.startsWith('/')) pathname = `/${pathname}`;
  if (pathname.length > 1) pathname = pathname.replace(/\/+$/, '') || '/';
  return pathname;
}

function splitSegments(pathname) {
  const normalized = normalizePath(pathname);
  return normalized === '/' ? [] : normalized.slice(1).split('/');
}

function compileRoute(route) {
  if (
    !route ||
    typeof route.method !== 'string' ||
    typeof route.path !== 'string' ||
    typeof route.handler !== 'function'
  ) {
    throw new AppError('E_VALIDATION', '路由定义不合法');
  }
  const segments = splitSegments(route.path).map((segment) =>
    segment.startsWith(':')
      ? { param: segment.slice(1), literal: null }
      : { param: null, literal: segment },
  );
  return {
    method: route.method.toUpperCase(),
    path: normalizePath(route.path),
    segments,
    handler: route.handler,
  };
}

/**
 * 创建路由器。
 * @param {Array<{method:string,path:string,handler:Function}>} routes
 * @returns {{ match(method:string, pathname:string): {handler?:Function, params?:Record<string,string>, error?:string} }}
 */
export function createRouter(routes = []) {
  if (!Array.isArray(routes)) throw new AppError('E_VALIDATION', 'routes 必须为数组');
  const compiled = routes.map(compileRoute);

  function match(method, pathname) {
    const requestedMethod = String(method ?? 'GET').toUpperCase();
    const requestedSegments = splitSegments(pathname);
    let pathMatched = false;

    for (const route of compiled) {
      if (route.segments.length !== requestedSegments.length) continue;
      const params = {};
      let matched = true;
      for (let index = 0; index < route.segments.length; index += 1) {
        const routeSegment = route.segments[index];
        const requestedSegment = requestedSegments[index];
        if (routeSegment.param !== null) {
          if (requestedSegment === '') {
            matched = false;
            break;
          }
          try {
            params[routeSegment.param] = decodeURIComponent(requestedSegment);
          } catch {
            params[routeSegment.param] = requestedSegment;
          }
        } else if (routeSegment.literal !== requestedSegment) {
          matched = false;
          break;
        }
      }
      if (!matched) continue;
      pathMatched = true;
      if (route.method === requestedMethod) return { handler: route.handler, params };
    }

    if (pathMatched) return { error: 'E_METHOD_NOT_ALLOWED' };
    return { error: 'E_NOT_FOUND' };
  }

  return { match };
}
