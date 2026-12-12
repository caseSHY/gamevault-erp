/**
 * 游戏档案域：CRUD。删除被库存/授权/订单引用时由 core repo 抛 E_CONFLICT(409)。
 * 审计动作：game.create / game.update / game.delete。
 */
import { writeAudit } from '../../db/repos/audit.js';
import { createGame, deleteGame, listGames, updateGame } from '../../db/repos/game.js';
import { oneOf, str } from '../../lib/validate.js';
import { optionalStr, parseCreate, parsePatch } from '../util.js';

const PLATFORMS = ['PS5', 'XBOX_SERIES', 'SWITCH'];
const GAME_STATUSES = ['ACTIVE', 'RETIRED'];

const CREATE_SPECS = {
  title: (v, n) => str(v, { required: true, min: 1, max: 120, name: n }),
  platform: (v, n) => oneOf(v, PLATFORMS, { required: true, name: n }),
  publisher: (v, n) => str(v, { default: '', max: 80, name: n }),
  status: (v, n) => oneOf(v, GAME_STATUSES, { default: 'ACTIVE', name: n }),
  note: (v, n) => str(v, { default: '', max: 200, name: n }),
};

const PATCH_SPECS = {
  title: (v, n) => str(v, { min: 1, max: 120, name: n }),
  platform: (v, n) => oneOf(v, PLATFORMS, { name: n }),
  publisher: (v, n) => str(v, { max: 80, name: n }),
  status: (v, n) => oneOf(v, GAME_STATUSES, { name: n }),
  note: (v, n) => str(v, { max: 200, name: n }),
};

export function routes(db) {
  return [
    {
      method: 'GET',
      path: '/api/games',
      handler: ({ query }) =>
        listGames(db, {
          q: optionalStr(query.q, 'q', { max: 60 }),
          platform: optionalStr(query.platform, 'platform', { enum: PLATFORMS }),
          status: optionalStr(query.status, 'status', { enum: GAME_STATUSES }),
        }),
    },
    {
      method: 'POST',
      path: '/api/games',
      handler: ({ body, actor }) => {
        const input = parseCreate(body, CREATE_SPECS);
        const row = createGame(db, input);
        writeAudit(db, {
          actor,
          action: 'game.create',
          entity: 'game',
          entity_id: row.id,
          detail: input,
        });
        return row;
      },
    },
    {
      method: 'PUT',
      path: '/api/games/:id',
      handler: ({ params, body, actor }) => {
        const patch = parsePatch(body, PATCH_SPECS);
        const row = updateGame(db, params.id, patch);
        writeAudit(db, {
          actor,
          action: 'game.update',
          entity: 'game',
          entity_id: params.id,
          detail: patch,
        });
        return row;
      },
    },
    {
      method: 'DELETE',
      path: '/api/games/:id',
      handler: ({ params, actor }) => {
        const result = deleteGame(db, params.id);
        writeAudit(db, {
          actor,
          action: 'game.delete',
          entity: 'game',
          entity_id: params.id,
        });
        return result;
      },
    },
  ];
}
