/**
 * 服务域（主机类型 × 玩法的可售定价项）：CRUD。
 * 审计动作：service.create / service.update / service.delete。
 */
import { writeAudit } from '../../db/repos/audit.js';
import {
  createService,
  deleteService,
  listServices,
  updateService,
} from '../../db/repos/service.js';
import { int, oneOf, str } from '../../lib/validate.js';
import { optionalStr, parseCreate, parsePatch } from '../util.js';

const CONSOLE_TYPES = ['PS5', 'PS5_PRO', 'XBOX_SERIES', 'SWITCH'];
const PLAY_MODES = ['DISC', 'DIGITAL', 'BOTH'];
const BILLING_POLICIES = ['ROUND_HALF_THEN_HOUR', 'ROUND_UP_HOUR', 'EXACT_MINUTE'];
const SERVICE_STATUSES = ['ACTIVE', 'RETIRED'];

const CREATE_SPECS = {
  name: (v, n) => str(v, { required: true, min: 1, max: 60, name: n }),
  console_type: (v, n) => oneOf(v, CONSOLE_TYPES, { required: true, name: n }),
  play_mode: (v, n) => oneOf(v, PLAY_MODES, { required: true, name: n }),
  hourly_price_cents: (v, n) => int(v, { required: true, min: 0, name: n }),
  extra_controller_price_cents: (v, n) => int(v, { default: 0, min: 0, name: n }),
  included_controllers: (v, n) => int(v, { default: 1, min: 0, max: 8, name: n }),
  billing_policy: (v, n) =>
    oneOf(v, BILLING_POLICIES, { default: 'ROUND_HALF_THEN_HOUR', name: n }),
  min_bill_minutes: (v, n) => int(v, { default: 60, min: 0, max: 1440, name: n }),
  status: (v, n) => oneOf(v, SERVICE_STATUSES, { default: 'ACTIVE', name: n }),
  sort_no: (v, n) => int(v, { default: 0, name: n }),
  note: (v, n) => str(v, { default: '', max: 200, name: n }),
};

const PATCH_SPECS = {
  name: (v, n) => str(v, { min: 1, max: 60, name: n }),
  console_type: (v, n) => oneOf(v, CONSOLE_TYPES, { name: n }),
  play_mode: (v, n) => oneOf(v, PLAY_MODES, { name: n }),
  hourly_price_cents: (v, n) => int(v, { min: 0, name: n }),
  extra_controller_price_cents: (v, n) => int(v, { min: 0, name: n }),
  included_controllers: (v, n) => int(v, { min: 0, max: 8, name: n }),
  billing_policy: (v, n) => oneOf(v, BILLING_POLICIES, { name: n }),
  min_bill_minutes: (v, n) => int(v, { min: 0, max: 1440, name: n }),
  status: (v, n) => oneOf(v, SERVICE_STATUSES, { name: n }),
  sort_no: (v, n) => int(v, { name: n }),
  note: (v, n) => str(v, { max: 200, name: n }),
};

export function routes(db) {
  return [
    {
      method: 'GET',
      path: '/api/services',
      handler: ({ query }) =>
        listServices(db, { status: optionalStr(query.status, 'status', { enum: SERVICE_STATUSES }) }),
    },
    {
      method: 'POST',
      path: '/api/services',
      handler: ({ body, actor }) => {
        const input = parseCreate(body, CREATE_SPECS);
        const row = createService(db, input);
        writeAudit(db, {
          actor,
          action: 'service.create',
          entity: 'service',
          entity_id: row.id,
          detail: input,
        });
        return row;
      },
    },
    {
      method: 'PUT',
      path: '/api/services/:id',
      handler: ({ params, body, actor }) => {
        const patch = parsePatch(body, PATCH_SPECS);
        const row = updateService(db, params.id, patch);
        writeAudit(db, {
          actor,
          action: 'service.update',
          entity: 'service',
          entity_id: params.id,
          detail: patch,
        });
        return row;
      },
    },
    {
      method: 'DELETE',
      path: '/api/services/:id',
      handler: ({ params, actor }) => {
        const result = deleteService(db, params.id);
        writeAudit(db, {
          actor,
          action: 'service.delete',
          entity: 'service',
          entity_id: params.id,
        });
        return result;
      },
    },
  ];
}
