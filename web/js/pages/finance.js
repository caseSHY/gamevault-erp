/**
 * 财务页（`gamevault.ui.admin@1` spec §4）：
 * 期间利润表 KPI、收入构成、按日趋势（纯 DOM/CSS 柱状图）、成本明细与费用管理。
 *
 * - 期间默认本月 1 日 ~ 今天（Asia/Shanghai 营业日）；
 * - 所有数字来自 GET /api/finance/profit、/api/finance/costs、/api/expenses；
 *   前端不重算利润口径，只负责展示；
 * - 费用表单使用 openForm 的 money 类型（元↔分）；写操作带 operator。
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
  kpi,
  openForm,
  pageHeader,
  table,
  toast,
} from '../ui.js';

const EXPENSE_CATEGORIES = {
  RENT: '房租',
  SALARY: '人工',
  UTILITY: '水电',
  MARKETING: '营销',
  MAINTENANCE: '维保',
  OTHER: '其他',
};
const EXPENSE_CATEGORY_OPTIONS = Object.entries(EXPENSE_CATEGORIES).map(([value, label]) => ({
  value,
  label,
}));
const EDITIONS = { PHYSICAL: '实体', DIGITAL: '数字' };
const KINDS = [
  { key: 'service', label: '服务' },
  { key: 'room', label: '房间' },
  { key: 'product', label: '商品' },
];

const PAGE_STYLE = `
.gv-fin-period { display: flex; flex-wrap: wrap; gap: 10px; align-items: end; }
.gv-fin-field { display: flex; flex-direction: column; gap: 4px; }
.gv-fin-field .field-label { font-size: 12px; }
.gv-fin-note { color: var(--muted); font-size: 12px; line-height: 1.6; }
.gv-fin-share { display: flex; flex-direction: column; gap: 10px; }
.gv-fin-share-row {
  display: grid;
  grid-template-columns: 56px minmax(80px, 1fr) 110px 64px;
  gap: 10px;
  align-items: center;
  font-size: 13px;
}
.gv-fin-track { height: 10px; overflow: hidden; background: #eef0f6; border-radius: 999px; }
.gv-fin-fill { height: 100%; border-radius: 999px; background: var(--brand); }
.gv-fin-fill-room { background: #7c6cf0; }
.gv-fin-fill-product { background: #2fa4a0; }
.gv-fin-chart-wrap { width: 100%; padding-top: 6px; overflow-x: auto; }
.gv-fin-chart { display: flex; align-items: flex-end; gap: 6px; min-height: 178px; padding-bottom: 2px; }
.gv-fin-col { display: flex; flex-direction: column; align-items: center; gap: 6px; min-width: 24px; }
.gv-fin-bars { display: flex; align-items: flex-end; gap: 2px; height: 150px; }
.gv-fin-bar { width: 8px; border-radius: 3px 3px 0 0; }
.gv-fin-bar-revenue { background: var(--brand); }
.gv-fin-bar-profit { background: var(--ok); }
.gv-fin-bar-negative { background: var(--danger); }
.gv-fin-day { font-size: 10px; color: var(--muted); white-space: nowrap; }
.gv-fin-legend { display: flex; flex-wrap: wrap; gap: 14px; font-size: 12px; color: var(--muted); }
.gv-fin-legend-item { display: inline-flex; gap: 6px; align-items: center; }
.gv-fin-dot { width: 9px; height: 9px; border-radius: 50%; background: var(--brand); }
.gv-fin-dot-profit { background: var(--ok); }
.gv-fin-dot-negative { background: var(--danger); }
.gv-fin-actions { display: flex; flex-wrap: wrap; gap: 4px; }
`;

/* ---------------------------------------------------------------- helpers */

function pad2(value) {
  return String(value).padStart(2, '0');
}

/** 门店营业日（Asia/Shanghai）。 */
function localBusinessDate() {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date());
  } catch {
    const now = new Date();
    return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
  }
}

function monthStart(dateText) {
  return `${String(dateText || localBusinessDate()).slice(0, 7)}-01`;
}

function percentText(ratio) {
  const value = Number(ratio);
  return Number.isFinite(value) ? `${(value * 100).toFixed(1)}%` : '0.0%';
}

function skeletonBlock() {
  return el(
    'div',
    { className: 'stack' },
    el('div', { className: 'skeleton skeleton-line skeleton-pulse' }),
    el('div', { className: 'skeleton skeleton-line skeleton-pulse' }),
    el('div', { className: 'skeleton skeleton-line skeleton-pulse', style: { width: '60%' } }),
  );
}

function errorBlock(error, retry) {
  return el(
    'div',
    { className: 'stack' },
    el(
      'div',
      { className: 'form-error' },
      error && error.message ? error.message : '财务数据加载失败',
    ),
    emptyState('请检查服务与期间后重试。', '重试', retry),
  );
}

async function deleteWithOperator(path) {
  return api.request('DELETE', path, { body: { operator: getOperator() } });
}

function sectionTitle(title) {
  return el('div', { className: 'section-title' }, title);
}

/* ------------------------------------------------------------------- 页面 */

export default {
  title: '财务',
  async mount(root) {
    let alive = true;
    const styleTag = addStyle(PAGE_STYLE);

    const today = localBusinessDate();
    const state = {
      from: monthStart(today),
      to: today,
      profit: null,
      costs: null,
      expenses: [],
      loading: false,
      error: null,
    };

    const head = pageHeader({
      title: '财务',
      subtitle: '期间收入、商品成本、游戏摊销、毛利、主机折旧、费用与经营利润；口径以服务端为准。',
      actions: button('刷新', { kind: 'ghost', size: 'sm', onClick: () => loadFinance() }),
    });

    /* ------------------------------------------------------------ 期间条 */

    const fromInput = el('input', { className: 'input', type: 'date', value: state.from });
    const toInput = el('input', { className: 'input', type: 'date', value: state.to });
    const queryButton = button('查询', {
      kind: 'primary',
      size: 'sm',
      onClick: () => {
        const from = fromInput.value || monthStart(today);
        const to = toInput.value || today;
        if (from > to) {
          toast('开始日期不能晚于结束日期', 'warn');
          return;
        }
        state.from = from;
        state.to = to;
        loadFinance();
      },
    });

    const periodCard = card({
      title: '统计期间',
      subtitle: '默认本月 1 日至今天；成本/摊销/折旧按期间自然月分摊。',
      body: el(
        'div',
        { className: 'stack' },
        el(
          'div',
          { className: 'gv-fin-period' },
          el(
            'div',
            { className: 'gv-fin-field' },
            el('label', { className: 'field-label' }, '开始日期'),
            fromInput,
          ),
          el(
            'div',
            { className: 'gv-fin-field' },
            el('label', { className: 'field-label' }, '结束日期'),
            toInput,
          ),
          queryButton,
        ),
        el(
          'div',
          { className: 'gv-fin-note' },
          '收入 = 期间内已结算订单（储值充值不计收入）；毛利 = 收入 − 商品成本 − 游戏摊销；经营利润 = 毛利 − 主机折旧 − 运营费用。',
        ),
      ),
    });

    /* -------------------------------------------------------------- 容器 */

    const kpiBody = el('div', { className: 'kpi-grid' }, skeletonKpis());
    const shareBody = el('div', { className: 'stack' }, skeletonBlock());
    const trendBody = el('div', { className: 'stack' }, skeletonBlock());
    const costBody = el('div', { className: 'stack' }, skeletonBlock());
    const expenseBody = el('div', { className: 'stack' }, skeletonBlock());

    const shareCard = card({
      title: '收入构成',
      subtitle: '按服务 / 房间 / 商品汇总（折前口径）。',
      body: shareBody,
    });
    const trendCard = card({
      title: '按日趋势',
      subtitle: '蓝色为收入，绿色为经营利润（负值红色）；悬停查看当日金额。',
      body: trendBody,
    });
    const costCard = card({
      title: '成本明细',
      subtitle: '主机折旧、游戏摊销、商品销售成本与费用明细。',
      body: costBody,
    });
    const expenseCard = card({
      title: '费用管理',
      subtitle: '录入/编辑/删除期间费用后，利润表与成本明细立即刷新。',
      actions: [
        button('新增费用', { kind: 'primary', size: 'sm', onClick: () => openExpenseEditor(null) }),
      ],
      body: expenseBody,
    });

    root.replaceChildren(
      head,
      el(
        'div',
        { className: 'stack' },
        periodCard,
        kpiBody,
        el('div', { className: 'grid grid-2' }, shareCard, trendCard),
        costCard,
        expenseCard,
      ),
    );

    function skeletonKpis() {
      const nodes = [];
      for (let index = 0; index < 8; index += 1) {
        nodes.push(el('div', { className: 'skeleton skeleton-card skeleton-pulse' }));
      }
      return nodes;
    }

    /* ------------------------------------------------------------ 数据加载 */

    async function loadFinance() {
      if (!alive) return;
      state.loading = true;
      state.error = null;
      kpiBody.replaceChildren(skeletonKpis());
      shareBody.replaceChildren(skeletonBlock());
      trendBody.replaceChildren(skeletonBlock());
      costBody.replaceChildren(skeletonBlock());
      expenseBody.replaceChildren(skeletonBlock());
      try {
        const query = { from: state.from, to: state.to };
        const [profit, costs, expenses] = await Promise.all([
          api.get('/api/finance/profit', query),
          api.get('/api/finance/costs', query),
          api.get('/api/expenses', query),
        ]);
        if (!alive) return;
        state.profit = profit;
        state.costs = costs;
        state.expenses = Array.isArray(expenses) ? expenses : [];
        renderAll();
      } catch (error) {
        if (!alive) return;
        state.error = error;
        kpiBody.replaceChildren(errorBlock(error, () => loadFinance()));
        shareBody.replaceChildren();
        trendBody.replaceChildren();
        costBody.replaceChildren(errorBlock(error, () => loadFinance()));
        expenseBody.replaceChildren(errorBlock(error, () => loadFinance()));
      } finally {
        state.loading = false;
      }
    }

    function renderAll() {
      renderKpis();
      shareBody.replaceChildren(renderRevenueShare());
      trendBody.replaceChildren(renderTrend());
      costBody.replaceChildren(renderCosts());
      expenseBody.replaceChildren(renderExpenseTable());
    }

    /* ---------------------------------------------------------------- KPI */

    function renderKpis() {
      const profit = state.profit || {};
      const revenue = Number(profit.revenue_cents) || 0;
      const cogs = Number(profit.cogs_cents) || 0;
      const amortization = Number(profit.game_amortization_cents) || 0;
      const gross = Number(profit.gross_profit_cents) || 0;
      const depreciation = Number(profit.console_depreciation_cents) || 0;
      const expense = Number(profit.expense_cents) || 0;
      const operating = Number(profit.operating_profit_cents) || 0;
      const grossMargin = Number(profit.gross_margin) || 0;
      const operatingMargin = Number(profit.operating_margin) || 0;
      const byKind = profit.revenue_by_kind || {};

      const cards = [
        kpi({
          label: '收入',
          value: fmtMoney(revenue),
          hint: `服务 ${fmtMoney(byKind.service)} · 房间 ${fmtMoney(
            byKind.room,
          )} · 商品 ${fmtMoney(byKind.product)}`,
          tone: 'brand',
        }),
        kpi({
          label: '商品成本',
          value: fmtMoney(cogs),
          hint: '已售商品的成本快照合计',
          tone: 'warn',
        }),
        kpi({
          label: '游戏摊销',
          value: fmtMoney(amortization),
          hint: `期间 ${state.from} ~ ${state.to}`,
          tone: 'warn',
        }),
        kpi({
          label: '毛利',
          value: fmtMoney(gross),
          hint: `毛利率 ${percentText(grossMargin)}`,
          tone: gross >= 0 ? 'ok' : 'danger',
        }),
        kpi({
          label: '主机折旧',
          value: fmtMoney(depreciation),
          hint: '直线法，按折旧月数计提',
          tone: 'warn',
        }),
        kpi({
          label: '运营费用',
          value: fmtMoney(expense),
          hint: '房租/人工/水电/营销/维保/其他',
          tone: 'warn',
        }),
        kpi({
          label: '经营利润',
          value: fmtMoney(operating),
          hint: `经营利润率 ${percentText(operatingMargin)}`,
          tone: operating >= 0 ? 'ok' : 'danger',
        }),
        kpi({
          label: '毛利率 / 经营利润率',
          value: `${percentText(grossMargin)} / ${percentText(operatingMargin)}`,
          hint: '分母为期间收入；收入为 0 时按 0% 展示',
          tone: operating >= 0 ? 'ok' : 'danger',
        }),
      ];

      kpiBody.replaceChildren(...cards);
    }

    /* ----------------------------------------------------------- 收入构成 */

    function renderRevenueShare() {
      const profit = state.profit || {};
      const byKind = profit.revenue_by_kind || {};
      const amounts = KINDS.map((kind) => ({
        ...kind,
        amount: Number(byKind[kind.key]) || 0,
      }));
      const total = amounts.reduce((sum, item) => sum + item.amount, 0);
      if (total <= 0) {
        return emptyState('该期间还没有结算收入。储值充值不计入收入，结算后才确认收入。');
      }
      return el(
        'div',
        { className: 'gv-fin-share' },
        amounts.map((item) => {
          const share = total > 0 ? item.amount / total : 0;
          return el(
            'div',
            { className: 'gv-fin-share-row' },
            el('span', null, item.label),
            el(
              'div',
              { className: 'gv-fin-track' },
              el('div', {
                className: `gv-fin-fill gv-fin-fill-${item.key}`,
                style: { width: `${Math.max(0, Math.min(100, share * 100))}%` },
              }),
            ),
            el('span', { className: 'num', style: { textAlign: 'right' } }, fmtMoney(item.amount)),
            el('span', { className: 'text-muted', style: { textAlign: 'right' } }, percentText(share)),
          );
        }),
        el(
          'div',
          { className: 'gv-fin-note' },
          `折前合计 ${fmtMoney(total)}；实收收入 ${fmtMoney(profit.revenue_cents)}（差额来自会员折扣与手动优惠）。`,
        ),
      );
    }

    /* ----------------------------------------------------------- 按日趋势 */

    function renderTrend() {
      const days = Array.isArray(state.profit?.days) ? state.profit.days : [];
      if (days.length === 0) return emptyState('该期间没有按日趋势数据。');
      const maxAbs = Math.max(
        1,
        ...days.map((day) =>
          Math.max(
            Math.abs(Number(day.revenue_cents) || 0),
            Math.abs(Number(day.operating_profit_cents) || 0),
          ),
        ),
      );

      const bar = (cents, className) => {
        const value = Number(cents) || 0;
        const height = value === 0 ? 0 : Math.max(2, Math.round((Math.abs(value) / maxAbs) * 146));
        const negative = value < 0;
        return el('div', {
          className: `gv-fin-bar gv-fin-bar-${className}${negative ? ' gv-fin-bar-negative' : ''}`,
          style: { height: `${height}px` },
          title: `${negative ? '-' : ''}${fmtMoney(Math.abs(value))}`,
        });
      };

      const chart = el(
        'div',
        { className: 'gv-fin-chart' },
        days.map((day) =>
          el(
            'div',
            {
              className: 'gv-fin-col',
              title: `${day.date}\n收入 ${fmtMoney(day.revenue_cents)}\n经营利润 ${fmtMoney(
                day.operating_profit_cents,
              )}`,
            },
            el(
              'div',
              { className: 'gv-fin-bars' },
              bar(day.revenue_cents, 'revenue'),
              bar(day.operating_profit_cents, 'profit'),
            ),
            el('div', { className: 'gv-fin-day' }, String(day.date || '').slice(5)),
          ),
        ),
      );

      return el(
        'div',
        { className: 'stack' },
        el(
          'div',
          { className: 'gv-fin-legend' },
          el(
            'span',
            { className: 'gv-fin-legend-item' },
            el('span', { className: 'gv-fin-dot' }),
            '收入',
          ),
          el(
            'span',
            { className: 'gv-fin-legend-item' },
            el('span', { className: 'gv-fin-dot gv-fin-dot-profit' }),
            '经营利润',
          ),
          el(
            'span',
            { className: 'gv-fin-legend-item' },
            el('span', { className: 'gv-fin-dot gv-fin-dot-negative' }),
            '负值',
          ),
          el('span', { className: 'text-muted' }, `共 ${days.length} 天`),
        ),
        el('div', { className: 'gv-fin-chart-wrap' }, chart),
      );
    }

    /* ----------------------------------------------------------- 成本明细 */

    function renderCosts() {
      const costs = state.costs || {};
      const consoles = Array.isArray(costs.consoles) ? costs.consoles : [];
      const games = Array.isArray(costs.games) ? costs.games : [];
      const productCogs = Array.isArray(costs.product_cogs) ? costs.product_cogs : [];
      const expenses = Array.isArray(costs.expenses) ? costs.expenses : [];

      const block = (title, node) =>
        el('div', { className: 'stack' }, sectionTitle(title), node);

      return el(
        'div',
        { className: 'grid grid-2' },
        block(
          '主机折旧',
          table({
            columns: [
              { key: 'code', title: '编号' },
              { key: 'model', title: '型号' },
              {
                title: '月折旧',
                align: 'right',
                render: (row) => fmtMoney(row.monthly_depreciation_cents),
              },
              { title: '期间折旧', align: 'right', render: (row) => fmtMoney(row.amount_cents) },
            ],
            rows: consoles,
            empty: '该期间没有可计提折旧的主机（检查购入日期与折旧月数）',
          }),
        ),
        block(
          '游戏摊销',
          table({
            columns: [
              { key: 'title', title: '游戏' },
              { title: '版本', render: (row) => EDITIONS[row.edition] || row.edition || '—' },
              {
                title: '月摊销',
                align: 'right',
                render: (row) => fmtMoney(row.monthly_amortization_cents),
              },
              { title: '期间摊销', align: 'right', render: (row) => fmtMoney(row.amount_cents) },
            ],
            rows: games,
            empty: '该期间没有可计提摊销的库存（检查取得日期与摊销月数）',
          }),
        ),
        block(
          '商品销售成本',
          table({
            columns: [
              { key: 'name', title: '商品' },
              { title: '数量', align: 'right', render: (row) => row.quantity },
              { title: '成本', align: 'right', render: (row) => fmtMoney(row.cost_cents) },
            ],
            rows: productCogs,
            empty: '该期间没有商品销售成本',
          }),
        ),
        block(
          '费用明细',
          table({
            columns: [
              { key: 'expense_date', title: '日期' },
              {
                title: '类别',
                render: (row) => EXPENSE_CATEGORIES[row.category] || row.category || '—',
              },
              { title: '金额', align: 'right', render: (row) => fmtMoney(row.amount_cents) },
              { title: '备注', render: (row) => row.note || '—' },
            ],
            rows: expenses,
            empty: '该期间没有费用记录',
          }),
        ),
      );
    }

    /* ----------------------------------------------------------- 费用管理 */

    function renderExpenseTable() {
      if (state.expenses.length === 0) {
        return emptyState('该期间还没有费用记录，点击“新增费用”录入房租、人工等成本。', '新增费用', () =>
          openExpenseEditor(null),
        );
      }
      return table({
        columns: [
          { key: 'expense_date', title: '日期' },
          {
            title: '类别',
            render: (row) => badge(EXPENSE_CATEGORIES[row.category] || row.category || '—', 'muted'),
          },
          { title: '金额', align: 'right', render: (row) => fmtMoney(row.amount_cents) },
          { title: '备注', render: (row) => row.note || '—' },
          {
            title: '操作',
            render: (row) =>
              el(
                'div',
                { className: 'gv-fin-actions' },
                button('编辑', {
                  kind: 'ghost',
                  size: 'sm',
                  onClick: () => openExpenseEditor(row),
                }),
                button('删除', {
                  kind: 'ghost',
                  size: 'sm',
                  onClick: () => deleteExpense(row),
                }),
              ),
          },
        ],
        rows: state.expenses,
        rowKey: 'id',
      });
    }

    function openExpenseEditor(row) {
      const isEdit = Boolean(row);
      openForm({
        title: `${isEdit ? '编辑' : '新增'}费用`,
        fields: [
          { name: 'expense_date', label: '日期', type: 'date', required: true },
          {
            name: 'category',
            label: '类别',
            type: 'select',
            required: true,
            options: EXPENSE_CATEGORY_OPTIONS,
          },
          { name: 'amount_cents', label: '金额（元）', type: 'money', required: true },
          { name: 'note', label: '备注', type: 'textarea', full: true, maxlength: 200 },
        ],
        values: row ? { ...row } : { expense_date: state.to, category: 'OTHER', note: '' },
        columns: 2,
        submitText: '保存费用',
        onSubmit: async (values) => {
          const amount = Number(values.amount_cents);
          if (!Number.isFinite(amount) || amount <= 0) {
            throw new Error('费用金额必须大于 0');
          }
          const payload = { ...values, amount_cents: amount, operator: getOperator() };
          if (isEdit) {
            await api.put(`/api/expenses/${encodeURIComponent(row.id)}`, payload);
            toast('费用已更新，利润表已刷新', 'success');
          } else {
            await api.post('/api/expenses', payload);
            toast('费用已录入，利润表已刷新', 'success');
          }
          await loadFinance();
        },
      });
    }

    async function deleteExpense(row) {
      const ok = await confirmDialog(
        `确定删除 ${row.expense_date} 的「${
          EXPENSE_CATEGORIES[row.category] || row.category
        }」费用 ${fmtMoney(row.amount_cents)} 吗？`,
        { danger: true },
      );
      if (!ok) return;
      try {
        await deleteWithOperator(`/api/expenses/${encodeURIComponent(row.id)}`);
        toast('费用已删除，利润表已刷新', 'success');
        await loadFinance();
      } catch (error) {
        toast(error && error.message ? error.message : '费用删除失败', 'error');
      }
    }

    await loadFinance();

    return () => {
      alive = false;
      styleTag.remove();
    };
  },
};
