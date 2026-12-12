#!/usr/bin/env node
/**
 * 数据库备份：用 VACUUM INTO 生成一致副本。
 * 输出：data/backup/gamevault-<YYYYMMDD-HHmmss>.db（时间戳按 Asia/Shanghai）。
 */
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../server/config.js';
import { openDatabase } from '../server/db/index.js';

const BACKUP_DIR = path.join('data', 'backup');

/** 生成 YYYYMMDD-HHmmss（门店时区，避免跨时区文件名歧义）。 */
function timestamp(date, timeZone) {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const parts = {};
  for (const part of formatter.formatToParts(date)) parts[part.type] = part.value;
  return `${parts.year}${parts.month}${parts.day}-${parts.hour}${parts.minute}${parts.second}`;
}

/** 同一秒内重复备份时追加序号，避免覆盖已有备份。 */
function uniqueTarget(baseName, extension) {
  let target = path.join(BACKUP_DIR, `${baseName}${extension}`);
  let counter = 1;
  while (existsSync(target)) {
    target = path.join(BACKUP_DIR, `${baseName}-${counter}${extension}`);
    counter += 1;
  }
  return target;
}

function main() {
  const config = loadConfig();
  if (config.dbFile !== ':memory:' && !existsSync(config.dbFile)) {
    console.error(`数据库不存在，无法备份：${config.dbFile}`);
    process.exitCode = 1;
    return;
  }

  mkdirSync(BACKUP_DIR, { recursive: true });
  const baseName = `gamevault-${timestamp(new Date(), config.timezone)}`;
  const target = uniqueTarget(baseName, '.db');

  const db = openDatabase({ file: config.dbFile });
  try {
    // 路径中的单引号转义，保证 VACUUM INTO 语句安全
    const escaped = target.replaceAll("'", "''");
    db.exec(`VACUUM INTO '${escaped}'`);
  } finally {
    try {
      db.close();
    } catch {
      // 已关闭时忽略
    }
  }
  console.log(`备份完成：${path.resolve(target)}`);
}

try {
  main();
} catch (err) {
  console.error(`备份失败：${err?.message ?? err}`);
  process.exitCode = 1;
}
