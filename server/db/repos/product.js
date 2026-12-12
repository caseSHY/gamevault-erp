/**
 * 商品数据访问：CRUD、引用计数、库存调整（结果不得为负）。
 */
import { AppError, conflict, notFound } from '../../lib/errors.js';
import { newId } from '../../lib/id.js';
import { int } from '../../lib/validate.js';
import { nowMs, withTransaction } from '../index.js';
import {
  guard,
  insertRow,
  isTruthy,
  likePattern,
  plainRow,
  plainRows,
  updateById,
} from './_helpers.js';

const UPDATE_COLUMNS = [
  'name',
  'category',
  'price_cents',
  'cost_cents',
  'stock_qty',
  'unit',
  'status',
  'sort_no',
  'note',
];

/**
 * 商品列表：支持 category、名称模糊 q、低库存过滤。
 * low_stock=true 时默认阈值 5；传数字（或数字字符串）时按该阈值过滤。
 */
export function listProducts(db, { category, low_stock, q } = {}) {
  const where = [];
  const params = [];
  if (category !== undefined && category !== null && category !== '') {
    where.push('category = ?');
    params.push(category);
  }
  if (q !== undefined && q !== null && q !== '') {
    where.push("name LIKE ? ESCAPE '\\'");
    params.push(likePattern(q));
  }
  if (isTruthy(low_stock) || (typeof low_stock === 'string' && /^\d+$/.test(low_stock))) {
    let threshold = 5;
    if (typeof low_stock === 'string' && /^\d+$/.test(low_stock)) threshold = Number(low_stock);
    else if (typeof low_stock === 'number' && Number.isInteger(low_stock)) threshold = low_stock;
    where.push('stock_qty <= ?');
    params.push(threshold);
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  return plainRows(
    db.prepare(`SELECT * FROM product ${whereSql} ORDER BY sort_no, name`).all(...params),
  );
}

/** 按 id 取商品；不存在返回 undefined。 */
export function getProduct(db, id) {
  return plainRow(db.prepare('SELECT * FROM product WHERE id = ?').get(id));
}

/** 新建商品。 */
export function createProduct(db, input = {}) {
  return guard(() => {
    const now = nowMs();
    return insertRow(db, 'product', {
      id: input.id ?? newId(),
      name: input.name,
      category: input.category,
      price_cents: input.price_cents,
      cost_cents: input.cost_cents ?? 0,
      stock_qty: input.stock_qty ?? 0,
      unit: input.unit ?? '瓶',
      status: input.status ?? 'ACTIVE',
      sort_no: input.sort_no ?? 0,
      note: input.note ?? '',
      created_at: now,
      updated_at: now,
    });
  });
}

/** 更新商品（库存可直接改，但 CHECK 保证不为负）。 */
export function updateProduct(db, id, patch = {}) {
  return guard(() => {
    const current = getProduct(db, id);
    if (!current) throw notFound('商品不存在');
    updateById(db, 'product', id, patch, UPDATE_COLUMNS);
    return getProduct(db, id);
  });
}

/** 删除商品：被订单行引用时抛 E_CONFLICT。 */
export function deleteProduct(db, id) {
  return guard(() => {
    const current = getProduct(db, id);
    if (!current) throw notFound('商品不存在');
    if (countProductRefs(db, id) > 0) {
      throw conflict('商品已被订单明细引用，不能删除，请改为停用');
    }
    db.prepare('DELETE FROM product WHERE id = ?').run(id);
    return { id, deleted: true };
  });
}

/** 商品被订单行引用次数。 */
export function countProductRefs(db, id) {
  const row = db.prepare('SELECT COUNT(*) AS n FROM order_lines WHERE product_id = ?').get(id);
  return Number(row.n);
}

/**
 * 商品库存调整（入库 / 盘点）。
 * 结果 < 0 抛 E_STOCK_INSUFFICIENT；reason/ref_* 由调用方写入审计，商品表无流水表。
 * @returns {object} 更新后的商品行
 */
export function adjustProductStock(
  db,
  { product_id, delta, reason = 'ADJUST', ref_type = '', ref_id = '', note = '', actor = '' } = {},
) {
  // reason/ref_* /actor 保留在签名中，供调用方写入审计与业务上下文
  void reason;
  void ref_type;
  void ref_id;
  void note;
  void actor;
  const change = int(delta, { required: true, name: 'delta' });
  return guard(() =>
    withTransaction(db, () => {
      const current = getProduct(db, product_id);
      if (!current) throw notFound('商品不存在');
      const next = current.stock_qty + change;
      if (next < 0) {
        throw new AppError(
          'E_STOCK_INSUFFICIENT',
          `商品库存不足：当前 ${current.stock_qty}，调整 ${change}`,
          { product_id, stock_qty: current.stock_qty, delta: change },
        );
      }
      db.prepare('UPDATE product SET stock_qty = ?, updated_at = ? WHERE id = ?').run(
        next,
        nowMs(),
        product_id,
      );
      return getProduct(db, product_id);
    }),
  );
}
