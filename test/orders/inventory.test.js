/**
 * 库存服务：可用数、占用/释放流水、数字可玩性、一致性报告与对账。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  assertAvailable,
  assertPlayable,
  availableQty,
  consistencyReport,
  consumeGame,
  playableGamesForConsole,
  reconcileDigitalStock,
  releaseGame,
} from '../../server/services/inventory.js';
import { unbindAccount } from '../../server/db/repos/account.js';
import { createGame } from '../../server/db/repos/game.js';
import {
  createFixtures,
  expectCode,
  insertStore,
  makeTestDb,
  rowCount,
} from './_fixtures.js';

function setup(t) {
  const { db } = makeTestDb(t);
  insertStore(db);
  const f = createFixtures(db);
  return { db, f };
}

test('availableQty / assertAvailable：总数减在店数，缺库存按 0，非法输入错误码', (t) => {
  const { db, f } = setup(t);

  assert.equal(availableQty(db, f.gow.id, 'PHYSICAL'), 3);
  assert.equal(availableQty(db, f.astro.id, 'DIGITAL'), 1);
  assert.equal(assertAvailable(db, { game_id: f.gow.id, edition: 'PHYSICAL' }), 3);

  const noStock = createGame(db, { title: '无库存游戏', platform: 'PS5' });
  assert.equal(availableQty(db, noStock.id, 'PHYSICAL'), 0);
  const insufficient = expectCode(
    () => assertAvailable(db, { game_id: noStock.id, edition: 'PHYSICAL' }),
    'E_STOCK_INSUFFICIENT',
  );
  assert.equal(insufficient.details.available_qty, 0);

  expectCode(() => availableQty(db, 'missing-game', 'PHYSICAL'), 'E_NOT_FOUND');
  expectCode(() => availableQty(db, f.gow.id, 'BOTH'), 'E_VALIDATION');
  expectCode(() => assertAvailable(db, { game_id: f.gow.id }), 'E_VALIDATION');
  expectCode(() => consumeGame(db, { game_id: f.gow.id }), 'E_VALIDATION');
});

test('consumeGame / releaseGame：in_use 原子增减并写 SESSION_OPEN/SESSION_CLOSE 流水', (t) => {
  const { db, f } = setup(t);

  assert.equal(availableQty(db, f.gow.id, 'PHYSICAL'), 3);
  consumeGame(db, { game_id: f.gow.id, edition: 'PHYSICAL', ref_id: 'line-1', actor: 'alice' });
  assert.equal(availableQty(db, f.gow.id, 'PHYSICAL'), 2);
  assert.equal(Number(db.prepare('SELECT in_use_qty FROM game_stock WHERE game_id = ? AND edition = ?').get(f.gow.id, 'PHYSICAL').in_use_qty), 1);

  const open = db.prepare('SELECT * FROM stock_movement WHERE ref_id = ? ORDER BY rowid DESC LIMIT 1').get('line-1');
  assert.equal(open.reason, 'SESSION_OPEN');
  assert.equal(open.field, 'in_use');
  assert.equal(Number(open.delta), 1);
  assert.equal(Number(open.qty_after), 1);
  assert.equal(open.ref_type, 'order_line');
  assert.equal(open.actor, 'alice');

  releaseGame(db, { game_id: f.gow.id, edition: 'PHYSICAL', ref_id: 'line-1', actor: 'alice' });
  assert.equal(availableQty(db, f.gow.id, 'PHYSICAL'), 3);
  const close = db.prepare('SELECT * FROM stock_movement WHERE ref_id = ? ORDER BY rowid DESC LIMIT 1').get('line-1');
  assert.equal(close.reason, 'SESSION_CLOSE');
  assert.equal(close.field, 'in_use');
  assert.equal(Number(close.delta), -1);
  assert.equal(Number(close.qty_after), 0);

  consumeGame(db, { game_id: f.gow.id, edition: 'PHYSICAL', ref_id: 'line-2' });
  consumeGame(db, { game_id: f.gow.id, edition: 'PHYSICAL', ref_id: 'line-3' });
  consumeGame(db, { game_id: f.gow.id, edition: 'PHYSICAL', ref_id: 'line-4' });
  assert.equal(availableQty(db, f.gow.id, 'PHYSICAL'), 0);
  expectCode(
    () => consumeGame(db, { game_id: f.gow.id, edition: 'PHYSICAL', ref_id: 'line-5' }),
    'E_STOCK_INSUFFICIENT',
  );
  assert.equal(availableQty(db, f.gow.id, 'PHYSICAL'), 0);

  releaseGame(db, { game_id: f.gow.id, edition: 'PHYSICAL', ref_id: 'line-2' });
  releaseGame(db, { game_id: f.gow.id, edition: 'PHYSICAL', ref_id: 'line-3' });
  releaseGame(db, { game_id: f.gow.id, edition: 'PHYSICAL', ref_id: 'line-4' });
  assert.equal(availableQty(db, f.gow.id, 'PHYSICAL'), 3);
  expectCode(
    () => releaseGame(db, { game_id: f.gow.id, edition: 'PHYSICAL', ref_id: 'line-2' }),
    'E_INVALID_STATE',
  );

  // 8 次成功变动 = 1 open + 1 close + 3 open + 3 close；失败的调用不写流水。
  assert.equal(rowCount(db, 'stock_movement'), 8);
});

test('assertPlayable：实体直接通过；数字必须主机绑定拥有 ACTIVE 授权的账号', (t) => {
  const { db, f } = setup(t);

  assert.equal(
    assertPlayable(db, {
      console_id: f.console3.id,
      game_id: f.gow.id,
      edition: 'PHYSICAL',
    }),
    undefined,
  );

  const playable = assertPlayable(db, {
    console_id: f.console1.id,
    game_id: f.astro.id,
    edition: 'DIGITAL',
  });
  assert.equal(playable.length, 1);
  assert.equal(playable[0].id, f.astro.id);

  const blocked = expectCode(
    () =>
      assertPlayable(db, {
        console_id: f.console3.id,
        game_id: f.astro.id,
        edition: 'DIGITAL',
      }),
    'E_GAME_NOT_PLAYABLE',
  );
  assert.equal(blocked.details.console_id, f.console3.id);
  assert.equal(blocked.details.game_id, f.astro.id);

  expectCode(
    () =>
      assertPlayable(db, { console_id: 'missing-console', game_id: f.astro.id, edition: 'DIGITAL' }),
    'E_NOT_FOUND',
  );
  expectCode(
    () => assertPlayable(db, { console_id: f.console1.id, game_id: f.astro.id, edition: 'DIGITALX' }),
    'E_VALIDATION',
  );

  const games = playableGamesForConsole(db, f.console1.id);
  assert.deepEqual(games.map((game) => game.id), [f.astro.id]);
  assert.deepEqual(playableGamesForConsole(db, f.console3.id), []);

  unbindAccount(db, { console_id: f.console1.id, actor: 'test' });
  expectCode(
    () =>
      assertPlayable(db, {
        console_id: f.console1.id,
        game_id: f.astro.id,
        edition: 'DIGITAL',
      }),
    'E_GAME_NOT_PLAYABLE',
  );
});

test('consistencyReport + reconcileDigitalStock：差异 → dry_run → 写 ADJUST → 一致', (t) => {
  const { db, f } = setup(t);

  const before = consistencyReport(db);
  assert.equal(before.items.length, 1);
  const item = before.items[0];
  assert.equal(item.game_id, f.astro.id);
  assert.equal(item.title, '宇宙机器人');
  assert.equal(item.edition, 'DIGITAL');
  assert.equal(item.current_qty, 1);
  assert.equal(item.license_qty, 2);
  assert.equal(item.delta, 1);
  assert.equal(before.consistent, false);
  assert.doesNotThrow(() => JSON.stringify(before));

  const dry = reconcileDigitalStock(db, { actor: 'auditor' });
  assert.equal(dry.fixed, 0);
  assert.equal(dry.items.length, 1);
  assert.equal(dry.items[0].delta, 1);
  assert.equal(availableQty(db, f.astro.id, 'DIGITAL'), 1);
  assert.equal(rowCount(db, 'stock_movement'), 0);

  const fixed = reconcileDigitalStock(db, { actor: 'auditor', dry_run: false });
  assert.equal(fixed.fixed, 1);
  assert.equal(availableQty(db, f.astro.id, 'DIGITAL'), 2);
  assert.equal(rowCount(db, 'stock_movement'), 1);
  const movement = db.prepare('SELECT * FROM stock_movement WHERE game_id = ?').get(f.astro.id);
  assert.equal(movement.reason, 'ADJUST');
  assert.equal(movement.field, 'total');
  assert.equal(Number(movement.delta), 1);
  assert.equal(Number(movement.qty_after), 2);
  assert.equal(movement.ref_type, 'RECONCILE');
  assert.equal(movement.actor, 'auditor');

  const after = consistencyReport(db);
  assert.equal(after.consistent, true);
  assert.equal(after.items[0].delta, 0);
  assert.equal(after.items[0].current_qty, 2);
  assert.equal(after.items[0].license_qty, 2);

  const again = reconcileDigitalStock(db, { actor: 'auditor', dry_run: false });
  assert.equal(again.fixed, 0);
  assert.equal(rowCount(db, 'stock_movement'), 1);
});
