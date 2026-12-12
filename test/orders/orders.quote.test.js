/**
 * 报价：不写库/不占资源、校验与 create 一致（主机占用除外）、与同一 end_at 结算一致。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  closeOrder,
  createOrder,
  quote,
  settleOrder,
} from '../../server/services/orders.js';
import {
  createFixtures,
  expectCode,
  insertStore,
  makeTestDb,
  rowCount,
} from './_fixtures.js';

const MIN = 60 * 1000;
const HOUR = 60 * MIN;

test('quote 与同一 end_at 的结算金额、明细金额、描述逐项一致（含房费/会员折扣）', (t) => {
  const { db } = makeTestDb(t);
  insertStore(db);
  const f = createFixtures(db);
  const now = Date.now();
  const start = now - 3 * HOUR;
  const end = start + 2 * HOUR;

  const input = {
    room_id: f.private4.id,
    member_id: f.member.id,
    adult_confirmed: true,
    start_at: start,
    services: [
      { service_id: f.serviceBoth.id, console_id: f.privateConsole1.id, start_at: start },
      { service_id: f.serviceBoth.id, console_id: f.privateConsole2.id, start_at: start },
    ],
    products: [{ product_id: f.cola.id, quantity: 2 }],
  };

  const quoted = quote(db, { ...input, end_at: end });
  assert.equal(quoted.subtotal_cents, 41000);
  assert.equal(quoted.member_discount_cents, 2050);
  assert.equal(quoted.discount_cents, 2050);
  assert.equal(quoted.total_cents, 38950);
  assert.equal(quoted.adult_confirmed_required, true);
  assert.doesNotThrow(() => JSON.stringify(quoted));
  assert.deepEqual(
    quoted.lines.map((line) => line.kind),
    ['ROOM', 'SERVICE', 'SERVICE', 'PRODUCT'],
  );

  const created = createOrder(db, { ...input, operator: 'alice' });
  closeOrder(db, created.id, { end_at: end, actor: 'alice' });
  const settled = settleOrder(db, created.id, {
    payment_method: 'CASH',
    paid_cents: 38950,
    operator: 'alice',
    end_at: end,
  });

  assert.equal(settled.subtotal_cents, quoted.subtotal_cents);
  assert.equal(settled.discount_cents, quoted.discount_cents);
  assert.equal(settled.total_cents, quoted.total_cents);
  assert.equal(settled.change_cents, 0);
  assert.equal(settled.lines.length, quoted.lines.length);
  for (let index = 0; index < quoted.lines.length; index += 1) {
    const expected = quoted.lines[index];
    const actual = settled.lines[index];
    assert.equal(actual.kind, expected.kind);
    assert.equal(actual.amount_cents, expected.amount_cents);
    assert.equal(actual.duration_minutes, expected.duration_minutes);
    assert.equal(actual.billed_minutes, expected.billed_minutes);
    assert.equal(actual.start_at, expected.start_at);
    assert.equal(actual.end_at, expected.end_at);
    assert.equal(actual.description, expected.description);
  }
});

test('quote 不写库、不占资源：订单/明细/流水/审计与库存、主机状态均不变', (t) => {
  const { db } = makeTestDb(t);
  insertStore(db);
  const f = createFixtures(db);
  const now = Date.now();
  const start = now - 91 * MIN;
  const end = start + 91 * MIN;

  const before = {
    orders: rowCount(db, 'orders'),
    lines: rowCount(db, 'order_lines'),
    movements: rowCount(db, 'stock_movement'),
    audits: rowCount(db, 'audit_log'),
    productStock: Number(db.prepare('SELECT stock_qty FROM product WHERE id = ?').get(f.cola.id).stock_qty),
    gameInUse: Number(db.prepare('SELECT in_use_qty FROM game_stock WHERE game_id = ? AND edition = ?').get(f.gow.id, 'PHYSICAL').in_use_qty),
    consoleStatus: db.prepare('SELECT status FROM console WHERE id = ?').get(f.console1.id).status,
  };

  const quoted = quote(db, {
    room_id: f.hall.id,
    adult_confirmed: true,
    start_at: start,
    end_at: end,
    services: [
      {
        service_id: f.serviceBoth.id,
        console_id: f.console1.id,
        game_id: f.gow.id,
        edition: 'PHYSICAL',
        start_at: start,
      },
    ],
    products: [{ product_id: f.cola.id, quantity: 2 }],
  });
  assert.equal(quoted.subtotal_cents, 13000);
  assert.equal(quoted.total_cents, 13000);
  assert.equal(quoted.lines[0].kind, 'SERVICE');
  assert.equal(quoted.lines[0].description, 'PS5 标准 · 91 分钟（计费 120）');
  assert.equal(quoted.lines[0].amount_cents, 12000);
  assert.equal(quoted.lines[1].description, '可乐 ×2');
  assert.equal(quoted.lines[1].amount_cents, 1000);

  assert.equal(rowCount(db, 'orders'), before.orders);
  assert.equal(rowCount(db, 'order_lines'), before.lines);
  assert.equal(rowCount(db, 'stock_movement'), before.movements);
  assert.equal(rowCount(db, 'audit_log'), before.audits);
  assert.equal(
    Number(db.prepare('SELECT stock_qty FROM product WHERE id = ?').get(f.cola.id).stock_qty),
    before.productStock,
  );
  assert.equal(
    Number(db.prepare('SELECT in_use_qty FROM game_stock WHERE game_id = ? AND edition = ?').get(f.gow.id, 'PHYSICAL').in_use_qty),
    before.gameInUse,
  );
  assert.equal(
    db.prepare('SELECT status FROM console WHERE id = ?').get(f.console1.id).status,
    before.consoleStatus,
  );
});

test('quote 允许主机 IN_USE（预览不占资源），但 create 会 E_CONFLICT', (t) => {
  const { db } = makeTestDb(t);
  insertStore(db);
  const f = createFixtures(db);
  const now = Date.now();
  const start = now - 60 * MIN;

  const created = createOrder(db, {
    room_id: f.hall.id,
    adult_confirmed: true,
    operator: 'alice',
    start_at: start,
    services: [{ service_id: f.serviceBoth.id, console_id: f.console1.id, start_at: start }],
  });
  assert.equal(created.status, 'OPEN');

  const quoted = quote(db, {
    room_id: f.hall.id,
    adult_confirmed: true,
    start_at: start,
    end_at: start + 60 * MIN,
    services: [{ service_id: f.serviceBoth.id, console_id: f.console1.id, start_at: start }],
  });
  assert.equal(quoted.subtotal_cents, 6000);
  assert.equal(
    db.prepare('SELECT status FROM console WHERE id = ?').get(f.console1.id).status,
    'IN_USE',
  );

  expectCode(
    () =>
      createOrder(db, {
        room_id: f.hall.id,
        adult_confirmed: true,
        operator: 'alice',
        start_at: now,
        services: [{ service_id: f.serviceBoth.id, console_id: f.console1.id }],
      }),
    'E_CONFLICT',
  );
});

test('quote 校验同 create：成年确认、行数、库存、版本兼容、数字可玩性、手动优惠', (t) => {
  const { db } = makeTestDb(t);
  insertStore(db);
  const f = createFixtures(db);
  const now = Date.now();
  const start = now - 60 * MIN;
  const end = start + 60 * MIN;
  const base = {
    room_id: f.hall.id,
    adult_confirmed: true,
    start_at: start,
    end_at: end,
  };

  const missingAdult = expectCode(
    () =>
      quote(db, {
        ...base,
        adult_confirmed: undefined,
        services: [{ service_id: f.serviceBoth.id, start_at: start }],
      }),
    'E_VALIDATION',
  );
  assert.equal(missingAdult.details.field, 'adult_confirmed');

  expectCode(() => quote(db, { ...base }), 'E_VALIDATION');

  // 实体库存共 1 张，连续报两条同游戏实体行应在报价阶段被拒绝。
  expectCode(
    () =>
      quote(db, {
        ...base,
        services: [
          {
            service_id: f.serviceBoth.id,
            console_id: f.console1.id,
            game_id: f.spidey.id,
            edition: 'PHYSICAL',
            start_at: start,
          },
          {
            service_id: f.serviceBoth.id,
            console_id: f.console2.id,
            game_id: f.spidey.id,
            edition: 'PHYSICAL',
            start_at: start,
          },
        ],
      }),
    'E_STOCK_INSUFFICIENT',
  );

  expectCode(
    () =>
      quote(db, {
        ...base,
        products: [{ product_id: f.cola.id, quantity: 11 }],
      }),
    'E_STOCK_INSUFFICIENT',
  );

  expectCode(
    () =>
      quote(db, {
        ...base,
        services: [
          {
            service_id: f.serviceDisc.id,
            console_id: f.console1.id,
            game_id: f.astro.id,
            edition: 'DIGITAL',
            start_at: start,
          },
        ],
      }),
    'E_VALIDATION',
  );

  expectCode(
    () =>
      quote(db, {
        ...base,
        services: [
          { service_id: f.serviceDigital.id, game_id: f.astro.id, edition: 'DIGITAL', start_at: start },
        ],
      }),
    'E_VALIDATION',
  );

  expectCode(
    () =>
      quote(db, {
        ...base,
        services: [
          {
            service_id: f.serviceDigital.id,
            console_id: f.console3.id,
            game_id: f.astro.id,
            edition: 'DIGITAL',
            start_at: start,
          },
        ],
      }),
    'E_GAME_NOT_PLAYABLE',
  );

  expectCode(
    () =>
      quote(db, {
        ...base,
        services: [
          { service_id: f.serviceBoth.id, console_id: f.console1.id, start_at: start },
          { service_id: f.serviceBoth.id, console_id: f.console1.id, start_at: start },
        ],
      }),
    'E_CONFLICT',
  );

  expectCode(
    () =>
      quote(db, {
        ...base,
        manual_discount_cents: 7000,
        services: [{ service_id: f.serviceBoth.id, start_at: start }],
      }),
    'E_VALIDATION',
  );

  expectCode(() => quote(db, { ...base, room_id: 'missing-room' }), 'E_NOT_FOUND');

  // 允许 end_at 作为未来预览结束时间（2 小时 → 12000）。
  const future = quote(db, {
    ...base,
    end_at: start + 120 * MIN,
    services: [{ service_id: f.serviceBoth.id, start_at: start }],
  });
  assert.equal(future.subtotal_cents, 12000);
  assert.equal(future.lines[0].billed_minutes, 120);
});
