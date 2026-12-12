/**
 * 商单域：开台/追加/关台/结算/取消/报价与营业记录查询。
 * 状态机、金额、库存同步全部由 services/orders 负责；本层只解析参数并透传。
 * 订单类审计由 orders 服务写入，API 不重复写。
 */
import {
  addProductLine,
  addServiceLine,
  cancelOrder,
  closeLine,
  closeOrder,
  createOrder,
  deleteLine,
  getOrderDetail,
  listOrders,
  quote,
  settleOrder,
} from '../../services/orders.js';
import { optionalDate, optionalInt, optionalStr } from '../util.js';

const ORDER_STATUSES = ['OPEN', 'SETTLED', 'CANCELLED'];

export function routes(db) {
  return [
    {
      method: 'GET',
      path: '/api/orders',
      handler: ({ query }) =>
        listOrders(db, {
          status: optionalStr(query.status, 'status', { enum: ORDER_STATUSES }),
          from: optionalDate(query.from, 'from'),
          to: optionalDate(query.to, 'to'),
          room_id: optionalStr(query.room_id, 'room_id', { min: 1 }),
          member_id: optionalStr(query.member_id, 'member_id', { min: 1 }),
          q: optionalStr(query.q, 'q', { max: 60 }),
          limit: optionalInt(query.limit, 'limit', { min: 1 }),
          offset: optionalInt(query.offset, 'offset', { min: 0 }),
        }),
    },
    {
      method: 'GET',
      path: '/api/orders/:id',
      handler: ({ params }) => getOrderDetail(db, params.id),
    },
    {
      method: 'POST',
      path: '/api/orders',
      handler: ({ body, actor }) => createOrder(db, { ...body, operator: actor }),
    },
    {
      method: 'POST',
      path: '/api/orders/:id/lines/service',
      handler: ({ params, body, actor }) => addServiceLine(db, params.id, { ...body, actor }),
    },
    {
      method: 'POST',
      path: '/api/orders/:id/lines/product',
      handler: ({ params, body, actor }) => addProductLine(db, params.id, { ...body, actor }),
    },
    {
      method: 'POST',
      path: '/api/orders/:id/lines/:lineId/close',
      handler: ({ params, body, actor }) =>
        closeLine(db, params.id, params.lineId, { end_at: body.end_at, actor }),
    },
    {
      method: 'DELETE',
      path: '/api/orders/:id/lines/:lineId',
      handler: ({ params, actor }) => deleteLine(db, params.id, params.lineId, { actor }),
    },
    {
      method: 'POST',
      path: '/api/orders/:id/close',
      handler: ({ params, body, actor }) => closeOrder(db, params.id, { end_at: body.end_at, actor }),
    },
    {
      method: 'POST',
      path: '/api/orders/:id/settle',
      handler: ({ params, body, actor }) =>
        settleOrder(db, params.id, { ...body, operator: actor }),
    },
    {
      method: 'POST',
      path: '/api/orders/:id/cancel',
      handler: ({ params, body, actor }) => cancelOrder(db, params.id, { reason: body.reason, actor }),
    },
    {
      method: 'POST',
      path: '/api/quote',
      handler: ({ body }) => quote(db, body),
    },
  ];
}
