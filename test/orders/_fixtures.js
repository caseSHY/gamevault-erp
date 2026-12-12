/**
 * test/orders 公共夹具：临时库 + 店铺 + 房间/服务/商品/游戏库存/主机/账号/会员。
 * 所有临时文件放在 os.tmpdir()，测试结束自动关闭并删除。
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { applySchema, nowMs, openDatabase } from '../../server/db/index.js';
import {
  addAccountGame,
  bindAccount,
  createAccount,
} from '../../server/db/repos/account.js';
import { createConsole } from '../../server/db/repos/console.js';
import { createGame } from '../../server/db/repos/game.js';
import { upsertGameStock } from '../../server/db/repos/gameStock.js';
import { addMemberTxn, createMember } from '../../server/db/repos/member.js';
import { createProduct } from '../../server/db/repos/product.js';
import { createRoom } from '../../server/db/repos/room.js';
import { createService } from '../../server/db/repos/service.js';

/** 临时数据库；t.after 自动清理。 */
export function makeTestDb(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'gamevault-orders-'));
  const file = path.join(dir, 'test.db');
  const db = openDatabase({ file });
  applySchema(db);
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

/** 写入单行店铺（可覆盖 room_fee_enabled 等）。 */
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

/**
 * 标准夹具：
 * - 房间：大厅（房费 0）、四人包（8000 分/小时）
 * - 服务：PS5 标准（BOTH、6000/小时、加手柄 1000/小时、含 1 手柄）、PS5 光驱（DISC）、PS5 数字（DIGITAL）
 * - 商品：可乐 500/成本 200/库存 10；矿泉水 300/100/库存 2
 * - 游戏：战神5 实体 3 张；宇宙机器人 数字 1 份（账号授权 2 份 → 对账差异 +1）；蜘蛛侠2 实体 1 张
 * - 主机：PS5-01（绑定账号1，可玩宇宙机器人）、PS5-02（绑定账号2）、PS5-03（未绑定）、PS5-H1（大厅）
 * - 会员：张伟（95 折，充值余额 10000 分）
 */
export function createFixtures(db) {
  const hall = createRoom(db, {
    name: '大厅',
    room_type: 'HALL',
    capacity: 8,
    hourly_price_cents: 0,
    sort_no: 1,
  });
  const private4 = createRoom(db, {
    name: '四人包',
    room_type: 'PRIVATE_4',
    capacity: 4,
    hourly_price_cents: 8000,
    sort_no: 2,
  });

  const serviceBoth = createService(db, {
    name: 'PS5 标准',
    console_type: 'PS5',
    play_mode: 'BOTH',
    hourly_price_cents: 6000,
    extra_controller_price_cents: 1000,
    included_controllers: 1,
    billing_policy: 'ROUND_HALF_THEN_HOUR',
    min_bill_minutes: 60,
    sort_no: 1,
  });
  const serviceDisc = createService(db, {
    name: 'PS5 光驱',
    console_type: 'PS5',
    play_mode: 'DISC',
    hourly_price_cents: 5000,
    extra_controller_price_cents: 800,
    included_controllers: 1,
    billing_policy: 'ROUND_HALF_THEN_HOUR',
    min_bill_minutes: 60,
    sort_no: 2,
  });
  const serviceDigital = createService(db, {
    name: 'PS5 数字',
    console_type: 'PS5',
    play_mode: 'DIGITAL',
    hourly_price_cents: 5000,
    extra_controller_price_cents: 800,
    included_controllers: 1,
    billing_policy: 'ROUND_HALF_THEN_HOUR',
    min_bill_minutes: 60,
    sort_no: 3,
  });

  const cola = createProduct(db, {
    name: '可乐',
    category: 'DRINK',
    price_cents: 500,
    cost_cents: 200,
    stock_qty: 10,
    unit: '瓶',
    sort_no: 1,
  });
  const water = createProduct(db, {
    name: '矿泉水',
    category: 'DRINK',
    price_cents: 300,
    cost_cents: 100,
    stock_qty: 2,
    unit: '瓶',
    sort_no: 2,
  });

  const gow = createGame(db, { title: '战神5', platform: 'PS5', publisher: '索尼' });
  const astro = createGame(db, { title: '宇宙机器人', platform: 'PS5', publisher: '索尼' });
  const spidey = createGame(db, { title: '蜘蛛侠2', platform: 'PS5', publisher: '索尼' });

  upsertGameStock(db, {
    game_id: gow.id,
    edition: 'PHYSICAL',
    total_qty: 3,
    cost_cents: 35000,
    amortize_months: 24,
    acquired_at: '2025-06-01',
  });
  upsertGameStock(db, {
    game_id: astro.id,
    edition: 'DIGITAL',
    total_qty: 1,
    cost_cents: 29800,
    amortize_months: 24,
    acquired_at: '2025-06-01',
  });
  upsertGameStock(db, {
    game_id: spidey.id,
    edition: 'PHYSICAL',
    total_qty: 1,
    cost_cents: 30000,
    amortize_months: 24,
    acquired_at: '2025-06-01',
  });

  const account1 = createAccount(db, {
    platform: 'PS5',
    account_email: 'account1@test.local',
    display_name: '账号一',
  });
  const account2 = createAccount(db, {
    platform: 'PS5',
    account_email: 'account2@test.local',
    display_name: '账号二',
  });
  addAccountGame(db, { account_id: account1.id, game_id: astro.id, license_type: 'PURCHASE' });
  addAccountGame(db, { account_id: account2.id, game_id: astro.id, license_type: 'PURCHASE' });

  const console1 = createConsole(db, {
    code: 'PS5-01',
    model: 'PS5',
    room_id: hall.id,
    status: 'AVAILABLE',
    purchase_price_cents: 389900,
  });
  const console2 = createConsole(db, {
    code: 'PS5-02',
    model: 'PS5',
    room_id: hall.id,
    status: 'AVAILABLE',
    purchase_price_cents: 389900,
  });
  const console3 = createConsole(db, {
    code: 'PS5-03',
    model: 'PS5',
    room_id: hall.id,
    status: 'AVAILABLE',
    purchase_price_cents: 389900,
  });
  const hallConsole = createConsole(db, {
    code: 'PS5-H1',
    model: 'PS5',
    room_id: hall.id,
    status: 'AVAILABLE',
    purchase_price_cents: 389900,
  });
  const privateConsole1 = createConsole(db, {
    code: 'PS5-P1',
    model: 'PS5',
    room_id: private4.id,
    status: 'AVAILABLE',
    purchase_price_cents: 389900,
  });
  const privateConsole2 = createConsole(db, {
    code: 'PS5-P2',
    model: 'PS5',
    room_id: private4.id,
    status: 'AVAILABLE',
    purchase_price_cents: 389900,
  });
  bindAccount(db, { console_id: console1.id, account_id: account1.id, actor: 'test' });
  bindAccount(db, { console_id: console2.id, account_id: account2.id, actor: 'test' });

  const member = createMember(db, {
    name: '张伟',
    phone: '13800000001',
    level: 'GOLD',
    discount_permille: 950,
    status: 'ACTIVE',
  });
  addMemberTxn(db, {
    member_id: member.id,
    kind: 'RECHARGE',
    amount_cents: 10000,
    note: '测试充值',
    actor: 'test',
  });
  // 不打折会员，便于验证储值支付的整数金额。
  const memberNoDiscount = createMember(db, {
    name: '李娜',
    phone: '13800000002',
    level: 'NORMAL',
    discount_permille: 1000,
    status: 'ACTIVE',
  });
  addMemberTxn(db, {
    member_id: memberNoDiscount.id,
    kind: 'RECHARGE',
    amount_cents: 10000,
    note: '测试充值',
    actor: 'test',
  });

  return {
    hall,
    private4,
    serviceBoth,
    serviceDisc,
    serviceDigital,
    cola,
    water,
    gow,
    astro,
    spidey,
    account1,
    account2,
    console1,
    console2,
    console3,
    hallConsole,
    privateConsole1,
    privateConsole2,
    member,
    memberNoDiscount,
  };
}

/** 断言函数抛出指定 code；可追加自定义检查。 */
export function expectCode(fn, code, check) {
  try {
    fn();
  } catch (err) {
    if (err.code !== code) {
      throw new Error(`期望 ${code}，实际 ${err.code}: ${err.message}`);
    }
    if (check) check(err);
    return err;
  }
  throw new Error(`期望抛出 ${code}，但函数正常返回`);
}

/** 表行数。 */
export function rowCount(db, table) {
  return Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n);
}

/** 审计动作列表（按写入顺序）。 */
export function auditActions(db) {
  return db
    .prepare('SELECT action, actor, entity, entity_id, detail_json FROM audit_log ORDER BY rowid')
    .all()
    .map((row) => ({
      action: row.action,
      actor: row.actor,
      entity: row.entity,
      entity_id: row.entity_id,
      detail: JSON.parse(row.detail_json),
    }));
}

/** 按 id 取库存行（测试断言用）。 */
export function getStock(db, gameId, edition) {
  return db
    .prepare('SELECT * FROM game_stock WHERE game_id = ? AND edition = ?')
    .get(gameId, edition);
}

/** 按 id 取订单（测试断言用）。 */
export function getOrderRow(db, orderId) {
  return db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
}

/** 按 id 取订单行（测试断言用）。 */
export function getLineRow(db, lineId) {
  return db.prepare('SELECT * FROM order_lines WHERE id = ?').get(lineId);
}
