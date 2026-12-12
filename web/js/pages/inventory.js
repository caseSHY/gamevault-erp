/**
 * 库存与设备页（`gamevault.ui.admin@1` spec §2）：
 * 游戏库存 / 主机 / 游戏账号 / 库存一致性 四个区块。
 *
 * - 库存调整、主机绑定、账号授权、数字库存对账都写服务端并刷新区块；
 * - 金额一律整数分，表单用 openForm 的 money 类型自动元↔分；
 * - 删除被引用时服务端返回 409，toast 服务端 message；
 * - 主机“当前账号”读取 /api/consoles 行的 account_id，若后端未返回则显示“—”，
 *   绑定关系可通过“可玩游戏”弹窗验证。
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

/* ------------------------------------------------------------------ 枚举 */

const EDITIONS = { PHYSICAL: '实体', DIGITAL: '数字' };
const EDITION_TONES = { PHYSICAL: 'brand', DIGITAL: 'muted' };
const PLATFORMS = { PS5: 'PS5', XBOX_SERIES: 'Xbox Series', SWITCH: 'Switch' };
const CONSOLE_MODELS = { PS5: 'PS5', PS5_PRO: 'PS5 Pro', XBOX_SERIES: 'Xbox Series', SWITCH: 'Switch' };
const CONSOLE_STATUSES = {
  AVAILABLE: '空闲',
  IN_USE: '使用中',
  MAINTENANCE: '维护中',
  RETIRED: '停用',
};
const CONSOLE_STATUS_TONES = {
  AVAILABLE: 'ok',
  IN_USE: 'brand',
  MAINTENANCE: 'warn',
  RETIRED: 'muted',
};
const ACCOUNT_STATUSES = { ACTIVE: '正常', DISABLED: '停用' };
const ACCOUNT_STATUS_TONES = { ACTIVE: 'ok', DISABLED: 'muted' };
const LICENSE_TYPES = { PURCHASE: '购买', PS_PLUS: 'PS Plus', TRIAL: '试用' };
const LICENSE_TYPE_OPTIONS = Object.entries(LICENSE_TYPES).map(([value, label]) => ({ value, label }));
const LICENSE_STATUSES = { ACTIVE: '有效', EXPIRED: '过期' };
const LICENSE_STATUS_TONES = { ACTIVE: 'ok', EXPIRED: 'muted' };
const MOVEMENT_FIELDS = { total: '总数', in_use: '在用' };
const MOVEMENT_REASONS = {
  PURCHASE: '采购入库',
  ADJUST: '库存调整',
  SESSION_OPEN: '开台占用',
  SESSION_CLOSE: '关台释放',
};

const PAGE_STYLE = `
.gv-inv-note { color: var(--muted); font-size: 12px; line-height: 1.6; }
.gv-inv-actions { display: flex; flex-wrap: wrap; gap: 4px; }
.gv-inv-summary { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.gv-inv-stock-title { font-weight: 600; }
`;

/* ---------------------------------------------------------------- helpers */

function optionsOf(labels) {
  return Object.entries(labels).map(([value, label]) => ({ value, label }));
}

function enumBadge(value, labels, tones = {}) {
  return badge(labels[value] || value || '—', tones[value] || 'muted');
}

function deltaBadge(delta) {
  const value = Number(delta) || 0;
  if (value === 0) return badge('0', 'muted');
  return badge(value > 0 ? `+${value}` : `${value}`, value > 0 ? 'ok' : 'danger');
}

function skeletonBlock() {
  return el(
    'div',
    { className: 'stack' },
    el('div', { className: 'skeleton skeleton-line skeleton-pulse' }),
    el('div', { className: 'skeleton skeleton-line skeleton-pulse' }),
    el('div', { className: 'skeleton skeleton-line skeleton-pulse', style: { width: '65%' } }),
  );
}

function sectionError(title, error, retry) {
  const message = error && error.message ? error.message : '请求失败';
  return el(
    'div',
    { className: 'stack' },
    el('div', { className: 'form-error' }, `${title}加载失败：${message}`),
    emptyState('请检查服务后重试。', '重试', retry),
  );
}

/** DELETE 带 operator（api.del 不接收 body）。 */
function deleteWithOperator(path) {
  return api.request('DELETE', path, { body: { operator: getOperator() } });
}

async function confirmDelete({ label, name, path, reload }) {
  const ok = await confirmDialog(`确定删除${label}「${name}」吗？删除后不可恢复。`, { danger: true });
  if (!ok) return;
  try {
    await deleteWithOperator(path);
    toast(`${label}已删除`, 'success');
    reload();
  } catch (error) {
    // 被订单/绑定/授权引用 → 409，原样展示服务端 message。
    toast(error && error.message ? error.message : `${label}删除失败`, 'error');
  }
}

/* ------------------------------------------------------------------- 页面 */

export default {
  title: '库存与设备',
  async mount(root) {
    let alive = true;
    const styleTag = addStyle(PAGE_STYLE);

    const state = {
      stocks: [],
      games: [],
      consoles: [],
      accounts: [],
      rooms: [],
      consistency: null,
    };

    const head = pageHeader({
      title: '库存与设备',
      subtitle:
        '游戏库存、主机资产、游戏账号与数字库存一致性；调整/绑定/授权都会写服务端与流水。',
      actions: button('刷新', {
        kind: 'ghost',
        size: 'sm',
        onClick: () => refreshAll(),
      }),
    });

    /* ------------------------------------------------------------ 区块骨架 */

    const stockBody = el('div', { className: 'stack' }, skeletonBlock());
    const consoleBody = el('div', { className: 'stack' }, skeletonBlock());
    const accountBody = el('div', { className: 'stack' }, skeletonBlock());
    const consistencyBody = el('div', { className: 'stack' }, skeletonBlock());

    const stockCard = card({
      title: '游戏库存',
      subtitle: '实体/数字两个版本逐行维护；可用 ≤ 1 标黄提醒。',
      actions: [
        button('新增库存', { kind: 'primary', size: 'sm', onClick: () => openNewStock() }),
      ],
      body: stockBody,
    });

    const consoleCard = card({
      title: '主机',
      subtitle:
        '资产编号、房间、折旧与当前账号；当前账号依赖接口返回 account_id，未返回时显示“—”，绑定关系可用“可玩游戏”验证。',
      actions: [
        button('新增主机', { kind: 'primary', size: 'sm', onClick: () => openConsoleEditor(null) }),
      ],
      body: consoleBody,
    });

    const accountCard = card({
      title: '游戏账号',
      subtitle: '不存密码；账号拥有的数字游戏授权决定数字库存与可玩列表。',
      actions: [
        button('新增账号', { kind: 'primary', size: 'sm', onClick: () => openAccountEditor(null) }),
      ],
      body: accountBody,
    });

    const consistencyCard = card({
      title: '库存一致性',
      subtitle: '数字库存总数 vs ACTIVE 账号授权数；对账会按授权数修正并写 ADJUST 流水。',
      actions: [
        button('预览差异', { kind: 'ghost', size: 'sm', onClick: () => previewReconcile() }),
        button('一键对账', { kind: 'warn', size: 'sm', onClick: () => runReconcile() }),
      ],
      body: consistencyBody,
    });

    root.replaceChildren(
      head,
      el('div', { className: 'stack' }, stockCard, consoleCard, accountCard, consistencyCard),
    );

    /* ---------------------------------------------------------- 数据加载 */

    async function loadStock() {
      try {
        const [stocks, games] = await Promise.all([
          api.get('/api/game-stock'),
          api.get('/api/games'),
        ]);
        if (!alive) return;
        state.stocks = Array.isArray(stocks) ? stocks : [];
        state.games = Array.isArray(games) ? games : [];
        stockBody.replaceChildren(renderStockTable());
      } catch (error) {
        if (!alive) return;
        stockBody.replaceChildren(sectionError('游戏库存', error, () => loadStock()));
      }
    }

    async function loadConsoles() {
      try {
        const [consoles, rooms, accounts] = await Promise.all([
          api.get('/api/consoles'),
          api.get('/api/rooms'),
          api.get('/api/accounts'),
        ]);
        if (!alive) return;
        state.consoles = Array.isArray(consoles) ? consoles : [];
        state.rooms = Array.isArray(rooms) ? rooms : [];
        state.accounts = Array.isArray(accounts) ? accounts : [];
        consoleBody.replaceChildren(renderConsoleTable());
      } catch (error) {
        if (!alive) return;
        consoleBody.replaceChildren(sectionError('主机', error, () => loadConsoles()));
      }
    }

    async function loadAccounts() {
      try {
        const [accounts, games] = await Promise.all([
          api.get('/api/accounts'),
          api.get('/api/games'),
        ]);
        if (!alive) return;
        state.accounts = Array.isArray(accounts) ? accounts : [];
        state.games = Array.isArray(games) ? games : [];
        accountBody.replaceChildren(renderAccountTable());
      } catch (error) {
        if (!alive) return;
        accountBody.replaceChildren(sectionError('游戏账号', error, () => loadAccounts()));
      }
    }

    async function loadConsistency() {
      try {
        const report = await api.get('/api/inventory/consistency');
        if (!alive) return;
        state.consistency = report && typeof report === 'object' ? report : { items: [], consistent: true };
        consistencyBody.replaceChildren(renderConsistency());
      } catch (error) {
        if (!alive) return;
        consistencyBody.replaceChildren(sectionError('库存一致性', error, () => loadConsistency()));
      }
    }

    function refreshAll() {
      loadStock();
      loadConsoles();
      loadAccounts();
      loadConsistency();
    }

    function roomName(roomId) {
      const room = state.rooms.find((item) => item.id === roomId);
      return room ? room.name : '—';
    }

    function accountName(accountId) {
      const account = state.accounts.find((item) => item.id === accountId);
      return account ? account.display_name || account.account_email || account.id : '—';
    }

    /* -------------------------------------------------------- 游戏库存渲染 */

    function renderStockTable() {
      const columns = [
        {
          title: '游戏',
          render: (row) => el('span', { className: 'gv-inv-stock-title' }, row.title || '—'),
        },
        { title: '平台', render: (row) => PLATFORMS[row.platform] || row.platform || '—' },
        {
          title: '版本',
          render: (row) => enumBadge(row.edition, EDITIONS, EDITION_TONES),
        },
        { key: 'total_qty', title: '总数', align: 'right' },
        { key: 'in_use_qty', title: '在用', align: 'right' },
        {
          title: '可用',
          align: 'right',
          render: (row) =>
            Number(row.available_qty) <= 1
              ? badge(String(row.available_qty ?? 0), 'warn')
              : String(row.available_qty ?? 0),
        },
        { title: '成本', align: 'right', render: (row) => fmtMoney(row.cost_cents) },
        {
          title: '摊销月数',
          align: 'right',
          render: (row) => `${row.amortize_months ?? '—'} 个月`,
        },
        { title: '购入日', render: (row) => row.acquired_at || '—' },
        {
          title: '操作',
          render: (row) =>
            el(
              'div',
              { className: 'gv-inv-actions' },
              button('入库/盘点', { kind: 'ghost', size: 'sm', onClick: () => openAdjust(row) }),
              button('流水', { kind: 'ghost', size: 'sm', onClick: () => openMovements(row) }),
            ),
        },
      ];

      if (state.stocks.length === 0) {
        return emptyState('暂无游戏库存，点击“新增库存”按游戏 × 版本建立库存行。', '新增库存', () =>
          openNewStock(),
        );
      }
      return table({ columns, rows: state.stocks, rowKey: 'id' });
    }

    function openNewStock() {
      if (state.games.length === 0) {
        toast('请先在“基础数据 → 游戏”创建游戏档案', 'warn');
        return;
      }
      openForm({
        title: '新增游戏库存',
        fields: [
          {
            name: 'game_id',
            label: '游戏',
            type: 'select',
            required: true,
            full: true,
            options: state.games.map((game) => ({
              value: game.id,
              label: `${game.title}（${PLATFORMS[game.platform] || game.platform}）`,
            })),
          },
          {
            name: 'edition',
            label: '版本',
            type: 'select',
            required: true,
            options: optionsOf(EDITIONS),
          },
          { name: 'total_qty', label: '总数', type: 'number', min: 0, step: 1 },
          { name: 'cost_cents', label: '成本（元）', type: 'money' },
          {
            name: 'amortize_months',
            label: '摊销月数',
            type: 'number',
            min: 1,
            max: 120,
            hint: '默认 24 个月',
          },
          { name: 'acquired_at', label: '购入日期', type: 'date' },
          { name: 'note', label: '备注', type: 'text', maxlength: 200, full: true },
        ],
        values: {
          edition: 'PHYSICAL',
          total_qty: 0,
          cost_cents: 0,
          amortize_months: 24,
          acquired_at: '',
        },
        columns: 2,
        submitText: '保存库存',
        onSubmit: async (values) => {
          const row = await api.put('/api/game-stock', {
            ...values,
            operator: getOperator(),
          });
          toast(
            `库存已保存：${row.title || ''}（${EDITIONS[row.edition] || row.edition}）总数 ${row.total_qty}`,
            'success',
          );
          await Promise.all([loadStock(), loadConsistency()]);
        },
      });
    }

    function openAdjust(row) {
      const editionLabel = EDITIONS[row.edition] || row.edition;
      openForm({
        title: `入库 / 盘点：${row.title}（${editionLabel}）`,
        fields: [
          {
            name: 'delta',
            label: '变动数量',
            type: 'number',
            required: true,
            step: 1,
            hint: '正数入库，负数盘点/出库；调整后总数不能小于在用数。',
          },
          { name: 'note', label: '备注', type: 'text', maxlength: 200, full: true },
        ],
        values: { delta: 1, note: '' },
        submitText: '提交调整',
        onSubmit: async (values) => {
          const delta = Number(values.delta);
          if (!Number.isFinite(delta) || !Number.isInteger(delta) || delta === 0) {
            throw new Error('变动数量必须是非零整数');
          }
          if (delta < 0) {
            const ok = await confirmDialog(
              `确认将「${row.title}（${editionLabel}）」总数调整 ${delta}？当前总数 ${row.total_qty}、在用 ${row.in_use_qty}。`,
              { danger: true },
            );
            if (!ok) return;
          }
          const updated = await api.post(
            `/api/game-stock/${encodeURIComponent(row.id)}/adjust`,
            { delta, field: 'total', note: values.note || '', operator: getOperator() },
          );
          toast(`库存已调整：总数 ${updated.total_qty}，可用 ${updated.available_qty}`, 'success');
          await Promise.all([loadStock(), loadConsistency()]);
        },
      });
    }

    async function openMovements(row) {
      let movements;
      try {
        movements = await api.get(`/api/game-stock/${encodeURIComponent(row.id)}/movements`);
      } catch (error) {
        toast(error && error.message ? error.message : '库存流水加载失败', 'error');
        return;
      }
      const rows = Array.isArray(movements) ? movements : [];
      modal({
        title: `库存流水：${row.title}（${EDITIONS[row.edition] || row.edition}）`,
        width: 820,
        body: table({
          columns: [
            { title: '时间', render: (item) => fmtTime(item.created_at) },
            { title: '字段', render: (item) => MOVEMENT_FIELDS[item.field] || item.field || '—' },
            { title: '变化', render: (item) => deltaBadge(item.delta) },
            { title: '变动后', align: 'right', render: (item) => item.qty_after },
            { title: '原因', render: (item) => MOVEMENT_REASONS[item.reason] || item.reason || '—' },
            { title: '备注', render: (item) => item.note || '—' },
          ],
          rows,
          empty: '暂无库存流水',
        }),
      });
    }

    /* ------------------------------------------------------------ 主机渲染 */

    function renderConsoleTable() {
      const showAccount = state.consoles.some(
        (row) => row.account_id !== undefined && row.account_id !== null && row.account_id !== '',
      );
      const hint = el(
        'div',
        { className: 'gv-inv-note' },
        showAccount
          ? '当前账号列来自 /api/consoles 的 account_id 字段。'
          : '当前账号列：/api/consoles 行未返回 account_id，因此显示“—”；绑定关系请用「可玩游戏」或界面上绑定/解绑结果验证。',
      );

      const columns = [
        { key: 'code', title: '编号' },
        { title: '型号', render: (row) => CONSOLE_MODELS[row.model] || row.model || '—' },
        { title: '房间', render: (row) => roomName(row.room_id) },
        {
          title: '状态',
          render: (row) => enumBadge(row.status, CONSOLE_STATUSES, CONSOLE_STATUS_TONES),
        },
        { title: '购入价', align: 'right', render: (row) => fmtMoney(row.purchase_price_cents) },
        { title: '购入日期', render: (row) => row.purchase_date || '—' },
        {
          title: '折旧月数',
          align: 'right',
          render: (row) => `${row.depreciation_months ?? '—'} 个月`,
        },
        {
          title: '当前账号',
          render: (row) =>
            row.account_id ? accountName(row.account_id) : el('span', { className: 'text-muted' }, '—'),
        },
        {
          title: '操作',
          render: (row) =>
            el(
              'div',
              { className: 'gv-inv-actions' },
              button('编辑', { kind: 'ghost', size: 'sm', onClick: () => openConsoleEditor(row) }),
              button('绑定账号', { kind: 'ghost', size: 'sm', onClick: () => openBind(row) }),
              button('解绑', { kind: 'ghost', size: 'sm', onClick: () => unbindConsole(row) }),
              button('可玩游戏', { kind: 'ghost', size: 'sm', onClick: () => openPlayable(row) }),
              button('删除', {
                kind: 'ghost',
                size: 'sm',
                onClick: () =>
                  confirmDelete({
                    label: '主机',
                    name: row.code,
                    path: `/api/consoles/${encodeURIComponent(row.id)}`,
                    reload: () => loadConsoles(),
                  }),
              }),
            ),
        },
      ];

      if (state.consoles.length === 0) {
        return emptyState('暂无主机资产，点击“新增主机”录入。', '新增主机', () =>
          openConsoleEditor(null),
        );
      }
      return el(
        'div',
        { className: 'stack' },
        hint,
        table({ columns, rows: state.consoles, rowKey: 'id' }),
      );
    }

    function roomOptions() {
      return state.rooms.map((room) => ({ value: room.id, label: room.name }));
    }

    function openConsoleEditor(row) {
      if (state.rooms.length === 0) {
        toast('请先在“基础数据 → 房间”创建房间', 'warn');
        return;
      }
      const isEdit = Boolean(row);
      openForm({
        title: `${isEdit ? '编辑' : '新建'}主机`,
        fields: [
          { name: 'code', label: '编号', type: 'text', required: true, maxlength: 40 },
          {
            name: 'model',
            label: '型号',
            type: 'select',
            options: optionsOf(CONSOLE_MODELS),
          },
          {
            name: 'room_id',
            label: '所在房间',
            type: 'select',
            required: true,
            options: roomOptions(),
          },
          {
            name: 'status',
            label: '状态',
            type: 'select',
            options: optionsOf(CONSOLE_STATUSES),
          },
          { name: 'purchase_price_cents', label: '购入价（元）', type: 'money' },
          { name: 'purchase_date', label: '购入日期', type: 'date' },
          { name: 'depreciation_months', label: '折旧月数', type: 'number', min: 1, max: 120 },
          { name: 'residual_cents', label: '残值（元）', type: 'money' },
          { name: 'note', label: '备注', type: 'textarea', full: true, maxlength: 200 },
        ],
        values: row
          ? { ...row }
          : {
              model: 'PS5',
              status: 'AVAILABLE',
              purchase_price_cents: 0,
              purchase_date: '',
              depreciation_months: 36,
              residual_cents: 0,
              note: '',
            },
        columns: 2,
        submitText: '保存主机',
        onSubmit: async (values) => {
          const payload = { ...values, operator: getOperator() };
          if (isEdit) {
            await api.put(`/api/consoles/${encodeURIComponent(row.id)}`, payload);
            toast(`主机「${row.code}」已更新`, 'success');
          } else {
            await api.post('/api/consoles', payload);
            toast(`主机「${values.code}」已创建`, 'success');
          }
          await loadConsoles();
        },
      });
    }

    function openBind(row) {
      if (state.accounts.length === 0) {
        toast('暂无游戏账号，请先在下方“游戏账号”新增', 'warn');
        return;
      }
      openForm({
        title: `绑定账号：${row.code}`,
        fields: [
          {
            name: 'account_id',
            label: '游戏账号',
            type: 'select',
            required: true,
            full: true,
            options: state.accounts.map((account) => ({
              value: account.id,
              label: `${account.display_name || account.account_email || account.id}（${
                PLATFORMS[account.platform] || account.platform
              }）`,
            })),
          },
          { name: 'note', label: '备注', type: 'text', maxlength: 200, full: true },
        ],
        values: { note: '' },
        submitText: '确认绑定',
        onSubmit: async (values) => {
          const binding = await api.post(
            `/api/consoles/${encodeURIComponent(row.id)}/bind-account`,
            { account_id: values.account_id, note: values.note || '', operator: getOperator() },
          );
          toast(`主机「${row.code}」已绑定账号（${binding.account_id}）`, 'success');
          await loadConsoles();
        },
      });
    }

    async function unbindConsole(row) {
      const ok = await confirmDialog(`确定解绑主机「${row.code}」当前生效的账号吗？`, {
        danger: true,
      });
      if (!ok) return;
      try {
        const result = await api.post(`/api/consoles/${encodeURIComponent(row.id)}/unbind`, {
          operator: getOperator(),
        });
        toast(`主机「${row.code}」已解绑（${result.account_id}）`, 'success');
        await loadConsoles();
      } catch (error) {
        toast(error && error.message ? error.message : '解绑失败', 'error');
      }
    }

    async function openPlayable(row) {
      let games;
      try {
        games = await api.get(`/api/consoles/${encodeURIComponent(row.id)}/games`);
      } catch (error) {
        toast(error && error.message ? error.message : '可玩游戏加载失败', 'error');
        return;
      }
      const rows = Array.isArray(games) ? games : [];
      modal({
        title: `可玩游戏：${row.code}`,
        width: 720,
        body:
          rows.length === 0
            ? emptyState('该主机当前没有可玩的数字游戏：可能未绑定账号，或账号没有 ACTIVE 授权。')
            : table({
                columns: [
                  { key: 'title', title: '游戏' },
                  {
                    title: '平台',
                    render: (item) => PLATFORMS[item.platform] || item.platform || '—',
                  },
                  {
                    title: '授权类型',
                    render: (item) => LICENSE_TYPES[item.license_type] || item.license_type || '—',
                  },
                  {
                    title: '授权状态',
                    render: (item) =>
                      enumBadge(item.license_status, LICENSE_STATUSES, LICENSE_STATUS_TONES),
                  },
                ],
                rows,
              }),
      });
    }

    /* ------------------------------------------------------- 游戏账号渲染 */

    function renderAccountTable() {
      const columns = [
        { title: '平台', render: (row) => PLATFORMS[row.platform] || row.platform || '—' },
        { title: '账号标识', render: (row) => row.account_email || '—' },
        { title: '昵称', render: (row) => row.display_name || '—' },
        { title: '区服', render: (row) => row.region || '—' },
        {
          title: '状态',
          render: (row) => enumBadge(row.status, ACCOUNT_STATUSES, ACCOUNT_STATUS_TONES),
        },
        {
          title: '操作',
          render: (row) =>
            el(
              'div',
              { className: 'gv-inv-actions' },
              button('编辑', { kind: 'ghost', size: 'sm', onClick: () => openAccountEditor(row) }),
              button('数字游戏授权', {
                kind: 'ghost',
                size: 'sm',
                onClick: () => openAccountGames(row),
              }),
              button('删除', {
                kind: 'ghost',
                size: 'sm',
                onClick: () =>
                  confirmDelete({
                    label: '游戏账号',
                    name: row.display_name || row.account_email || row.id,
                    path: `/api/accounts/${encodeURIComponent(row.id)}`,
                    reload: () => loadAccounts(),
                  }),
              }),
            ),
        },
      ];

      if (state.accounts.length === 0) {
        return emptyState('暂无游戏账号（不存密码），点击“新增账号”录入。', '新增账号', () =>
          openAccountEditor(null),
        );
      }
      return table({ columns, rows: state.accounts, rowKey: 'id' });
    }

    function openAccountEditor(row) {
      const isEdit = Boolean(row);
      openForm({
        title: `${isEdit ? '编辑' : '新建'}游戏账号`,
        fields: [
          {
            name: 'platform',
            label: '平台',
            type: 'select',
            required: true,
            options: optionsOf(PLATFORMS),
          },
          { name: 'account_email', label: '账号标识', type: 'text', maxlength: 120 },
          { name: 'display_name', label: '昵称', type: 'text', maxlength: 60 },
          { name: 'region', label: '区服', type: 'text', maxlength: 30 },
          {
            name: 'status',
            label: '状态',
            type: 'select',
            options: optionsOf(ACCOUNT_STATUSES),
          },
          { name: 'note', label: '备注', type: 'textarea', full: true, maxlength: 200 },
        ],
        values: row ? { ...row } : { platform: 'PS5', status: 'ACTIVE' },
        columns: 2,
        submitText: '保存账号',
        onSubmit: async (values) => {
          const payload = { ...values, operator: getOperator() };
          if (isEdit) {
            await api.put(`/api/accounts/${encodeURIComponent(row.id)}`, payload);
            toast('账号已更新', 'success');
          } else {
            await api.post('/api/accounts', payload);
            toast('账号已创建', 'success');
          }
          await loadAccounts();
        },
      });
    }

    async function openAccountGames(account) {
      let allGames = state.games;
      if (allGames.length === 0) {
        try {
          allGames = await api.get('/api/games');
          state.games = Array.isArray(allGames) ? allGames : [];
          allGames = state.games;
        } catch {
          allGames = [];
        }
      }

      const overlay = modal({
        title: `数字游戏授权：${account.display_name || account.account_email || account.id}`,
        width: 780,
        body: el('div', { className: 'stack' }, skeletonBlock()),
      });
      const body = overlay.panel.querySelector('.modal-body');

      async function reload() {
        body.replaceChildren(skeletonBlock());
        let licenses;
        try {
          licenses = await api.get(`/api/accounts/${encodeURIComponent(account.id)}/games`);
        } catch (error) {
          body.replaceChildren(
            sectionError('数字游戏授权', error, () => {
              reload();
            }),
          );
          return;
        }
        const rows = Array.isArray(licenses) ? licenses : [];
        const ownedIds = new Set(rows.map((row) => row.game_id));
        const availableGames = allGames.filter((game) => !ownedIds.has(game.id));

        const licenseTable = table({
          columns: [
            { key: 'title', title: '游戏' },
            {
              title: '平台',
              render: (item) => PLATFORMS[item.game_platform || item.platform] || '—',
            },
            {
              title: '授权类型',
              render: (item) => LICENSE_TYPES[item.license_type] || item.license_type || '—',
            },
            {
              title: '状态',
              render: (item) => enumBadge(item.status, LICENSE_STATUSES, LICENSE_STATUS_TONES),
            },
            { title: '获得日期', render: (item) => item.acquired_at || '—' },
            {
              title: '操作',
              render: (item) =>
                button('移除', {
                  kind: 'ghost',
                  size: 'sm',
                  onClick: () => removeLicense(item),
                }),
            },
          ],
          rows,
          empty: '该账号暂无数字游戏授权',
        });

        const gameSelect = el(
          'select',
          { className: 'select', 'aria-label': '选择游戏' },
          availableGames.length === 0
            ? el('option', { value: '' }, '该账号已拥有全部游戏')
            : availableGames.map((game) =>
                el(
                  'option',
                  { value: game.id },
                  `${game.title}（${PLATFORMS[game.platform] || game.platform}）`,
                ),
              ),
        );
        const licenseSelect = el(
          'select',
          { className: 'select', 'aria-label': '授权类型' },
          LICENSE_TYPE_OPTIONS.map((option) =>
            el('option', { value: option.value }, option.label),
          ),
        );
        const addButton = button('添加授权', {
          kind: 'primary',
          size: 'sm',
          disabled: availableGames.length === 0,
          onClick: async () => {
            const gameId = gameSelect.value;
            if (!gameId) {
              toast('没有可添加的游戏', 'warn');
              return;
            }
            addButton.disabled = true;
            try {
              await api.post(`/api/accounts/${encodeURIComponent(account.id)}/games`, {
                game_id: gameId,
                license_type: licenseSelect.value || 'PURCHASE',
                operator: getOperator(),
              });
              toast('授权已添加', 'success');
              await reload();
            } catch (error) {
              toast(error && error.message ? error.message : '添加授权失败', 'error');
              addButton.disabled = false;
            }
          },
        });

        body.replaceChildren(
          el(
            'div',
            { className: 'stack' },
            licenseTable,
            el(
              'div',
              { className: 'inline' },
              gameSelect,
              licenseSelect,
              addButton,
            ),
            el(
              'div',
              { className: 'gv-inv-note' },
              '数字库存对账以 ACTIVE 授权数为准；添加/移除授权后可在“库存一致性”执行一键对账。',
            ),
          ),
        );
      }

      async function removeLicense(item) {
        const ok = await confirmDialog(`确定移除游戏「${item.title}」的授权吗？`, {
          danger: true,
        });
        if (!ok) return;
        try {
          await deleteWithOperator(
            `/api/accounts/${encodeURIComponent(account.id)}/games/${encodeURIComponent(item.game_id)}`,
          );
          toast('授权已移除', 'success');
          await reload();
        } catch (error) {
          toast(error && error.message ? error.message : '移除授权失败', 'error');
        }
      }

      await reload();
    }

    /* --------------------------------------------------------- 一致性渲染 */

    function renderConsistency() {
      const report = state.consistency || { items: [], consistent: true };
      const items = Array.isArray(report.items) ? report.items : [];
      const differences = items.filter((item) => Number(item.delta) !== 0);

      const summary = el(
        'div',
        { className: 'gv-inv-summary' },
        report.consistent
          ? badge('库存与账号授权一致', 'ok')
          : badge(`发现 ${differences.length} 项差异`, 'warn'),
        el(
          'span',
          { className: 'gv-inv-note' },
          `检查 ${items.length} 个数字库存版本；“一键对账”会按 ACTIVE 授权数修正总数并写 ADJUST 流水。`,
        ),
      );

      const grid = table({
        columns: [
          { key: 'title', title: '游戏' },
          { title: '版本', render: (item) => EDITIONS[item.edition] || item.edition || '数字' },
          { key: 'current_qty', title: '库存数', align: 'right' },
          { key: 'license_qty', title: '授权数', align: 'right' },
          {
            title: '差异',
            align: 'right',
            render: (item) => deltaBadge(item.delta),
          },
          {
            title: '状态',
            render: (item) =>
              Number(item.delta) === 0 ? badge('一致', 'ok') : badge('待对账', 'warn'),
          },
        ],
        rows: items,
        empty: '暂无数字库存行（先创建 DIGITAL 版本库存并录入账号授权）',
      });

      return el('div', { className: 'stack' }, summary, grid);
    }

    async function previewReconcile() {
      try {
        const result = await api.post('/api/inventory/reconcile', {
          dry_run: true,
          operator: getOperator(),
        });
        const items = Array.isArray(result.items) ? result.items : [];
        const differences = items.filter((item) => Number(item.delta) !== 0);
        if (differences.length === 0) {
          toast('预览完成：当前没有需要修正的差异', 'info');
          return;
        }
        modal({
          title: '对账预览（dry-run，不写入）',
          width: 720,
          body: el(
            'div',
            { className: 'stack' },
            el(
              'div',
              { className: 'gv-inv-note' },
              `共 ${differences.length} 项差异；点击“一键对账”后按授权数修正。`,
            ),
            table({
              columns: [
                { key: 'title', title: '游戏' },
                { key: 'current_qty', title: '当前库存', align: 'right' },
                { key: 'license_qty', title: '授权数', align: 'right' },
                { title: '差额', align: 'right', render: (item) => deltaBadge(item.delta) },
              ],
              rows: differences,
            }),
          ),
        });
      } catch (error) {
        toast(error && error.message ? error.message : '对账预览失败', 'error');
      }
    }

    async function runReconcile() {
      const ok = await confirmDialog(
        '将按账号 ACTIVE 授权数修正所有数字库存总数，并写入 ADJUST 流水。是否继续？',
        { danger: true },
      );
      if (!ok) return;
      try {
        const result = await api.post('/api/inventory/reconcile', {
          dry_run: false,
          operator: getOperator(),
        });
        toast(`对账完成：修正 ${result.fixed ?? 0} 项数字库存`, 'success');
        await Promise.all([loadConsistency(), loadStock()]);
      } catch (error) {
        toast(error && error.message ? error.message : '一键对账失败', 'error');
      }
    }

    /* --------------------------------------------------------------- 启动 */

    refreshAll();

    return () => {
      alive = false;
      styleTag.remove();
    };
  },
};
