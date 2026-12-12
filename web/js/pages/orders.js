/**
 * 营业记录页（spec §7）：营业日/状态/关键字筛选 + 订单详情 + 交班。
 *
 * 只读接口：GET /api/orders、GET /api/orders/:id、GET /api/shifts*。
 * 写操作：结算 / 取消（OPEN 单）、开班 / 关班。金额与计费均由服务器返回。
 */
import { api, getOperator } from '../api.js';
import {
  badge,
  button,
  card,
  confirmDialog,
  el,
  emptyState,
  fmtDuration,
  fmtMinutesHuman,
  fmtMoney,
  fmtTime,
  modal,
  openForm,
  pageHeader,
  table,
  toast,
} from '../ui.js';

const PAYMENT_METHODS = [
  { value: 'CASH', label: '现金' },
  { value: 'WECHAT', label: '微信' },
  { value: 'ALIPAY', label: '支付宝' },
  { value: 'STORED_VALUE', label: '储值' },
  { value: 'OTHER', label: '其他' },
];
const PAYMENT_LABELS = Object.fromEntries(PAYMENT_METHODS.map((item) => [item.value, item.label]));
const STATUS_LABELS = { OPEN: '进行中', SETTLED: '已结算', CANCELLED: '已取消' };
const KIND_LABELS = { SERVICE: '服务', ROOM: '房费', PRODUCT: '商品' };
const EDITION_LABELS = { PHYSICAL: '实体', DIGITAL: '数字' };

function pad2(value) {
  return String(value).padStart(2, '0');
}

function timeRangeText(line) {
  if (!line.start_at && !line.end_at) return '—';
  const start = line.start_at ? fmtTime(line.start_at, { timeOnly: true }) : '—';
  const end = line.end_at ? fmtTime(line.end_at, { timeOnly: true }) : '进行中';
  return `${start} ~ ${end}`;
}

function lineAmount(line) {
  if (line.status === 'OPEN') return Number(line.preview_amount_cents) || 0;
  return Number(line.amount_cents) || 0;
}

function statusBadge(status) {
  const tone = status === 'OPEN' ? 'warn' : status === 'SETTLED' ? 'ok' : status === 'CANCELLED' ? 'danger' : 'muted';
  return badge(STATUS_LABELS[status] || status || '—', tone);
}

function shiftStatusBadge(status) {
  return badge(status === 'OPEN' ? '进行中' : '已关闭', status === 'OPEN' ? 'warn' : 'muted');
}

/** 金额输入（元）→ 整数分。 */
function readMoneyInput(input) {
  const value = Number(input.value);
  return Number.isFinite(value) ? Math.max(0, Math.round(value * 100)) : 0;
}

function moneyText(cents) {
  return (Math.max(0, Number(cents) || 0) / 100).toFixed(2);
}

export default {
  title: '营业记录',
  async mount(root) {
    let alive = true;
    let timezone = 'Asia/Shanghai';
    let today = '';

    const state = {
      from: '',
      to: '',
      status: '',
      q: '',
      orders: [],
      total: 0,
      members: new Map(),
      currentShift: null,
      shiftCashCents: 0,
      shiftExpectedCents: 0,
      shifts: [],
    };

    const head = pageHeader({
      title: '营业记录与交班',
      subtitle: '按营业日 / 状态 / 关键字筛选；详情含计费过程，交班显示现金差异。',
      actions: [
        button('刷新', {
          kind: 'ghost',
          size: 'sm',
          onClick: () => {
            loadOrders();
            loadShift();
          },
        }),
      ],
    });

    /* ------------------------------------------------------------ filters */

    const fromInput = el('input', { className: 'input', type: 'date' });
    const toInput = el('input', { className: 'input', type: 'date' });
    const statusSelect = el('select', { className: 'select' });
    for (const option of [
      { value: '', label: '全部状态' },
      { value: 'OPEN', label: '进行中' },
      { value: 'SETTLED', label: '已结算' },
      { value: 'CANCELLED', label: '已取消' },
    ]) {
      statusSelect.appendChild(el('option', { value: option.value }, option.label));
    }
    const qInput = el('input', {
      className: 'input',
      type: 'text',
      placeholder: '单号 / 客户姓名 / 手机号',
    });
    const listMeta = el('span', { className: 'text-muted' }, '加载中…');

    const filterGrid = el(
      'div',
      { className: 'filter-grid' },
      el(
        'div',
        { className: 'field' },
        el('label', { className: 'field-label' }, '营业日起'),
        fromInput,
      ),
      el(
        'div',
        { className: 'field' },
        el('label', { className: 'field-label' }, '营业日止'),
        toInput,
      ),
      el(
        'div',
        { className: 'field' },
        el('label', { className: 'field-label' }, '状态'),
        statusSelect,
      ),
      el(
        'div',
        { className: 'field' },
        el('label', { className: 'field-label' }, '关键字'),
        qInput,
      ),
      el(
        'div',
        { className: 'filter-actions' },
        button('查询', { kind: 'primary', onClick: () => applyFilters() }),
        button('重置', {
          kind: 'ghost',
          onClick: () => {
            state.from = today;
            state.to = today;
            state.status = '';
            state.q = '';
            fromInput.value = today;
            toInput.value = today;
            statusSelect.value = '';
            qInput.value = '';
            loadOrders();
          },
        }),
      ),
    );
    const filterCard = card({
      title: '筛选',
      subtitle: '默认显示今天（门店营业日）；清空日期可查询全部历史。',
      body: filterGrid,
    });

    qInput.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      applyFilters();
    });

    function applyFilters() {
      state.from = fromInput.value;
      state.to = toInput.value;
      state.status = statusSelect.value;
      state.q = qInput.value.trim();
      loadOrders();
    }

    const listHost = el('div', { className: 'stack' });
    const listCard = card({
      title: '营业记录',
      subtitle: '点击任意行查看订单详情与计费过程。',
      actions: [listMeta],
      body: listHost,
    });

    /* -------------------------------------------------------------- shift */

    const shiftHost = el('div', { className: 'stack' });
    const shiftCard = card({
      title: '交班',
      subtitle: '开班备用金 + 班次内现金实收 = 应缴现金；差异 = 清点现金 − 应缴现金。',
      body: shiftHost,
    });

    root.replaceChildren(
      head,
      filterCard,
      listCard,
      shiftCard,
    );

    /* --------------------------------------------------------- order list */

    async function loadOrders() {
      listHost.replaceChildren(
        el('div', { className: 'skeleton skeleton-line skeleton-pulse' }),
        el('div', { className: 'skeleton skeleton-line skeleton-pulse', style: { width: '80%' } }),
      );
      try {
        const result = await api.get('/api/orders', {
          from: state.from || undefined,
          to: state.to || undefined,
          status: state.status || undefined,
          q: state.q || undefined,
          limit: 500,
        });
        if (!alive) return;
        state.orders = Array.isArray(result?.items) ? result.items : [];
        state.total = Number(result?.total) || state.orders.length;
        renderOrders();
      } catch (error) {
        if (!alive) return;
        listMeta.textContent = '加载失败';
        listHost.replaceChildren(
          el('div', { className: 'form-error' }, error && error.message ? error.message : '无法加载营业记录'),
          emptyState('请确认服务已启动后重试。', '重试', () => loadOrders()),
        );
      }
    }

    function renderOrders() {
      listMeta.textContent = `共 ${state.total} 单（显示 ${state.orders.length} 单）`;
      const columns = [
        {
          key: 'order_no',
          title: '单号',
          render: (order) =>
            el('span', { className: 'nowrap', style: { fontWeight: '600' } }, order.order_no),
        },
        {
          title: '营业日',
          render: (order) => order.business_date || '—',
        },
        {
          title: '开台',
          render: (order) => fmtTime(order.opened_at, { timeOnly: true }),
        },
        { key: 'room_name', title: '房间' },
        {
          title: '客户 / 会员',
          render: (order) => {
            const member = order.member_id ? state.members.get(order.member_id) : null;
            const memberText = member ? `会员 ${member.name}` : '';
            const customerText = order.customer_name || '';
            if (memberText && customerText) return `${memberText} / ${customerText}`;
            return memberText || customerText || '散客';
          },
        },
        {
          title: '状态',
          render: (order) => statusBadge(order.status),
        },
        {
          title: '小计 / 应收',
          align: 'right',
          render: (order) =>
            el(
              'div',
              { className: 'stack', style: { gap: '0', alignItems: 'flex-end' } },
              el('span', { className: 'nowrap' }, fmtMoney(order.subtotal_cents)),
              el(
                'span',
                { className: 'nowrap', style: { fontWeight: '600' } },
                fmtMoney(order.total_cents),
              ),
            ),
        },
        {
          title: '支付方式',
          render: (order) => (order.payment_method ? PAYMENT_LABELS[order.payment_method] || order.payment_method : '—'),
        },
        { key: 'operator', title: '操作人' },
      ];

      listHost.replaceChildren(
        table({
          columns,
          rows: state.orders,
          empty: '当前筛选条件下没有营业记录。',
          onRowClick: (order) => openOrderDetail(order.id),
          rowKey: 'id',
        }),
      );
    }

    /* ------------------------------------------------------ order detail */

    async function openOrderDetail(orderId) {
      try {
        const detail = await api.get(`/api/orders/${orderId}`);
        if (!alive) return;
        showOrderDetail(detail);
      } catch (error) {
        toast(error && error.message ? error.message : '无法加载订单详情', 'error');
      }
    }

    function showOrderDetail(detail) {
      const member = detail.member_id ? state.members.get(detail.member_id) : null;
      const customer =
        detail.member_name || (member ? member.name : '') || detail.customer_name || '散客';

      const header = el(
        'div',
        { className: 'detail-grid' },
        el(
          'div',
          { className: 'detail-item' },
          el('span', { className: 'detail-label' }, '单号'),
          el('span', { className: 'detail-value' }, detail.order_no),
        ),
        el(
          'div',
          { className: 'detail-item' },
          el('span', { className: 'detail-label' }, '状态'),
          el('span', { className: 'detail-value' }, statusBadge(detail.status)),
        ),
        el(
          'div',
          { className: 'detail-item' },
          el('span', { className: 'detail-label' }, '营业日'),
          el('span', { className: 'detail-value' }, detail.business_date || '—'),
        ),
        el(
          'div',
          { className: 'detail-item' },
          el('span', { className: 'detail-label' }, '房间'),
          el('span', { className: 'detail-value' }, detail.room_name || '—'),
        ),
        el(
          'div',
          { className: 'detail-item' },
          el('span', { className: 'detail-label' }, '客户 / 会员'),
          el('span', { className: 'detail-value' }, customer),
        ),
        el(
          'div',
          { className: 'detail-item' },
          el('span', { className: 'detail-label' }, '手机号'),
          el('span', { className: 'detail-value' }, detail.customer_phone || '—'),
        ),
        el(
          'div',
          { className: 'detail-item' },
          el('span', { className: 'detail-label' }, '开台时间'),
          el('span', { className: 'detail-value' }, fmtTime(detail.opened_at)),
        ),
        el(
          'div',
          { className: 'detail-item' },
          el('span', { className: 'detail-label' }, '结算时间'),
          el('span', { className: 'detail-value' }, detail.closed_at ? fmtTime(detail.closed_at) : '—'),
        ),
        el(
          'div',
          { className: 'detail-item' },
          el('span', { className: 'detail-label' }, '操作人'),
          el('span', { className: 'detail-value' }, detail.operator || '—'),
        ),
        el(
          'div',
          { className: 'detail-item' },
          el('span', { className: 'detail-label' }, '未成年人规则确认'),
          el('span', { className: 'detail-value' }, detail.adult_confirmed ? '已确认' : '未确认'),
        ),
      );

      const lines = Array.isArray(detail.lines) ? detail.lines : [];
      const linesTable = table({
        columns: [
          {
            title: '项目',
            render: (line) =>
              el(
                'div',
                { className: 'stack', style: { gap: '0' } },
                el('span', { style: { fontWeight: '600' } }, line.description || '—'),
                el(
                  'span',
                  { className: 'text-muted', style: { fontSize: '11px' } },
                  `${KIND_LABELS[line.kind] || line.kind || ''}${
                    line.game_title ? ` · ${line.game_title}` : ''
                  }${line.console_code ? ` · 主机 ${line.console_code}` : ''}${
                    line.edition ? ` · ${EDITION_LABELS[line.edition] || line.edition}` : ''
                  }`,
                ),
              ),
          },
          { title: '开始 ~ 结束', render: (line) => timeRangeText(line) },
          { title: '时长', align: 'right', render: (line) => (line.kind === 'PRODUCT' ? '—' : fmtDuration(line.duration_minutes)) },
          {
            title: '计费分钟',
            align: 'right',
            render: (line) => (line.kind === 'PRODUCT' ? '—' : fmtMinutesHuman(line.billed_minutes)),
          },
          {
            title: '单价',
            align: 'right',
            render: (line) =>
              line.kind === 'PRODUCT'
                ? fmtMoney(line.unit_price_cents)
                : `${fmtMoney(line.hourly_price_cents)}/小时`,
          },
          {
            title: '金额',
            align: 'right',
            render: (line) =>
              el(
                'span',
                { style: { fontWeight: '600' } },
                fmtMoney(lineAmount(line)),
              ),
          },
        ],
        rows: lines,
        empty: '该订单没有明细。',
      });

      const subtotal =
        detail.status === 'OPEN' ? Number(detail.estimate?.subtotal_cents) || 0 : Number(detail.subtotal_cents) || 0;
      const discount =
        detail.status === 'OPEN' ? Number(detail.estimate?.discount_cents) || 0 : Number(detail.discount_cents) || 0;
      const total =
        detail.status === 'OPEN' ? Number(detail.estimate?.total_cents) || 0 : Number(detail.total_cents) || 0;
      const paid = Number(detail.paid_cents) || 0;
      const change = detail.status === 'SETTLED' && paid > total ? paid - total : 0;

      const summary = el(
        'div',
        { className: 'summary' },
        el(
          'div',
          { className: 'summary-row' },
          el('span', { className: 'summary-label' }, '小计'),
          el('span', { className: 'summary-value' }, fmtMoney(subtotal)),
        ),
        el(
          'div',
          { className: 'summary-row' },
          el('span', { className: 'summary-label' }, detail.member_id ? '会员折扣 / 优惠' : '优惠'),
          el('span', { className: 'summary-value' }, discount > 0 ? `-${fmtMoney(discount)}` : fmtMoney(0)),
        ),
        el(
          'div',
          { className: 'summary-row grand' },
          el('span', { className: 'summary-label' }, detail.status === 'OPEN' ? '当前预估应收' : '应收'),
          el('span', { className: 'summary-value' }, fmtMoney(total)),
        ),
        detail.status === 'SETTLED'
          ? el(
              'div',
              { className: 'summary-row' },
              el('span', { className: 'summary-label' }, '实收 / 支付方式'),
              el(
                'span',
                { className: 'summary-value' },
                `${fmtMoney(paid)} · ${PAYMENT_LABELS[detail.payment_method] || detail.payment_method || '—'}`,
              ),
            )
          : null,
        detail.status === 'SETTLED'
          ? el(
              'div',
              { className: 'summary-row' },
              el('span', { className: 'summary-label' }, '找零'),
              el('span', { className: 'summary-value' }, fmtMoney(change)),
            )
          : null,
      );

      const actions = [];
      if (detail.status === 'OPEN') {
        actions.push(
          button('取消订单', { kind: 'danger', onClick: () => cancelOrder(detail, dialog) }),
          button('结算', { kind: 'primary', onClick: () => settleOrder(detail, dialog) }),
        );
      }
      actions.push(button('关闭', { kind: 'ghost', onClick: () => dialog.close() }));

      const body = el(
        'div',
        { className: 'stack' },
        header,
        linesTable,
        summary,
        detail.note ? el('div', { className: 'field-hint' }, `备注：${detail.note}`) : null,
      );

      const dialog = modal({
        title: `订单详情 · ${detail.order_no}`,
        width: 900,
        body,
        actions,
      });
    }

    /* ------------------------------------------------------------- settle */

    function settleOrder(detail, parentDialog) {
      parentDialog.close();
      const subtotal = Number(detail.estimate?.subtotal_cents) || 0;
      const memberDiscount = Number(detail.estimate?.discount_cents) || 0;
      const member = detail.member_id ? state.members.get(detail.member_id) : null;
      const lines = (detail.lines || []).filter((line) => line.status !== 'CANCELLED');

      let method = 'CASH';
      let paidEdited = false;
      const errorBox = el('div', { className: 'form-error', hidden: true });

      const linesTable = table({
        columns: [
          { title: '项目', render: (line) => line.description || '—' },
          { title: '时长', align: 'right', render: (line) => fmtDuration(line.duration_minutes) },
          { title: '计费', align: 'right', render: (line) => fmtMinutesHuman(line.preview_billed_minutes) },
          { title: '金额', align: 'right', render: (line) => fmtMoney(line.preview_amount_cents) },
        ],
        rows: lines,
        empty: '该订单没有明细。',
      });

      const manualInput = el('input', {
        className: 'input',
        type: 'number',
        min: '0',
        step: '0.01',
        value: '0.00',
      });
      const totalValue = el('span', { className: 'summary-value' }, fmtMoney(subtotal - memberDiscount));
      const changeValue = el('span', { className: 'summary-value' }, fmtMoney(0));
      const paidInput = el('input', { className: 'input', type: 'number', min: '0', step: '0.01' });
      const methodSelect = el('select', { className: 'select' });
      for (const option of PAYMENT_METHODS) {
        methodSelect.appendChild(el('option', { value: option.value }, option.label));
      }

      const storedMemberWrap = el('div', { className: 'field', hidden: true });
      let storedMemberSelect = null;
      if (!detail.member_id) {
        storedMemberSelect = el('select', { className: 'select' });
        storedMemberSelect.appendChild(el('option', { value: '' }, '请选择储值会员'));
        for (const item of state.members.values()) {
          storedMemberSelect.appendChild(
            el('option', { value: item.id }, `${item.name} · 余额 ${fmtMoney(item.balance_cents)}`),
          );
        }
        storedMemberWrap.append(
          el('label', { className: 'field-label' }, '储值支付会员'),
          storedMemberSelect,
        );
      }

      function totalCents() {
        const manual = Math.min(
          Math.round((Number(manualInput.value) || 0) * 100),
          Math.max(0, subtotal - memberDiscount),
        );
        return Math.max(0, subtotal - memberDiscount - Math.max(0, manual));
      }

      function manualCents() {
        const raw = Number(manualInput.value);
        return Number.isFinite(raw) ? Math.max(0, Math.round(raw * 100)) : 0;
      }

      function recompute() {
        const total = totalCents();
        totalValue.textContent = fmtMoney(total);
        if (method !== 'CASH') {
          paidInput.disabled = true;
          paidInput.value = moneyText(total);
        } else {
          paidInput.disabled = false;
          if (!paidEdited) paidInput.value = moneyText(total);
        }
        const paid = method === 'CASH' ? readMoneyInput(paidInput) : total;
        changeValue.textContent = fmtMoney(method === 'CASH' ? Math.max(0, paid - total) : 0);
        storedMemberWrap.hidden = method !== 'STORED_VALUE' || Boolean(detail.member_id);
      }

      methodSelect.addEventListener('change', () => {
        method = methodSelect.value;
        paidEdited = false;
        recompute();
      });
      manualInput.addEventListener('input', () => {
        if (manualCents() + memberDiscount > subtotal) {
          errorBox.textContent = '手动优惠不能超过折扣后小计';
          errorBox.hidden = false;
        } else {
          errorBox.hidden = true;
        }
        recompute();
      });
      paidInput.addEventListener('input', () => {
        paidEdited = true;
        recompute();
      });

      const summary = el(
        'div',
        { className: 'summary' },
        el(
          'div',
          { className: 'summary-row' },
          el('span', { className: 'summary-label' }, '小计'),
          el('span', { className: 'summary-value' }, fmtMoney(subtotal)),
        ),
        el(
          'div',
          { className: 'summary-row' },
          el('span', { className: 'summary-label' }, `会员折扣${member ? `（${member.name}）` : ''}`),
          el('span', { className: 'summary-value' }, memberDiscount > 0 ? `-${fmtMoney(memberDiscount)}` : fmtMoney(0)),
        ),
        el(
          'div',
          { className: 'summary-row' },
          el('span', { className: 'summary-label' }, '手动优惠（元）'),
          el('span', { className: 'summary-value summary-input' }, manualInput),
        ),
        el(
          'div',
          { className: 'summary-row grand' },
          el('span', { className: 'summary-label' }, '应收'),
          totalValue,
        ),
        el(
          'div',
          { className: 'summary-row' },
          el('span', { className: 'summary-label' }, '实收（现金可改）'),
          el('span', { className: 'summary-value summary-input' }, paidInput),
        ),
        el(
          'div',
          { className: 'summary-row' },
          el('span', { className: 'summary-label' }, '找零'),
          changeValue,
        ),
      );

      const confirmButton = button('确认结算', {
        kind: 'primary',
        onClick: async () => {
          errorBox.hidden = true;
          const manual = manualCents();
          if (manual + memberDiscount > subtotal) {
            errorBox.textContent = '手动优惠不能超过折扣后小计';
            errorBox.hidden = false;
            return;
          }
          const total = Math.max(0, subtotal - memberDiscount - manual);
          const payload = {
            payment_method: method,
            manual_discount_cents: manual,
            operator: getOperator(),
          };
          if (method === 'CASH') {
            const paid = readMoneyInput(paidInput);
            if (paid < total) {
              errorBox.textContent = '现金实收不能小于应收';
              errorBox.hidden = false;
              return;
            }
            payload.paid_cents = paid;
          }
          if (method === 'STORED_VALUE') {
            const memberId = detail.member_id || (storedMemberSelect ? storedMemberSelect.value : '');
            if (!memberId) {
              errorBox.textContent = '储值支付必须选择会员';
              errorBox.hidden = false;
              return;
            }
            payload.member_id = memberId;
          }
          confirmButton.disabled = true;
          try {
            const result = await api.post(`/api/orders/${detail.id}/settle`, payload);
            const change = Number(result.change_cents) || 0;
            toast(change > 0 ? `结算成功，找零 ${fmtMoney(change)}` : '结算成功', 'success');
            dialog.close();
            await Promise.all([loadOrders(), loadShift()]);
          } catch (error) {
            errorBox.textContent = error && error.message ? error.message : '结算失败';
            errorBox.hidden = false;
          } finally {
            confirmButton.disabled = false;
          }
        },
      });

      const body = el(
        'div',
        { className: 'stack' },
        linesTable,
        summary,
        el(
          'div',
          { className: 'settle-grid' },
          el(
            'div',
            { className: 'field' },
            el('label', { className: 'field-label' }, '支付方式'),
            methodSelect,
          ),
          storedMemberWrap,
        ),
        errorBox,
      );

      const dialog = modal({
        title: `结算 · ${detail.order_no}`,
        width: 780,
        body,
        actions: [button('取消', { kind: 'ghost', onClick: () => dialog.close() }), confirmButton],
      });
      recompute();
    }

    async function cancelOrder(detail, parentDialog) {
      parentDialog.close();
      const confirmed = await confirmDialog(
        `确定取消商单 ${detail.order_no}？取消后不可恢复，库存与主机将自动释放。`,
        { danger: true },
      );
      if (!confirmed || !alive) return;
      openForm({
        title: `取消商单 ${detail.order_no}`,
        fields: [
          {
            name: 'reason',
            label: '取消原因',
            type: 'textarea',
            required: true,
            maxlength: 100,
            hint: '必填，1..100 字，写入订单与审计日志。',
          },
        ],
        submitText: '确认取消',
        onSubmit: async (values) => {
          if (!values.reason) throw new Error('请填写取消原因');
          await api.post(`/api/orders/${detail.id}/cancel`, {
            reason: values.reason,
            operator: getOperator(),
          });
          if (alive) {
            toast('商单已取消', 'success');
            await Promise.all([loadOrders(), loadShift()]);
          }
        },
      });
    }

    /* -------------------------------------------------------------- shift */

    async function loadShift() {
      shiftHost.replaceChildren(
        el('div', { className: 'skeleton skeleton-line skeleton-pulse' }),
        el('div', { className: 'skeleton skeleton-line skeleton-pulse', style: { width: '70%' } }),
      );
      try {
        const [current, history] = await Promise.all([
          api.get('/api/shifts/current'),
          api.get('/api/shifts', { limit: 20 }),
        ]);
        if (!alive) return;
        state.currentShift = current || null;
        state.shifts = Array.isArray(history) ? history : [];
        state.shiftCashCents = 0;
        state.shiftExpectedCents = 0;
        if (state.currentShift) {
          const openedAt = Number(state.currentShift.opened_at) || 0;
          // 分页读取已结算单，统计班次内现金实收（页面预计值；关班时以服务器核算为准）。
          let offset = 0;
          let total = Number.POSITIVE_INFINITY;
          while (offset < total) {
            const page = await api.get('/api/orders', {
              status: 'SETTLED',
              limit: 500,
              offset,
            });
            if (!alive) return;
            const items = Array.isArray(page?.items) ? page.items : [];
            total = Number(page?.total) || 0;
            for (const order of items) {
              if (order.payment_method !== 'CASH') continue;
              if (Number(order.settled_at) >= openedAt) {
                state.shiftCashCents += Number(order.paid_cents) || 0;
              }
            }
            if (items.length === 0) break;
            offset += items.length;
          }
          state.shiftExpectedCents =
            (Number(state.currentShift.opening_cash_cents) || 0) + state.shiftCashCents;
        }
        renderShift();
      } catch (error) {
        if (!alive) return;
        shiftHost.replaceChildren(
          el('div', { className: 'form-error' }, error && error.message ? error.message : '无法加载交班数据'),
          emptyState('请确认服务已启动后重试。', '重试', () => loadShift()),
        );
      }
    }

    function currentShiftSection() {
      const shift = state.currentShift;
      if (!shift) {
        const openingInput = el('input', {
          className: 'input',
          type: 'number',
          min: '0',
          step: '0.01',
          value: '0.00',
        });
        const openButton = button('开班', {
          kind: 'primary',
          onClick: async () => {
            const openingCash = readMoneyInput(openingInput);
            openButton.disabled = true;
            try {
              await api.post('/api/shifts/open', {
                opening_cash_cents: openingCash,
                operator: getOperator(),
              });
              toast('开班成功', 'success');
              await loadShift();
            } catch (error) {
              toast(error && error.message ? error.message : '开班失败', 'error');
            } finally {
              openButton.disabled = false;
            }
          },
        });
        return el(
          'div',
          { className: 'stack' },
          el('div', { className: 'section-title' }, '当前没有未关闭的班次'),
          el(
            'div',
            { className: 'form-grid', style: { gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))' } },
            el(
              'div',
              { className: 'field' },
              el('label', { className: 'field-label' }, '开班备用金（元）'),
              openingInput,
            ),
            el('div', { className: 'field' }, el('label', { className: 'field-label' }, ' '), openButton),
          ),
        );
      }

      const countedInput = el('input', {
        className: 'input',
        type: 'number',
        min: '0',
        step: '0.01',
        value: moneyText(state.shiftExpectedCents),
      });
      const noteInput = el('input', {
        className: 'input',
        type: 'text',
        maxlength: '200',
        placeholder: '交班备注（可选）',
      });
      const differenceValue = el('div', { className: 'shift-value' }, fmtMoney(0));
      const expectedValue = el(
        'div',
        { className: 'shift-value' },
        fmtMoney(state.shiftExpectedCents),
      );

      function updateDifference() {
        const counted = readMoneyInput(countedInput);
        const difference = counted - state.shiftExpectedCents;
        differenceValue.textContent = fmtMoney(difference);
        differenceValue.className = `shift-value ${
          difference < 0 ? 'negative' : difference > 0 ? 'positive' : ''
        }`;
      }
      countedInput.addEventListener('input', updateDifference);

      const closeButton = button('关班', {
        kind: 'warn',
        onClick: async () => {
          const confirmed = await confirmDialog('确认关班？关班后不能重复关班。');
          if (!confirmed || !alive) return;
          const counted = readMoneyInput(countedInput);
          closeButton.disabled = true;
          try {
            const result = await api.post(`/api/shifts/${shift.id}/close`, {
              counted_cash_cents: counted,
              note: noteInput.value.trim() || undefined,
              operator: getOperator(),
            });
            const difference = Number(result.difference_cents) || 0;
            toast(
              difference === 0
                ? '关班成功，现金无差异'
                : `关班成功，差异 ${fmtMoney(difference)}`,
              difference === 0 ? 'success' : 'warn',
            );
            await loadShift();
          } catch (error) {
            toast(error && error.message ? error.message : '关班失败', 'error');
          } finally {
            closeButton.disabled = false;
          }
        },
      });

      return el(
        'div',
        { className: 'stack' },
        el('div', { className: 'section-title' }, '当前班次'),
        el(
          'div',
          { className: 'detail-grid' },
          el(
            'div',
            { className: 'detail-item' },
            el('span', { className: 'detail-label' }, '操作人'),
            el('span', { className: 'detail-value' }, shift.operator || '—'),
          ),
          el(
            'div',
            { className: 'detail-item' },
            el('span', { className: 'detail-label' }, '开班时间'),
            el('span', { className: 'detail-value' }, fmtTime(shift.opened_at)),
          ),
          el(
            'div',
            { className: 'detail-item' },
            el('span', { className: 'detail-label' }, '备用金'),
            el('span', { className: 'detail-value' }, fmtMoney(shift.opening_cash_cents)),
          ),
          el(
            'div',
            { className: 'detail-item' },
            el('span', { className: 'detail-label' }, '班次内现金实收'),
            el('span', { className: 'detail-value' }, fmtMoney(state.shiftCashCents)),
          ),
        ),
        el(
          'div',
          { className: 'shift-amounts' },
          el(
            'div',
            { className: 'shift-metric' },
            el('div', { className: 'shift-label' }, '应缴现金（备用金 + 现金实收，预计）'),
            expectedValue,
          ),
          el(
            'div',
            { className: 'shift-metric' },
            el('div', { className: 'shift-label' }, '差异（清点 − 应缴）'),
            differenceValue,
          ),
        ),
        el(
          'div',
          {
            className: 'form-grid',
            style: { gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', alignItems: 'end' },
          },
          el(
            'div',
            { className: 'field' },
            el('label', { className: 'field-label' }, '清点现金（元）'),
            countedInput,
          ),
          el(
            'div',
            { className: 'field' },
            el('label', { className: 'field-label' }, '备注'),
            noteInput,
          ),
          el('div', { className: 'field' }, el('label', { className: 'field-label' }, ' '), closeButton),
        ),
        el(
          'div',
          { className: 'field-hint' },
          '“应缴现金”为页面按“备用金 + 班次内已结算现金实收”计算的预计值；关班时服务器会最终核算并返回 expected/difference。',
        ),
      );
    }

    function shiftHistorySection() {
      const columns = [
        { key: 'operator', title: '操作人' },
        { title: '开班时间', render: (shift) => fmtTime(shift.opened_at) },
        { title: '关班时间', render: (shift) => (shift.closed_at ? fmtTime(shift.closed_at) : '—') },
        { title: '备用金', align: 'right', render: (shift) => fmtMoney(shift.opening_cash_cents) },
        {
          title: '应有现金',
          align: 'right',
          render: (shift) => (shift.status === 'OPEN' ? '—' : fmtMoney(shift.expected_cash_cents)),
        },
        {
          title: '清点现金',
          align: 'right',
          render: (shift) => (shift.counted_cash_cents === null || shift.counted_cash_cents === undefined ? '—' : fmtMoney(shift.counted_cash_cents)),
        },
        {
          title: '差异',
          align: 'right',
          render: (shift) => {
            if (shift.difference_cents === null || shift.difference_cents === undefined) return '—';
            const difference = Number(shift.difference_cents) || 0;
            return el(
              'span',
              { className: difference < 0 ? 'text-danger' : difference > 0 ? 'text-warn' : 'text-ok' },
              fmtMoney(difference),
            );
          },
        },
        { title: '状态', render: (shift) => shiftStatusBadge(shift.status) },
      ];
      return el(
        'div',
        { className: 'stack' },
        el('div', { className: 'section-title' }, '历史班次'),
        table({
          columns,
          rows: state.shifts,
          empty: '暂无交班记录。',
          rowKey: 'id',
        }),
      );
    }

    function renderShift() {
      shiftHost.replaceChildren(
        el('div', { className: 'stack' }, currentShiftSection(), shiftHistorySection()),
      );
    }

    /* --------------------------------------------------------------- init */

    async function resolveToday() {
      try {
        const meta = await api.get('/api/meta');
        if (meta && meta.timezone) timezone = meta.timezone;
      } catch {
        timezone = 'Asia/Shanghai';
      }
      try {
        today = new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date());
      } catch {
        const now = new Date();
        today = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
      }
      state.from = today;
      state.to = today;
      fromInput.value = today;
      toInput.value = today;
    }

    try {
      const [members] = await Promise.all([
        api.get('/api/members').catch(() => []),
        resolveToday(),
      ]);
      if (!alive) return;
      state.members = new Map(
        (Array.isArray(members) ? members : []).map((member) => [member.id, member]),
      );
      await Promise.all([loadOrders(), loadShift()]);
    } catch (error) {
      if (!alive) return;
      listHost.replaceChildren(
        el('div', { className: 'form-error' }, error && error.message ? error.message : '页面初始化失败'),
        emptyState('请确认服务已启动后重试。', '重试', () => window.location.reload()),
      );
    }

    return () => {
      alive = false;
    };
  },
};
