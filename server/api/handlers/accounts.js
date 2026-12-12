/**
 * 游戏账号域：账号 CRUD、账号拥有的数字游戏授权。
 * 不存密码；授权增删写审计。
 * 审计动作：account.create / account.update / account.delete /
 *           account.game_add / account.game_remove。
 */
import { writeAudit } from '../../db/repos/audit.js';
import {
  addAccountGame,
  createAccount,
  deleteAccount,
  getAccount,
  listAccountGames,
  listAccounts,
  removeAccountGame,
  updateAccount,
} from '../../db/repos/account.js';
import { notFound } from '../../lib/errors.js';
import { oneOf, str } from '../../lib/validate.js';
import { optionalStr, parseCreate, parsePatch } from '../util.js';

const PLATFORMS = ['PS5', 'XBOX_SERIES', 'SWITCH'];
const ACCOUNT_STATUSES = ['ACTIVE', 'DISABLED'];
const LICENSE_TYPES = ['PURCHASE', 'PS_PLUS', 'TRIAL'];
const LICENSE_STATUSES = ['ACTIVE', 'EXPIRED'];

const CREATE_SPECS = {
  platform: (v, n) => oneOf(v, PLATFORMS, { required: true, name: n }),
  account_email: (v, n) => str(v, { default: '', max: 120, name: n }),
  display_name: (v, n) => str(v, { default: '', max: 60, name: n }),
  region: (v, n) => str(v, { default: '', max: 30, name: n }),
  status: (v, n) => oneOf(v, ACCOUNT_STATUSES, { default: 'ACTIVE', name: n }),
  note: (v, n) => str(v, { default: '', max: 200, name: n }),
};

const PATCH_SPECS = {
  platform: (v, n) => oneOf(v, PLATFORMS, { name: n }),
  account_email: (v, n) => str(v, { max: 120, name: n }),
  display_name: (v, n) => str(v, { max: 60, name: n }),
  region: (v, n) => str(v, { max: 30, name: n }),
  status: (v, n) => oneOf(v, ACCOUNT_STATUSES, { name: n }),
  note: (v, n) => str(v, { max: 200, name: n }),
};

/**
 * 账号必须存在（授权查询/删除前校验）。
 * @returns {object} 账号行
 */
function requireAccount(db, id) {
  const account = getAccount(db, id);
  if (!account) throw notFound('游戏账号不存在');
  return account;
}

export function routes(db) {
  return [
    {
      method: 'GET',
      path: '/api/accounts',
      handler: ({ query }) =>
        listAccounts(db, {
          q: optionalStr(query.q, 'q', { max: 60 }),
          platform: optionalStr(query.platform, 'platform', { enum: PLATFORMS }),
        }),
    },
    {
      method: 'POST',
      path: '/api/accounts',
      handler: ({ body, actor }) => {
        const input = parseCreate(body, CREATE_SPECS);
        const row = createAccount(db, input);
        writeAudit(db, {
          actor,
          action: 'account.create',
          entity: 'account',
          entity_id: row.id,
          detail: input,
        });
        return row;
      },
    },
    {
      method: 'GET',
      path: '/api/accounts/:id/games',
      handler: ({ params }) => {
        requireAccount(db, params.id);
        return listAccountGames(db, params.id);
      },
    },
    {
      method: 'POST',
      path: '/api/accounts/:id/games',
      handler: ({ params, body, actor }) => {
        const gameId = str(body.game_id, { required: true, min: 1, name: 'game_id' });
        const input = {
          account_id: params.id,
          game_id: gameId,
          license_type: oneOf(body.license_type, LICENSE_TYPES, {
            default: 'PURCHASE',
            name: 'license_type',
          }),
          status: oneOf(body.status, LICENSE_STATUSES, {
            default: 'ACTIVE',
            name: 'status',
          }),
          acquired_at: str(body.acquired_at, { max: 20, name: 'acquired_at' }) ?? '',
          note: str(body.note, { max: 200, name: 'note' }) ?? '',
        };
        const row = addAccountGame(db, input);
        writeAudit(db, {
          actor,
          action: 'account.game_add',
          entity: 'account',
          entity_id: params.id,
          detail: { game_id: gameId, license_type: input.license_type },
        });
        return row;
      },
    },
    {
      method: 'DELETE',
      path: '/api/accounts/:id/games/:gameId',
      handler: ({ params, actor }) => {
        const result = removeAccountGame(db, params.id, params.gameId);
        writeAudit(db, {
          actor,
          action: 'account.game_remove',
          entity: 'account',
          entity_id: params.id,
          detail: { game_id: params.gameId },
        });
        return result;
      },
    },
    {
      method: 'PUT',
      path: '/api/accounts/:id',
      handler: ({ params, body, actor }) => {
        const patch = parsePatch(body, PATCH_SPECS);
        const row = updateAccount(db, params.id, patch);
        writeAudit(db, {
          actor,
          action: 'account.update',
          entity: 'account',
          entity_id: params.id,
          detail: patch,
        });
        return row;
      },
    },
    {
      method: 'DELETE',
      path: '/api/accounts/:id',
      handler: ({ params, actor }) => {
        const result = deleteAccount(db, params.id);
        writeAudit(db, {
          actor,
          action: 'account.delete',
          entity: 'account',
          entity_id: params.id,
        });
        return result;
      },
    },
  ];
}
