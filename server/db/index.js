/**
 * 数据库入口：打开连接、幂等建表、事务封装。
 * 使用 Node 内置 node:sqlite（同步 API），因此事务回调必须是同步函数。
 */
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AppError } from '../lib/errors.js';

const SCHEMA_SQL = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');
const SCHEMA_VERSION = '1';

// 记录每个连接的嵌套事务深度（db → depth），用于 SAVEPOINT 嵌套。
const TX_DEPTH = new WeakMap();

/** 当前 epoch 毫秒。 */
export function nowMs() {
  return Date.now();
}

/**
 * 打开数据库：必要时创建父目录，并设置 WAL / 外键 / busy_timeout / synchronous。
 * @param {{file:string}} options
 * @returns {import('node:sqlite').DatabaseSync}
 */
export function openDatabase({ file } = {}) {
  if (typeof file !== 'string' || file.trim() === '') {
    throw new AppError('E_VALIDATION', '数据库文件路径必填', { field: 'file' });
  }
  if (file !== ':memory:') {
    mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  }
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA synchronous = NORMAL;');
  return db;
}

/** 当前 schema 版本；未建表时返回 undefined。 */
export function getSchemaVersion(db) {
  try {
    const row = db.prepare("SELECT value FROM schema_meta WHERE key = 'version'").get();
    return row === undefined ? undefined : Number(row.value);
  } catch {
    return undefined;
  }
}

/**
 * 应用 schema（幂等）：建表建索引后写入 schema_meta.version。
 * @returns {number} 当前 schema 版本（1）
 */
export function applySchema(db) {
  db.exec(SCHEMA_SQL);
  db.prepare(
    "INSERT INTO schema_meta(key, value) VALUES ('version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ).run(SCHEMA_VERSION);
  return getSchemaVersion(db);
}

/**
 * 事务封装：最外层 BEGIN IMMEDIATE / COMMIT / ROLLBACK；
 * 嵌套调用使用 SAVEPOINT，内层失败只回滚内层，异常继续向上抛。
 * @template T
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {() => T} fn 必须是同步函数
 * @returns {T}
 */
export function withTransaction(db, fn) {
  if (typeof fn !== 'function') {
    throw new AppError('E_VALIDATION', '事务回调必须为函数', { field: 'fn' });
  }
  const depth = TX_DEPTH.get(db) ?? 0;
  const savepoint = `sp_${depth + 1}`;

  if (depth === 0) {
    db.exec('BEGIN IMMEDIATE');
  } else {
    db.exec(`SAVEPOINT ${savepoint}`);
  }
  TX_DEPTH.set(db, depth + 1);

  try {
    const result = fn();
    if (result !== null && typeof result === 'object' && typeof result.then === 'function') {
      throw new AppError('E_INTERNAL', '事务回调必须同步执行');
    }
    if (depth === 0) db.exec('COMMIT');
    else db.exec(`RELEASE ${savepoint}`);
    return result;
  } catch (err) {
    try {
      if (depth === 0) {
        db.exec('ROLLBACK');
      } else {
        db.exec(`ROLLBACK TO ${savepoint}`);
        db.exec(`RELEASE ${savepoint}`);
      }
    } catch {
      // 回滚失败时保留原始错误，让上层看到真正的原因
    }
    throw err;
  } finally {
    if (depth === 0) TX_DEPTH.delete(db);
    else TX_DEPTH.set(db, depth);
  }
}
