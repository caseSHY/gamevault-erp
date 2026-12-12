/**
 * schema 契约：幂等建表、PRAGMA、外键/唯一/CHECK、部分唯一索引、事务语义。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  applySchema,
  getSchemaVersion,
  openDatabase,
  withTransaction,
} from '../../server/db/index.js';
import { bindAccount, createAccount } from '../../server/db/repos/account.js';
import { createConsole } from '../../server/db/repos/console.js';
import { createRoom } from '../../server/db/repos/room.js';
import { AppError } from '../../server/lib/errors.js';
import { expectCode, makeTestDb } from './_util.js';

const EXPECTED_TABLES = [
  'account_game',
  'audit_log',
  'console',
  'console_account',
  'expense',
  'game',
  'game_account',
  'game_stock',
  'member',
  'member_txn',
  'order_lines',
  'orders',
  'product',
  'room',
  'schema_meta',
  'service',
  'shift',
  'stock_movement',
  'store',
];

test('openDatabase：自动创建父目录并设置 WAL/外键/busy_timeout/synchronous', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'gamevault-open-'));
  const file = path.join(dir, 'nested', 'deeper', 'test.db');
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const db = openDatabase({ file });
  try {
    assert.equal(existsSync(file), true);
    assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
    assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
    assert.equal(db.prepare('PRAGMA busy_timeout').get().timeout, 5000);
    assert.equal(db.prepare('PRAGMA synchronous').get().synchronous, 1); // NORMAL
  } finally {
    db.close();
  }
  assert.throws(() => openDatabase({}), (err) => err.code === 'E_VALIDATION');
});

test('applySchema：幂等，版本写入 1，表齐全', (t) => {
  const { db } = makeTestDb(t, { withSchema: false });
  assert.equal(getSchemaVersion(db), undefined);

  assert.equal(applySchema(db), 1);
  assert.equal(getSchemaVersion(db), 1);
  assert.equal(applySchema(db), 1);
  assert.equal(getSchemaVersion(db), 1);

  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .map((row) => row.name);
  assert.deepEqual(tables, EXPECTED_TABLES);

  const indexes = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .map((row) => row.name);
  for (const name of [
    'ux_console_account_active',
    'ux_account_console_active',
    'ux_shift_open',
    'ix_orders_date_status',
    'ix_order_lines_order',
    'ix_order_lines_status',
    'ix_stock_movement_game',
    'ix_member_txn_member',
    'ix_audit_at',
  ]) {
    assert.ok(indexes.includes(name), `缺少索引 ${name}`);
  }
});

test('外键约束生效，删除被引用房间被拒绝', (t) => {
  const { db } = makeTestDb(t);
  const room = createRoom(db, { name: '大厅', room_type: 'HALL' });

  // 直接插入不存在房间的主机 → 外键约束失败
  assert.throws(
    () =>
      db
        .prepare(
          "INSERT INTO console (id, code, room_id, created_at, updated_at) VALUES ('c1', 'C1', 'missing-room', 0, 0)",
        )
        .run(),
    /FOREIGN KEY constraint failed/,
  );

  createConsole(db, { code: 'PS5-01', room_id: room.id });
  assert.throws(
    () => db.prepare('DELETE FROM room WHERE id = ?').run(room.id),
    /FOREIGN KEY constraint failed/,
  );
});

test('UNIQUE / CHECK 约束由数据库兜底', (t) => {
  const { db } = makeTestDb(t);
  createRoom(db, { name: '大厅', room_type: 'HALL' });
  assert.throws(
    () => db.prepare("INSERT INTO room (id, name, room_type, created_at, updated_at) VALUES ('r2','大厅','HALL',0,0)").run(),
    /UNIQUE constraint failed: room.name/,
  );

  assert.throws(
    () =>
      db
        .prepare(
          "INSERT INTO product (id, name, category, price_cents, stock_qty, created_at, updated_at) VALUES ('p1','坏商品','DRINK',100,-1,0,0)",
        )
        .run(),
    /CHECK constraint failed: stock_qty>=0/,
  );

  assert.throws(
    () =>
      db
        .prepare(
          "INSERT INTO member (id, name, phone, balance_cents, created_at, updated_at) VALUES ('m1','张三','13800000009',-1,0,0)",
        )
        .run(),
    /CHECK constraint failed: balance_cents>=0/,
  );

  assert.throws(
    () =>
      db
        .prepare(
          "INSERT INTO game_stock (id, game_id, edition, total_qty, in_use_qty, created_at, updated_at) VALUES ('gs','nope','PHYSICAL',1,0,0,0)",
        )
        .run(),
    /FOREIGN KEY constraint failed/,
  );

  // 0 <= in_use_qty <= total_qty
  db.prepare(
    "INSERT INTO game (id, title, platform, created_at, updated_at) VALUES ('g1','测试游戏','PS5',0,0)",
  ).run();
  assert.throws(
    () =>
      db
        .prepare(
          "INSERT INTO game_stock (id, game_id, edition, total_qty, in_use_qty, created_at, updated_at) VALUES ('gs2','g1','PHYSICAL',1,2,0,0)",
        )
        .run(),
    /CHECK constraint failed/,
  );
});

test('部分唯一索引：一台主机/一个账号最多一个 active 绑定', (t) => {
  const { db } = makeTestDb(t);
  const room = createRoom(db, { name: '大厅', room_type: 'HALL' });
  const console1 = createConsole(db, { code: 'PS5-01', room_id: room.id });
  const console2 = createConsole(db, { code: 'PS5-02', room_id: room.id });
  const accountA = createAccount(db, { platform: 'PS5', display_name: 'A' });
  const accountB = createAccount(db, { platform: 'PS5', display_name: 'B' });

  bindAccount(db, { console_id: console1.id, account_id: accountA.id });
  // 换绑：旧绑定置 0，新绑定生效
  const second = bindAccount(db, { console_id: console1.id, account_id: accountB.id });
  assert.equal(second.active, 1);

  const activeRows = db
    .prepare('SELECT * FROM console_account WHERE console_id = ? AND active = 1')
    .all(console1.id);
  assert.equal(activeRows.length, 1);
  assert.equal(activeRows[0].account_id, accountB.id);

  // 账号 B 换绑到主机 2：主机 1 的绑定随之失效
  bindAccount(db, { console_id: console2.id, account_id: accountB.id });
  const activeForB = db
    .prepare('SELECT * FROM console_account WHERE account_id = ? AND active = 1')
    .all(accountB.id);
  assert.equal(activeForB.length, 1);
  assert.equal(activeForB[0].console_id, console2.id);

  // 绕过 repo 直接插第二条 active → 部分唯一索引拒绝
  assert.throws(
    () =>
      db
        .prepare(
          "INSERT INTO console_account (id, console_id, account_id, since, active) VALUES ('bad', ?, ?, 0, 1)",
        )
        .run(console2.id, accountA.id),
    /UNIQUE constraint failed: console_account\.(console_id|account_id)/,
  );
});

test('withTransaction：异常回滚并 rethrow，返回值透传', (t) => {
  const { db } = makeTestDb(t);

  const result = withTransaction(db, () => 42);
  assert.equal(result, 42);

  assert.throws(
    () =>
      withTransaction(db, () => {
        createRoom(db, { name: '回滚房', room_type: 'HALL' });
        throw new AppError('E_INVALID_STATE', '故意失败');
      }),
    (err) => err.code === 'E_INVALID_STATE',
  );
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM room').get().n, 0);

  // 事务失败后连接仍可用
  createRoom(db, { name: '正常房', room_type: 'HALL' });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM room').get().n, 1);
});

test('withTransaction：嵌套 SAVEPOINT，内层回滚不影响外层', (t) => {
  const { db } = makeTestDb(t);

  withTransaction(db, () => {
    createRoom(db, { name: '外层房', room_type: 'HALL' });
    try {
      withTransaction(db, () => {
        createRoom(db, { name: '内层房', room_type: 'HALL' });
        throw new AppError('E_INVALID_STATE', '内层失败');
      });
    } catch (err) {
      assert.equal(err.code, 'E_INVALID_STATE');
    }
    createRoom(db, { name: '外层房2', room_type: 'HALL' });
  });

  const names = db
    .prepare('SELECT name FROM room ORDER BY name')
    .all()
    .map((row) => row.name);
  assert.deepEqual(names, ['外层房', '外层房2']);
});

test('withTransaction：异步回调被拒绝并回滚', (t) => {
  const { db } = makeTestDb(t);
  assert.throws(
    () =>
      withTransaction(db, async () => {
        createRoom(db, { name: '异步房', room_type: 'HALL' });
        return 1;
      }),
    (err) => err.code === 'E_INTERNAL',
  );
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM room').get().n, 0);
  assert.throws(() => withTransaction(db, null), (err) => err.code === 'E_VALIDATION');
});

test('repo 返回普通对象：可 JSON 序列化、无 BigInt、可 deepEqual', (t) => {
  const { db } = makeTestDb(t);
  const room = createRoom(db, { name: '大厅', room_type: 'HALL', capacity: 8 });
  assert.equal(Object.getPrototypeOf(room), Object.prototype);
  for (const value of Object.values(room)) assert.notEqual(typeof value, 'bigint');
  assert.deepEqual(JSON.parse(JSON.stringify(room)), room);
  assert.equal(room.created_at, room.updated_at);
  assert.equal(room.status, 'ACTIVE');
});

test('expectCode 辅助函数行为正确', () => {
  assert.equal(expectCode(() => { throw new AppError('E_CONFLICT', 'x'); }, 'E_CONFLICT').code, 'E_CONFLICT');
  assert.throws(() => expectCode(() => 1, 'E_CONFLICT'), /期望抛出/);
});
