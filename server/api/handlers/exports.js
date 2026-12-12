/**
 * 导出域：营业记录 CSV 与审计日志 CSV。
 * - UTF-8 BOM + 指定表头 + Content-Disposition（见 spec §5）
 * - 时间统一格式化 `YYYY-MM-DD HH:mm`（Asia/Shanghai）
 * - 直接写 res 并结束响应；app.js 检测到 writableEnded 后不再包 JSON 信封
 */
import { listAudit } from '../../db/repos/audit.js';
import { getMember } from '../../db/repos/member.js';
import { listOrders } from '../../services/orders.js';
import { formatDateTime, optionalDate, sendCsv } from '../util.js';

const ORDER_HEADER = [
  '订单号',
  '营业日',
  '状态',
  '房间',
  '客户',
  '会员',
  '开台时间',
  '结算时间',
  '小计(分)',
  '优惠(分)',
  '应收(分)',
  '实收(分)',
  '支付方式',
  '操作人',
];

const AUDIT_HEADER = ['时间', '操作人', '动作', '对象', '对象ID', '备注'];

const ORDER_STATUS_LABELS = Object.freeze({
  OPEN: '进行中',
  SETTLED: '已结算',
  CANCELLED: '已取消',
});

const PAYMENT_LABELS = Object.freeze({
  CASH: '现金',
  WECHAT: '微信',
  ALIPAY: '支付宝',
  STORED_VALUE: '储值',
  OTHER: '其他',
});

const PAGE_SIZE = 500;

/** 分页取全部订单（避免 500 上限截断导出）。 */
function allOrders(db, { from, to }) {
  const items = [];
  let offset = 0;
  for (;;) {
    const page = listOrders(db, { from, to, limit: PAGE_SIZE, offset });
    items.push(...page.items);
    offset += page.items.length;
    if (page.items.length === 0 || offset >= page.total) break;
  }
  return items;
}

export function routes(db) {
  return [
    {
      method: 'GET',
      path: '/api/export/orders.csv',
      handler: ({ query, res }) => {
        const from = optionalDate(query.from, 'from');
        const to = optionalDate(query.to, 'to');
        const memberNames = new Map();
        const rows = allOrders(db, { from, to }).map((order) => {
          if (order.member_id && !memberNames.has(order.member_id)) {
            const member = getMember(db, order.member_id);
            memberNames.set(order.member_id, member ? member.name : '');
          }
          return [
            order.order_no,
            order.business_date,
            ORDER_STATUS_LABELS[order.status] ?? order.status,
            order.room_name ?? '',
            order.customer_name ?? '',
            order.member_id ? (memberNames.get(order.member_id) ?? '') : '',
            formatDateTime(order.opened_at),
            formatDateTime(order.settled_at),
            order.subtotal_cents,
            order.discount_cents,
            order.total_cents,
            order.paid_cents,
            order.payment_method ? (PAYMENT_LABELS[order.payment_method] ?? order.payment_method) : '',
            order.operator ?? '',
          ];
        });
        sendCsv(res, 'orders.csv', ORDER_HEADER, rows);
      },
    },
    {
      method: 'GET',
      path: '/api/export/audit.csv',
      handler: ({ res }) => {
        const rows = listAudit(db, { limit: 500 }).map((log) => [
          formatDateTime(log.at),
          log.actor,
          log.action,
          log.entity,
          log.entity_id,
          log.note,
        ]);
        sendCsv(res, 'audit.csv', AUDIT_HEADER, rows);
      },
    },
  ];
}
