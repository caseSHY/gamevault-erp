/**
 * 房间域：CRUD。删除被引用时由 core repo 抛 E_CONFLICT(409)。
 * 审计动作：room.create / room.update / room.delete。
 */
import { writeAudit } from '../../db/repos/audit.js';
import { createRoom, deleteRoom, listRooms, updateRoom } from '../../db/repos/room.js';
import { int, oneOf, str } from '../../lib/validate.js';
import { optionalStr, parseCreate, parsePatch } from '../util.js';

const ROOM_TYPES = ['HALL', 'PRIVATE_2', 'PRIVATE_4', 'VIP'];
const ROOM_STATUSES = ['ACTIVE', 'MAINTENANCE', 'RETIRED'];

const CREATE_SPECS = {
  name: (v, n) => str(v, { required: true, min: 1, max: 40, name: n }),
  room_type: (v, n) => oneOf(v, ROOM_TYPES, { required: true, name: n }),
  capacity: (v, n) => int(v, { default: 1, min: 1, max: 20, name: n }),
  hourly_price_cents: (v, n) => int(v, { default: 0, min: 0, name: n }),
  status: (v, n) => oneOf(v, ROOM_STATUSES, { default: 'ACTIVE', name: n }),
  sort_no: (v, n) => int(v, { default: 0, name: n }),
  note: (v, n) => str(v, { default: '', max: 200, name: n }),
};

const PATCH_SPECS = {
  name: (v, n) => str(v, { min: 1, max: 40, name: n }),
  room_type: (v, n) => oneOf(v, ROOM_TYPES, { name: n }),
  capacity: (v, n) => int(v, { min: 1, max: 20, name: n }),
  hourly_price_cents: (v, n) => int(v, { min: 0, name: n }),
  status: (v, n) => oneOf(v, ROOM_STATUSES, { name: n }),
  sort_no: (v, n) => int(v, { name: n }),
  note: (v, n) => str(v, { max: 200, name: n }),
};

export function routes(db) {
  return [
    {
      method: 'GET',
      path: '/api/rooms',
      handler: ({ query }) =>
        listRooms(db, { status: optionalStr(query.status, 'status', { enum: ROOM_STATUSES }) }),
    },
    {
      method: 'POST',
      path: '/api/rooms',
      handler: ({ body, actor }) => {
        const input = parseCreate(body, CREATE_SPECS);
        const row = createRoom(db, input);
        writeAudit(db, {
          actor,
          action: 'room.create',
          entity: 'room',
          entity_id: row.id,
          detail: input,
        });
        return row;
      },
    },
    {
      method: 'PUT',
      path: '/api/rooms/:id',
      handler: ({ params, body, actor }) => {
        const patch = parsePatch(body, PATCH_SPECS);
        const row = updateRoom(db, params.id, patch);
        writeAudit(db, {
          actor,
          action: 'room.update',
          entity: 'room',
          entity_id: params.id,
          detail: patch,
        });
        return row;
      },
    },
    {
      method: 'DELETE',
      path: '/api/rooms/:id',
      handler: ({ params, actor }) => {
        const result = deleteRoom(db, params.id);
        writeAudit(db, {
          actor,
          action: 'room.delete',
          entity: 'room',
          entity_id: params.id,
        });
        return result;
      },
    },
  ];
}
