/**
 * 店铺域：读取与更新单行 store。更新写审计 `store.update`。
 */
import { writeAudit } from '../../db/repos/audit.js';
import { getStore, updateStore } from '../../db/repos/store.js';
import { notFound } from '../../lib/errors.js';
import { bool, str } from '../../lib/validate.js';
import { parsePatch } from '../util.js';

const PATCH_SPECS = {
  name: (v, n) => str(v, { min: 1, max: 60, name: n }),
  address: (v, n) => str(v, { max: 200, name: n }),
  city: (v, n) => str(v, { max: 40, name: n }),
  phone: (v, n) => str(v, { max: 30, name: n }),
  open_time: (v, n) => str(v, { max: 10, name: n }),
  close_time: (v, n) => str(v, { max: 10, name: n }),
  timezone: (v, n) => str(v, { min: 1, max: 60, name: n }),
  room_fee_enabled: (v, n) => bool(v, { name: n }),
};

export function routes(db) {
  return [
    {
      method: 'GET',
      path: '/api/store',
      handler: () => {
        const store = getStore(db);
        if (!store) throw notFound('店铺信息不存在');
        return store;
      },
    },
    {
      method: 'PUT',
      path: '/api/store',
      handler: ({ body, actor }) => {
        const patch = parsePatch(body, PATCH_SPECS);
        const store = updateStore(db, patch);
        writeAudit(db, {
          actor,
          action: 'store.update',
          entity: 'store',
          entity_id: 'default',
          detail: patch,
        });
        return store;
      },
    },
  ];
}
