/**
 * 游戏库存域：查询、upsert、库存调整、流水。
 * 库存增减一律通过 core repo 的原子函数（含 stock_movement 流水），API 不直接写表。
 * 审计动作：game_stock.upsert / game_stock.adjust。
 */
import { writeAudit } from '../../db/repos/audit.js';
import {
  adjustGameStock,
  listGameStock,
  listStockMovements,
  upsertGameStock,
} from '../../db/repos/gameStock.js';
import { notFound } from '../../lib/errors.js';
import { int, oneOf, str } from '../../lib/validate.js';
import { optionalBool, optionalStr, parseCreate } from '../util.js';

const EDITIONS = ['PHYSICAL', 'DIGITAL'];
const MOVEMENT_FIELDS = ['total', 'in_use'];

const UPSERT_SPECS = {
  game_id: (v, n) => str(v, { required: true, min: 1, name: n }),
  edition: (v, n) => oneOf(v, EDITIONS, { required: true, name: n }),
  total_qty: (v, n) => int(v, { min: 0, name: n }),
  cost_cents: (v, n) => int(v, { min: 0, name: n }),
  amortize_months: (v, n) => int(v, { min: 1, max: 120, name: n }),
  list_price_cents: (v, n) => int(v, { min: 0, name: n }),
  acquired_at: (v, n) => str(v, { max: 20, name: n }),
  note: (v, n) => str(v, { max: 200, name: n }),
};

/** 按库存行 id 定位 (game_id, edition)；不存在抛 E_NOT_FOUND。 */
function findStockById(db, id) {
  const stock = listGameStock(db, {}).find((row) => row.id === id);
  if (!stock) throw notFound('游戏库存不存在');
  return stock;
}

export function routes(db) {
  return [
    {
      method: 'GET',
      path: '/api/game-stock',
      handler: ({ query }) =>
        listGameStock(db, {
          q: optionalStr(query.q, 'q', { max: 60 }),
          edition: optionalStr(query.edition, 'edition', { enum: EDITIONS }),
          low_only: optionalBool(query.low_only, 'low_only'),
        }),
    },
    {
      method: 'PUT',
      path: '/api/game-stock',
      handler: ({ body, actor }) => {
        const input = parseCreate(body, UPSERT_SPECS);
        const row = upsertGameStock(db, input);
        writeAudit(db, {
          actor,
          action: 'game_stock.upsert',
          entity: 'game_stock',
          entity_id: row.id,
          detail: { ...input, available_qty: row.available_qty },
        });
        return row;
      },
    },
    {
      method: 'POST',
      path: '/api/game-stock/:id/adjust',
      handler: ({ params, body, actor }) => {
        const stock = findStockById(db, params.id);
        const field = oneOf(body.field, MOVEMENT_FIELDS, { default: 'total', name: 'field' });
        const delta = int(body.delta, { required: true, name: 'delta' });
        const note = str(body.note, { max: 200, name: 'note' }) ?? '';
        const row = adjustGameStock(db, {
          game_id: stock.game_id,
          edition: stock.edition,
          field,
          delta,
          reason: 'ADJUST',
          ref_type: 'API',
          ref_id: stock.id,
          note,
          actor,
        });
        writeAudit(db, {
          actor,
          action: 'game_stock.adjust',
          entity: 'game_stock',
          entity_id: stock.id,
          detail: {
            game_id: stock.game_id,
            edition: stock.edition,
            field,
            delta,
            total_qty: row.total_qty,
            in_use_qty: row.in_use_qty,
            note,
          },
        });
        return row;
      },
    },
    {
      method: 'GET',
      path: '/api/game-stock/:id/movements',
      handler: ({ params }) => {
        const stock = findStockById(db, params.id);
        return listStockMovements(db, {
          game_id: stock.game_id,
          edition: stock.edition,
          limit: 100,
        });
      },
    },
  ];
}
