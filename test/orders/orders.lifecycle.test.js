/**
 * 商单生命周期：一单多服务/房费/商品、计费边界、库存与主机同步、取消、列表。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  addProductLine,
  addServiceLine,
  cancelOrder,
  closeLine,
  closeOrder,
  createOrder,
  deleteLine,
  getOrderDetail,
  listOrders,
  settleOrder,
} from '../../server/services/orders.js';
import { updateService } from '../../server/db/repos/service.js';
import { updateStore } from '../../server/db/repos/store.js';
import {
  auditActions,
  createFixtures,
  expectCode,
  getLineRow,
  getOrderRow,
  getStock,
  insertStore,
  makeTestDb,
  rowCount,
} from './_fixtures.js';

const MIN = 60 * 1000;
const HOUR = 60 * MIN;

test('E2E-2：两条服务 + 房费 + 商品，关闭后小计 41000 分，现金找零正确', (t) => {
  const { db } = makeTestDb(t);
  insertStore(db);
  const f = createFixtures(db);
  const now = Date.now();
  const start = now - 3 * HOUR;
  const end = start + 2 * HOUR;

  const created = createOrder(db, {
    room_id: f.private4.id,
    adult_confirmed: true,
    operator: 'alice',
    start_at: start,
    services: [
      { service_id: f.serviceBoth.id, console_id: f.privateConsole1.id, start_at: start },
      { service_id: f.serviceBoth.id, console_id: f.privateConsole2.id, start_at: start },
    ],
    products: [{ product_id: f.cola.id, quantity: 2 }],
  });

  assert.equal(created.status, 'OPEN');
  assert.equal(created.room_name, '四人包');
  assert.equal(created.lines.length, 4);
  assert.deepEqual(
    created.lines.map((line) => line.kind),
    ['ROOM', 'SERVICE', 'SERVICE', 'PRODUCT'],
  );
  const productLine = created.lines[3];
  assert.equal(productLine.status, 'CLOSED');
  assert.equal(productLine.quantity, 2);
  assert.equal(productLine.amount_cents, 1000);
  assert.equal(productLine.description, '可乐 ×2');
  assert.equal(Number(db.prepare('SELECT stock_qty FROM product WHERE id = ?').get(f.cola.id).stock_qty), 8);
  assert.equal(getStock(db, f.gow.id, 'PHYSICAL').in_use_qty, 0);
  assert.equal(db.prepare('SELECT status FROM console WHERE id = ?').get(f.privateConsole1.id).status, 'IN_USE');
  assert.equal(db.prepare('SELECT status FROM console WHERE id = ?').get(f.privateConsole2.id).status, 'IN_USE');

  const closed = closeOrder(db, created.id, { end_at: end, actor: 'alice' });
  assert.equal(closed.status, 'OPEN');
  assert.equal(closed.subtotal_cents, 41000);
  assert.equal(closed.discount_cents, 0);
  assert.equal(closed.total_cents, 41000);
  const roomLine = closed.lines.find((line) => line.kind === 'ROOM');
  assert.equal(roomLine.billed_minutes, 120);
  assert.equal(roomLine.amount_cents, 16000);
  assert.equal(roomLine.description, '四人包房费 · 120 分钟');
  const serviceLines = closed.lines.filter((line) => line.kind === 'SERVICE');
  for (const line of serviceLines) {
    assert.equal(line.billed_minutes, 120);
    assert.equal(line.amount_cents, 12000);
    assert.equal(line.description, 'PS5 标准 · 120 分钟（计费 120）');
    assert.equal(line.status, 'CLOSED');
  }
  assert.equal(db.prepare('SELECT status FROM console WHERE id = ?').get(f.privateConsole1.id).status, 'AVAILABLE');
  assert.equal(db.prepare('SELECT status FROM console WHERE id = ?').get(f.privateConsole2.id).status, 'AVAILABLE');

  const settled = settleOrder(db, created.id, {
    payment_method: 'CASH',
    paid_cents: 50000,
    operator: 'alice',
    end_at: end,
  });
  assert.equal(settled.status, 'SETTLED');
  assert.equal(settled.subtotal_cents, 41000);
  assert.equal(settled.discount_cents, 0);
  assert.equal(settled.total_cents, 41000);
  assert.equal(settled.paid_cents, 50000);
  assert.equal(settled.change_cents, 9000);
  assert.equal(settled.payment_method, 'CASH');
  assert.ok(Number.isInteger(settled.closed_at));
  assert.ok(Number.isInteger(settled.settled_at));

  const actions = auditActions(db);
  assert.deepEqual(
    actions.map((item) => item.action),
    ['order.create', 'order.close', 'order.settle'],
  );
  for (const item of actions) {
    assert.equal(item.entity, 'orders');
    assert.equal(item.entity_id, created.id);
    assert.equal(item.actor, 'alice');
  }
  assert.equal(actions[2].detail.total_cents, 41000);
  assert.equal(actions[2].detail.change_cents, 9000);
  assert.doesNotThrow(() => JSON.stringify(settled));
});

test('91 分钟按 120 分钟计费；加量手柄按快照单价折算；关台释放实体库存', (t) => {
  const { db } = makeTestDb(t);
  insertStore(db);
  const f = createFixtures(db);
  const now = Date.now();
  const start = now - 91 * MIN;
  const end = start + 91 * MIN;

  const created = createOrder(db, {
    room_id: f.hall.id,
    adult_confirmed: true,
    operator: 'bob',
    start_at: start,
    services: [
      {
        service_id: f.serviceBoth.id,
        console_id: f.console1.id,
        game_id: f.gow.id,
        edition: 'PHYSICAL',
        controller_count: 1,
        start_at: start,
      },
    ],
  });
  assert.equal(created.lines.length, 1);
  const line = created.lines[0];
  assert.equal(line.kind, 'SERVICE');
  assert.equal(line.controller_count, 1);
  assert.equal(line.status, 'OPEN');
  assert.equal(getStock(db, f.gow.id, 'PHYSICAL').in_use_qty, 1);
  assert.equal(Number(getStock(db, f.gow.id, 'PHYSICAL').total_qty), 3);

  const closed = closeLine(db, created.id, line.id, { end_at: end, actor: 'bob' });
  const closedLine = closed.lines[0];
  assert.equal(closedLine.status, 'CLOSED');
  assert.equal(closedLine.duration_minutes, 91);
  assert.equal(closedLine.billed_minutes, 120);
  // 时间费 6000×120/60=12000；加手柄 1×1000×120/60=2000。
  assert.equal(closedLine.amount_cents, 14000);
  assert.equal(closedLine.description, 'PS5 标准 · 91 分钟（计费 120）· 加手柄 1');
  assert.equal(closedLine.service_name, 'PS5 标准');
  assert.equal(closedLine.console_code, 'PS5-01');
  assert.equal(closedLine.game_title, '战神5');
  assert.equal(getStock(db, f.gow.id, 'PHYSICAL').in_use_qty, 0);
  assert.equal(db.prepare('SELECT status FROM console WHERE id = ?').get(f.console1.id).status, 'AVAILABLE');
  assert.equal(closed.subtotal_cents, 14000);

  const movements = db
    .prepare('SELECT reason, field, delta, qty_after, ref_type, ref_id FROM stock_movement WHERE game_id = ? AND edition = ? ORDER BY rowid')
    .all(f.gow.id, 'PHYSICAL');
  assert.deepEqual(
    movements.map((item) => item.reason),
    ['SESSION_OPEN', 'SESSION_CLOSE'],
  );
  assert.deepEqual(
    movements.map((item) => item.field),
    ['in_use', 'in_use'],
  );
  assert.deepEqual(
    movements.map((item) => item.delta),
    [1, -1],
  );
  assert.deepEqual(
    movements.map((item) => item.qty_after),
    [1, 0],
  );
  for (const movement of movements) {
    assert.equal(movement.ref_type, 'order_line');
    assert.equal(movement.ref_id, line.id);
  }

  // 重复关闭同一条明细必须报 E_INVALID_STATE。
  expectCode(() => closeLine(db, created.id, line.id, { end_at: end }), 'E_INVALID_STATE');

  // 61 分钟 → 计费 90 分钟。
  const start2 = now - 61 * MIN;
  const created2 = createOrder(db, {
    room_id: f.hall.id,
    adult_confirmed: true,
    operator: 'bob',
    start_at: start2,
    services: [{ service_id: f.serviceBoth.id, console_id: f.console1.id, start_at: start2 }],
  });
  const closed2 = closeLine(db, created2.id, created2.lines[0].id, {
    end_at: start2 + 61 * MIN,
  });
  assert.equal(closed2.lines[0].duration_minutes, 61);
  assert.equal(closed2.lines[0].billed_minutes, 90);
  assert.equal(closed2.lines[0].amount_cents, 9000);
});

test('追加商品/服务、删除未关明细、商品行不可删除', (t) => {
  const { db } = makeTestDb(t);
  insertStore(db);
  const f = createFixtures(db);
  const now = Date.now();
  const start = now - 91 * MIN;

  const created = createOrder(db, {
    room_id: f.hall.id,
    adult_confirmed: true,
    operator: 'alice',
    start_at: start,
    services: [{ service_id: f.serviceBoth.id, console_id: f.console1.id, start_at: start }],
  });
  // OPEN 行按当前时刻估算：91 分钟 → 计费 120 → 12000。
  const expectedStartEstimate = 6000 * 120 / 60;
  assert.ok(created.estimate.subtotal_cents >= expectedStartEstimate);
  assert.equal(created.lines[0].preview_billed_minutes, 120);

  const withProduct = addProductLine(db, created.id, { product_id: f.cola.id, quantity: 1 });
  assert.equal(withProduct.lines.length, 2);
  assert.equal(Number(db.prepare('SELECT stock_qty FROM product WHERE id = ?').get(f.cola.id).stock_qty), 9);
  assert.equal(withProduct.lines[1].status, 'CLOSED');
  assert.equal(withProduct.lines[1].preview_amount_cents, 500);

  const withService = addServiceLine(db, created.id, {
    service_id: f.serviceBoth.id,
    console_id: f.console2.id,
    start_at: now - 30 * MIN,
  });
  assert.equal(withService.lines.length, 3);
  assert.equal(db.prepare('SELECT status FROM console WHERE id = ?').get(f.console2.id).status, 'IN_USE');

  const serviceLineId = withService.lines[0].id;
  const productLineId = withService.lines[1].id;
  const deleted = deleteLine(db, created.id, serviceLineId, { actor: 'alice' });
  assert.equal(deleted.lines.length, 2);
  assert.equal(db.prepare('SELECT status FROM console WHERE id = ?').get(f.console1.id).status, 'AVAILABLE');
  assert.deepEqual(
    auditActions(db).map((item) => item.action),
    ['order.create', 'order.product.add', 'order.line.add', 'order.line.delete'],
  );

  // 商品行（创建即 CLOSED）不可关闭、不可删除。
  expectCode(() => closeLine(db, created.id, productLineId), 'E_INVALID_STATE');
  expectCode(() => deleteLine(db, created.id, productLineId), 'E_INVALID_STATE');
  assert.equal(getLineRow(db, productLineId).status, 'CLOSED');
});

test('价格快照：改服务/房间单价不影响已开明细，新单使用新价', (t) => {
  const { db } = makeTestDb(t);
  insertStore(db);
  const f = createFixtures(db);
  const now = Date.now();
  const start = now - 3 * HOUR;
  const end = start + 2 * HOUR;

  const oldOrder = createOrder(db, {
    room_id: f.private4.id,
    adult_confirmed: true,
    operator: 'alice',
    start_at: start,
    services: [{ service_id: f.serviceBoth.id, console_id: f.privateConsole1.id, start_at: start }],
  });
  const oldServiceLine = oldOrder.lines.find((line) => line.kind === 'SERVICE');
  const oldRoomLine = oldOrder.lines.find((line) => line.kind === 'ROOM');
  assert.equal(oldServiceLine.hourly_price_cents, 6000);
  assert.equal(oldRoomLine.hourly_price_cents, 8000);

  // 改主数据价格后，旧单的快照与估算金额不变。
  updateService(db, f.serviceBoth.id, {
    hourly_price_cents: 9000,
    extra_controller_price_cents: 2000,
  });
  const stillOld = getOrderDetail(db, oldOrder.id);
  assert.equal(stillOld.lines.find((line) => line.kind === 'SERVICE').hourly_price_cents, 6000);
  assert.equal(stillOld.lines.find((line) => line.kind === 'ROOM').hourly_price_cents, 8000);

  const closed = closeOrder(db, oldOrder.id, { end_at: end, actor: 'alice' });
  const closedService = closed.lines.find((line) => line.kind === 'SERVICE');
  const closedRoom = closed.lines.find((line) => line.kind === 'ROOM');
  // 2 小时服务：6000×120/60=12000；房间：8000×120/60=16000。
  assert.equal(closedService.amount_cents, 12000);
  assert.equal(closedRoom.amount_cents, 16000);

  const newOrder = createOrder(db, {
    room_id: f.private4.id,
    adult_confirmed: true,
    operator: 'alice',
    start_at: start,
    services: [{ service_id: f.serviceBoth.id, console_id: f.privateConsole2.id, start_at: start }],
  });
  const newServiceLine = newOrder.lines.find((line) => line.kind === 'SERVICE');
  assert.equal(newServiceLine.hourly_price_cents, 9000);
  assert.equal(newServiceLine.controller_hourly_cents, 2000);
  const newClosed = closeLine(db, newOrder.id, newServiceLine.id, { end_at: end });
  assert.equal(newClosed.lines.find((line) => line.kind === 'SERVICE').amount_cents, 18000);
  // 房费快照仍为开台时的 8000。
  assert.equal(newClosed.lines.find((line) => line.kind === 'ROOM').hourly_price_cents, 8000);
});

test('closeLine 可单独关闭房费行；商品库存不足时追加被回滚', (t) => {
  const { db } = makeTestDb(t);
  insertStore(db);
  const f = createFixtures(db);
  const now = Date.now();
  const start = now - 2 * HOUR;
  const end = start + 2 * HOUR;

  const order = createOrder(db, {
    room_id: f.private4.id,
    adult_confirmed: true,
    operator: 'alice',
    start_at: start,
    services: [{ service_id: f.serviceBoth.id, console_id: f.privateConsole1.id, start_at: start }],
  });
  const roomLine = order.lines.find((line) => line.kind === 'ROOM');
  const serviceLine = order.lines.find((line) => line.kind === 'SERVICE');
  const closedRoom = closeLine(db, order.id, roomLine.id, { end_at: end, actor: 'alice' });
  const roomAfter = closedRoom.lines.find((line) => line.id === roomLine.id);
  assert.equal(roomAfter.status, 'CLOSED');
  assert.equal(roomAfter.amount_cents, 16000);
  assert.equal(closedRoom.lines.find((line) => line.id === serviceLine.id).status, 'OPEN');
  assert.equal(closedRoom.status, 'OPEN');

  // 商品库存：一次买满 10 瓶后追加 1 瓶必须失败且不落行。
  const productsOrder = createOrder(db, {
    room_id: f.hall.id,
    operator: 'alice',
    start_at: start,
    products: [{ product_id: f.cola.id, quantity: 10 }],
  });
  assert.equal(Number(db.prepare('SELECT stock_qty FROM product WHERE id = ?').get(f.cola.id).stock_qty), 0);
  expectCode(
    () => addProductLine(db, productsOrder.id, { product_id: f.cola.id, quantity: 1 }),
    'E_STOCK_INSUFFICIENT',
  );
  assert.equal(Number(db.prepare('SELECT stock_qty FROM product WHERE id = ?').get(f.cola.id).stock_qty), 0);
  assert.equal(getOrderDetail(db, productsOrder.id).lines.length, 1);
  expectCode(
    () => addProductLine(db, productsOrder.id, { product_id: f.water.id, quantity: 3 }),
    'E_STOCK_INSUFFICIENT',
  );
 });

test('取消整单恢复游戏库存、主机状态与商品库存，并写审计', (t) => {
  const { db } = makeTestDb(t);
  insertStore(db);
  const f = createFixtures(db);
  const now = Date.now();
  const start = now - 2 * HOUR;

  const created = createOrder(db, {
    room_id: f.private4.id,
    adult_confirmed: true,
    operator: 'carol',
    start_at: start,
    services: [
      {
        service_id: f.serviceBoth.id,
        console_id: f.privateConsole1.id,
        game_id: f.gow.id,
        edition: 'PHYSICAL',
        start_at: start,
      },
      {
        service_id: f.serviceBoth.id,
        console_id: f.privateConsole2.id,
        game_id: f.spidey.id,
        edition: 'PHYSICAL',
        start_at: start,
      },
    ],
    products: [{ product_id: f.cola.id, quantity: 2 }],
  });
  assert.equal(getStock(db, f.gow.id, 'PHYSICAL').in_use_qty, 1);
  assert.equal(getStock(db, f.spidey.id, 'PHYSICAL').in_use_qty, 1);
  assert.equal(Number(db.prepare('SELECT stock_qty FROM product WHERE id = ?').get(f.cola.id).stock_qty), 8);

  const cancelled = cancelOrder(db, created.id, { reason: '顾客提前离店', actor: 'carol' });
  assert.equal(cancelled.status, 'CANCELLED');
  assert.ok(Number.isInteger(cancelled.closed_at));
  for (const line of cancelled.lines) {
    assert.equal(line.status, 'CANCELLED');
  }
  assert.equal(getStock(db, f.gow.id, 'PHYSICAL').in_use_qty, 0);
  assert.equal(getStock(db, f.spidey.id, 'PHYSICAL').in_use_qty, 0);
  assert.equal(Number(db.prepare('SELECT stock_qty FROM product WHERE id = ?').get(f.cola.id).stock_qty), 10);
  assert.equal(db.prepare('SELECT status FROM console WHERE id = ?').get(f.privateConsole1.id).status, 'AVAILABLE');
  assert.equal(db.prepare('SELECT status FROM console WHERE id = ?').get(f.privateConsole2.id).status, 'AVAILABLE');

  const cancelAudit = auditActions(db).at(-1);
  assert.equal(cancelAudit.action, 'order.cancel');
  assert.equal(cancelAudit.actor, 'carol');
  assert.equal(cancelAudit.detail.reason, '顾客提前离店');
  assert.equal(cancelAudit.detail.line_count, 4);

  expectCode(() => cancelOrder(db, created.id, { reason: '再次取消' }), 'E_INVALID_STATE');

  // 数字游戏取消同样释放数字库存。
  const digital = createOrder(db, {
    room_id: f.hall.id,
    adult_confirmed: true,
    operator: 'carol',
    start_at: start,
    services: [
      {
        service_id: f.serviceDigital.id,
        console_id: f.console1.id,
        game_id: f.astro.id,
        edition: 'DIGITAL',
        start_at: start,
      },
    ],
  });
  assert.equal(getStock(db, f.astro.id, 'DIGITAL').in_use_qty, 1);
  cancelOrder(db, digital.id, { reason: '数字游戏取消', actor: 'carol' });
  assert.equal(getStock(db, f.astro.id, 'DIGITAL').in_use_qty, 0);
  assert.equal(db.prepare('SELECT status FROM console WHERE id = ?').get(f.console1.id).status, 'AVAILABLE');
});

test('房费可关闭：collect_room_fee=false / store.room_fee_enabled=0；纯商品单不要求成年确认', (t) => {
  const { db } = makeTestDb(t);
  insertStore(db);
  const f = createFixtures(db);
  const now = Date.now();
  const start = now - 60 * MIN;

  const noRoomFee = createOrder(db, {
    room_id: f.private4.id,
    adult_confirmed: true,
    operator: 'alice',
    start_at: start,
    collect_room_fee: false,
    services: [{ service_id: f.serviceBoth.id, console_id: f.privateConsole1.id, start_at: start }],
  });
  assert.deepEqual(noRoomFee.lines.map((line) => line.kind), ['SERVICE']);
  assert.equal(noRoomFee.lines.length, 1);

  updateStore(db, { room_fee_enabled: 0 });
  const storeFeeDisabled = createOrder(db, {
    room_id: f.private4.id,
    adult_confirmed: true,
    operator: 'alice',
    start_at: start,
    services: [{ service_id: f.serviceBoth.id, console_id: f.privateConsole2.id, start_at: start }],
  });
  assert.deepEqual(storeFeeDisabled.lines.map((line) => line.kind), ['SERVICE']);

  const productOnly = createOrder(db, {
    room_id: f.hall.id,
    operator: 'alice',
    start_at: start,
    products: [{ product_id: f.water.id, quantity: 1 }],
  });
  assert.deepEqual(productOnly.lines.map((line) => line.kind), ['PRODUCT']);
  assert.equal(productOnly.lines[0].status, 'CLOSED');
  assert.equal(productOnly.adult_confirmed, 0);
  assert.equal(Number(db.prepare('SELECT stock_qty FROM product WHERE id = ?').get(f.water.id).stock_qty), 1);
});

test('closeOrder 用同一 end_at 关闭全部 OPEN 明细；重复 closeOrder 报 E_INVALID_STATE', (t) => {
  const { db } = makeTestDb(t);
  insertStore(db);
  const f = createFixtures(db);
  const now = Date.now();
  const start = now - 2 * HOUR;
  const end = start + 2 * HOUR;

  const created = createOrder(db, {
    room_id: f.private4.id,
    adult_confirmed: true,
    operator: 'dave',
    start_at: start,
    services: [
      { service_id: f.serviceBoth.id, console_id: f.privateConsole1.id, start_at: start },
      { service_id: f.serviceBoth.id, console_id: f.privateConsole2.id, start_at: start + 10 * MIN },
    ],
  });
  assert.equal(created.lines.length, 3);
  const closed = closeOrder(db, created.id, { end_at: end, actor: 'dave' });
  const closedLines = closed.lines.filter((line) => line.kind !== 'PRODUCT');
  assert.equal(closedLines.length, 3);
  for (const line of closedLines) {
    assert.equal(line.status, 'CLOSED');
    assert.equal(line.end_at, end);
  }
  // 第二条服务 110 分钟 → 计费 120。
  const second = closedLines.filter((line) => line.kind === 'SERVICE')[1];
  assert.equal(second.duration_minutes, 110);
  assert.equal(second.billed_minutes, 120);
  assert.equal(closed.status, 'OPEN');

  expectCode(() => closeOrder(db, created.id, { end_at: end }), 'E_INVALID_STATE');
  assert.equal(auditActions(db).filter((item) => item.action === 'order.close').length, 1);
});

test('listOrders 支持状态/房间/关键字/分页并补 room_name', (t) => {
  const { db } = makeTestDb(t);
  insertStore(db);
  const f = createFixtures(db);
  const now = Date.now();
  const start = now - 60 * MIN;

  const first = createOrder(db, {
    room_id: f.private4.id,
    adult_confirmed: true,
    operator: 'alice',
    start_at: start,
    customer_name: '王小明',
    customer_phone: '13900000001',
    services: [{ service_id: f.serviceBoth.id, console_id: f.privateConsole1.id, start_at: start }],
  });
  const second = createOrder(db, {
    room_id: f.hall.id,
    adult_confirmed: true,
    operator: 'bob',
    start_at: start,
    customer_name: '李雷',
    services: [{ service_id: f.serviceBoth.id, console_id: f.console2.id, start_at: start }],
  });

  const byRoom = listOrders(db, { room_id: f.private4.id });
  assert.equal(byRoom.total, 1);
  assert.equal(byRoom.items.length, 1);
  assert.equal(byRoom.items[0].id, first.id);
  assert.equal(byRoom.items[0].room_name, '四人包');
  assert.equal(byRoom.limit, 100);
  assert.equal(byRoom.offset, 0);

  const openPage = listOrders(db, { status: 'OPEN', limit: 1, offset: 0 });
  assert.equal(openPage.total, 2);
  assert.equal(openPage.items.length, 1);
  assert.equal(openPage.limit, 1);

  const openPage2 = listOrders(db, { status: 'OPEN', limit: 1, offset: 1 });
  assert.equal(openPage2.total, 2);
  assert.equal(openPage2.items.length, 1);
  assert.notEqual(openPage2.items[0].id, openPage.items[0].id);

  const byQ = listOrders(db, { q: '王' });
  assert.equal(byQ.total, 1);
  assert.equal(byQ.items[0].id, first.id);

  const byMember = listOrders(db, { member_id: f.member.id });
  assert.equal(byMember.total, 0);
  assert.ok(second);
  assert.equal(getOrderRow(db, second.id).status, 'OPEN');
});

test('getOrderDetail 返回订单行 + 名称 + 描述 + estimate；明细必须属于本单', (t) => {
  const { db } = makeTestDb(t);
  insertStore(db);
  const f = createFixtures(db);
  const now = Date.now();
  const start = now - 91 * MIN;
  const orderA = createOrder(db, {
    room_id: f.private4.id,
    adult_confirmed: true,
    operator: 'alice',
    start_at: start,
    services: [{ service_id: f.serviceBoth.id, console_id: f.privateConsole1.id, start_at: start }],
  });
  const orderB = createOrder(db, {
    room_id: f.hall.id,
    adult_confirmed: true,
    operator: 'alice',
    start_at: start,
    services: [{ service_id: f.serviceBoth.id, start_at: start }],
  });

  const detail = getOrderDetail(db, orderA.id);
  assert.equal(detail.id, orderA.id);
  assert.equal(detail.room_name, '四人包');
  assert.equal(detail.member_name, '');
  assert.ok(detail.estimate.subtotal_cents > 0);
  const roomLine = detail.lines[0];
  assert.equal(roomLine.kind, 'ROOM');
  assert.equal(roomLine.preview_billed_minutes, 120);
  assert.ok(roomLine.description.includes('房费'));

  expectCode(
    () => closeLine(db, orderA.id, orderB.lines[0].id, { end_at: now }),
    'E_NOT_FOUND',
  );
  expectCode(() => getOrderDetail(db, 'missing-order'), 'E_NOT_FOUND');
  assert.equal(rowCount(db, 'orders'), 2);
});
