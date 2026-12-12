/**
 * 会员数据访问：CRUD、储值流水（余额变动与流水在同一事务）。
 */
import { AppError, conflict, notFound } from '../../lib/errors.js';
import { newId } from '../../lib/id.js';
import { int, oneOf } from '../../lib/validate.js';
import { nowMs, withTransaction } from '../index.js';
import {
  guard,
  insertRow,
  likePattern,
  normalizeLimit,
  plainRow,
  plainRows,
  updateById,
} from './_helpers.js';

const KIND_DIRECTION = Object.freeze({
  RECHARGE: 1,
  ADJUST: 1,
  CONSUME: -1,
  REFUND: -1,
});
const KINDS = Object.keys(KIND_DIRECTION);

// 余额与累计字段只能经 addMemberTxn 变更，updateMember 不暴露这些列。
const UPDATE_COLUMNS = ['name', 'phone', 'level', 'discount_permille', 'status', 'note'];

/** 会员列表：支持 q（姓名/手机号模糊）与 status。 */
export function listMembers(db, { q, status } = {}) {
  const where = [];
  const params = [];
  if (q !== undefined && q !== null && q !== '') {
    where.push("(name LIKE ? ESCAPE '\\' OR phone LIKE ? ESCAPE '\\')");
    const pattern = likePattern(q);
    params.push(pattern, pattern);
  }
  if (status !== undefined && status !== null && status !== '') {
    where.push('status = ?');
    params.push(status);
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  return plainRows(
    db
      .prepare(`SELECT * FROM member ${whereSql} ORDER BY created_at DESC, name`)
      .all(...params),
  );
}

/** 按 id 取会员；不存在返回 undefined。 */
export function getMember(db, id) {
  return plainRow(db.prepare('SELECT * FROM member WHERE id = ?').get(id));
}

/** 按手机号取会员；不存在返回 undefined。 */
export function getMemberByPhone(db, phone) {
  return plainRow(db.prepare('SELECT * FROM member WHERE phone = ?').get(phone));
}

/** 新建会员（phone 唯一）。初始余额应通过 addMemberTxn 充值形成流水。 */
export function createMember(db, input = {}) {
  return guard(() => {
    const now = nowMs();
    return insertRow(db, 'member', {
      id: input.id ?? newId(),
      name: input.name,
      phone: input.phone,
      level: input.level ?? 'NORMAL',
      discount_permille: input.discount_permille ?? 1000,
      balance_cents: input.balance_cents ?? 0,
      total_recharge_cents: input.total_recharge_cents ?? 0,
      total_spent_cents: input.total_spent_cents ?? 0,
      status: input.status ?? 'ACTIVE',
      note: input.note ?? '',
      created_at: now,
      updated_at: now,
    });
  });
}

/** 更新会员资料（不含余额/累计金额，保证账实一致）。 */
export function updateMember(db, id, patch = {}) {
  return guard(() => {
    const current = getMember(db, id);
    if (!current) throw notFound('会员不存在');
    updateById(db, 'member', id, patch, UPDATE_COLUMNS);
    return getMember(db, id);
  });
}

/** 删除会员：被订单或流水引用时抛 E_CONFLICT。 */
export function deleteMember(db, id) {
  return guard(() => {
    const current = getMember(db, id);
    if (!current) throw notFound('会员不存在');
    if (countMemberRefs(db, id) > 0) {
      throw conflict('会员已被订单或储值流水引用，不能删除，请改为停用');
    }
    db.prepare('DELETE FROM member WHERE id = ?').run(id);
    return { id, deleted: true };
  });
}

/** 会员被引用次数：订单 + 储值流水。 */
export function countMemberRefs(db, id) {
  const row = db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM orders WHERE member_id = ?) +
         (SELECT COUNT(*) FROM member_txn WHERE member_id = ?) AS n`,
    )
    .get(id, id);
  return Number(row.n);
}

/**
 * 写储值流水并同步余额（单事务，余额不得为负）。
 * RECHARGE/ADJUST 加余额，CONSUME/REFUND 减余额；
 * RECHARGE 累加 total_recharge_cents，CONSUME 累加 total_spent_cents。
 * @returns {{balance_after_cents:number, txn:object}}
 */
export function addMemberTxn(db, input = {}) {
  const kind = oneOf(input.kind, KINDS, { required: true, name: 'kind' });
  const amount = int(input.amount_cents, { required: true, min: 0, name: 'amount_cents' });
  return guard(() =>
    withTransaction(db, () => {
      const member = getMember(db, input.member_id);
      if (!member) throw notFound('会员不存在');

      const balanceAfter = member.balance_cents + KIND_DIRECTION[kind] * amount;
      if (balanceAfter < 0) {
        throw new AppError(
          'E_MEMBER_BALANCE',
          `会员余额不足：当前 ${member.balance_cents}，需要扣减 ${amount}`,
          { member_id: member.id, balance_cents: member.balance_cents, amount_cents: amount },
        );
      }

      const now = nowMs();
      const txnId = newId();
      db.prepare(
        `INSERT INTO member_txn
           (id, member_id, kind, amount_cents, balance_after_cents, order_id, note, actor, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        txnId,
        member.id,
        kind,
        amount,
        balanceAfter,
        input.order_id ?? null,
        input.note ?? '',
        input.actor ?? '',
        now,
      );

      if (kind === 'RECHARGE') {
        db.prepare(
          `UPDATE member
              SET balance_cents = ?, total_recharge_cents = total_recharge_cents + ?, updated_at = ?
            WHERE id = ?`,
        ).run(balanceAfter, amount, now, member.id);
      } else if (kind === 'CONSUME') {
        db.prepare(
          `UPDATE member
              SET balance_cents = ?, total_spent_cents = total_spent_cents + ?, updated_at = ?
            WHERE id = ?`,
        ).run(balanceAfter, amount, now, member.id);
      } else {
        db.prepare('UPDATE member SET balance_cents = ?, updated_at = ? WHERE id = ?').run(
          balanceAfter,
          now,
          member.id,
        );
      }

      return {
        balance_after_cents: balanceAfter,
        txn: plainRow(db.prepare('SELECT * FROM member_txn WHERE id = ?').get(txnId)),
      };
    }),
  );
}

/** 会员储值流水（按时间倒序），默认 100 条。 */
export function listMemberTxns(db, { member_id, limit = 100 } = {}) {
  const where = [];
  const params = [];
  if (member_id !== undefined && member_id !== null && member_id !== '') {
    where.push('member_id = ?');
    params.push(member_id);
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  params.push(normalizeLimit(limit, 100, 500));
  return plainRows(
    db
      .prepare(
        `SELECT * FROM member_txn ${whereSql} ORDER BY created_at DESC, rowid DESC LIMIT ?`,
      )
      .all(...params),
  );
}
