/**
 * 基础主数据 repo：store / room / service / product 的 CRUD、约束与引用保护。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createConsole } from '../../server/db/repos/console.js';
import { createOrder, createOrderLine } from '../../server/db/repos/order.js';
import { countProductRefs, deleteProduct, adjustProductStock, createProduct, getProduct, listProducts, updateProduct } from '../../server/db/repos/product.js';
import {
  countRoomRefs,
  createRoom,
  deleteRoom,
  getRoom,
  listRooms,
  updateRoom,
} from '../../server/db/repos/room.js';
import {
  countServiceRefs,
  createService,
  deleteService,
  getService,
  listServices,
  updateService,
} from '../../server/db/repos/service.js';
import { getStore, updateStore } from '../../server/db/repos/store.js';
import { baseFixtures, expectCode, insertStore, makeTestDb } from './_util.js';

test('store：单行读取、白名单更新、布尔字段归一化', (t) => {
  const { db } = makeTestDb(t);
  insertStore(db);

  const store = getStore(db);
  assert.equal(store.id, 'default');
  assert.equal(store.name, '测试电玩店');
  assert.equal(store.timezone, 'Asia/Shanghai');

  const updated = updateStore(db, {
    name: 'GameVault 测试店',
    address: '人民路 1 号',
    room_fee_enabled: false,
  });
  assert.equal(updated.name, 'GameVault 测试店');
  assert.equal(updated.address, '人民路 1 号');
  assert.equal(updated.room_fee_enabled, 0);
  assert.ok(updated.updated_at >= store.updated_at);

  // 非白名单字段被忽略，不应报错或写库
  const same = updateStore(db, { hacked: 1 });
  assert.equal(same.name, 'GameVault 测试店');
});

test('store：未初始化时读取/更新返回 undefined / E_NOT_FOUND', (t) => {
  const { db } = makeTestDb(t);
  assert.equal(getStore(db), undefined);
  expectCode(() => updateStore(db, { name: 'x' }), 'E_NOT_FOUND');
});

test('room：创建默认值、列表过滤、更新与唯一约束', (t) => {
  const { db } = makeTestDb(t);
  const room = createRoom(db, { name: '大厅', room_type: 'HALL' });
  assert.equal(room.capacity, 1);
  assert.equal(room.hourly_price_cents, 0);
  assert.equal(room.status, 'ACTIVE');
  assert.equal(room.sort_no, 0);
  assert.equal(typeof room.created_at, 'number');

  const vip = createRoom(db, {
    name: 'VIP 包厢',
    room_type: 'VIP',
    capacity: 6,
    hourly_price_cents: 15000,
    sort_no: 2,
  });
  const maintenance = updateRoom(db, vip.id, { status: 'MAINTENANCE' });
  assert.equal(maintenance.status, 'MAINTENANCE');

  assert.equal(listRooms(db).length, 2);
  assert.deepEqual(listRooms(db).map((item) => item.name), ['大厅', 'VIP 包厢']);
  assert.deepEqual(listRooms(db, { status: 'MAINTENANCE' }).map((item) => item.id), [vip.id]);
  assert.deepEqual(listRooms(db, { status: 'ACTIVE' }).map((item) => item.id), [room.id]);

  const renamed = updateRoom(db, room.id, { name: '大厅 A', hourly_price_cents: 100 });
  assert.equal(renamed.name, '大厅 A');
  assert.equal(renamed.hourly_price_cents, 100);

  expectCode(() => createRoom(db, { name: '大厅 A', room_type: 'HALL' }), 'E_CONFLICT');
  expectCode(() => updateRoom(db, 'missing', { name: 'x' }), 'E_NOT_FOUND');
  expectCode(() => deleteRoom(db, 'missing'), 'E_NOT_FOUND');
  expectCode(() => createRoom(db, { name: '非法类型', room_type: 'SUITE' }), 'E_CONFLICT');
});

test('room：被主机/订单引用时不能删除，引用计数准确', (t) => {
  const { db } = makeTestDb(t);
  const room = createRoom(db, { name: '大厅', room_type: 'HALL' });
  const other = createRoom(db, { name: '空房', room_type: 'HALL' });

  assert.equal(countRoomRefs(db, room.id), 0);
  createConsole(db, { code: 'PS5-01', room_id: room.id });
  assert.equal(countRoomRefs(db, room.id), 1);
  expectCode(() => deleteRoom(db, room.id), 'E_CONFLICT');

  createOrder(db, { room_id: room.id });
  assert.equal(countRoomRefs(db, room.id), 2);
  expectCode(() => deleteRoom(db, room.id), 'E_CONFLICT');

  // 未被引用的房间可删除
  const deleted = deleteRoom(db, other.id);
  assert.deepEqual(deleted, { id: other.id, deleted: true });
  assert.equal(getRoom(db, other.id), undefined);
});

test('service：默认计费字段、过滤、唯一约束与更新', (t) => {
  const { db } = makeTestDb(t);
  const service = createService(db, {
    name: 'PS5 标准',
    console_type: 'PS5',
    play_mode: 'BOTH',
    hourly_price_cents: 6000,
  });
  assert.equal(service.extra_controller_price_cents, 0);
  assert.equal(service.included_controllers, 1);
  assert.equal(service.billing_policy, 'ROUND_HALF_THEN_HOUR');
  assert.equal(service.min_bill_minutes, 60);
  assert.equal(service.status, 'ACTIVE');

  updateService(db, service.id, { status: 'RETIRED', min_bill_minutes: 30 });
  assert.deepEqual(listServices(db, { status: 'RETIRED' }).map((item) => item.id), [service.id]);
  assert.equal(listServices(db, { status: 'ACTIVE' }).length, 0);
  assert.equal(getService(db, service.id).min_bill_minutes, 30);

  expectCode(
    () =>
      createService(db, {
        name: 'PS5 标准',
        console_type: 'PS5',
        play_mode: 'DISC',
        hourly_price_cents: 100,
      }),
    'E_CONFLICT',
  );
  expectCode(() => updateService(db, 'missing', { status: 'RETIRED' }), 'E_NOT_FOUND');
  expectCode(() => deleteService(db, 'missing'), 'E_NOT_FOUND');
  expectCode(
    () =>
      createService(db, {
        name: '坏策略',
        console_type: 'PS5',
        play_mode: 'BOTH',
        hourly_price_cents: 1,
        billing_policy: 'FREE',
      }),
    'E_CONFLICT',
  );
});

test('service：被订单明细引用时不能删除', (t) => {
  const { db } = makeTestDb(t);
  const fixtures = baseFixtures(db);
  const order = createOrder(db, { room_id: fixtures.hall.id });

  createOrderLine(db, {
    order_id: order.id,
    kind: 'SERVICE',
    service_id: fixtures.service.id,
    console_id: null,
    start_at: 0,
    end_at: 3600000,
    duration_minutes: 60,
    billed_minutes: 60,
    hourly_price_cents: 6000,
    amount_cents: 6000,
  });
  assert.equal(countServiceRefs(db, fixtures.service.id), 1);
  expectCode(() => deleteService(db, fixtures.service.id), 'E_CONFLICT');
});

test('product：默认值、列表筛选、更新与唯一约束', (t) => {
  const { db } = makeTestDb(t);
  const product = createProduct(db, {
    name: '矿泉水',
    category: 'DRINK',
    price_cents: 300,
    cost_cents: 100,
    stock_qty: 3,
  });
  assert.equal(product.name, '矿泉水');
  assert.equal(product.unit, '瓶');
  assert.equal(product.status, 'ACTIVE');

  const updated = updateProduct(db, product.id, { price_cents: 350, stock_qty: 3 });
  assert.equal(updated.price_cents, 350);
  assert.equal(updated.stock_qty, 3);

  // 列表：category / 名称 / 低库存
  const cola = createProduct(db, {
    name: '可乐',
    category: 'DRINK',
    price_cents: 500,
    stock_qty: 20,
    sort_no: 1,
  });
  createProduct(db, { name: '薯片', category: 'SNACK', price_cents: 800, stock_qty: 1 });
  assert.deepEqual(
    listProducts(db, { category: 'DRINK' }).map((item) => item.name),
    ['矿泉水', '可乐'],
  );
  assert.deepEqual(listProducts(db, { q: '可' }).map((item) => item.name), ['可乐']);
  assert.deepEqual(listProducts(db, { low_stock: true }).map((item) => item.name), ['矿泉水', '薯片']);
  assert.deepEqual(listProducts(db, { low_stock: '1' }).map((item) => item.name), ['薯片']);
  assert.equal(listProducts(db, { low_stock: '20' }).length, 3);

  expectCode(
    () => createProduct(db, { name: '可乐', category: 'DRINK', price_cents: 1 }),
    'E_CONFLICT',
  );
  expectCode(() => updateProduct(db, 'missing', { name: 'x' }), 'E_NOT_FOUND');
  expectCode(() => deleteProduct(db, 'missing'), 'E_NOT_FOUND');
  assert.ok(cola.id);
});

test('product：库存调整不允许为负，失败时库存不变', (t) => {
  const { db } = makeTestDb(t);
  const product = createProduct(db, {
    name: '矿泉水',
    category: 'DRINK',
    price_cents: 300,
    stock_qty: 5,
  });

  assert.equal(adjustProductStock(db, { product_id: product.id, delta: 5, reason: 'PURCHASE' }).stock_qty, 10);
  assert.equal(adjustProductStock(db, { product_id: product.id, delta: -3, reason: 'ADJUST' }).stock_qty, 7);

  expectCode(
    () => adjustProductStock(db, { product_id: product.id, delta: -8, reason: 'ADJUST' }),
    'E_STOCK_INSUFFICIENT',
  );
  assert.equal(getProduct(db, product.id).stock_qty, 7);

  expectCode(
    () => adjustProductStock(db, { product_id: 'missing', delta: 1 }),
    'E_NOT_FOUND',
  );
  expectCode(
    () => adjustProductStock(db, { product_id: product.id, delta: 1.5 }),
    'E_VALIDATION',
  );
  // 直接 update 也不能把库存改成负数
  expectCode(() => updateProduct(db, product.id, { stock_qty: -1 }), 'E_CONFLICT');
  assert.equal(getProduct(db, product.id).stock_qty, 7);
});

test('product：被订单明细引用时不能删除；无引用可删除', (t) => {
  const { db } = makeTestDb(t);
  const fixtures = baseFixtures(db);
  const order = createOrder(db, { room_id: fixtures.hall.id });
  createOrderLine(db, {
    order_id: order.id,
    kind: 'PRODUCT',
    product_id: fixtures.product.id,
    quantity: 2,
    unit_price_cents: 500,
    unit_cost_cents: 200,
    amount_cents: 1000,
  });
  assert.equal(countProductRefs(db, fixtures.product.id), 1);
  expectCode(() => deleteProduct(db, fixtures.product.id), 'E_CONFLICT');

  const free = createProduct(db, { name: '临时商品', category: 'OTHER', price_cents: 100 });
  assert.deepEqual(deleteProduct(db, free.id), { id: free.id, deleted: true });
  assert.equal(getProduct(db, free.id), undefined);
});
