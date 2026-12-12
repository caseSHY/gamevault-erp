/**
 * 主机域：资产 CRUD、账号绑定/解绑、可玩数字游戏查询。
 * 审计动作：console.create / console.update / console.delete / console.bind / console.unbind。
 */
import { writeAudit } from '../../db/repos/audit.js';
import { bindAccount, unbindAccount } from '../../db/repos/account.js';
import {
  createConsole,
  deleteConsole,
  listConsoles,
  updateConsole,
} from '../../db/repos/console.js';
import { playableGamesForConsole } from '../../services/inventory.js';
import { int, oneOf, str } from '../../lib/validate.js';
import { optionalStr, parseCreate, parsePatch } from '../util.js';

const CONSOLE_STATUSES = ['AVAILABLE', 'IN_USE', 'MAINTENANCE', 'RETIRED'];

const CREATE_SPECS = {
  code: (v, n) => str(v, { required: true, min: 1, max: 40, name: n }),
  model: (v, n) => str(v, { default: 'PS5', max: 40, name: n }),
  room_id: (v, n) => str(v, { required: true, min: 1, name: n }),
  status: (v, n) => oneOf(v, CONSOLE_STATUSES, { default: 'AVAILABLE', name: n }),
  purchase_price_cents: (v, n) => int(v, { default: 0, min: 0, name: n }),
  purchase_date: (v, n) => str(v, { default: '', max: 20, name: n }),
  depreciation_months: (v, n) => int(v, { default: 36, min: 1, max: 120, name: n }),
  residual_cents: (v, n) => int(v, { default: 0, min: 0, name: n }),
  note: (v, n) => str(v, { default: '', max: 200, name: n }),
};

const PATCH_SPECS = {
  code: (v, n) => str(v, { min: 1, max: 40, name: n }),
  model: (v, n) => str(v, { max: 40, name: n }),
  room_id: (v, n) => str(v, { min: 1, name: n }),
  status: (v, n) => oneOf(v, CONSOLE_STATUSES, { name: n }),
  purchase_price_cents: (v, n) => int(v, { min: 0, name: n }),
  purchase_date: (v, n) => str(v, { max: 20, name: n }),
  depreciation_months: (v, n) => int(v, { min: 1, max: 120, name: n }),
  residual_cents: (v, n) => int(v, { min: 0, name: n }),
  note: (v, n) => str(v, { max: 200, name: n }),
};

export function routes(db) {
  return [
    {
      method: 'GET',
      path: '/api/consoles',
      handler: ({ query }) =>
        listConsoles(db, {
          room_id: optionalStr(query.room_id, 'room_id', { min: 1 }),
          status: optionalStr(query.status, 'status', { enum: CONSOLE_STATUSES }),
        }),
    },
    {
      method: 'POST',
      path: '/api/consoles',
      handler: ({ body, actor }) => {
        const input = parseCreate(body, CREATE_SPECS);
        const row = createConsole(db, input);
        writeAudit(db, {
          actor,
          action: 'console.create',
          entity: 'console',
          entity_id: row.id,
          detail: input,
        });
        return row;
      },
    },
    {
      method: 'PUT',
      path: '/api/consoles/:id',
      handler: ({ params, body, actor }) => {
        const patch = parsePatch(body, PATCH_SPECS);
        const row = updateConsole(db, params.id, patch);
        writeAudit(db, {
          actor,
          action: 'console.update',
          entity: 'console',
          entity_id: params.id,
          detail: patch,
        });
        return row;
      },
    },
    {
      method: 'DELETE',
      path: '/api/consoles/:id',
      handler: ({ params, actor }) => {
        const result = deleteConsole(db, params.id);
        writeAudit(db, {
          actor,
          action: 'console.delete',
          entity: 'console',
          entity_id: params.id,
        });
        return result;
      },
    },
    {
      method: 'POST',
      path: '/api/consoles/:id/bind-account',
      handler: ({ params, body, actor }) => {
        const accountId = str(body.account_id, { required: true, min: 1, name: 'account_id' });
        const note = str(body.note, { max: 200, name: 'note' }) ?? '';
        const binding = bindAccount(db, {
          console_id: params.id,
          account_id: accountId,
          note,
          actor,
        });
        writeAudit(db, {
          actor,
          action: 'console.bind',
          entity: 'console',
          entity_id: params.id,
          detail: { account_id: accountId, binding_id: binding.id },
        });
        return binding;
      },
    },
    {
      method: 'POST',
      path: '/api/consoles/:id/unbind',
      handler: ({ params, actor }) => {
        const result = unbindAccount(db, { console_id: params.id, actor });
        writeAudit(db, {
          actor,
          action: 'console.unbind',
          entity: 'console',
          entity_id: params.id,
          detail: { account_id: result.account_id },
        });
        return result;
      },
    },
    {
      method: 'GET',
      path: '/api/consoles/:id/games',
      handler: ({ params }) => playableGamesForConsole(db, params.id),
    },
  ];
}
