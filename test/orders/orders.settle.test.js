/**
 * 结算：会员折扣 + 手动优惠、五种支付方式、储值流水与余额不足回滚、重复结算。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  addProductLine,
  addServiceLine,
  cancelOrder,
  createOrder,
  settleOrder,
} from '../../server/services/orders.js';
import { businessDate } from '../../server/lib/time.js';
import {
  auditActions,
  createFixtures,
  expectCode,
  getLineRow,
  getOrderRow,
  getStock,
  insertStore,
  makeTestDb,
} from './_fixtures.js';

const MIN = 60 * 1000;

test('会员 95 折 + 手动优惠：小计 12000 → 折扣 1000 → 应收 11000，现金找零 9000', (t) => {
  const { db } = makeTestDb(t);
  insertStore(db);
  const f = createFixtures(db);
  const now = Date.now();
  const start = now - 2 * 60 * MIN;
  const end = start + 120 * MIN;

  const created = createOrder(db, {
    room_id: f.hall.id,
    member_id: f.member.id,
    adult_confirmed: true,
    operator: 'alice',
    start_at: start,
    services: [{ service_id: f.serviceBoth.id, console_id: f.console1.id, start_at: start }],
  });
  const settled = settleOrder(db, created.id, {
    payment_method: 'CASH',
    paid_cents: 20000,
    manual_discount_cents: 400,
    operator: 'alice',
    end_at: end,
  });

  assert.equal(settled.status, 'SETTLED');
  assert.equal(settled.member_id, f.member.id);
  assert.equal(settled.member_name, '张伟');
  assert.equal(settled.subtotal_cents, 12000);
  // 会员折扣 = 12000 - round(12000×950/1000) = 600。
  assert.equal(settled.discount_cents, 1000);
  assert.equal(settled.total_cents, 11000);
  assert.equal(settled.paid_cents, 20000);
  assert.equal(settled.change_cents, 9000);
  // estimate 只含会员折扣（契约 §6），不落库、不含手动优惠。
  assert.equal(settled.estimate.subtotal_cents, 12000);
  assert.equal(settled.estimate.discount_cents, 600);
  assert.equal(settled.estimate.total_cents, 11400);
  // 非储值支付不计入 member.total_spent。
  assert.equal(Number(db.prepare('SELECT total_spent_cents FROM member WHERE id = ?').get(f.member.id).total_spent_cents), 0);

  const settleAudit = auditActions(db).find((item) => item.action === 'order.settle');
  assert.equal(settleAudit.actor, 'alice');
  assert.equal(settleAudit.detail.member_discount_cents, 600);
  assert.equal(settleAudit.detail.manual_discount_cents, 400);
  assert.equal(settleAudit.detail.discount_cents, 1000);
  assert.equal(settleAudit.detail.total_cents, 11000);
  assert.equal(settleAudit.detail.change_cents, 9000);
  assert.equal(settleAudit.detail.payment_method, 'CASH');
});

test('储值支付：写 CONSUME 流水、扣余额、累计消费，返回 member_balance_cents', (t) => {
  const { db } = makeTestDb(t);
  insertStore(db);
  const f = createFixtures(db);
  const now = Date.now();
  const start = now - 60 * MIN;
  const end = start + 60 * MIN;

  const created = createOrder(db, {
    room_id: f.hall.id,
    member_id: f.memberNoDiscount.id,
    adult_confirmed: true,
    operator: 'alice',
    start_at: start,
    services: [{ service_id: f.serviceBoth.id, console_id: f.console1.id, start_at: start }],
  });
  const settled = settleOrder(db, created.id, {
    payment_method: 'STORED_VALUE',
    operator: 'alice',
    end_at: end,
  });

  assert.equal(settled.status, 'SETTLED');
  assert.equal(settled.subtotal_cents, 6000);
  assert.equal(settled.discount_cents, 0);
  assert.equal(settled.total_cents, 6000);
  assert.equal(settled.paid_cents, 6000);
  assert.equal(settled.change_cents, 0);
  assert.equal(settled.payment_method, 'STORED_VALUE');
  assert.equal(settled.member_balance_cents, 4000);

  const member = db.prepare('SELECT * FROM member WHERE id = ?').get(f.memberNoDiscount.id);
  assert.equal(Number(member.balance_cents), 4000);
  assert.equal(Number(member.total_spent_cents), 6000);

  const txn = db
    .prepare('SELECT * FROM member_txn WHERE member_id = ? AND kind = ? ORDER BY rowid DESC LIMIT 1')
    .get(f.memberNoDiscount.id, 'CONSUME');
  assert.ok(txn);
  assert.equal(Number(txn.amount_cents), 6000);
  assert.equal(Number(txn.balance_after_cents), 4000);
  assert.equal(txn.order_id, created.id);
  assert.equal(txn.actor, 'alice');
});

test('储值余额不足：E_MEMBER_BALANCE，整笔结算回滚（订单/明细/库存/余额/审计均不变）', (t) => {
  const { db } = makeTestDb(t);
  insertStore(db);
  const f = createFixtures(db);
  const now = Date.now();
  const start = now - 2 * 60 * MIN;
  const end = start + 120 * MIN;

  const created = createOrder(db, {
    room_id: f.hall.id,
    member_id: f.member.id,
    adult_confirmed: true,
    operator: 'alice',
    start_at: start,
    services: [
      {
        service_id: f.serviceBoth.id,
        console_id: f.console1.id,
        game_id: f.gow.id,
        edition: 'PHYSICAL',
        start_at: start,
      },
    ],
  });
  const lineId = created.lines[0].id;
  const auditCountBefore = auditActions(db).length;

  expectCode(
    () => settleOrder(db, created.id, { payment_method: 'STORED_VALUE', operator: 'alice', end_at: end }),
    'E_MEMBER_BALANCE',
  );

  assert.equal(getOrderRow(db, created.id).status, 'OPEN');
  assert.equal(getLineRow(db, lineId).status, 'OPEN');
  assert.equal(Number(getStock(db, f.gow.id, 'PHYSICAL').in_use_qty), 1);
  assert.equal(Number(db.prepare('SELECT balance_cents FROM member WHERE id = ?').get(f.member.id).balance_cents), 10000);
  assert.equal(auditActions(db).length, auditCountBefore);
  assert.equal(
    Number(db.prepare("SELECT COUNT(*) AS n FROM member_txn WHERE order_id = ? AND kind = 'CONSUME'").get(created.id).n),
    0,
  );
});

test('支付校验：现金不足/非现金实收不等/储值无会员/手动优惠超小计均报 E_VALIDATION', (t) => {
  const { db } = makeTestDb(t);
  insertStore(db);
  const f = createFixtures(db);
  const now = Date.now();
  const start = now - 60 * MIN;
  const end = start + 60 * MIN;

  const created = createOrder(db, {
    room_id: f.hall.id,
    adult_confirmed: true,
    operator: 'alice',
    start_at: start,
    services: [{ service_id: f.serviceBoth.id, console_id: f.console1.id, start_at: start }],
  });
  const lineId = created.lines[0].id;

  expectCode(
    () =>
      settleOrder(db, created.id, {
        payment_method: 'CASH',
        manual_discount_cents: 7000,
        operator: 'alice',
        end_at: end,
      }),
    'E_VALIDATION',
  );
  expectCode(
    () =>
      settleOrder(db, created.id, {
        payment_method: 'CASH',
        paid_cents: 5000,
        operator: 'alice',
        end_at: end,
      }),
    'E_VALIDATION',
  );
  expectCode(
    () =>
      settleOrder(db, created.id, {
        payment_method: 'WECHAT',
        paid_cents: 5999,
        operator: 'alice',
        end_at: end,
      }),
    'E_VALIDATION',
  );
  expectCode(
    () => settleOrder(db, created.id, { payment_method: 'STORED_VALUE', operator: 'alice', end_at: end }),
    'E_VALIDATION',
  );
  expectCode(
    () => settleOrder(db, created.id, { payment_method: 'BITCOIN', operator: 'alice', end_at: end }),
    'E_VALIDATION',
  );
  expectCode(
    () =>
      settleOrder(db, created.id, {
        payment_method: 'CASH',
        manual_discount_cents: -1,
        operator: 'alice',
        end_at: end,
      }),
    'E_VALIDATION',
  );
  expectCode(
    () =>
      settleOrder(db, created.id, {
        payment_method: 'CASH',
        paid_cents: -1,
        operator: 'alice',
        end_at: end,
      }),
    'E_VALIDATION',
  );
  expectCode(
    () => settleOrder(db, created.id, { operator: 'alice', end_at: end }),
    'E_VALIDATION',
  );

  // 每次失败都整体回滚：订单与明细仍 OPEN。
  assert.equal(getOrderRow(db, created.id).status, 'OPEN');
  assert.equal(getLineRow(db, lineId).status, 'OPEN');

  const settled = settleOrder(db, created.id, {
    payment_method: 'WECHAT',
    operator: 'alice',
    end_at: end,
  });
  assert.equal(settled.status, 'SETTLED');
  assert.equal(settled.paid_cents, 6000);
  assert.equal(settled.change_cents, 0);

  expectCode(
    () => settleOrder(db, created.id, { payment_method: 'CASH', operator: 'alice', end_at: end }),
    'E_INVALID_STATE',
  );
  expectCode(
    () => addServiceLine(db, created.id, { service_id: f.serviceBoth.id }),
    'E_INVALID_STATE',
  );
  expectCode(
    () => addProductLine(db, created.id, { product_id: f.cola.id, quantity: 1 }),
    'E_INVALID_STATE',
  );
});

test('会员冲突 / 已取消订单结算 / 缺操作人 的错误码', (t) => {
  const { db } = makeTestDb(t);
  insertStore(db);
  const f = createFixtures(db);
  const now = Date.now();
  const start = now - 30 * MIN;
  const end = start + 30 * MIN;

  const created = createOrder(db, {
    room_id: f.hall.id,
    member_id: f.member.id,
    adult_confirmed: true,
    operator: 'alice',
    start_at: start,
    services: [{ service_id: f.serviceBoth.id, start_at: start }],
  });
  expectCode(
    () =>
      settleOrder(db, created.id, {
        payment_method: 'CASH',
        member_id: f.memberNoDiscount.id,
        operator: 'alice',
        end_at: end,
      }),
    'E_CONFLICT',
  );
  assert.equal(getOrderRow(db, created.id).status, 'OPEN');

  expectCode(
    () => settleOrder(db, created.id, { payment_method: 'CASH', end_at: end }),
    'E_VALIDATION',
  );

  const cancelled = cancelOrder(db, created.id, { reason: '测试取消', actor: 'alice' });
  assert.equal(cancelled.status, 'CANCELLED');
  expectCode(
    () => settleOrder(db, created.id, { payment_method: 'CASH', operator: 'alice', end_at: end }),
    'E_INVALID_STATE',
  );
});

test('结算会员可来自 input.member_id，并写回订单；结算日按营业日计算', (t) => {
  const { db } = makeTestDb(t);
  insertStore(db);
  const f = createFixtures(db);
  const now = Date.now();
  const start = now - 45 * MIN;
  const end = start + 45 * MIN;

  const created = createOrder(db, {
    room_id: f.hall.id,
    adult_confirmed: true,
    operator: 'alice',
    start_at: start,
    services: [{ service_id: f.serviceBoth.id, start_at: start }],
  });
  const before = businessDate(Date.now());
  const settled = settleOrder(db, created.id, {
    payment_method: 'CASH',
    member_id: f.member.id,
    paid_cents: 6000,
    operator: 'bob',
    end_at: end,
  });
  const after = businessDate(Date.now());

  assert.equal(settled.member_id, f.member.id);
  assert.equal(settled.member_name, '张伟');
  // 45 分钟 → 计费 60 → 6000；会员 95 折 → 5700。
  assert.equal(settled.subtotal_cents, 6000);
  assert.equal(settled.discount_cents, 300);
  assert.equal(settled.total_cents, 5700);
  assert.equal(settled.change_cents, 300);
  assert.ok([before, after].includes(settled.business_date));
  assert.equal(auditActions(db).at(-1).actor, 'bob');
});
