/**
 * 会员 repo：CRUD、手机号唯一、储值流水与余额边界。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addMemberTxn,
  countMemberRefs,
  createMember,
  deleteMember,
  getMember,
  getMemberByPhone,
  listMemberTxns,
  listMembers,
  updateMember,
} from '../../server/db/repos/member.js';
import { createOrder } from '../../server/db/repos/order.js';
import { createRoom } from '../../server/db/repos/room.js';
import { expectCode, makeTestDb } from './_util.js';

test('member：CRUD 默认值、手机号唯一、列表筛选', (t) => {
  const { db } = makeTestDb(t);
  const member = createMember(db, { name: '张伟', phone: '13800000001' });
  assert.equal(member.level, 'NORMAL');
  assert.equal(member.discount_permille, 1000);
  assert.equal(member.balance_cents, 0);
  assert.equal(member.total_recharge_cents, 0);
  assert.equal(member.total_spent_cents, 0);
  assert.equal(member.status, 'ACTIVE');

  createMember(db, { name: '李娜', phone: '13800000002', level: 'SILVER', discount_permille: 980 });
  assert.equal(listMembers(db).length, 2);
  assert.deepEqual(listMembers(db, { q: '李' }).map((item) => item.name), ['李娜']);
  assert.deepEqual(listMembers(db, { q: '0001' }).map((item) => item.id), [member.id]);
  assert.equal(listMembers(db, { status: 'DISABLED' }).length, 0);
  assert.equal(getMemberByPhone(db, '13800000001').id, member.id);
  assert.equal(getMemberByPhone(db, '13900000000'), undefined);

  // 资料更新不改变余额/累计金额
  const updated = updateMember(db, member.id, {
    name: '张伟-改',
    level: 'GOLD',
    discount_permille: 950,
    balance_cents: 99999,
    total_spent_cents: 99999,
  });
  assert.equal(updated.name, '张伟-改');
  assert.equal(updated.level, 'GOLD');
  assert.equal(updated.discount_permille, 950);
  assert.equal(updated.balance_cents, 0);
  assert.equal(updated.total_spent_cents, 0);

  expectCode(() => createMember(db, { name: '重复', phone: '13800000001' }), 'E_CONFLICT');
  expectCode(() => updateMember(db, 'missing', { name: 'x' }), 'E_NOT_FOUND');
  expectCode(() => deleteMember(db, 'missing'), 'E_NOT_FOUND');
  expectCode(() => createMember(db, { name: '缺手机号' }), 'E_CONFLICT');

  // 无引用会员可删除
  const free = createMember(db, { name: '临时', phone: '13900000001' });
  assert.deepEqual(deleteMember(db, free.id), { id: free.id, deleted: true });
  assert.equal(getMember(db, free.id), undefined);
});

test('addMemberTxn：充值/消费/退款/调整，余额不得为负', (t) => {
  const { db } = makeTestDb(t);
  const member = createMember(db, { name: '张伟', phone: '13800000001' });

  const recharge = addMemberTxn(db, {
    member_id: member.id,
    kind: 'RECHARGE',
    amount_cents: 12000,
    note: '开卡充值',
    actor: 'tester',
  });
  assert.equal(recharge.balance_after_cents, 12000);
  assert.equal(recharge.txn.kind, 'RECHARGE');
  assert.equal(recharge.txn.amount_cents, 12000);
  assert.equal(recharge.txn.balance_after_cents, 12000);
  assert.equal(recharge.txn.order_id, null);
  assert.equal(recharge.txn.actor, 'tester');
  assert.equal(typeof recharge.txn.created_at, 'number');

  let stored = getMember(db, member.id);
  assert.equal(stored.balance_cents, 12000);
  assert.equal(stored.total_recharge_cents, 12000);
  assert.equal(stored.total_spent_cents, 0);

  const consume = addMemberTxn(db, {
    member_id: member.id,
    kind: 'CONSUME',
    amount_cents: 2000,
    note: '结算消费',
  });
  assert.equal(consume.balance_after_cents, 10000);
  stored = getMember(db, member.id);
  assert.equal(stored.balance_cents, 10000);
  assert.equal(stored.total_spent_cents, 2000);

  const refund = addMemberTxn(db, { member_id: member.id, kind: 'REFUND', amount_cents: 1000 });
  assert.equal(refund.balance_after_cents, 9000);

  const adjust = addMemberTxn(db, { member_id: member.id, kind: 'ADJUST', amount_cents: 500 });
  assert.equal(adjust.balance_after_cents, 9500);
  assert.equal(getMember(db, member.id).total_recharge_cents, 12000);
  assert.equal(getMember(db, member.id).total_spent_cents, 2000);

  // 余额不足：抛 E_MEMBER_BALANCE，且不写流水、不改余额
  const txnsBefore = listMemberTxns(db, { member_id: member.id }).length;
  expectCode(
    () => addMemberTxn(db, { member_id: member.id, kind: 'CONSUME', amount_cents: 10000 }),
    'E_MEMBER_BALANCE',
  );
  assert.equal(getMember(db, member.id).balance_cents, 9500);
  assert.equal(listMemberTxns(db, { member_id: member.id }).length, txnsBefore);

  // 非法入参
  expectCode(
    () => addMemberTxn(db, { member_id: member.id, kind: 'GIFT', amount_cents: 1 }),
    'E_VALIDATION',
  );
  expectCode(
    () => addMemberTxn(db, { member_id: member.id, kind: 'RECHARGE', amount_cents: -1 }),
    'E_VALIDATION',
  );
  expectCode(
    () => addMemberTxn(db, { member_id: 'missing', kind: 'RECHARGE', amount_cents: 1 }),
    'E_NOT_FOUND',
  );

  // 流水倒序 + limit
  const all = listMemberTxns(db, { member_id: member.id });
  assert.equal(all.length, 4);
  assert.deepEqual(all.map((item) => item.kind), ['ADJUST', 'REFUND', 'CONSUME', 'RECHARGE']);
  assert.deepEqual(
    all.map((item) => item.balance_after_cents),
    [9500, 9000, 10000, 12000],
  );
  assert.equal(listMemberTxns(db, { member_id: member.id, limit: 2 }).length, 2);
  assert.equal(listMemberTxns(db).length, 4);
});

test('member：被储值流水/订单引用时不能删除；消费流水可关联订单', (t) => {
  const { db } = makeTestDb(t);
  const room = createRoom(db, { name: '大厅', room_type: 'HALL' });
  const member = createMember(db, { name: '张伟', phone: '13800000001' });
  const order = createOrder(db, { room_id: room.id, member_id: member.id });
  assert.equal(countMemberRefs(db, member.id), 1);
  expectCode(() => deleteMember(db, member.id), 'E_CONFLICT');

  addMemberTxn(db, { member_id: member.id, kind: 'RECHARGE', amount_cents: 5000 });
  expectCode(() => deleteMember(db, member.id), 'E_CONFLICT');

  const consumed = addMemberTxn(db, {
    member_id: member.id,
    kind: 'CONSUME',
    amount_cents: 1500,
    order_id: order.id,
    note: '订单结算',
  });
  assert.equal(consumed.txn.order_id, order.id);
  assert.equal(consumed.balance_after_cents, 3500);
  // 引用计数 = 1 条订单 + 2 条储值流水
  assert.equal(countMemberRefs(db, member.id), 3);
});
