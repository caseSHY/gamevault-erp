/**
 * repo 内部辅助：行对象归一化、动态增删改、SQLite 约束错误 → AppError。
 * 这些不是跨节点公共契约，仅供 server/db/repos/*.js 使用。
 */
import { AppError, conflict, isSqliteConstraint } from '../../lib/errors.js';

/** 把 node:sqlite 的 null-prototype 行对象转成普通对象（可 JSON、可 deepEqual）。 */
export function plainRow(row) {
  if (row === undefined || row === null) return row;
  const result = {};
  for (const key of Object.keys(row)) {
    const value = row[key];
    result[key] = typeof value === 'bigint' ? Number(value) : value;
  }
  return result;
}

/** 批量归一化。 */
export function plainRows(list) {
  return list.map((row) => plainRow(row));
}

/** 绑定参数归一化：boolean → 0/1，undefined → null。 */
export function dbValue(value) {
  if (value === true) return 1;
  if (value === false) return 0;
  if (value === undefined) return null;
  return value;
}

// 常见唯一键冲突的中文提示（表.列 → message），兜底使用原始 SQLite 消息。
const UNIQUE_MESSAGES = [
  [/UNIQUE constraint failed: room\.name/, '房间名称已存在'],
  [/UNIQUE constraint failed: service\.name/, '服务名称已存在'],
  [/UNIQUE constraint failed: product\.name/, '商品名称已存在'],
  [/UNIQUE constraint failed: game\.title, game\.platform/, '同名同平台的游戏已存在'],
  [/UNIQUE constraint failed: game_stock\.game_id, game_stock\.edition/, '该游戏版本库存已存在'],
  [/UNIQUE constraint failed: game_account\.account_email/, '账号邮箱已存在'],
  [/UNIQUE constraint failed: account_game\.account_id, account_game\.game_id/, '该账号已拥有此游戏授权'],
  [/UNIQUE constraint failed: console\.code/, '主机编号已存在'],
  [/UNIQUE constraint failed: member\.phone/, '手机号已存在'],
  [/UNIQUE constraint failed: orders\.order_no/, '订单号已存在'],
  [/UNIQUE constraint failed: shift\.status/, '已有未关闭的班次'],
  [/UNIQUE constraint failed: console_account\.console_id/, '该主机已有生效的账号绑定'],
  [/UNIQUE constraint failed: console_account\.account_id/, '该账号已绑定到其他主机'],
  [/UNIQUE constraint failed: store\.id/, '店铺信息已存在'],
];

/** 把 SQLite 约束错误翻译成 AppError(E_CONFLICT)；非约束错误原样返回。 */
export function toRepoError(err) {
  if (err instanceof AppError) return err;
  if (!isSqliteConstraint(err)) return err;
  const raw = String(err.message ?? '');
  for (const [pattern, message] of UNIQUE_MESSAGES) {
    if (pattern.test(raw)) return conflict(message);
  }
  if (raw.startsWith('FOREIGN KEY constraint failed')) {
    return conflict('关联数据不存在，或该记录仍被其他数据引用');
  }
  if (raw.startsWith('NOT NULL constraint failed')) {
    return conflict(`缺少必填字段：${raw.split(':').slice(1).join(':').trim()}`);
  }
  if (raw.startsWith('CHECK constraint failed')) {
    return conflict(`数据不满足约束：${raw.split(':').slice(1).join(':').trim()}`);
  }
  return conflict(`数据约束冲突：${raw || '未知约束'}`);
}

/** 在 guard 中执行同步数据库操作，把约束错误转成 AppError。 */
export function guard(fn) {
  try {
    return fn();
  } catch (err) {
    throw toRepoError(err);
  }
}

/**
 * 通用 INSERT：只写入传入的列（undefined 视为未提供 → 由调用方显式给默认值）。
 * @returns {object} 插入后的完整行
 */
export function insertRow(db, table, data) {
  const columns = Object.keys(data).filter((key) => data[key] !== undefined);
  const sql = `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`;
  db.prepare(sql).run(...columns.map((column) => dbValue(data[column])));
  return plainRow(db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(data.id));
}

/**
 * 通用 UPDATE：只更新白名单里出现且非 undefined 的列；可选自动写 updated_at。
 * @returns {boolean} 是否有行被更新
 */
export function updateById(db, table, id, patch, allowedColumns, { touchUpdatedAt = true } = {}) {
  const columns = [];
  const values = [];
  for (const column of allowedColumns) {
    if (patch[column] === undefined) continue;
    columns.push(column);
    values.push(dbValue(patch[column]));
  }
  if (columns.length === 0) return false;
  const sets = columns.map((column) => `${column} = ?`);
  if (touchUpdatedAt) {
    sets.push('updated_at = ?');
    values.push(Date.now());
  }
  const result = db.prepare(`UPDATE ${table} SET ${sets.join(', ')} WHERE id = ?`).run(...values, id);
  return result.changes > 0;
}

/** 列表 limit：非法值回退默认值，并限制最大值。 */
export function normalizeLimit(value, fallback = 100, max = 500) {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) return fallback;
  return Math.min(parsed, max);
}

/** LIKE 模式：转义 % _ \，配合 `LIKE ? ESCAPE '\'` 使用。 */
export function likePattern(query) {
  return `%${String(query).replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

/** 找不到就抛 E_NOT_FOUND。 */
export function requireRow(row, message = '资源不存在') {
  if (row === undefined || row === null) throw new AppError('E_NOT_FOUND', message);
  return row;
}

/** 可选布尔筛选参数：true/'true'/'1'/1 视为真。 */
export function isTruthy(value) {
  return value === true || value === 1 || value === '1' || value === 'true';
}
