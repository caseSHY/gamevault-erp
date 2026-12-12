/**
 * 统一错误类型、错误码 → HTTP 状态码映射，以及 SQLite 约束错误的归一化。
 * 上层（http/respond、services、api）只依赖 AppError.code 输出稳定信封。
 */

const HTTP_STATUS = Object.freeze({
  E_VALIDATION: 400,
  E_NOT_FOUND: 404,
  E_METHOD_NOT_ALLOWED: 405,
  E_CONFLICT: 409,
  E_INVALID_STATE: 409,
  E_STOCK_INSUFFICIENT: 409,
  E_GAME_NOT_PLAYABLE: 409,
  E_MEMBER_BALANCE: 409,
  E_INTERNAL: 500,
});

/** 业务错误：携带稳定 code、可选 details 与对应 HTTP 状态。 */
export class AppError extends Error {
  /**
   * @param {string} code 错误码（如 E_VALIDATION）
   * @param {string} [message] 面向用户的中文消息
   * @param {unknown} [details] 结构化细节（可选）
   */
  constructor(code, message, details) {
    super(message ?? code);
    this.name = 'AppError';
    this.code = code;
    this.status = toHttpStatus(code);
    if (details !== undefined) this.details = details;
  }
}

/** 未知错误码一律 500，避免把内部错误码暴露成客户端可判断的语义。 */
export function toHttpStatus(code) {
  return HTTP_STATUS[code] ?? 500;
}

/** 404：资源不存在。 */
export function notFound(message = '资源不存在') {
  return new AppError('E_NOT_FOUND', message);
}

/** 409：唯一键 / 外键等数据冲突。 */
export function conflict(message = '数据冲突') {
  return new AppError('E_CONFLICT', message);
}

/** 409：当前状态不允许该操作。 */
export function invalidState(message = '当前状态不允许该操作') {
  return new AppError('E_INVALID_STATE', message);
}

/** 400：入参校验失败，details 至少包含 field。 */
export function validation(message = '参数不合法', details) {
  return new AppError('E_VALIDATION', message, details);
}

/**
 * 判断是否为 SQLite 约束错误。
 * node:sqlite 在 Node 26 用 code='ERR_SQLITE_ERROR' 统一包装，errcode 低 8 位
 * 19 = SQLITE_CONSTRAINT（UNIQUE/CHECK/FOREIGN KEY/NOT NULL 等）。
 */
export function isSqliteConstraint(err) {
  if (!err) return false;
  if (typeof err.errcode === 'number') return (err.errcode & 0xff) === 19;
  return typeof err.message === 'string' && err.message.includes('constraint failed');
}

/** 把任意异常归一化为 AppError；未知异常返回 500 且不携带堆栈。 */
export function toAppError(err) {
  if (err instanceof AppError) return err;
  if (isSqliteConstraint(err)) {
    return new AppError('E_CONFLICT', `数据约束冲突：${err.message ?? '未知约束'}`);
  }
  if (err && typeof err.code === 'string' && Object.hasOwn(HTTP_STATUS, err.code)) {
    return new AppError(err.code, err.message ?? err.code, err.details);
  }
  return new AppError('E_INTERNAL', '服务器内部错误');
}
