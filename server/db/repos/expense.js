/**
 * 费用数据访问：CRUD，按日期区间/类别筛选。
 */
import { notFound } from '../../lib/errors.js';
import { newId } from '../../lib/id.js';
import { nowMs } from '../index.js';
import { guard, insertRow, plainRow, plainRows, updateById } from './_helpers.js';

const UPDATE_COLUMNS = ['expense_date', 'category', 'amount_cents', 'note'];

/** 费用列表：expense_date 闭区间 + 可选类别。 */
export function listExpenses(db, { from, to, category } = {}) {
  const where = [];
  const params = [];
  if (from !== undefined && from !== null && from !== '') {
    where.push('expense_date >= ?');
    params.push(from);
  }
  if (to !== undefined && to !== null && to !== '') {
    where.push('expense_date <= ?');
    params.push(to);
  }
  if (category !== undefined && category !== null && category !== '') {
    where.push('category = ?');
    params.push(category);
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  return plainRows(
    db
      .prepare(
        `SELECT * FROM expense ${whereSql} ORDER BY expense_date DESC, created_at DESC, rowid DESC`,
      )
      .all(...params),
  );
}

/** 按 id 取费用；不存在返回 undefined。 */
export function getExpense(db, id) {
  return plainRow(db.prepare('SELECT * FROM expense WHERE id = ?').get(id));
}

/** 新建费用（金额必须 > 0，由 CHECK 兜底）。 */
export function createExpense(db, input = {}) {
  return guard(() => {
    const now = nowMs();
    return insertRow(db, 'expense', {
      id: input.id ?? newId(),
      expense_date: input.expense_date,
      category: input.category,
      amount_cents: input.amount_cents,
      note: input.note ?? '',
      created_at: now,
      updated_at: now,
    });
  });
}

/** 更新费用。 */
export function updateExpense(db, id, patch = {}) {
  return guard(() => {
    const current = getExpense(db, id);
    if (!current) throw notFound('费用记录不存在');
    updateById(db, 'expense', id, patch, UPDATE_COLUMNS);
    return getExpense(db, id);
  });
}

/** 删除费用（无下游引用）。 */
export function deleteExpense(db, id) {
  return guard(() => {
    const current = getExpense(db, id);
    if (!current) throw notFound('费用记录不存在');
    db.prepare('DELETE FROM expense WHERE id = ?').run(id);
    return { id, deleted: true };
  });
}
