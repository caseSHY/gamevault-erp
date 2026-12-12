/**
 * 会员页（`gamevault.ui.admin@1` spec §3）：
 * 搜索/状态筛选、会员资料 CRUD、充值/退款、储值流水。
 *
 * 合规口径：充值不计收入，消费（结算）才确认收入；本页只在充值/退款后刷新余额与流水。
 * 金额输入用 openForm 的 money 类型（元→分），金额显示统一 fmtMoney。
 */
import { api, getOperator } from '../api.js';
import {
  addStyle,
  badge,
  button,
  card,
  confirmDialog,
  el,
  emptyState,
  fmtMoney,
  fmtTime,
  modal,
  openForm,
  pageHeader,
  table,
  toast,
} from '../ui.js';

const LEVELS = { NORMAL: '普通', SILVER: '银卡', GOLD: '金卡', VIP: 'VIP' };
const LEVEL_OPTIONS = Object.entries(LEVELS).map(([value, label]) => ({ value, label }));
const STATUSES = { ACTIVE: '正常', DISABLED: '停用' };
const STATUS_TONES = { ACTIVE: 'ok', DISABLED: 'muted' };
const TXN_KINDS = { RECHARGE: '充值', CONSUME: '消费', REFUND: '退款', ADJUST: '调整' };
const TXN_TONES = { RECHARGE: 'ok', CONSUME: 'brand', REFUND: 'warn', ADJUST: 'muted' };
const RECHARGE_METHODS = [
  { value: 'CASH', label: '现金' },
  { value: 'WECHAT', label: '微信' },
  { value: 'ALIPAY', label: '支付宝' },
  { value: 'OTHER', label: '其他' },
];

const PAGE_STYLE = `
.gv-mem-filters { display: flex; flex-wrap: wrap; gap: 10px; align-items: end; }
.gv-mem-field { display: flex; flex-direction: column; gap: 4px; min-width: 180px; }
.gv-mem-field .field-label { font-size: 12px; }
.gv-mem-actions { display: flex; flex-wrap: wrap; gap: 4px; }
.gv-mem-note { color: var(--muted); font-size: 12px; line-height: 1.6; }
`;

function skeletonBlock() {
  return el(
    'div',
    { className: 'stack' },
    el('div', { className: 'skeleton skeleton-line skeleton-pulse' }),
    el('div', { className: 'skeleton skeleton-line skeleton-pulse' }),
    el('div', { className: 'skeleton skeleton-line skeleton-pulse', style: { width: '70%' } }),
  );
}

function errorBlock(error, retry) {
  return el(
    'div',
    { className: 'stack' },
    el(
      'div',
      { className: 'form-error' },
      error && error.message ? error.message : '会员数据加载失败',
    ),
    emptyState('请检查服务后重试。', '重试', retry),
  );
}

/** 950 → `9.5 折`；1000 → `不打折`。 */
function formatDiscount(permille) {
  const value = Number(permille);
  if (!Number.isFinite(value) || value >= 1000) return '不打折';
  return `${Number((value / 100).toFixed(1))} 折`;
}

function statusBadge(status) {
  return badge(STATUSES[status] || status || '—', STATUS_TONES[status] || 'muted');
}

async function deleteWithOperator(path) {
  return api.request('DELETE', path, { body: { operator: getOperator() } });
}

export default {
  title: '会员',
  async mount(root) {
    let alive = true;
    const styleTag = addStyle(PAGE_STYLE);

    const state = {
      q: '',
      status: '',
      members: [],
    };

    const head = pageHeader({
      title: '会员',
      subtitle: '充值不计收入，消费才确认收入（合规要求）；退款与流水可在本页追溯。',
      actions: [
        button('刷新', { kind: 'ghost', size: 'sm', onClick: () => loadMembers() }),
        button('新增会员', { kind: 'primary', size: 'sm', onClick: () => openMemberEditor(null) }),
      ],
    });

    /* ------------------------------------------------------------ 筛选条 */

    const searchInput = el('input', {
      className: 'input',
      type: 'search',
      placeholder: '姓名或手机号',
      maxlength: '60',
      'aria-label': '搜索会员',
    });
    const statusSelect = el('select', { className: 'select', 'aria-label': '会员状态' });
    statusSelect.appendChild(el('option', { value: '' }, '全部状态'));
    for (const [value, label] of Object.entries(STATUSES)) {
      statusSelect.appendChild(el('option', { value }, label));
    }
    const queryButton = button('查询', {
      kind: 'primary',
      size: 'sm',
      onClick: () => {
        state.q = searchInput.value.trim();
        state.status = statusSelect.value;
        loadMembers();
      },
    });
    const resetButton = button('重置', {
      kind: 'ghost',
      size: 'sm',
      onClick: () => {
        searchInput.value = '';
        statusSelect.value = '';
        state.q = '';
        state.status = '';
        loadMembers();
      },
    });
    searchInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        queryButton.click();
      }
    });

    const filters = card({
      title: '筛选',
      subtitle: '按姓名/手机号搜索，按状态过滤。',
      body: el(
        'div',
        { className: 'stack' },
        el(
          'div',
          { className: 'gv-mem-filters' },
          el(
            'div',
            { className: 'gv-mem-field' },
            el('label', { className: 'field-label' }, '搜索'),
            searchInput,
          ),
          el(
            'div',
            { className: 'gv-mem-field' },
            el('label', { className: 'field-label' }, '状态'),
            statusSelect,
          ),
          el('div', { className: 'inline' }, queryButton, resetButton),
        ),
        el(
          'div',
          { className: 'gv-mem-note' },
          '充值只增加储值余额、不计入收入；消费在订单结算时确认收入。所有写操作记录操作人。',
        ),
      ),
    });

    /* ------------------------------------------------------------ 列表区 */

    const listBody = el('div', { className: 'stack' }, skeletonBlock());
    const listCard = card({
      title: '会员列表',
      subtitle: '余额、累计充值、累计消费、折扣与状态；行操作支持充值/退款/流水。',
      body: listBody,
    });

    root.replaceChildren(head, el('div', { className: 'stack' }, filters, listCard));

    async function loadMembers() {
      listBody.replaceChildren(skeletonBlock());
      try {
        const query = {};
        if (state.q) query.q = state.q;
        if (state.status) query.status = state.status;
        const rows = await api.get('/api/members', query);
        if (!alive) return;
        state.members = Array.isArray(rows) ? rows : [];
        listBody.replaceChildren(renderTable());
      } catch (error) {
        if (!alive) return;
        listBody.replaceChildren(errorBlock(error, () => loadMembers()));
      }
    }

    function renderTable() {
      const columns = [
        { key: 'name', title: '姓名' },
        { key: 'phone', title: '手机' },
        { title: '等级', render: (row) => LEVELS[row.level] || row.level || '—' },
        {
          title: '折扣',
          render: (row) =>
            Number(row.discount_permille) >= 1000
              ? '不打折'
              : badge(formatDiscount(row.discount_permille), 'brand'),
        },
        { title: '余额', align: 'right', render: (row) => fmtMoney(row.balance_cents) },
        {
          title: '累计充值',
          align: 'right',
          render: (row) => fmtMoney(row.total_recharge_cents),
        },
        {
          title: '累计消费',
          align: 'right',
          render: (row) => fmtMoney(row.total_spent_cents),
        },
        { title: '状态', render: (row) => statusBadge(row.status) },
        {
          title: '操作',
          render: (row) =>
            el(
              'div',
              { className: 'gv-mem-actions' },
              button('充值', {
                kind: 'ghost',
                size: 'sm',
                onClick: () => openRecharge(row),
              }),
              button('退款', {
                kind: 'ghost',
                size: 'sm',
                onClick: () => openRefund(row),
              }),
              button('流水', {
                kind: 'ghost',
                size: 'sm',
                onClick: () => openTransactions(row),
              }),
              button('编辑', {
                kind: 'ghost',
                size: 'sm',
                onClick: () => openMemberEditor(row),
              }),
              button('删除', {
                kind: 'ghost',
                size: 'sm',
                onClick: () => deleteMember(row),
              }),
            ),
        },
      ];

      if (state.members.length === 0) {
        return emptyState(
          state.q || state.status ? '没有匹配的会员，可调整筛选条件。' : '暂无会员，点击“新增会员”录入。',
          '新增会员',
          () => openMemberEditor(null),
        );
      }
      return table({ columns, rows: state.members, rowKey: 'id' });
    }

    /* ---------------------------------------------------------- 会员 CRUD */

    function openMemberEditor(row) {
      const isEdit = Boolean(row);
      openForm({
        title: `${isEdit ? '编辑' : '新建'}会员`,
        fields: [
          { name: 'name', label: '姓名', type: 'text', required: true, maxlength: 40 },
          { name: 'phone', label: '手机', type: 'text', required: true, maxlength: 20 },
          { name: 'level', label: '等级', type: 'select', options: LEVEL_OPTIONS },
          {
            name: 'discount_permille',
            label: '折扣（‰）',
            type: 'number',
            min: 0,
            max: 1000,
            hint: '950 = 9.5 折；1000 = 不打折',
          },
          {
            name: 'status',
            label: '状态',
            type: 'select',
            options: Object.entries(STATUSES).map(([value, label]) => ({ value, label })),
          },
          { name: 'note', label: '备注', type: 'textarea', full: true, maxlength: 200 },
        ],
        values: row ? { ...row } : { level: 'NORMAL', discount_permille: 1000, status: 'ACTIVE' },
        columns: 2,
        submitText: '保存会员',
        onSubmit: async (values) => {
          const payload = { ...values, operator: getOperator() };
          if (isEdit) {
            await api.put(`/api/members/${encodeURIComponent(row.id)}`, payload);
            toast(`会员「${row.name}」已更新`, 'success');
          } else {
            await api.post('/api/members', payload);
            toast(`会员「${values.name}」已创建`, 'success');
          }
          await loadMembers();
        },
      });
    }

    async function deleteMember(row) {
      const ok = await confirmDialog(
        `确定删除会员「${row.name}」吗？已有订单或储值流水的会员会被服务端拒绝，请改为停用。`,
        { danger: true },
      );
      if (!ok) return;
      try {
        await deleteWithOperator(`/api/members/${encodeURIComponent(row.id)}`);
        toast(`会员「${row.name}」已删除`, 'success');
        await loadMembers();
      } catch (error) {
        // 被订单/流水引用 → 409，展示服务端 message。
        toast(error && error.message ? error.message : '会员删除失败', 'error');
      }
    }

    /* ------------------------------------------------------- 充值 / 退款 */

    function openRecharge(row) {
      openForm({
        title: `充值：${row.name}（当前余额 ${fmtMoney(row.balance_cents)}）`,
        fields: [
          { name: 'amount_cents', label: '充值金额（元）', type: 'money', required: true },
          {
            name: 'method',
            label: '支付方式',
            type: 'select',
            options: RECHARGE_METHODS,
          },
          { name: 'note', label: '备注', type: 'text', maxlength: 200, full: true },
        ],
        values: { method: 'CASH', note: '' },
        columns: 2,
        submitText: '确认充值',
        onSubmit: async (values) => {
          const amount = Number(values.amount_cents);
          if (!Number.isFinite(amount) || amount <= 0) {
            throw new Error('充值金额必须大于 0');
          }
          const result = await api.post(`/api/members/${encodeURIComponent(row.id)}/recharge`, {
            amount_cents: amount,
            method: values.method || 'CASH',
            note: values.note || '',
            operator: getOperator(),
          });
          toast(
            `充值成功：${fmtMoney(amount)}，余额 ${fmtMoney(result.member.balance_cents)}（不计收入）`,
            'success',
          );
          await loadMembers();
        },
      });
    }

    function openRefund(row) {
      openForm({
        title: `退款：${row.name}（当前余额 ${fmtMoney(row.balance_cents)}）`,
        fields: [
          { name: 'amount_cents', label: '退款金额（元）', type: 'money', required: true },
          { name: 'note', label: '备注', type: 'text', maxlength: 200, full: true },
        ],
        values: { note: '' },
        submitText: '确认退款',
        onSubmit: async (values) => {
          const amount = Number(values.amount_cents);
          if (!Number.isFinite(amount) || amount <= 0) {
            throw new Error('退款金额必须大于 0');
          }
          const result = await api.post(`/api/members/${encodeURIComponent(row.id)}/refund`, {
            amount_cents: amount,
            note: values.note || '',
            operator: getOperator(),
          });
          toast(
            `退款成功：${fmtMoney(amount)}，余额 ${fmtMoney(result.member.balance_cents)}`,
            'success',
          );
          await loadMembers();
        },
      });
    }

    /* ------------------------------------------------------------ 流水弹窗 */

    async function openTransactions(row) {
      let txns;
      try {
        txns = await api.get(`/api/members/${encodeURIComponent(row.id)}/transactions`, {
          limit: 100,
        });
      } catch (error) {
        toast(error && error.message ? error.message : '储值流水加载失败', 'error');
        return;
      }
      const rows = Array.isArray(txns) ? txns : [];
      modal({
        title: `储值流水：${row.name}（余额 ${fmtMoney(row.balance_cents)}）`,
        width: 820,
        body: el(
          'div',
          { className: 'stack' },
          table({
            columns: [
              { title: '时间', render: (item) => fmtTime(item.created_at) },
              {
                title: '类型',
                render: (item) =>
                  badge(TXN_KINDS[item.kind] || item.kind || '—', TXN_TONES[item.kind] || 'muted'),
              },
              {
                title: '金额',
                align: 'right',
                render: (item) => {
                  const direction = item.kind === 'RECHARGE' || item.kind === 'ADJUST' ? 1 : -1;
                  const text = `${direction > 0 ? '+' : '-'}${fmtMoney(item.amount_cents)}`;
                  return el(
                    'span',
                    { className: direction > 0 ? 'text-ok' : 'text-danger' },
                    text,
                  );
                },
              },
              { title: '余额', align: 'right', render: (item) => fmtMoney(item.balance_after_cents) },
              { title: '订单号', render: (item) => item.order_id || '—' },
              { title: '备注', render: (item) => item.note || '—' },
            ],
            rows,
            empty: '暂无储值流水',
          }),
          el(
            'div',
            { className: 'gv-mem-note' },
            '充值/退款只改储值余额与流水；营业收入的确认发生在订单结算。',
          ),
        ),
      });
    }

    await loadMembers();

    return () => {
      alive = false;
      styleTag.remove();
    };
  },
};
