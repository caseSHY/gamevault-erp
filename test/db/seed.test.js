/**
 * seed / backup 脚本集成：--reset、幂等、演示数据规模与关系、备份可打开。
 * 用临时目录 + DB_FILE 环境变量，不碰仓库 data/。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '../../server/db/index.js';
import { businessDate } from '../../server/lib/time.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SEED_SCRIPT = path.join(ROOT, 'scripts', 'seed.js');
const BACKUP_SCRIPT = path.join(ROOT, 'scripts', 'backup.js');

function runScript(script, args, cwd, env) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd,
    env: { ...process.env, ...env },
    encoding: 'utf8',
  });
}

function count(db, table) {
  return Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n);
}

test('seed：演示数据规模与关系正确，数字库存与账号授权一致', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'gamevault-seed-'));
  const dbFile = path.join(dir, 'data', 'gamevault.db');
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  // 脚本不得依赖 pricing/orders/api
  const seedSource = readFileSync(SEED_SCRIPT, 'utf8');
  assert.equal(/server\/(domain|services|api)|server\/(app|main)\.js/.test(seedSource), false);

  const first = runScript(SEED_SCRIPT, ['--reset'], dir, { DB_FILE: dbFile });
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /种子数据完成：房间 5/);
  assert.ok(existsSync(dbFile));

  const db = openDatabase({ file: dbFile });
  try {
    assert.equal(count(db, 'store'), 1);
    assert.equal(count(db, 'room'), 5);
    assert.equal(count(db, 'service'), 4);
    assert.equal(count(db, 'product'), 6);
    assert.equal(count(db, 'game'), 6);
    assert.equal(count(db, 'game_stock'), 7);
    assert.equal(count(db, 'console'), 6);
    assert.equal(count(db, 'game_account'), 3);
    assert.equal(count(db, 'account_game'), 4);
    assert.equal(count(db, 'console_account'), 3);
    assert.equal(count(db, 'member'), 3);
    assert.equal(count(db, 'expense'), 3);

    // 房费档位：0/3000/8000/8000/15000
    assert.deepEqual(
      db.prepare('SELECT hourly_price_cents FROM room ORDER BY hourly_price_cents').all().map((row) => row.hourly_price_cents),
      [0, 3000, 8000, 8000, 15000],
    );
    // 服务：四档时价，均 BOTH + ROUND_HALF_THEN_HOUR + 最低 60
    assert.deepEqual(
      db.prepare('SELECT hourly_price_cents FROM service ORDER BY hourly_price_cents').all().map((row) => row.hourly_price_cents),
      [4000, 5000, 6000, 8000],
    );
    assert.equal(
      db.prepare("SELECT COUNT(*) AS n FROM service WHERE play_mode = 'BOTH' AND billing_policy = 'ROUND_HALF_THEN_HOUR' AND min_bill_minutes = 60").get().n,
      4,
    );
    assert.equal(
      db.prepare('SELECT COUNT(*) AS n FROM service WHERE extra_controller_price_cents > 0 AND included_controllers = 1').get().n,
      4,
    );

    // 商品库存 20–60
    const productStocks = db.prepare('SELECT stock_qty FROM product').all().map((row) => row.stock_qty);
    assert.equal(productStocks.length, 6);
    for (const stock of productStocks) assert.ok(stock >= 20 && stock <= 60, `库存 ${stock} 越界`);

    // 实体库存张数
    const physical = Object.fromEntries(
      db
        .prepare(
          "SELECT g.title, gs.total_qty FROM game_stock gs JOIN game g ON g.id = gs.game_id WHERE gs.edition = 'PHYSICAL'",
        )
        .all()
        .map((row) => [row.title, row.total_qty]),
    );
    assert.equal(physical['战神5'], 3);
    assert.equal(physical['蜘蛛侠2'], 2);
    assert.equal(physical['塞尔达传说：王国之泪'], 2);

    // 数字库存 = ACTIVE 授权数
    const digital = db
      .prepare("SELECT gs.game_id, gs.total_qty FROM game_stock gs WHERE gs.edition = 'DIGITAL'")
      .all();
    assert.equal(digital.length, 4);
    for (const row of digital) {
      const licenses = db
        .prepare("SELECT COUNT(*) AS n FROM account_game WHERE game_id = ? AND status = 'ACTIVE'")
        .get(row.game_id).n;
      assert.equal(row.total_qty, licenses);
      assert.ok(licenses >= 1);
    }

    // 主机配置
    const consoles = Object.fromEntries(
      db.prepare('SELECT code, purchase_price_cents, purchase_date, depreciation_months FROM console').all().map((row) => [row.code, row]),
    );
    for (const code of ['PS5-01', 'PS5-02', 'PS5-03', 'PS5-04']) {
      assert.equal(consoles[code].purchase_price_cents, 389900);
      assert.equal(consoles[code].purchase_date, '2025-06-01');
      assert.equal(consoles[code].depreciation_months, 36);
    }
    assert.equal(consoles['PS5-PRO-01'].purchase_price_cents, 499900);
    assert.ok(consoles['SWITCH-01']);

    // 绑定关系
    const bindings = Object.fromEntries(
      db
        .prepare(
          `SELECT c.code AS console_code, ga.display_name
             FROM console_account ca
             JOIN console c ON c.id = ca.console_id
             JOIN game_account ga ON ga.id = ca.account_id
            WHERE ca.active = 1`,
        )
        .all()
        .map((row) => [row.console_code, row.display_name]),
    );
    assert.equal(bindings['PS5-01'], 'PS5 主账号');
    assert.equal(bindings['PS5-02'], 'PS5 副账号');
    assert.equal(bindings['SWITCH-01'], 'Switch 账号');

    // 主账号拥有宇宙机器人+黑神话，副账号拥有蜘蛛侠2，Switch 账号拥有马车8
    const gamesByAccount = {};
    for (const row of db
      .prepare(
        `SELECT ga.display_name, g.title FROM account_game ag
           JOIN game_account ga ON ga.id = ag.account_id
           JOIN game g ON g.id = ag.game_id
          WHERE ag.status = 'ACTIVE'`,
      )
      .all()) {
      gamesByAccount[row.display_name] = gamesByAccount[row.display_name] ?? [];
      gamesByAccount[row.display_name].push(row.title);
    }
    assert.deepEqual(gamesByAccount['PS5 主账号'].sort(), ['宇宙机器人', '黑神话：悟空'].sort());
    assert.deepEqual(gamesByAccount['PS5 副账号'], ['蜘蛛侠2']);
    assert.deepEqual(gamesByAccount['Switch 账号'], ['马力欧赛车8 豪华版']);

    // 会员余额来自充值流水
    const members = Object.fromEntries(
      db.prepare('SELECT phone, balance_cents, total_recharge_cents FROM member').all().map((row) => [row.phone, row]),
    );
    assert.equal(members['13800000001'].balance_cents, 12000);
    assert.equal(members['13800000002'].balance_cents, 5000);
    assert.equal(members['13800000003'].balance_cents, 0);
    assert.equal(members['13800000001'].total_recharge_cents, 12000);
    assert.equal(count(db, 'member_txn'), 2);

    // 费用日期在当月
    const monthPrefix = businessDate(Date.now()).slice(0, 7);
    for (const row of db.prepare('SELECT expense_date FROM expense').all()) {
      assert.ok(row.expense_date.startsWith(monthPrefix), `费用日期 ${row.expense_date} 不在当月`);
    }
    assert.equal(count(db, 'stock_movement'), 4); // 4 条数字库存 ADJUST
  } finally {
    db.close();
  }

  // 再次运行：幂等跳过
  const second = runScript(SEED_SCRIPT, [], dir, { DB_FILE: dbFile });
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /跳过种子/);

  // --reset 后重建，数据数量不翻倍
  const third = runScript(SEED_SCRIPT, ['--reset'], dir, { DB_FILE: dbFile });
  assert.equal(third.status, 0, third.stderr);
  const db2 = openDatabase({ file: dbFile });
  try {
    assert.equal(count(db2, 'room'), 5);
    assert.equal(count(db2, 'game'), 6);
    assert.equal(count(db2, 'console'), 6);
    assert.equal(count(db2, 'member'), 3);
  } finally {
    db2.close();
  }
});

test('backup：VACUUM INTO 生成可打开的一致副本', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'gamevault-backup-'));
  const dbFile = path.join(dir, 'data', 'gamevault.db');
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const seeded = runScript(SEED_SCRIPT, ['--reset'], dir, { DB_FILE: dbFile });
  assert.equal(seeded.status, 0, seeded.stderr);

  const backup = runScript(BACKUP_SCRIPT, [], dir, { DB_FILE: dbFile });
  assert.equal(backup.status, 0, backup.stderr);
  assert.match(backup.stdout, /备份完成/);

  const backupDir = path.join(dir, 'data', 'backup');
  const files = readdirSync(backupDir).filter((name) => /^gamevault-\d{8}-\d{6}(-\d+)?\.db$/.test(name));
  assert.equal(files.length, 1);

  const copy = openDatabase({ file: path.join(backupDir, files[0]) });
  try {
    assert.equal(count(copy, 'room'), 5);
    assert.equal(count(copy, 'game'), 6);
    assert.equal(count(copy, 'member'), 3);
  } finally {
    copy.close();
  }

  // 数据库不存在时备份失败退出
  const missing = runScript(BACKUP_SCRIPT, [], dir, { DB_FILE: path.join(dir, 'data', 'missing.db') });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /数据库不存在/);
});
