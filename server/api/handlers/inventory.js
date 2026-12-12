/**
 * 库存一致性：数字库存与账号授权的对账。
 * 审计动作：inventory.reconcile（dry_run 也记录，便于追溯查看行为）。
 */
import { writeAudit } from '../../db/repos/audit.js';
import { consistencyReport, reconcileDigitalStock } from '../../services/inventory.js';
import { bool } from '../../lib/validate.js';

export function routes(db) {
  return [
    {
      method: 'GET',
      path: '/api/inventory/consistency',
      handler: () => consistencyReport(db),
    },
    {
      method: 'POST',
      path: '/api/inventory/reconcile',
      handler: ({ body, actor }) => {
        const dryRun = body.dry_run === undefined ? true : bool(body.dry_run, { name: 'dry_run' });
        const result = reconcileDigitalStock(db, { actor, dry_run: dryRun });
        writeAudit(db, {
          actor,
          action: 'inventory.reconcile',
          entity: 'inventory',
          entity_id: '',
          detail: { dry_run: dryRun, fixed: result.fixed, items: result.items },
        });
        return result;
      },
    },
  ];
}
