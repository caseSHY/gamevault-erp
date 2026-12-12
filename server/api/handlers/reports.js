/**
 * 报表域：销售构成（透传 finance/reports.salesBreakdown）。
 */
import { salesBreakdown } from '../../services/reports.js';

export function routes(db) {
  return [
    {
      method: 'GET',
      path: '/api/reports/sales',
      handler: ({ query }) => salesBreakdown(db, { from: query.from, to: query.to }),
    },
  ];
}
