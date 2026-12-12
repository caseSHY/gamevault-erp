/**
 * 校验与错误码：严格覆盖 spec §4 的错误表与输入边界。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  addServiceLine,
  cancelOrder,
  closeLine,
  closeOrder,
  createOrder,
  deleteLine,
  settleOrder,
} from '../../server/services/orders.js';
import { createGame } from '../../server/db/repos/game.js';
import { createMember } from '../../server/db/repos/member.js';
import { createProduct } from '../../server/db/repos/product.js';
import { createRoom } from '../../server/db/repos/room.js';
import { createService } from '../../server/db/repos/service.js';
import {
  createFixtures,
  expectCode,
  getOrderRow,
  getStock,
  insertStore,
  makeTestDb,
  rowCount,
} from './_fixtures.js';

const MIN = 60 * 1000;
const HOUR = 60 * MIN;

function setup(t) {
  const { db } = makeTestDb(t);
  insertStore(db);
  const f = createFixtures(db);
  return { db, f };
}

function baseInput(f, overrides = {}) {
  return {
    room_id: f.hall.id,
    adult_confirmed: true,
    operator: 'alice',
    services: [{ service_id: f.serviceBoth.id }],
    ...overrides,
  };
}

test('房间/服务/商品/游戏/会员/主机不存在或非 ACTIVE 的错误码', (t) => {
  const { db, f } = setup(t);

  expectCode(
    () => createOrder(db, baseInput(f, { room_id: 'missing-room' })),
    'E_NOT_FOUND',
  );
  const retiredRoom = createRoom(db, {
    name: '停用房间',
    room_type: 'HALL',
    capacity: 4,
    hourly_price_cents: 0,
    status: 'RETIRED',
  });
  expectCode(
    () => createOrder(db, baseInput(f, { room_id: retiredRoom.id })),
    'E_INVALID_STATE',
  );

  expectCode(
    () =>
      createOrder(db, baseInput(f, { services: [{ service_id: 'missing-service' }] })),
    'E_NOT_FOUND',
  );
  const retiredService = createService(db, {
    name: '停用服务',
    console_type: 'PS5',
    play_mode: 'BOTH',
    hourly_price_cents: 5000,
    status: 'RETIRED',
  });
  expectCode(
    () => createOrder(db, baseInput(f, { services: [{ service_id: retiredService.id }] })),
    'E_INVALID_STATE',
  );

  expectCode(
    () =>
      createOrder(db, baseInput(f, { products: [{ product_id: 'missing-product', quantity: 1 }] })),
    'E_NOT_FOUND',
  );
  const retiredProduct = createProduct(db, {
    name: '停用商品',
    category: 'OTHER',
    price_cents: 100,
    cost_cents: 50,
    stock_qty: 3,
    status: 'RETIRED',
  });
  expectCode(
    () =>
      createOrder(db, baseInput(f, { products: [{ product_id: retiredProduct.id, quantity: 1 }] })),
    'E_INVALID_STATE',
  );

  expectCode(
    () =>
      createOrder(db, baseInput(f, {
        services: [
          { service_id: f.serviceBoth.id, game_id: 'missing-game', edition: 'PHYSICAL' },
        ],
      })),
    'E_NOT_FOUND',
  );
  const retiredGame = createGame(db, {
    title: '停用游戏',
    platform: 'PS5',
    status: 'RETIRED',
  });
  expectCode(
    () =>
      createOrder(db, baseInput(f, {
        services: [
          { service_id: f.serviceBoth.id, game_id: retiredGame.id, edition: 'PHYSICAL' },
        ],
      })),
    'E_INVALID_STATE',
  );

  expectCode(
    () => createOrder(db, baseInput(f, { member_id: 'missing-member' })),
    'E_NOT_FOUND',
  );
  const disabledMember = createMember(db, {
    name: '停用会员',
    phone: '13900000009',
    discount_permille: 1000,
    status: 'DISABLED',
  });
  expectCode(
    () => createOrder(db, baseInput(f, { member_id: disabledMember.id })),
    'E_INVALID_STATE',
  );

  expectCode(
    () =>
      createOrder(db, baseInput(f, {
        services: [{ service_id: f.serviceBoth.id, console_id: 'missing-console' }],
      })),
    'E_NOT_FOUND',
  );
  // 主机不属于订单房间 → E_CONFLICT。
  expectCode(
    () =>
      createOrder(db, baseInput(f, {
        room_id: f.private4.id,
        services: [{ service_id: f.serviceBoth.id, console_id: f.hallConsole.id }],
      })),
    'E_CONFLICT',
  );
  assert.equal(rowCount(db, 'orders'), 0);
});

test('开台必填与边界：成年确认、行数上下限、手柄数、商品数量、开始时间', (t) => {
  const { db, f } = setup(t);
  const now = Date.now();

  const missingAdult = expectCode(
    () => createOrder(db, baseInput(f, { adult_confirmed: undefined })),
    'E_VALIDATION',
  );
  assert.equal(missingAdult.details.field, 'adult_confirmed');

  expectCode(() => createOrder(db, baseInput(f, { services: [], products: [] })), 'E_VALIDATION');

  const tooManyServices = Array.from({ length: 11 }, () => ({ service_id: f.serviceBoth.id }));
  expectCode(
    () => createOrder(db, baseInput(f, { services: tooManyServices })),
    'E_VALIDATION',
  );

  const tooManyProducts = Array.from({ length: 21 }, () => ({
    product_id: f.cola.id,
    quantity: 1,
  }));
  expectCode(
    () => createOrder(db, baseInput(f, { products: tooManyProducts })),
    'E_VALIDATION',
  );

  expectCode(
    () =>
      createOrder(db, baseInput(f, {
        services: [{ service_id: f.serviceBoth.id, controller_count: 8 }],
      })),
    'E_VALIDATION',
  );

  expectCode(
    () =>
      createOrder(db, baseInput(f, {
        services: [],
        products: [{ product_id: f.cola.id, quantity: 0 }],
      })),
    'E_VALIDATION',
  );

  expectCode(
    () =>
      createOrder(db, baseInput(f, {
        services: [],
        products: [{ product_id: f.cola.id, quantity: 11 }],
      })),
    'E_STOCK_INSUFFICIENT',
  );

  expectCode(
    () => createOrder(db, baseInput(f, { start_at: now - 25 * HOUR })),
    'E_VALIDATION',
  );
  expectCode(
    () => createOrder(db, baseInput(f, { start_at: now + 8 * 24 * HOUR })),
    'E_VALIDATION',
  );
  expectCode(
    () =>
      createOrder(db, baseInput(f, {
        services: [{ service_id: f.serviceBoth.id, start_at: now - 25 * HOUR }],
      })),
    'E_VALIDATION',
  );
  assert.equal(rowCount(db, 'orders'), 0);
});

test('游戏版本与 play_mode 兼容、数字游戏必须指定主机', (t) => {
  const { db, f } = setup(t);

  expectCode(
    () =>
      createOrder(db, baseInput(f, {
        services: [
          {
            service_id: f.serviceDisc.id,
            console_id: f.console1.id,
            game_id: f.astro.id,
            edition: 'DIGITAL',
          },
        ],
      })),
    'E_VALIDATION',
  );

  expectCode(
    () =>
      createOrder(db, baseInput(f, {
        services: [
          {
            service_id: f.serviceDigital.id,
            console_id: f.console1.id,
            game_id: f.gow.id,
            edition: 'PHYSICAL',
          },
        ],
      })),
    'E_VALIDATION',
  );

  expectCode(
    () =>
      createOrder(db, baseInput(f, {
        services: [{ service_id: f.serviceBoth.id, game_id: f.gow.id }],
      })),
    'E_VALIDATION',
  );

  expectCode(
    () =>
      createOrder(db, baseInput(f, {
        services: [{ service_id: f.serviceBoth.id, edition: 'PHYSICAL' }],
      })),
    'E_VALIDATION',
  );

  expectCode(
    () =>
      createOrder(db, baseInput(f, {
        services: [
          {
            service_id: f.serviceDigital.id,
            game_id: f.astro.id,
            edition: 'DIGITAL',
          },
        ],
      })),
    'E_VALIDATION',
  );

  // 单一玩法服务允许省略 edition，按 play_mode 推导。
  const inferredPhysical = createOrder(db, baseInput(f, {
    services: [
      {
        service_id: f.serviceDisc.id,
        game_id: f.gow.id,
      },
    ],
  }));
  assert.equal(inferredPhysical.lines[0].edition, 'PHYSICAL');
  const inferredDigital = createOrder(db, baseInput(f, {
    services: [
      {
        service_id: f.serviceDigital.id,
        console_id: f.console1.id,
        game_id: f.astro.id,
      },
    ],
  }));
  assert.equal(inferredDigital.lines[0].edition, 'DIGITAL');
});

test('主机占用与主机房间冲突；关闭后主机恢复可用', (t) => {
  const { db, f } = setup(t);
  const now = Date.now();
  const start = now - 30 * MIN;

  const first = createOrder(db, baseInput(f, {
    start_at: start,
    services: [{ service_id: f.serviceBoth.id, console_id: f.console1.id, start_at: start }],
  }));
  expectCode(
    () =>
      createOrder(db, baseInput(f, {
        start_at: start,
        services: [{ service_id: f.serviceBoth.id, console_id: f.console1.id, start_at: start }],
      })),
    'E_CONFLICT',
  );
  expectCode(
    () =>
      createOrder(db, baseInput(f, {
        room_id: f.private4.id,
        start_at: start,
        services: [{ service_id: f.serviceBoth.id, console_id: f.hallConsole.id, start_at: start }],
      })),
    'E_CONFLICT',
  );

  closeLine(db, first.id, first.lines[0].id, { end_at: start + 30 * MIN });
  assert.equal(
    db.prepare('SELECT status FROM console WHERE id = ?').get(f.console1.id).status,
    'AVAILABLE',
  );
  const again = createOrder(db, baseInput(f, {
    start_at: start,
    services: [{ service_id: f.serviceBoth.id, console_id: f.console1.id, start_at: start }],
  }));
  assert.equal(again.status, 'OPEN');
});

test('实体/数字库存不足：整笔开台回滚（订单、明细、库存、主机均不变）', (t) => {
  const { db, f } = setup(t);
  const now = Date.now();
  const start = now - 30 * MIN;

  expectCode(
    () =>
      createOrder(db, baseInput(f, {
        start_at: start,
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
      })),
    'E_STOCK_INSUFFICIENT',
  );
  assert.equal(rowCount(db, 'orders'), 0);
  assert.equal(rowCount(db, 'order_lines'), 0);
  assert.equal(Number(getStock(db, f.spidey.id, 'PHYSICAL').in_use_qty), 0);
  assert.equal(
    db.prepare('SELECT status FROM console WHERE id = ?').get(f.console1.id).status,
    'AVAILABLE',
  );
  assert.equal(rowCount(db, 'stock_movement'), 0);

  expectCode(
    () =>
      createOrder(db, baseInput(f, {
        start_at: start,
        services: [
          {
            service_id: f.serviceDigital.id,
            console_id: f.console1.id,
            game_id: f.astro.id,
            edition: 'DIGITAL',
            start_at: start,
          },
          {
            service_id: f.serviceDigital.id,
            console_id: f.console2.id,
            game_id: f.astro.id,
            edition: 'DIGITAL',
            start_at: start,
          },
        ],
      })),
    'E_STOCK_INSUFFICIENT',
  );
  assert.equal(Number(getStock(db, f.astro.id, 'DIGITAL').in_use_qty), 0);
  assert.equal(rowCount(db, 'orders'), 0);
});

test('关台/结算时间边界：未来超过 60 秒、早于开始时间、缺明细', (t) => {
  const { db, f } = setup(t);
  const now = Date.now();
  const start = now - 60 * MIN;

  const order = createOrder(db, baseInput(f, {
    start_at: start,
    services: [{ service_id: f.serviceBoth.id, console_id: f.console1.id, start_at: start }],
  }));
  const lineId = order.lines[0].id;

  expectCode(
    () => closeLine(db, order.id, lineId, { end_at: now + 2 * MIN }),
    'E_VALIDATION',
  );
  expectCode(
    () => closeLine(db, order.id, lineId, { end_at: start - 1 }),
    'E_VALIDATION',
  );
  expectCode(
    () => closeOrder(db, order.id, { end_at: now + 2 * MIN }),
    'E_VALIDATION',
  );
  expectCode(
    () => settleOrder(db, order.id, {
      payment_method: 'CASH',
      operator: 'alice',
      end_at: now + 2 * MIN,
    }),
    'E_VALIDATION',
  );
  assert.equal(getOrderRow(db, order.id).status, 'OPEN');

  expectCode(
    () => closeLine(db, order.id, 'missing-line', { end_at: now }),
    'E_NOT_FOUND',
  );
  expectCode(
    () => addServiceLine(db, order.id, { service_id: f.serviceBoth.id, start_at: now - 25 * HOUR }),
    'E_VALIDATION',
  );
});

test('已关闭明细/已结算或已取消订单的状态错误码', (t) => {
  const { db, f } = setup(t);
  const now = Date.now();
  const start = now - 60 * MIN;
  const end = start + 60 * MIN;

  const order = createOrder(db, baseInput(f, {
    start_at: start,
    services: [{ service_id: f.serviceBoth.id, console_id: f.console1.id, start_at: start }],
    products: [{ product_id: f.cola.id, quantity: 1 }],
  }));
  const serviceLineId = order.lines[0].id;
  const productLineId = order.lines[1].id;

  closeLine(db, order.id, serviceLineId, { end_at: end });
  expectCode(() => closeLine(db, order.id, serviceLineId, { end_at: end }), 'E_INVALID_STATE');
  expectCode(() => deleteLine(db, order.id, serviceLineId), 'E_INVALID_STATE');
  expectCode(() => deleteLine(db, order.id, productLineId), 'E_INVALID_STATE');

  settleOrder(db, order.id, {
    payment_method: 'CASH',
    paid_cents: order.subtotal_cents + 1000,
    operator: 'alice',
    end_at: end,
  });
  expectCode(
    () => settleOrder(db, order.id, { payment_method: 'CASH', operator: 'alice', end_at: end }),
    'E_INVALID_STATE',
  );
  expectCode(() => cancelOrder(db, order.id, { reason: '已结算后取消' }), 'E_INVALID_STATE');
  expectCode(() => closeOrder(db, order.id, { end_at: end }), 'E_INVALID_STATE');

  const order2 = createOrder(db, baseInput(f, {
    start_at: start,
    services: [{ service_id: f.serviceBoth.id, start_at: start }],
  }));
  expectCode(() => cancelOrder(db, order2.id, {}), 'E_VALIDATION');
  expectCode(() => cancelOrder(db, order2.id, { reason: '' }), 'E_VALIDATION');
  expectCode(() => cancelOrder(db, order2.id, { reason: 'x'.repeat(101) }), 'E_VALIDATION');
  cancelOrder(db, order2.id, { reason: '顾客要求取消' });
  expectCode(() => cancelOrder(db, order2.id, { reason: '重复取消' }), 'E_INVALID_STATE');
  expectCode(
    () => settleOrder(db, order2.id, { payment_method: 'CASH', operator: 'alice' }),
    'E_INVALID_STATE',
  );
});
