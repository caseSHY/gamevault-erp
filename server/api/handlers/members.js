/**
 * 会员域：资料 CRUD、储值流水、充值/退款。
 * 余额与累计金额只读；充值不计收入，消费在结算时确认收入（由 orders 服务负责）。
 * 审计动作：member.create / member.update / member.delete / member.recharge / member.refund。
 */
import { writeAudit } from '../../db/repos/audit.js';
import {
  addMemberTxn,
  createMember,
  deleteMember,
  getMember,
  listMemberTxns,
  listMembers,
  updateMember,
} from '../../db/repos/member.js';
import { notFound } from '../../lib/errors.js';
import { int, oneOf, str } from '../../lib/validate.js';
import { optionalInt, optionalStr, parseCreate, parsePatch } from '../util.js';

const LEVELS = ['NORMAL', 'SILVER', 'GOLD', 'VIP'];
const MEMBER_STATUSES = ['ACTIVE', 'DISABLED'];

const CREATE_SPECS = {
  name: (v, n) => str(v, { required: true, min: 1, max: 40, name: n }),
  phone: (v, n) => str(v, { required: true, min: 1, max: 20, name: n }),
  level: (v, n) => oneOf(v, LEVELS, { default: 'NORMAL', name: n }),
  discount_permille: (v, n) => int(v, { default: 1000, min: 0, max: 1000, name: n }),
  status: (v, n) => oneOf(v, MEMBER_STATUSES, { default: 'ACTIVE', name: n }),
  note: (v, n) => str(v, { default: '', max: 200, name: n }),
};

const PATCH_SPECS = {
  name: (v, n) => str(v, { min: 1, max: 40, name: n }),
  phone: (v, n) => str(v, { min: 1, max: 20, name: n }),
  level: (v, n) => oneOf(v, LEVELS, { name: n }),
  discount_permille: (v, n) => int(v, { min: 0, max: 1000, name: n }),
  status: (v, n) => oneOf(v, MEMBER_STATUSES, { name: n }),
  note: (v, n) => str(v, { max: 200, name: n }),
};

function requireMember(db, id) {
  const member = getMember(db, id);
  if (!member) throw notFound('会员不存在');
  return member;
}

/** 充值/退款共用：写流水后返回最新会员与本次流水。 */
function applyTxn(db, memberId, { kind, amount_cents, method, note, actor }) {
  const result = addMemberTxn(db, {
    member_id: memberId,
    kind,
    amount_cents,
    note,
    actor,
  });
  const member = requireMember(db, memberId);
  writeAudit(db, {
    actor,
    action: kind === 'RECHARGE' ? 'member.recharge' : 'member.refund',
    entity: 'member',
    entity_id: memberId,
    detail: {
      amount_cents,
      method: method ?? '',
      balance_after_cents: result.balance_after_cents,
      txn_id: result.txn.id,
    },
  });
  return { member, txn: result.txn };
}

export function routes(db) {
  return [
    {
      method: 'GET',
      path: '/api/members',
      handler: ({ query }) =>
        listMembers(db, {
          q: optionalStr(query.q, 'q', { max: 60 }),
          status: optionalStr(query.status, 'status', { enum: MEMBER_STATUSES }),
        }),
    },
    {
      method: 'POST',
      path: '/api/members',
      handler: ({ body, actor }) => {
        // 余额/累计字段只读：即使 body 里出现也不会传入 repo。
        const input = parseCreate(body, CREATE_SPECS);
        const row = createMember(db, input);
        writeAudit(db, {
          actor,
          action: 'member.create',
          entity: 'member',
          entity_id: row.id,
          detail: input,
        });
        return row;
      },
    },
    {
      method: 'GET',
      path: '/api/members/:id/transactions',
      handler: ({ params, query }) => {
        requireMember(db, params.id);
        return listMemberTxns(db, {
          member_id: params.id,
          limit: optionalInt(query.limit, 'limit', { min: 1 }),
        });
      },
    },
    {
      method: 'POST',
      path: '/api/members/:id/recharge',
      handler: ({ params, body, actor }) => {
        const amount = int(body.amount_cents, { required: true, min: 1, name: 'amount_cents' });
        const method = str(body.method, { max: 20, name: 'method' });
        const note = str(body.note, { max: 200, name: 'note' }) ?? '';
        requireMember(db, params.id);
        return applyTxn(db, params.id, {
          kind: 'RECHARGE',
          amount_cents: amount,
          method,
          note,
          actor,
        });
      },
    },
    {
      method: 'POST',
      path: '/api/members/:id/refund',
      handler: ({ params, body, actor }) => {
        const amount = int(body.amount_cents, { required: true, min: 1, name: 'amount_cents' });
        const note = str(body.note, { max: 200, name: 'note' }) ?? '';
        requireMember(db, params.id);
        // 余额不足由 core addMemberTxn 抛 E_MEMBER_BALANCE(409)。
        return applyTxn(db, params.id, {
          kind: 'REFUND',
          amount_cents: amount,
          note,
          actor,
        });
      },
    },
    {
      method: 'GET',
      path: '/api/members/:id',
      handler: ({ params }) => requireMember(db, params.id),
    },
    {
      method: 'PUT',
      path: '/api/members/:id',
      handler: ({ params, body, actor }) => {
        const patch = parsePatch(body, PATCH_SPECS);
        const row = updateMember(db, params.id, patch);
        writeAudit(db, {
          actor,
          action: 'member.update',
          entity: 'member',
          entity_id: params.id,
          detail: patch,
        });
        return row;
      },
    },
    {
      method: 'DELETE',
      path: '/api/members/:id',
      handler: ({ params, actor }) => {
        const result = deleteMember(db, params.id);
        writeAudit(db, {
          actor,
          action: 'member.delete',
          entity: 'member',
          entity_id: params.id,
        });
        return result;
      },
    },
  ];
}
