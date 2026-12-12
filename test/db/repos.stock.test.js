/**
 * 游戏与游戏库存 repo：CRUD、upsert、原子调整、流水、数字库存对账。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { addAccountGame, createAccount } from '../../server/db/repos/account.js';
import {
  countGameRefs,
  createGame,
  deleteGame,
  getGame,
  listGames,
  updateGame,
} from '../../server/db/repos/game.js';
import {
  adjustGameStock,
  getGameStock,
  listGameStock,
  listStockMovements,
  reconcileDigitalTotals,
  upsertGameStock,
} from '../../server/db/repos/gameStock.js';
import { expectCode, makeTestDb } from './_util.js';

function createStockFixtures(db) {
  const gow = createGame(db, { title: '战神5', platform: 'PS5', publisher: '索尼' });
  const zelda = createGame(db, { title: '塞尔达', platform: 'SWITCH', publisher: '任天堂' });
  upsertGameStock(db, {
    game_id: gow.id,
    edition: 'PHYSICAL',
    total_qty: 3,
    cost_cents: 35000,
    amortize_months: 24,
    acquired_at: '2025-06-01',
  });
  upsertGameStock(db, {
    game_id: zelda.id,
    edition: 'PHYSICAL',
    total_qty: 2,
    cost_cents: 30000,
    amortize_months: 24,
    acquired_at: '2025-06-01',
  });
  return { gow, zelda };
}

test('game：CRUD、唯一(title,platform)、列表筛选与删除保护', (t) => {
  const { db } = makeTestDb(t);
  const game = createGame(db, { title: '战神5', platform: 'PS5' });
  assert.equal(game.publisher, '');
  assert.equal(game.status, 'ACTIVE');
  assert.equal(game.note, '');

  createGame(db, { title: '战神5', platform: 'SWITCH' });
  assert.equal(listGames(db).length, 2);
  assert.deepEqual(listGames(db, { platform: 'PS5' }).map((item) => item.id), [game.id]);

  const updated = updateGame(db, game.id, { publisher: '索尼互动娱乐', status: 'RETIRED' });
  assert.equal(updated.publisher, '索尼互动娱乐');
  assert.equal(listGames(db, { status: 'RETIRED' }).length, 1);
  assert.deepEqual(listGames(db, { q: '互动' }).map((item) => item.id), [game.id]);

  expectCode(
    () => createGame(db, { title: '战神5', platform: 'PS5' }),
    'E_CONFLICT',
  );
  expectCode(() => updateGame(db, 'missing', { publisher: 'x' }), 'E_NOT_FOUND');
  expectCode(() => deleteGame(db, 'missing'), 'E_NOT_FOUND');

  // 有库存引用的游戏不能删除
  upsertGameStock(db, { game_id: game.id, edition: 'PHYSICAL', total_qty: 1 });
  assert.equal(countGameRefs(db, game.id), 1);
  expectCode(() => deleteGame(db, game.id), 'E_CONFLICT');

  // 无引用游戏可以删除
  const free = createGame(db, { title: '临时游戏', platform: 'PS5' });
  assert.deepEqual(deleteGame(db, free.id), { id: free.id, deleted: true });
  assert.equal(getGame(db, free.id), undefined);
});

test('gameStock：upsert 创建/更新、JOIN 字段与过滤', (t) => {
  const { db } = makeTestDb(t);
  const { gow, zelda } = createStockFixtures(db);

  const physical = getGameStock(db, { game_id: gow.id, edition: 'PHYSICAL' });
  assert.equal(physical.total_qty, 3);
  assert.equal(physical.in_use_qty, 0);
  assert.equal(physical.available_qty, 3);
  assert.equal(physical.title, '战神5');
  assert.equal(physical.platform, 'PS5');
  assert.equal(physical.cost_cents, 35000);

  // 不带 edition 时优先返回实体库存
  assert.equal(getGameStock(db, { game_id: gow.id }).edition, 'PHYSICAL');

  // upsert 更新 total/cost，保留 in_use 与 created_at
  adjustGameStock(db, {
    game_id: gow.id,
    edition: 'PHYSICAL',
    field: 'in_use',
    delta: 1,
    reason: 'SESSION_OPEN',
  });
  const before = getGameStock(db, { game_id: gow.id, edition: 'PHYSICAL' });
  const updated = upsertGameStock(db, {
    game_id: gow.id,
    edition: 'PHYSICAL',
    total_qty: 5,
    cost_cents: 30000,
    amortize_months: 36,
    acquired_at: '2025-07-01',
  });
  assert.equal(updated.total_qty, 5);
  assert.equal(updated.in_use_qty, 1);
  assert.equal(updated.cost_cents, 30000);
  assert.equal(updated.amortize_months, 36);
  assert.equal(updated.created_at, before.created_at);

  // 列表 JOIN 与过滤
  upsertGameStock(db, { game_id: gow.id, edition: 'DIGITAL', total_qty: 0 });
  assert.equal(listGameStock(db).length, 3);
  assert.deepEqual(
    listGameStock(db, { edition: 'PHYSICAL' }).map((item) => item.title),
    ['塞尔达', '战神5'],
  );
  assert.deepEqual(listGameStock(db, { q: '战神' }).map((item) => item.edition), ['DIGITAL', 'PHYSICAL']);
  // low_only：无可用库存的 digital 行（4 张实体中 1 张在店，其余可用）
  assert.deepEqual(listGameStock(db, { low_only: true }).map((item) => item.edition), ['DIGITAL']);

  // total 不能小于 in_use
  expectCode(
    () => upsertGameStock(db, { game_id: gow.id, edition: 'PHYSICAL', total_qty: 0 }),
    'E_CONFLICT',
  );
  expectCode(
    () => upsertGameStock(db, { game_id: 'missing', edition: 'PHYSICAL', total_qty: 1 }),
    'E_NOT_FOUND',
  );
  expectCode(
    () => upsertGameStock(db, { game_id: zelda.id, edition: 'BAD', total_qty: 1 }),
    'E_VALIDATION',
  );
});

test('adjustGameStock：total/in_use 边界、流水与失败回滚', (t) => {
  const { db } = makeTestDb(t);
  const { gow } = createStockFixtures(db);
  const stockArgs = { game_id: gow.id, edition: 'PHYSICAL' };

  const afterPurchase = adjustGameStock(db, {
    ...stockArgs,
    field: 'total',
    delta: 2,
    reason: 'PURCHASE',
    note: '入库',
    actor: 'tester',
  });
  assert.equal(afterPurchase.total_qty, 5);
  assert.equal(afterPurchase.in_use_qty, 0);

  const afterAdjust = adjustGameStock(db, {
    ...stockArgs,
    field: 'total',
    delta: -1,
    reason: 'ADJUST',
  });
  assert.equal(afterAdjust.total_qty, 4);

  const opened = adjustGameStock(db, {
    ...stockArgs,
    field: 'in_use',
    delta: 1,
    reason: 'SESSION_OPEN',
  });
  assert.equal(opened.in_use_qty, 1);
  assert.equal(opened.available_qty, 3);

  // 总数不能降到在店数量以下
  expectCode(
    () => adjustGameStock(db, { ...stockArgs, field: 'total', delta: -4, reason: 'ADJUST' }),
    'E_STOCK_INSUFFICIENT',
  );
  assert.equal(getGameStock(db, stockArgs).total_qty, 4);
  assert.equal(getGameStock(db, stockArgs).in_use_qty, 1);

  // 在店数量不能为负 / 超过总数
  expectCode(
    () => adjustGameStock(db, { ...stockArgs, field: 'in_use', delta: -2, reason: 'SESSION_CLOSE' }),
    'E_INVALID_STATE',
  );
  expectCode(
    () => adjustGameStock(db, { ...stockArgs, field: 'in_use', delta: 4, reason: 'SESSION_OPEN' }),
    'E_INVALID_STATE',
  );

  // 关闭 1 张再关闭 1 张 → 0；再关 → 负数
  adjustGameStock(db, { ...stockArgs, field: 'in_use', delta: -1, reason: 'SESSION_CLOSE' });
  assert.equal(getGameStock(db, stockArgs).in_use_qty, 0);
  expectCode(
    () => adjustGameStock(db, { ...stockArgs, field: 'in_use', delta: -1, reason: 'SESSION_CLOSE' }),
    'E_INVALID_STATE',
  );

  // total 不能为负
  expectCode(
    () => adjustGameStock(db, { ...stockArgs, field: 'total', delta: -5, reason: 'ADJUST' }),
    'E_STOCK_INSUFFICIENT',
  );

  // 非法入参与不存在的库存
  expectCode(
    () => adjustGameStock(db, { ...stockArgs, field: 'bad', delta: 1, reason: 'ADJUST' }),
    'E_VALIDATION',
  );
  expectCode(
    () => adjustGameStock(db, { ...stockArgs, field: 'total', delta: 1, reason: 'BAD' }),
    'E_VALIDATION',
  );
  expectCode(
    () => adjustGameStock(db, { ...stockArgs, field: 'total', delta: 1.5, reason: 'ADJUST' }),
    'E_VALIDATION',
  );
  expectCode(
    () =>
      adjustGameStock(db, {
        game_id: 'missing',
        edition: 'PHYSICAL',
        field: 'total',
        delta: 1,
        reason: 'ADJUST',
      }),
    'E_NOT_FOUND',
  );

  // 流水：4 次成功调整（+2、-1、in_use +1、in_use -1），失败调整不写流水
  const movements = listStockMovements(db, { game_id: gow.id, edition: 'PHYSICAL' });
  assert.equal(movements.length, 4);
  assert.deepEqual(
    movements.map((item) => [item.field, item.delta, item.qty_after]),
    [
      ['in_use', -1, 0],
      ['in_use', 1, 1],
      ['total', -1, 4],
      ['total', 2, 5],
    ],
  );
  assert.equal(movements[3].reason, 'PURCHASE');
  assert.equal(movements[3].actor, 'tester');
  assert.equal(movements[3].note, '入库');
  assert.equal(listStockMovements(db, { game_id: gow.id, limit: 2 }).length, 2);
});

test('reconcileDigitalTotals：dry run 与写入 ADJUST 流水', (t) => {
  const { db } = makeTestDb(t);
  const game = createGame(db, { title: '宇宙机器人', platform: 'PS5' });
  const account = createAccount(db, { platform: 'PS5', display_name: '主账号' });
  upsertGameStock(db, {
    game_id: game.id,
    edition: 'DIGITAL',
    total_qty: 0,
    cost_cents: 29800,
    amortize_months: 24,
    acquired_at: '2025-06-01',
  });
  addAccountGame(db, { account_id: account.id, game_id: game.id, status: 'ACTIVE' });

  const dry = reconcileDigitalTotals(db, {});
  assert.equal(dry.fixed, 0);
  assert.deepEqual(dry.items, [
    {
      game_id: game.id,
      title: '宇宙机器人',
      current_qty: 0,
      license_qty: 1,
      delta: 1,
    },
  ]);
  assert.equal(getGameStock(db, { game_id: game.id, edition: 'DIGITAL' }).total_qty, 0);
  assert.equal(listStockMovements(db, { game_id: game.id }).length, 0);

  const applied = reconcileDigitalTotals(db, { dry_run: false, actor: 'tester' });
  assert.equal(applied.fixed, 1);
  assert.equal(getGameStock(db, { game_id: game.id, edition: 'DIGITAL' }).total_qty, 1);
  const movement = listStockMovements(db, { game_id: game.id })[0];
  assert.equal(movement.reason, 'ADJUST');
  assert.equal(movement.field, 'total');
  assert.equal(movement.delta, 1);
  assert.equal(movement.qty_after, 1);
  assert.equal(movement.ref_type, 'RECONCILE');
  assert.equal(movement.actor, 'tester');

  // 已一致 → fixed 0
  assert.equal(reconcileDigitalTotals(db, { dry_run: false }).fixed, 0);

  // 增加授权 → 对账上调
  const secondAccount = createAccount(db, { platform: 'PS5', display_name: '副账号' });
  addAccountGame(db, { account_id: secondAccount.id, game_id: game.id, status: 'ACTIVE' });
  assert.equal(reconcileDigitalTotals(db, { dry_run: false }).fixed, 1);
  assert.equal(getGameStock(db, { game_id: game.id, edition: 'DIGITAL' }).total_qty, 2);

  // 过期授权不计入 → 对账下调
  db.prepare("UPDATE account_game SET status = 'EXPIRED' WHERE account_id = ?").run(secondAccount.id);
  const down = reconcileDigitalTotals(db, { dry_run: false });
  assert.equal(down.items[0].license_qty, 1);
  assert.equal(down.items[0].delta, -1);
  assert.equal(down.fixed, 1);
  assert.equal(getGameStock(db, { game_id: game.id, edition: 'DIGITAL' }).total_qty, 1);
});

test('reconcileDigitalTotals：结果小于在店数量时抛 E_INVALID_STATE 且整体回滚', (t) => {
  const { db } = makeTestDb(t);
  const game = createGame(db, { title: '黑神话：悟空', platform: 'PS5' });
  const account = createAccount(db, { platform: 'PS5', display_name: '主账号' });
  upsertGameStock(db, {
    game_id: game.id,
    edition: 'DIGITAL',
    total_qty: 2,
    cost_cents: 29800,
    amortize_months: 24,
  });
  addAccountGame(db, { account_id: account.id, game_id: game.id, status: 'ACTIVE' });
  // 2 张数字库存中 2 张在店
  adjustGameStock(db, { game_id: game.id, edition: 'DIGITAL', field: 'in_use', delta: 2, reason: 'SESSION_OPEN' });
  const movementCountBefore = listStockMovements(db, { game_id: game.id }).length;

  expectCode(() => reconcileDigitalTotals(db, { dry_run: false }), 'E_INVALID_STATE');
  assert.equal(getGameStock(db, { game_id: game.id, edition: 'DIGITAL' }).total_qty, 2);
  assert.equal(getGameStock(db, { game_id: game.id, edition: 'DIGITAL' }).in_use_qty, 2);
  assert.equal(listStockMovements(db, { game_id: game.id }).length, movementCountBefore);
});
