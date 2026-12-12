/**
 * 基础数据页（`gamevault.ui.admin@1` spec §1）：
 * 店铺 / 房间 / 服务 / 商品 / 游戏 五个 Tab。
 *
 * - 店铺走 GET/PUT /api/store 的内联表单；
 * - 房间/服务/商品/游戏走 CRUD，金额字段用 openForm 的 money 类型（元↔分）；
 * - 删除前 confirmDialog；服务端 409（E_CONFLICT）时原样 toast 服务端 message；
 * - 所有写操作 payload 带 operator。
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
  openForm,
  pageHeader,
  table,
  toast,
} from '../ui.js';

/* ------------------------------------------------------------------ 枚举 */

const ROOM_TYPES = { HALL: '大厅', PRIVATE_2: '双人包', PRIVATE_4: '四人包', VIP: 'VIP' };
const ROOM_STATUSES = { ACTIVE: '营业中', MAINTENANCE: '维护中', RETIRED: '停用' };
const ROOM_STATUS_TONES = { ACTIVE: 'ok', MAINTENANCE: 'warn', RETIRED: 'muted' };

const CONSOLE_TYPES = { PS5: 'PS5', PS5_PRO: 'PS5 Pro', XBOX_SERIES: 'Xbox Series', SWITCH: 'Switch' };
const PLAY_MODES = { DISC: '实体光盘', DIGITAL: '数字版', BOTH: '都支持' };
const SERVICE_STATUSES = { ACTIVE: '启用', RETIRED: '停用' };
const BILLING_POLICIES = {
  ROUND_HALF_THEN_HOUR: '超半小时按一小时',
  ROUND_UP_HOUR: '不足一小时按一小时',
  EXACT_MINUTE: '精确到分钟',
};

const PRODUCT_CATEGORIES = { DRINK: '饮料', SNACK: '零食', OTHER: '其他' };
const PRODUCT_STATUSES = { ACTIVE: '在售', RETIRED: '停用' };

const GAME_PLATFORMS = { PS5: 'PS5', XBOX_SERIES: 'Xbox Series', SWITCH: 'Switch' };
const GAME_STATUSES = { ACTIVE: '上架', RETIRED: '下架' };

const ACTIVE_TONES = { ACTIVE: 'ok', RETIRED: 'muted' };

const PAGE_STYLE = `
.gv-adm-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 14px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--line);
}
.gv-adm-tab {
  padding: 7px 16px;
  font-size: 13px;
  color: var(--muted);
  cursor: pointer;
  background: #fff;
  border: 1px solid var(--line);
  border-radius: 999px;
}
.gv-adm-tab:hover { color: var(--brand); border-color: var(--brand); }
.gv-adm-tab.active {
  color: #fff;
  background: var(--brand);
  border-color: var(--brand);
}
.gv-adm-note { color: var(--muted); font-size: 12px; }
.gv-adm-inline { display: flex; flex-wrap: wrap; gap: 6px; }
`;

/* ---------------------------------------------------------------- helpers */

function optionsOf(labels) {
  return Object.entries(labels).map(([value, label]) => ({ value, label }));
}

function enumBadge(value, labels, tones = {}) {
  return badge(labels[value] || value || '—', tones[value] || 'muted');
}

function loadingCard() {
  return card({
    body: el(
      'div',
      { className: 'stack' },
      el('div', { className: 'skeleton skeleton-line skeleton-pulse' }),
      el('div', { className: 'skeleton skeleton-line skeleton-pulse' }),
      el('div', { className: 'skeleton skeleton-line skeleton-pulse', style: { width: '60%' } }),
    ),
  });
}

function errorCard(title, error, retry) {
  const message = error && error.message ? error.message : '请求失败';
  return card({
    title,
    subtitle: '加载失败',
    body: el(
      'div',
      { className: 'stack' },
      el('div', { className: 'form-error' }, message),
      emptyState('请检查服务后重试。', '重试', retry),
    ),
  });
}

/** 所有 DELETE 都带 operator（api.del 不接收 body，用底层 request）。 */
async function deleteWithOperator(path) {
  return api.request('DELETE', path, { body: { operator: getOperator() } });
}

/** 删除主数据：确认 → DELETE → 失败 toast 服务端 message（409 原样提示）。 */
async function confirmDelete({ label, row, endpoint, reload }) {
  const name = row.name || row.title || row.code || row.id;
  const ok = await confirmDialog(`确定删除${label}「${name}」吗？删除后不可恢复。`, {
    danger: true,
  });
  if (!ok) return;
  try {
    await deleteWithOperator(`${endpoint}/${encodeURIComponent(row.id)}`);
    toast(`${label}已删除`, 'success');
    reload();
  } catch (error) {
    // 被引用的主数据服务端返回 409，直接展示服务端 message（含处理建议）。
    toast(error && error.message ? error.message : `${label}删除失败`, 'error');
  }
}

function rowAction(...buttons) {
  return el('div', { className: 'gv-adm-inline' }, buttons);
}

/* ------------------------------------------------------------- CRUD 描述 */

const ROOM_FIELDS = [
  { name: 'name', label: '名称', type: 'text', required: true, maxlength: 40 },
  { name: 'room_type', label: '房型', type: 'select', required: true, options: optionsOf(ROOM_TYPES) },
  { name: 'capacity', label: '容纳人数', type: 'number', min: 1, max: 20 },
  { name: 'hourly_price_cents', label: '房费（元/小时）', type: 'money' },
  { name: 'status', label: '状态', type: 'select', options: optionsOf(ROOM_STATUSES) },
  { name: 'sort_no', label: '排序', type: 'number' },
  { name: 'note', label: '备注', type: 'textarea', full: true, maxlength: 200 },
];

const SERVICE_FIELDS = [
  { name: 'name', label: '名称', type: 'text', required: true, maxlength: 60 },
  { name: 'console_type', label: '主机类型', type: 'select', required: true, options: optionsOf(CONSOLE_TYPES) },
  { name: 'play_mode', label: '玩法', type: 'select', required: true, options: optionsOf(PLAY_MODES) },
  { name: 'hourly_price_cents', label: '小时单价（元）', type: 'money', required: true },
  {
    name: 'extra_controller_price_cents',
    label: '加手柄单价（元/小时）',
    type: 'money',
  },
  { name: 'included_controllers', label: '含手柄数', type: 'number', min: 0, max: 8 },
  {
    name: 'billing_policy',
    label: '计费策略',
    type: 'select',
    options: optionsOf(BILLING_POLICIES),
    full: true,
  },
  { name: 'min_bill_minutes', label: '最低计费（分钟）', type: 'number', min: 0, max: 1440 },
  { name: 'status', label: '状态', type: 'select', options: optionsOf(SERVICE_STATUSES) },
  { name: 'sort_no', label: '排序', type: 'number' },
  { name: 'note', label: '备注', type: 'textarea', full: true, maxlength: 200 },
];

const PRODUCT_FIELDS = [
  { name: 'name', label: '名称', type: 'text', required: true, maxlength: 60 },
  { name: 'category', label: '类别', type: 'select', required: true, options: optionsOf(PRODUCT_CATEGORIES) },
  { name: 'price_cents', label: '售价（元）', type: 'money', required: true },
  { name: 'cost_cents', label: '成本价（元）', type: 'money' },
  { name: 'stock_qty', label: '库存', type: 'number', min: 0 },
  { name: 'unit', label: '单位', type: 'text', maxlength: 10 },
  { name: 'status', label: '状态', type: 'select', options: optionsOf(PRODUCT_STATUSES) },
  { name: 'sort_no', label: '排序', type: 'number' },
  { name: 'note', label: '备注', type: 'textarea', full: true, maxlength: 200 },
];

const GAME_FIELDS = [
  { name: 'title', label: '游戏名称', type: 'text', required: true, maxlength: 120 },
  { name: 'platform', label: '平台', type: 'select', required: true, options: optionsOf(GAME_PLATFORMS) },
  { name: 'publisher', label: '发行商', type: 'text', maxlength: 80 },
  { name: 'status', label: '状态', type: 'select', options: optionsOf(GAME_STATUSES) },
  { name: 'note', label: '备注', type: 'textarea', full: true, maxlength: 200 },
];

const CRUD_FIELDS = {
  rooms: ROOM_FIELDS,
  services: SERVICE_FIELDS,
  products: PRODUCT_FIELDS,
  games: GAME_FIELDS,
};

/* ------------------------------------------------------------------- 页面 */

export default {
  title: '基础数据',
  async mount(root) {
    let alive = true;
    let activeTab = 'store';
    let requestToken = 0;

    const styleTag = addStyle(PAGE_STYLE);

    const head = pageHeader({
      title: '基础数据',
      subtitle: '店铺、房间、服务、商品与游戏档案；金额一律按元显示。',
      actions: button('刷新', {
        kind: 'ghost',
        size: 'sm',
        onClick: () => loadTab(activeTab),
      }),
    });

    const TAB_ITEMS = [
      { key: 'store', label: '店铺' },
      { key: 'rooms', label: '房间' },
      { key: 'services', label: '服务' },
      { key: 'products', label: '商品' },
      { key: 'games', label: '游戏' },
    ];

    const tabBar = el('div', { className: 'gv-adm-tabs', role: 'tablist', 'aria-label': '基础数据分类' });
    const tabButtons = new Map();
    for (const item of TAB_ITEMS) {
      const tabButton = el(
        'button',
        {
          type: 'button',
          className: 'gv-adm-tab',
          role: 'tab',
          'aria-selected': item.key === activeTab ? 'true' : 'false',
          onClick: () => loadTab(item.key),
        },
        item.label,
      );
      tabButtons.set(item.key, tabButton);
      tabBar.appendChild(tabButton);
    }

    const panel = el('div', { className: 'gv-adm-panel' });
    root.replaceChildren(head, tabBar, panel);

    function setActive(key) {
      activeTab = key;
      for (const [name, node] of tabButtons) {
        const on = name === key;
        node.classList.toggle('active', on);
        node.setAttribute('aria-selected', on ? 'true' : 'false');
      }
    }

    async function loadTab(key) {
      if (!alive) return;
      setActive(key);
      const token = ++requestToken;
      panel.replaceChildren(loadingCard());
      try {
        let content;
        if (key === 'store') content = await renderStore();
        else content = await renderCrud(key);
        if (!alive || token !== requestToken || activeTab !== key) return;
        panel.replaceChildren(content);
      } catch (error) {
        if (!alive || token !== requestToken || activeTab !== key) return;
        panel.replaceChildren(errorCard(tabLabel(key), error, () => loadTab(key)));
      }
    }

    function tabLabel(key) {
      const item = TAB_ITEMS.find((entry) => entry.key === key);
      return item ? item.label : '基础数据';
    }

    /* ---------------------------------------------------------- 店铺表单 */

    async function renderStore() {
      const store = await api.get('/api/store');

      const nameInput = el('input', {
        className: 'input',
        value: store.name ?? '',
        maxlength: '60',
        required: true,
      });
      const addressInput = el('input', {
        className: 'input',
        value: store.address ?? '',
        maxlength: '200',
      });
      const cityInput = el('input', { className: 'input', value: store.city ?? '', maxlength: '40' });
      const phoneInput = el('input', { className: 'input', value: store.phone ?? '', maxlength: '30' });
      const openInput = el('input', { className: 'input', type: 'time', value: store.open_time ?? '10:00' });
      const closeInput = el('input', { className: 'input', type: 'time', value: store.close_time ?? '23:00' });
      const timezoneInput = el('input', {
        className: 'input',
        value: store.timezone ?? 'Asia/Shanghai',
        maxlength: '60',
      });
      const roomFeeInput = el('input', { type: 'checkbox', checked: Boolean(store.room_fee_enabled) });
      const errorBox = el('div', { className: 'form-error', hidden: true });
      const saveButton = button('保存店铺', { kind: 'primary', type: 'submit' });

      const grid = el('div', {
        className: 'form-grid',
        style: { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' },
      });
      const field = (labelText, control, { full = false, hint = '', required = false } = {}) => {
        const wrapper = el(
          'div',
          { className: 'field', style: full ? { gridColumn: '1 / -1' } : undefined },
          el(
            'label',
            { className: 'field-label' },
            labelText,
            required ? el('span', { className: 'required-mark' }, '*') : null,
          ),
          control,
          hint ? el('div', { className: 'field-hint' }, hint) : null,
        );
        return wrapper;
      };

      grid.appendChild(field('名称', nameInput, { required: true }));
      grid.appendChild(field('城市', cityInput));
      grid.appendChild(field('地址', addressInput, { full: true }));
      grid.appendChild(field('电话', phoneInput));
      grid.appendChild(field('时区', timezoneInput, { hint: '默认 Asia/Shanghai' }));
      grid.appendChild(field('营业时间（开始）', openInput));
      grid.appendChild(field('营业时间（结束）', closeInput));
      grid.appendChild(
        el(
          'label',
          { className: 'checkbox-line', style: { gridColumn: '1 / -1' } },
          roomFeeInput,
          el(
            'span',
            { className: 'checkbox-text' },
            el(
              'span',
              { className: 'field-label', style: { display: 'block' } },
              '是否收取房费',
            ),
            el(
              'span',
              { className: 'gv-adm-note', style: { display: 'block' } },
              '开启后前台开台会按房间小时价计房费。',
            ),
          ),
        ),
      );

      const form = el('form', { className: 'stack', novalidate: true }, grid, errorBox,
        el('div', { className: 'inline' }, saveButton));

      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        errorBox.hidden = true;
        const name = nameInput.value.trim();
        if (!name) {
          errorBox.textContent = '店铺名称不能为空';
          errorBox.hidden = false;
          return;
        }
        saveButton.disabled = true;
        saveButton.textContent = '保存中…';
        try {
          const saved = await api.put('/api/store', {
            name,
            address: addressInput.value.trim(),
            city: cityInput.value.trim(),
            phone: phoneInput.value.trim(),
            open_time: openInput.value || '10:00',
            close_time: closeInput.value || '23:00',
            timezone: timezoneInput.value.trim() || 'Asia/Shanghai',
            room_fee_enabled: roomFeeInput.checked,
            operator: getOperator(),
          });
          toast(`店铺信息已保存（${saved.name}）`, 'success');
          if (alive && activeTab === 'store') await loadTab('store');
        } catch (error) {
          errorBox.textContent = error && error.message ? error.message : '保存失败';
          errorBox.hidden = false;
        } finally {
          saveButton.disabled = false;
          saveButton.textContent = '保存店铺';
        }
      });

      return card({
        title: '店铺信息',
        subtitle: '修改后立即写入服务端；营业额、看板与财务都读取同一份店铺数据。',
        body: form,
      });
    }

    /* ------------------------------------------------------ 通用 CRUD Tab */

    async function renderCrud(key) {
      const config = CRUD_CONFIGS[key];
      const rows = await api.get(config.endpoint);
      const list = Array.isArray(rows) ? rows : [];

      const createButton = button(`新建${config.label}`, {
        kind: 'primary',
        size: 'sm',
        onClick: () => openEditor(key, null),
      });

      const columns = [
        ...config.columns,
        {
          title: '操作',
          render: (row) =>
            rowAction(
              button('编辑', {
                kind: 'ghost',
                size: 'sm',
                onClick: () => openEditor(key, row),
              }),
              ...(config.extraActions ? config.extraActions(row) : []),
              button('删除', {
                kind: 'ghost',
                size: 'sm',
                onClick: () =>
                  confirmDelete({
                    label: config.label,
                    row,
                    endpoint: config.endpoint,
                    reload: () => loadTab(key),
                  }),
              }),
            ),
        },
      ];

      return card({
        title: config.label,
        subtitle: config.subtitle,
        actions: createButton,
        body: table({
          columns,
          rows: list,
          empty: `暂无${config.label}数据，点击右上角“新建${config.label}”开始录入。`,
          rowKey: 'id',
        }),
      });
    }

    function openEditor(key, row) {
      const config = CRUD_CONFIGS[key];
      const isEdit = Boolean(row);
      openForm({
        title: `${isEdit ? '编辑' : '新建'}${config.label}`,
        fields: CRUD_FIELDS[key],
        values: row ? { ...row } : { ...(config.defaults || {}) },
        columns: 2,
        submitText: '保存',
        onSubmit: async (values) => {
          const payload = { ...values, operator: getOperator() };
          if (isEdit) {
            await api.put(`${config.endpoint}/${encodeURIComponent(row.id)}`, payload);
            toast(`${config.label}「${row.name || row.title || ''}」已更新`, 'success');
          } else {
            await api.post(config.endpoint, payload);
            toast(`${config.label}已创建`, 'success');
          }
          if (alive) await loadTab(key);
        },
      });
    }

    /* ------------------------------------------------------------ 商品库存 */

    function openStockAdjust(product) {
      openForm({
        title: `入库 / 调整：${product.name}`,
        fields: [
          {
            name: 'delta',
            label: '变动数量',
            type: 'number',
            required: true,
            step: 1,
            hint: '正数入库，负数出库/盘点；调整后库存不能为负。',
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
            const confirmed = await confirmDialog(
              `确认将「${product.name}」库存调整 ${delta} 件？当前库存 ${product.stock_qty} 件。`,
              { danger: true },
            );
            if (!confirmed) return;
          }
          const updated = await api.post(`/api/products/${encodeURIComponent(product.id)}/stock`, {
            delta,
            note: values.note || '',
            operator: getOperator(),
          });
          toast(`「${product.name}」库存已更新为 ${updated.stock_qty}`, 'success');
          if (alive) await loadTab('products');
        },
      });
    }

    const CRUD_CONFIGS = {
      rooms: {
        label: '房间',
        endpoint: '/api/rooms',
        subtitle: '房型、容纳人数与房费；删除被引用时服务端返回 409，请改为停用。',
        defaults: { room_type: 'PRIVATE_2', capacity: 2, status: 'ACTIVE', sort_no: 0 },
        columns: [
          { key: 'name', title: '名称' },
          { title: '房型', render: (row) => ROOM_TYPES[row.room_type] || row.room_type || '—' },
          { key: 'capacity', title: '容纳人数', align: 'right' },
          {
            title: '房费（元/小时）',
            align: 'right',
            render: (row) => fmtMoney(row.hourly_price_cents),
          },
          {
            title: '状态',
            render: (row) => enumBadge(row.status, ROOM_STATUSES, ROOM_STATUS_TONES),
          },
          { key: 'sort_no', title: '排序', align: 'right' },
        ],
      },
      services: {
        label: '服务',
        endpoint: '/api/services',
        subtitle: '主机类型 × 玩法的可售定价项；改价只影响新单（历史单保留快照）。',
        defaults: {
          console_type: 'PS5',
          play_mode: 'BOTH',
          included_controllers: 1,
          billing_policy: 'ROUND_HALF_THEN_HOUR',
          min_bill_minutes: 60,
          status: 'ACTIVE',
          sort_no: 0,
        },
        columns: [
          { key: 'name', title: '名称' },
          {
            title: '主机类型',
            render: (row) => CONSOLE_TYPES[row.console_type] || row.console_type || '—',
          },
          { title: '玩法', render: (row) => PLAY_MODES[row.play_mode] || row.play_mode || '—' },
          {
            title: '小时单价',
            align: 'right',
            render: (row) => fmtMoney(row.hourly_price_cents),
          },
          {
            title: '加手柄/小时',
            align: 'right',
            render: (row) => fmtMoney(row.extra_controller_price_cents),
          },
          { title: '含手柄', align: 'right', render: (row) => `${row.included_controllers} 个` },
          {
            title: '计费策略',
            render: (row) => BILLING_POLICIES[row.billing_policy] || row.billing_policy || '—',
          },
          { title: '最低分钟', align: 'right', render: (row) => row.min_bill_minutes },
          {
            title: '状态',
            render: (row) => enumBadge(row.status, SERVICE_STATUSES, ACTIVE_TONES),
          },
        ],
      },
      products: {
        label: '商品',
        endpoint: '/api/products',
        subtitle: '售价、成本与库存；行操作“入库/调整”写入库存流水。',
        defaults: { category: 'DRINK', unit: '瓶', stock_qty: 0, status: 'ACTIVE', sort_no: 0 },
        columns: [
          { key: 'name', title: '名称' },
          {
            title: '类别',
            render: (row) => PRODUCT_CATEGORIES[row.category] || row.category || '—',
          },
          { title: '售价', align: 'right', render: (row) => fmtMoney(row.price_cents) },
          { title: '成本价', align: 'right', render: (row) => fmtMoney(row.cost_cents) },
          {
            title: '库存',
            align: 'right',
            render: (row) =>
              Number(row.stock_qty) <= 5
                ? badge(`${row.stock_qty} ${row.unit || ''}`, 'warn')
                : `${row.stock_qty} ${row.unit || ''}`,
          },
          {
            title: '状态',
            render: (row) => enumBadge(row.status, PRODUCT_STATUSES, ACTIVE_TONES),
          },
        ],
        extraActions: (row) => [
          button('入库/调整', {
            kind: 'ghost',
            size: 'sm',
            onClick: () => openStockAdjust(row),
          }),
        ],
      },
      games: {
        label: '游戏',
        endpoint: '/api/games',
        subtitle: '游戏档案；删除被库存/授权/订单引用时返回 409，请改为下架。',
        defaults: { platform: 'PS5', status: 'ACTIVE' },
        columns: [
          { key: 'title', title: '游戏名称' },
          {
            title: '平台',
            render: (row) => GAME_PLATFORMS[row.platform] || row.platform || '—',
          },
          { title: '发行商', render: (row) => row.publisher || '—' },
          { title: '状态', render: (row) => enumBadge(row.status, GAME_STATUSES, ACTIVE_TONES) },
          { title: '备注', render: (row) => row.note || '—' },
        ],
      },
    };

    await loadTab('store');

    return () => {
      alive = false;
      styleTag.remove();
    };
  },
};
