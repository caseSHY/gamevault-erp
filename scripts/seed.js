#!/usr/bin/env node
/**
 * 演示数据种子。
 * 用法：node scripts/seed.js [--reset]
 * - 默认幂等：库里已有基础数据时直接跳过并提示；
 * - --reset：先删除数据库文件（含 -wal/-shm），再重建。
 * 仅依赖 core 的 repo，不导入 pricing / orders / api。
 */
import { existsSync, rmSync } from 'node:fs';
import { loadConfig } from '../server/config.js';
import { applySchema, nowMs, openDatabase, withTransaction } from '../server/db/index.js';
import { businessDate } from '../server/lib/time.js';
import {
  addAccountGame,
  bindAccount,
  createAccount,
} from '../server/db/repos/account.js';
import { createConsole } from '../server/db/repos/console.js';
import { createExpense } from '../server/db/repos/expense.js';
import { createGame } from '../server/db/repos/game.js';
import { reconcileDigitalTotals, upsertGameStock } from '../server/db/repos/gameStock.js';
import { addMemberTxn, createMember } from '../server/db/repos/member.js';
import { createProduct } from '../server/db/repos/product.js';
import { createRoom } from '../server/db/repos/room.js';
import { createService } from '../server/db/repos/service.js';

const RESET = process.argv.slice(2).includes('--reset');

const ROOM_SPECS = [
  { key: 'hall', name: '大厅', room_type: 'HALL', capacity: 8, hourly_price_cents: 0, sort_no: 1 },
  { key: 'private2', name: '双人包厢', room_type: 'PRIVATE_2', capacity: 2, hourly_price_cents: 3000, sort_no: 2 },
  { key: 'private4a', name: '四人包厢 A', room_type: 'PRIVATE_4', capacity: 4, hourly_price_cents: 8000, sort_no: 3 },
  { key: 'private4b', name: '四人包厢 B', room_type: 'PRIVATE_4', capacity: 4, hourly_price_cents: 8000, sort_no: 4 },
  { key: 'vip', name: 'VIP 包厢', room_type: 'VIP', capacity: 6, hourly_price_cents: 15000, sort_no: 5 },
];

const SERVICE_SPECS = [
  { name: 'PS5 标准', console_type: 'PS5', hourly_price_cents: 6000, extra_controller_price_cents: 1000, included_controllers: 1, sort_no: 1 },
  { name: 'PS5 Pro', console_type: 'PS5_PRO', hourly_price_cents: 8000, extra_controller_price_cents: 1200, included_controllers: 1, sort_no: 2 },
  { name: 'Switch', console_type: 'SWITCH', hourly_price_cents: 4000, extra_controller_price_cents: 800, included_controllers: 1, sort_no: 3 },
  { name: 'Xbox Series', console_type: 'XBOX_SERIES', hourly_price_cents: 5000, extra_controller_price_cents: 1000, included_controllers: 1, sort_no: 4 },
];

const PRODUCT_SPECS = [
  { name: '可乐', category: 'DRINK', price_cents: 500, cost_cents: 200, stock_qty: 60, unit: '瓶', sort_no: 1 },
  { name: '雪碧', category: 'DRINK', price_cents: 500, cost_cents: 200, stock_qty: 60, unit: '瓶', sort_no: 2 },
  { name: '矿泉水', category: 'DRINK', price_cents: 300, cost_cents: 100, stock_qty: 48, unit: '瓶', sort_no: 3 },
  { name: '薯片', category: 'SNACK', price_cents: 800, cost_cents: 400, stock_qty: 36, unit: '包', sort_no: 4 },
  { name: '泡面', category: 'SNACK', price_cents: 1000, cost_cents: 500, stock_qty: 30, unit: '桶', sort_no: 5 },
  { name: '红牛', category: 'DRINK', price_cents: 800, cost_cents: 450, stock_qty: 24, unit: '罐', sort_no: 6 },
];

const GAME_SPECS = [
  { key: 'gow', title: '战神5', platform: 'PS5', publisher: '索尼互动娱乐' },
  { key: 'spidey', title: '蜘蛛侠2', platform: 'PS5', publisher: '索尼互动娱乐' },
  { key: 'astro', title: '宇宙机器人', platform: 'PS5', publisher: '索尼互动娱乐' },
  { key: 'wukong', title: '黑神话：悟空', platform: 'PS5', publisher: '游戏科学' },
  { key: 'zelda', title: '塞尔达传说：王国之泪', platform: 'SWITCH', publisher: '任天堂' },
  { key: 'mario', title: '马力欧赛车8 豪华版', platform: 'SWITCH', publisher: '任天堂' },
];

// 数字库存的 total_qty 先写 0，最终由 reconcileDigitalTotals 按账号授权写入正确值
const STOCK_SPECS = [
  { game: 'gow', edition: 'PHYSICAL', total_qty: 3, cost_cents: 35000 },
  { game: 'spidey', edition: 'PHYSICAL', total_qty: 2, cost_cents: 30000 },
  { game: 'spidey', edition: 'DIGITAL', total_qty: 0, cost_cents: 30000 },
  { game: 'astro', edition: 'DIGITAL', total_qty: 0, cost_cents: 29800 },
  { game: 'wukong', edition: 'DIGITAL', total_qty: 0, cost_cents: 29800 },
  { game: 'zelda', edition: 'PHYSICAL', total_qty: 2, cost_cents: 30000 },
  { game: 'mario', edition: 'DIGITAL', total_qty: 0, cost_cents: 29800 },
];

const CONSOLE_SPECS = [
  { code: 'PS5-01', model: 'PS5', room: 'hall', purchase_price_cents: 389900 },
  { code: 'PS5-02', model: 'PS5', room: 'private4a', purchase_price_cents: 389900 },
  { code: 'PS5-03', model: 'PS5', room: 'private4b', purchase_price_cents: 389900 },
  { code: 'PS5-04', model: 'PS5', room: 'hall', purchase_price_cents: 389900 },
  { code: 'PS5-PRO-01', model: 'PS5_PRO', room: 'vip', purchase_price_cents: 499900 },
  // 演示 Switch 账号绑定所需主机（spec 允许在无 Switch 主机时创建）
  { code: 'SWITCH-01', model: 'SWITCH', room: 'private2', purchase_price_cents: 259900 },
];

const ACCOUNT_SPECS = [
  { key: 'psMain', platform: 'PS5', account_email: 'psn.main@gamevault.local', display_name: 'PS5 主账号', region: '香港' },
  { key: 'psSub', platform: 'PS5', account_email: 'psn.sub@gamevault.local', display_name: 'PS5 副账号', region: '香港' },
  { key: 'switch', platform: 'SWITCH', account_email: 'switch@gamevault.local', display_name: 'Switch 账号', region: '日本' },
];

const ACCOUNT_GAME_SPECS = [
  { account: 'psMain', game: 'astro' },
  { account: 'psMain', game: 'wukong' },
  { account: 'psSub', game: 'spidey' },
  { account: 'switch', game: 'mario' },
];

const BINDING_SPECS = [
  { console_code: 'PS5-01', account: 'psMain' },
  { console_code: 'PS5-02', account: 'psSub' },
  { console_code: 'SWITCH-01', account: 'switch' },
];

const MEMBER_SPECS = [
  { name: '张伟', phone: '13800000001', level: 'GOLD', discount_permille: 950, recharge_cents: 12000 },
  { name: '李娜', phone: '13800000002', level: 'SILVER', discount_permille: 980, recharge_cents: 5000 },
  { name: '王强', phone: '13800000003', level: 'NORMAL', discount_permille: 1000, recharge_cents: 0 },
];

/** 删除数据库文件及其 WAL/SHM 附属文件。 */
function removeDatabaseFiles(file) {
  if (file === ':memory:') return;
  for (const suffix of ['', '-wal', '-shm']) {
    const target = `${file}${suffix}`;
    if (existsSync(target)) rmSync(target, { force: true });
  }
}

/** 写入店铺（单行，主键固定 default）。 */
function seedStore(db) {
  const now = nowMs();
  db.prepare(
    `INSERT INTO store
       (id, name, address, city, phone, open_time, close_time, timezone, room_fee_enabled, created_at, updated_at)
     VALUES ('default', ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
  ).run(
    'GameVault 电玩店',
    '中山路 88 号 2 层',
    '上海',
    '021-88886666',
    '10:00',
    '23:00',
    'Asia/Shanghai',
    now,
    now,
  );
}

/** 在一个事务内写入全部演示数据；任何一步失败整体回滚。 */
function seedAll(db, timezone) {
  withTransaction(db, () => {
    seedStore(db);

    const rooms = new Map();
    for (const spec of ROOM_SPECS) {
      rooms.set(spec.key, createRoom(db, spec));
    }

    for (const spec of SERVICE_SPECS) {
      createService(db, {
        ...spec,
        play_mode: 'BOTH',
        billing_policy: 'ROUND_HALF_THEN_HOUR',
        min_bill_minutes: 60,
      });
    }

    for (const spec of PRODUCT_SPECS) createProduct(db, spec);

    const games = new Map();
    for (const spec of GAME_SPECS) games.set(spec.key, createGame(db, spec));

    for (const spec of STOCK_SPECS) {
      upsertGameStock(db, {
        game_id: games.get(spec.game).id,
        edition: spec.edition,
        total_qty: spec.total_qty,
        cost_cents: spec.cost_cents,
        amortize_months: 24,
        acquired_at: '2025-06-01',
      });
    }

    const consoles = new Map();
    for (const spec of CONSOLE_SPECS) {
      consoles.set(
        spec.code,
        createConsole(db, {
          code: spec.code,
          model: spec.model,
          room_id: rooms.get(spec.room).id,
          status: 'AVAILABLE',
          purchase_price_cents: spec.purchase_price_cents,
          purchase_date: '2025-06-01',
          depreciation_months: 36,
          residual_cents: 0,
          note: spec.code === 'SWITCH-01' ? '演示用 Switch 主机' : '',
        }),
      );
    }

    const accounts = new Map();
    for (const spec of ACCOUNT_SPECS) {
      accounts.set(
        spec.key,
        createAccount(db, {
          platform: spec.platform,
          account_email: spec.account_email,
          display_name: spec.display_name,
          region: spec.region,
          status: 'ACTIVE',
        }),
      );
    }

    for (const spec of ACCOUNT_GAME_SPECS) {
      addAccountGame(db, {
        account_id: accounts.get(spec.account).id,
        game_id: games.get(spec.game).id,
        license_type: 'PURCHASE',
        status: 'ACTIVE',
        acquired_at: '2025-06-01',
      });
    }

    for (const spec of BINDING_SPECS) {
      bindAccount(db, {
        console_id: consoles.get(spec.console_code).id,
        account_id: accounts.get(spec.account).id,
        note: '演示绑定',
      });
    }

    for (const spec of MEMBER_SPECS) {
      const member = createMember(db, {
        name: spec.name,
        phone: spec.phone,
        level: spec.level,
        discount_permille: spec.discount_permille,
        status: 'ACTIVE',
      });
      if (spec.recharge_cents > 0) {
        addMemberTxn(db, {
          member_id: member.id,
          kind: 'RECHARGE',
          amount_cents: spec.recharge_cents,
          note: '开卡充值（演示数据）',
          actor: 'seed',
        });
      }
    }

    const monthStart = `${businessDate(nowMs(), timezone).slice(0, 7)}-01`;
    const expenseSpecs = [
      { category: 'RENT', amount_cents: 800000, note: '当月房租' },
      { category: 'SALARY', amount_cents: 1200000, note: '当月人工' },
      { category: 'UTILITY', amount_cents: 35000, note: '当月水电' },
    ];
    for (const spec of expenseSpecs) {
      createExpense(db, { expense_date: monthStart, ...spec });
    }

    // 数字库存与账号授权保持一致（写入 ADJUST 流水）
    reconcileDigitalTotals(db, { actor: 'seed', dry_run: false });
  });
}

/** 读取各表行数，用于打印摘要。 */
function summary(db) {
  return db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM room) AS rooms,
         (SELECT COUNT(*) FROM service) AS services,
         (SELECT COUNT(*) FROM product) AS products,
         (SELECT COUNT(*) FROM game) AS games,
         (SELECT COUNT(*) FROM game_stock) AS game_stock,
         (SELECT COUNT(*) FROM console) AS consoles,
         (SELECT COUNT(*) FROM game_account) AS accounts,
         (SELECT COUNT(*) FROM member) AS members,
         (SELECT COUNT(*) FROM expense) AS expenses`,
    )
    .get();
}

function main() {
  const config = loadConfig();
  if (RESET) removeDatabaseFiles(config.dbFile);

  const db = openDatabase({ file: config.dbFile });
  try {
    applySchema(db);

    const existing = Number(
      db.prepare('SELECT (SELECT COUNT(*) FROM store) + (SELECT COUNT(*) FROM room) AS n').get().n,
    );
    if (existing > 0) {
      console.log(`数据库已有数据，跳过种子（${config.dbFile}）。如需重建请使用 --reset。`);
      return;
    }

    seedAll(db, config.timezone);

    const counts = summary(db);
    console.log(
      `种子数据完成：房间 ${counts.rooms}、服务 ${counts.services}、商品 ${counts.products}、` +
        `游戏 ${counts.games}、游戏库存 ${counts.game_stock}、主机 ${counts.consoles}、` +
        `账号 ${counts.accounts}、会员 ${counts.members}、费用 ${counts.expenses}`,
    );
    console.log(`数据库：${config.dbFile}`);
  } finally {
    try {
      db.close();
    } catch {
      // 已关闭或不可关闭时忽略
    }
  }
}

try {
  main();
} catch (err) {
  console.error(`种子数据失败：${err?.message ?? err}`);
  process.exitCode = 1;
}
