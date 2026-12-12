/**
 * 统一 HTTP 响应信封：成功 {ok:true,data}，失败 {ok:false,error:{code,message,details?}}。
 */
import { toAppError } from '../lib/errors.js';

function sendJson(res, status, payload) {
  if (res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Length', Buffer.byteLength(body));
  res.end(body);
}

/** 成功响应；data 缺省时输出 null，保证信封字段稳定。 */
export function ok(res, data, status = 200) {
  sendJson(res, status, { ok: true, data: data === undefined ? null : data });
}

/** 失败响应：未知错误按 500 处理，不输出堆栈。 */
export function fail(res, err) {
  const appError = toAppError(err);
  const error = { code: appError.code, message: appError.message };
  if (appError.details !== undefined) error.details = appError.details;
  sendJson(res, appError.status, { ok: false, error });
}
