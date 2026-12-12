/**
 * 商品域：CRUD + 库存调整（入库/盘点）。
 * 删除被订单行引用时由 core repo 抛 E_CONFLICT(409)。
 * 审计动作：product.create / product.update / product.delete / product.stock_adjust。
 */
import { writeAudit } from '../../db/repos/audit.js';
import {
  adjustProductStock,
  createProduct,
  deleteProduct,
  listProducts,
  updateProduct,
} from '../../db/repos/product.js';
import { int, oneOf, str } from '../../lib/validate.js';
import { optionalStr, parseCreate, parsePatch } from '../util.js';

const CATEGORIES = ['DRINK', 'SNACK', 'OTHER'];
const PRODUCT_STATUSES = ['ACTIVE', 'RETIRED'];

const CREATE_SPECS = {
  name: (v, n) => str(v, { required: true, min: 1, max: 60, name: n }),
  category: (v, n) => oneOf(v, CATEGORIES, { required: true, name: n }),
  price_cents: (v, n) => int(v, { required: true, min: 0, name: n }),
  cost_cents: (v, n) => int(v, { default: 0, min: 0, name: n }),
  stock_qty: (v, n) => int(v, { default: 0, min: 0, name: n }),
  unit: (v, n) => str(v, { default: '瓶', max: 10, name: n }),
  status: (v, n) => oneOf(v, PRODUCT_STATUSES, { default: 'ACTIVE', name: n }),
  sort_no: (v, n) => int(v, { default: 0, name: n }),
  note: (v, n) => str(v, { default: '', max: 200, name: n }),
};

const PATCH_SPECS = {
  name: (v, n) => str(v, { min: 1, max: 60, name: n }),
  category: (v, n) => oneOf(v, CATEGORIES, { name: n }),
  price_cents: (v, n) => int(v, { min: 0, name: n }),
  cost_cents: (v, n) => int(v, { min: 0, name: n }),
  stock_qty: (v, n) => int(v, { min: 0, name: n }),
  unit: (v, n) => str(v, { max: 10, name: n }),
  status: (v, n) => oneOf(v, PRODUCT_STATUSES, { name: n }),
  sort_no: (v, n) => int(v, { name: n }),
  note: (v, n) => str(v, { max: 200, name: n }),
};

export function routes(db) {
  return [
    {
      method: 'GET',
      path: '/api/products',
      handler: ({ query }) =>
        listProducts(db, {
          category: optionalStr(query.category, 'category', { enum: CATEGORIES }),
          q: optionalStr(query.q, 'q', { max: 60 }),
          // low_stock 兼容 true/false 与数字阈值（repo 内部解释）
          low_stock: query.low_stock,
        }),
    },
    {
      method: 'POST',
      path: '/api/products',
      handler: ({ body, actor }) => {
        const input = parseCreate(body, CREATE_SPECS);
        const row = createProduct(db, input);
        writeAudit(db, {
          actor,
          action: 'product.create',
          entity: 'product',
          entity_id: row.id,
          detail: input,
        });
        return row;
      },
    },
    {
      method: 'PUT',
      path: '/api/products/:id',
      handler: ({ params, body, actor }) => {
        const patch = parsePatch(body, PATCH_SPECS);
        const row = updateProduct(db, params.id, patch);
        writeAudit(db, {
          actor,
          action: 'product.update',
          entity: 'product',
          entity_id: params.id,
          detail: patch,
        });
        return row;
      },
    },
    {
      method: 'DELETE',
      path: '/api/products/:id',
      handler: ({ params, actor }) => {
        const result = deleteProduct(db, params.id);
        writeAudit(db, {
          actor,
          action: 'product.delete',
          entity: 'product',
          entity_id: params.id,
        });
        return result;
      },
    },
    {
      method: 'POST',
      path: '/api/products/:id/stock',
      handler: ({ params, body, actor }) => {
        const delta = int(body.delta, { required: true, name: 'delta' });
        const note = str(body.note, { max: 200, name: 'note' }) ?? '';
        const row = adjustProductStock(db, {
          product_id: params.id,
          delta,
          reason: 'ADJUST',
          ref_type: 'API',
          note,
          actor,
        });
        writeAudit(db, {
          actor,
          action: 'product.stock_adjust',
          entity: 'product',
          entity_id: params.id,
          detail: { delta, stock_qty: row.stock_qty, note },
        });
        return row;
      },
    },
  ];
}
