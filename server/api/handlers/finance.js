/**
 * 财务域：利润/日结/成本明细（只读，透传 finance）+ 费用 CRUD。
 * 审计动作：expense.create / expense.update / expense.delete。
 */
import { writeAudit } from '../../db/repos/audit.js';
import {
  createExpense,
  deleteExpense,
  listExpenses,
  updateExpense,
} from '../../db/repos/expense.js';
import { costDetail, dailyReport, profitReport } from '../../services/finance.js';
import { dateStr, int, oneOf, str } from '../../lib/validate.js';
import { optionalDate, optionalStr, parseCreate, parsePatch } from '../util.js';

const EXPENSE_CATEGORIES = ['RENT', 'SALARY', 'UTILITY', 'MARKETING', 'MAINTENANCE', 'OTHER'];

const CREATE_SPECS = {
  expense_date: (v, n) => dateStr(v, { name: n }),
  category: (v, n) => oneOf(v, EXPENSE_CATEGORIES, { required: true, name: n }),
  amount_cents: (v, n) => int(v, { required: true, min: 1, name: n }),
  note: (v, n) => str(v, { default: '', max: 200, name: n }),
};

const PATCH_SPECS = {
  expense_date: (v, n) => dateStr(v, { name: n }),
  category: (v, n) => oneOf(v, EXPENSE_CATEGORIES, { name: n }),
  amount_cents: (v, n) => int(v, { min: 1, name: n }),
  note: (v, n) => str(v, { max: 200, name: n }),
};

export function routes(db) {
  return [
    {
      method: 'GET',
      path: '/api/finance/profit',
      handler: ({ query }) => profitReport(db, { from: query.from, to: query.to }),
    },
    {
      method: 'GET',
      path: '/api/finance/daily',
      handler: ({ query }) => dailyReport(db, { date: query.date }),
    },
    {
      method: 'GET',
      path: '/api/finance/costs',
      handler: ({ query }) => costDetail(db, { from: query.from, to: query.to }),
    },
    {
      method: 'GET',
      path: '/api/expenses',
      handler: ({ query }) =>
        listExpenses(db, {
          from: optionalDate(query.from, 'from'),
          to: optionalDate(query.to, 'to'),
          category: optionalStr(query.category, 'category', { enum: EXPENSE_CATEGORIES }),
        }),
    },
    {
      method: 'POST',
      path: '/api/expenses',
      handler: ({ body, actor }) => {
        const input = parseCreate(body, CREATE_SPECS);
        const row = createExpense(db, input);
        writeAudit(db, {
          actor,
          action: 'expense.create',
          entity: 'expense',
          entity_id: row.id,
          detail: input,
        });
        return row;
      },
    },
    {
      method: 'PUT',
      path: '/api/expenses/:id',
      handler: ({ params, body, actor }) => {
        const patch = parsePatch(body, PATCH_SPECS);
        const row = updateExpense(db, params.id, patch);
        writeAudit(db, {
          actor,
          action: 'expense.update',
          entity: 'expense',
          entity_id: params.id,
          detail: patch,
        });
        return row;
      },
    },
    {
      method: 'DELETE',
      path: '/api/expenses/:id',
      handler: ({ params, actor }) => {
        const result = deleteExpense(db, params.id);
        writeAudit(db, {
          actor,
          action: 'expense.delete',
          entity: 'expense',
          entity_id: params.id,
        });
        return result;
      },
    },
  ];
}
