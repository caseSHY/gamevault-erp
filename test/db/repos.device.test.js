/**
 * 主机与游戏账号 repo：CRUD、授权、绑定唯一性、可玩性查询、引用保护。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addAccountGame,
  bindAccount,
  countAccountRefs,
  createAccount,
  deleteAccount,
  getAccount,
  listAccountGames,
  listAccounts,
  listBindings,
  listPlayableGames,
  removeAccountGame,
  unbindAccount,
  updateAccount,
} from '../../server/db/repos/account.js';
import {
  countConsoleRefs,
  createConsole,
  deleteConsole,
  getConsole,
  getConsoleAccount,
  listConsoles,
  setConsoleStatus,
  updateConsole,
} from '../../server/db/repos/console.js';
import { createOrder, createOrderLine } from '../../server/db/repos/order.js';
import { createRoom } from '../../server/db/repos/room.js';
import { expectCode, makeTestDb } from './_util.js';

test('console：CRUD 默认值、状态切换、唯一约束与引用保护', (t) => {
  const { db } = makeTestDb(t);
  const room = createRoom(db, { name: '大厅', room_type: 'HALL' });
  const consoleRow = createConsole(db, { code: 'PS5-01', room_id: room.id });
  assert.equal(consoleRow.model, 'PS5');
  assert.equal(consoleRow.status, 'AVAILABLE');
  assert.equal(consoleRow.purchase_price_cents, 0);
  assert.equal(consoleRow.depreciation_months, 36);
  assert.equal(consoleRow.residual_cents, 0);

  const console2 = createConsole(db, { code: 'PS5-02', room_id: room.id, model: 'PS5_PRO' });
  assert.deepEqual(listConsoles(db, { room_id: room.id }).map((item) => item.code), ['PS5-01', 'PS5-02']);
  assert.equal(listConsoles(db, { status: 'MAINTENANCE' }).length, 0);

  const updated = updateConsole(db, console2.id, {
    status: 'MAINTENANCE',
    purchase_price_cents: 389900,
    purchase_date: '2025-06-01',
  });
  assert.equal(updated.purchase_price_cents, 389900);
  assert.equal(listConsoles(db, { status: 'MAINTENANCE' }).length, 1);

  const available = setConsoleStatus(db, consoleRow.id, 'AVAILABLE');
  assert.equal(available.status, 'AVAILABLE');
  const inUse = setConsoleStatus(db, consoleRow.id, 'IN_USE');
  assert.equal(inUse.status, 'IN_USE');
  expectCode(() => setConsoleStatus(db, 'missing', 'AVAILABLE'), 'E_NOT_FOUND');
  expectCode(() => setConsoleStatus(db, consoleRow.id, 'BROKEN'), 'E_VALIDATION');

  expectCode(() => createConsole(db, { code: 'PS5-01', room_id: room.id }), 'E_CONFLICT');
  expectCode(() => createConsole(db, { code: 'PS5-09', room_id: 'missing' }), 'E_CONFLICT');
  expectCode(() => updateConsole(db, 'missing', { note: 'x' }), 'E_NOT_FOUND');
  expectCode(() => deleteConsole(db, 'missing'), 'E_NOT_FOUND');

  // 绑定历史也算引用
  const account = createAccount(db, { platform: 'PS5', display_name: '主账号' });
  bindAccount(db, { console_id: consoleRow.id, account_id: account.id });
  assert.equal(countConsoleRefs(db, consoleRow.id), 1);
  expectCode(() => deleteConsole(db, consoleRow.id), 'E_CONFLICT');

  // 未被引用的主机可删除
  assert.deepEqual(deleteConsole(db, console2.id), { id: console2.id, deleted: true });
  assert.equal(getConsole(db, console2.id), undefined);
});

test('console：被订单明细引用时不能删除', (t) => {
  const { db } = makeTestDb(t);
  const room = createRoom(db, { name: '大厅', room_type: 'HALL' });
  const consoleRow = createConsole(db, { code: 'PS5-01', room_id: room.id });
  const order = createOrder(db, { room_id: room.id });
  createOrderLine(db, {
    order_id: order.id,
    kind: 'SERVICE',
    console_id: consoleRow.id,
    hourly_price_cents: 6000,
    amount_cents: 6000,
  });
  assert.equal(countConsoleRefs(db, consoleRow.id), 1);
  expectCode(() => deleteConsole(db, consoleRow.id), 'E_CONFLICT');
});

test('account：CRUD、列表筛选、授权唯一性与引用保护', (t) => {
  const { db } = makeTestDb(t);
  db.prepare(
    "INSERT INTO game (id, title, platform, created_at, updated_at) VALUES ('g1', '宇宙机器人', 'PS5', 0, 0)",
  ).run();

  const account = createAccount(db, {
    platform: 'PS5',
    account_email: 'psn.main@gamevault.local',
    display_name: 'PS5 主账号',
    region: '香港',
  });
  assert.equal(account.status, 'ACTIVE');
  createAccount(db, { platform: 'SWITCH', display_name: 'Switch 账号', account_email: 'switch@x.local' });

  assert.equal(listAccounts(db).length, 2);
  assert.deepEqual(listAccounts(db, { platform: 'PS5' }).map((item) => item.id), [account.id]);
  assert.deepEqual(listAccounts(db, { q: 'switch' }).length, 1);

  const updated = updateAccount(db, account.id, { display_name: '主账号-改名', status: 'DISABLED' });
  assert.equal(updated.display_name, '主账号-改名');
  assert.equal(getAccount(db, account.id).status, 'DISABLED');
  expectCode(() => updateAccount(db, 'missing', { note: 'x' }), 'E_NOT_FOUND');
  expectCode(() => deleteAccount(db, 'missing'), 'E_NOT_FOUND');

  // 授权唯一性
  const license = addAccountGame(db, {
    account_id: account.id,
    game_id: 'g1',
    license_type: 'PURCHASE',
    status: 'ACTIVE',
    acquired_at: '2025-06-01',
  });
  assert.equal(license.license_type, 'PURCHASE');
  expectCode(
    () => addAccountGame(db, { account_id: account.id, game_id: 'g1' }),
    'E_CONFLICT',
  );
  expectCode(
    () => addAccountGame(db, { account_id: 'missing', game_id: 'g1' }),
    'E_NOT_FOUND',
  );
  expectCode(
    () => addAccountGame(db, { account_id: account.id, game_id: 'missing' }),
    'E_NOT_FOUND',
  );

  const games = listAccountGames(db, account.id);
  assert.equal(games.length, 1);
  assert.equal(games[0].title, '宇宙机器人');
  assert.equal(games[0].game_platform, 'PS5');

  assert.equal(countAccountRefs(db, account.id), 1);
  expectCode(() => deleteAccount(db, account.id), 'E_CONFLICT');

  assert.deepEqual(removeAccountGame(db, account.id, 'g1'), {
    account_id: account.id,
    game_id: 'g1',
    deleted: true,
  });
  expectCode(() => removeAccountGame(db, account.id, 'g1'), 'E_NOT_FOUND');
  assert.equal(listAccountGames(db, account.id).length, 0);

  // 无引用账号可以删除
  const free = createAccount(db, { platform: 'PS5', display_name: '临时账号' });
  assert.deepEqual(deleteAccount(db, free.id), { id: free.id, deleted: true });
});

test('bindAccount / unbindAccount：换绑唯一性与绑定历史', (t) => {
  const { db } = makeTestDb(t);
  const room = createRoom(db, { name: '大厅', room_type: 'HALL' });
  const console1 = createConsole(db, { code: 'PS5-01', room_id: room.id });
  const console2 = createConsole(db, { code: 'PS5-02', room_id: room.id });
  const accountA = createAccount(db, { platform: 'PS5', display_name: 'A', account_email: 'a@x.local' });
  const accountB = createAccount(db, { platform: 'PS5', display_name: 'B', account_email: 'b@x.local' });

  assert.equal(getConsoleAccount(db, console1.id), undefined);

  const first = bindAccount(db, { console_id: console1.id, account_id: accountA.id, note: '首发绑定' });
  assert.equal(first.active, 1);
  assert.equal(first.note, '首发绑定');
  assert.equal(typeof first.since, 'number');
  const bound = getConsoleAccount(db, console1.id);
  assert.equal(bound.account_id, accountA.id);
  assert.equal(bound.display_name, 'A');
  assert.equal(bound.account_email, 'a@x.local');
  assert.equal(bound.platform, 'PS5');

  // 同一主机换绑：旧绑定失效
  bindAccount(db, { console_id: console1.id, account_id: accountB.id });
  assert.equal(getConsoleAccount(db, console1.id).account_id, accountB.id);
  const activeForConsole1 = db
    .prepare('SELECT * FROM console_account WHERE console_id = ? AND active = 1')
    .all(console1.id);
  assert.equal(activeForConsole1.length, 1);
  const inactiveA = db
    .prepare('SELECT * FROM console_account WHERE account_id = ? AND active = 0')
    .all(accountA.id);
  assert.equal(inactiveA.length, 1);

  // 同一账号换到另一台主机：主机 1 的绑定失效
  bindAccount(db, { console_id: console2.id, account_id: accountB.id });
  assert.equal(getConsoleAccount(db, console1.id), undefined);
  assert.equal(getConsoleAccount(db, console2.id).account_id, accountB.id);
  assert.equal(
    db.prepare('SELECT COUNT(*) AS n FROM console_account WHERE account_id = ? AND active = 1').get(accountB.id).n,
    1,
  );

  // 绑定历史
  assert.equal(listBindings(db).length, 3);
  assert.equal(listBindings(db, { console_id: console1.id }).length, 2);
  const history = listBindings(db, { console_id: console1.id });
  assert.deepEqual(history.map((item) => item.account_id).sort(), [accountA.id, accountB.id].sort());
  assert.equal(listBindings(db, { console_id: console2.id })[0].console_code, 'PS5-02');
  assert.equal(listBindings(db, { console_id: console2.id })[0].active, 1);

  // 解绑
  const unbound = unbindAccount(db, { console_id: console2.id });
  assert.deepEqual(unbound, { console_id: console2.id, account_id: accountB.id, unbound: true });
  assert.equal(getConsoleAccount(db, console2.id), undefined);
  expectCode(() => unbindAccount(db, { console_id: console2.id }), 'E_INVALID_STATE');

  expectCode(() => bindAccount(db, { console_id: 'missing', account_id: accountA.id }), 'E_NOT_FOUND');
  expectCode(() => bindAccount(db, { console_id: console1.id, account_id: 'missing' }), 'E_NOT_FOUND');
});

test('listPlayableGames：只返回当前绑定账号的有效授权且游戏 ACTIVE', (t) => {
  const { db } = makeTestDb(t);
  const room = createRoom(db, { name: '大厅', room_type: 'HALL' });
  const consoleRow = createConsole(db, { code: 'PS5-01', room_id: room.id });
  const account = createAccount(db, { platform: 'PS5', display_name: '主账号' });
  const otherAccount = createAccount(db, { platform: 'PS5', display_name: '其他账号' });

  const insertGame = (id, title) =>
    db
      .prepare(
        'INSERT INTO game (id, title, platform, status, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 0)',
      )
      .run(id, title, 'PS5', 'ACTIVE');

  insertGame('g1', '宇宙机器人');
  insertGame('g2', '黑神话：悟空');
  insertGame('g3', '其他账号的游戏');

  addAccountGame(db, { account_id: account.id, game_id: 'g1', status: 'ACTIVE' });
  addAccountGame(db, { account_id: account.id, game_id: 'g2', status: 'EXPIRED' });
  addAccountGame(db, { account_id: otherAccount.id, game_id: 'g3', status: 'ACTIVE' });

  // 未绑定 → 无可玩游戏
  assert.deepEqual(listPlayableGames(db, consoleRow.id), []);

  bindAccount(db, { console_id: consoleRow.id, account_id: account.id });
  const playable = listPlayableGames(db, consoleRow.id);
  assert.deepEqual(playable.map((item) => item.id), ['g1']);
  assert.equal(playable[0].title, '宇宙机器人');
  assert.equal(playable[0].license_type, 'PURCHASE');
  assert.equal(playable[0].license_status, 'ACTIVE');
  assert.equal(playable[0].account_id, account.id);

  // 游戏停用后不可玩
  db.prepare("UPDATE game SET status = 'RETIRED' WHERE id = 'g1'").run();
  assert.deepEqual(listPlayableGames(db, consoleRow.id), []);

  // 解绑后不可玩
  db.prepare("UPDATE game SET status = 'ACTIVE' WHERE id = 'g1'").run();
  assert.equal(listPlayableGames(db, consoleRow.id).length, 1);
  unbindAccount(db, { console_id: consoleRow.id });
  assert.deepEqual(listPlayableGames(db, consoleRow.id), []);

  expectCode(() => listPlayableGames(db, 'missing'), 'E_NOT_FOUND');
});
