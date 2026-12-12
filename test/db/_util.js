/**
 * 测试辅助：临时 SQLite 库、店铺行、基础主数据。
 * 所有临时文件使用 os.tmpdir()，不污染仓库 data/。
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { applySchema, nowMs, openDatabase } from '../../server/db/index.js';
import { createGame } from '../../server/db/repos/game.js';
import { createMember } from '../../server/db/repos/member.js';
import { createProduct } from '../../server/db/repos/product.js';
import { createRoom } from '../../server/db/repos/room.js';
import { createService } from '../../server/db/repos/service.js';

/**
 * 创建临时数据库；测试结束自动关闭并删除目录。
 * @returns {{db: import('node:sqlite').DatabaseSync, dir: string, file: string}}
 */
export function makeTestDb(t, { withSchema = true } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'gamevault-core-'));
  const file = path.join(dir, 'test.db');
  const db = openDatabase({ file });
  if (withSchema) applySchema(db);
  t.after(() => {
    try {
      db.close();
    } catch {
      // 已关闭时忽略
    }
    rmSync(dir, { recursive: true, force: true });
  });
  return { db, dir, file };
}

/** 写入单行店铺（seed 之外的测试夹具）。 */
export function insertStore(db, overrides = {}) {
  const now = nowMs();
  const data = {
    name: '测试电玩店',
    address: '',
    city: '上海',
    phone: '',
    open_time: '10:00',
    close_time: '23:00',
    timezone: 'Asia/Shanghai',
    room_fee_enabled: 1,
    ...overrides,
  };
  db.prepare(
    `INSERT INTO store
       (id, name, address, city, phone, open_time, close_time, timezone, room_fee_enabled, created_at, updated_at)
     VALUES ('default', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    data.name,
    data.address,
    data.city,
    data.phone,
    data.open_time,
    data.close_time,
    data.timezone,
    data.room_fee_enabled,
    now,
    now,
  );
  return data;
}

/** 常用主数据夹具：两个房间、服务、商品、游戏、会员。 */
export function baseFixtures(db) {
  return {
    hall: createRoom(db, { name: '大厅', room_type: 'HALL', capacity: 8, hourly_price_cents: 0 }),
    privateRoom: createRoom(db, {
      name: '四人包厢',
      room_type: 'PRIVATE_4',
      capacity: 4,
      hourly_price_cents: 8000,
    }),
    service: createService(db, {
      name: 'PS5 标准',
      console_type: 'PS5',
      play_mode: 'BOTH',
      hourly_price_cents: 6000,
      extra_controller_price_cents: 1000,
      included_controllers: 1,
    }),
    product: createProduct(db, {
      name: '可乐',
      category: 'DRINK',
      price_cents: 500,
      cost_cents: 200,
      stock_qty: 10,
    }),
    game: createGame(db, { title: '战神5', platform: 'PS5', publisher: '索尼' }),
    member: createMember(db, { name: '张伟', phone: '13800000001', level: 'GOLD', discount_permille: 950 }),
  };
}

/** 断言函数抛出指定 code 的 AppError。 */
export function expectCode(fn, code) {
  try {
    fn();
  } catch (err) {
    if (err.code !== code) {
      throw new Error(`期望 ${code}，实际 ${err.code}: ${err.message}`);
    }
    return err;
  }
  throw new Error(`期望抛出 ${code}，但函数正常返回`);
}
