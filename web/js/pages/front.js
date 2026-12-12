/**
 * 前台页（spec §6）：开台建单 + 实时报价 + 进行中商单。
 *
 * 计费规则只在服务端：页面所有金额预览都调用 POST /api/quote，
 * 开台提交 POST /api/orders；追加/关明细/结算/取消均走订单接口。
 */
import { api, getOperator } from '../api.js';
import {
  badge,
  button,
  card,
  confirmDialog,
  datetimeLocalValue,
  el,
  emptyState,
  fmtDuration,
  fmtMinutesHuman,
  fmtMoney,
  fmtTime,
  modal,
  openForm,
  pageHeader,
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
const EDITION_LABELS = { PHYSICAL: '实体', DIGITAL: '数字' };
const PLAY_MODE_EDITION = { DISC: 'PHYSICAL', DIGITAL: 'DIGITAL', BOTH: 'PHYSICAL' };
const GAME_PLATFORM = { PS5: 'PS5', PS5_PRO: 'PS5', XBOX_SERIES: 'XBOX_SERIES', SWITCH: 'SWITCH' };
const SERVICE_LIMIT = 6;
const PRODUCT_LIMIT = 20;

function defaultEdition(service) {
  if (!service) return 'PHYSICAL';
  return PLAY_MODE_EDITION[service.play_mode] || 'PHYSICAL';
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

function fmtElapsed(ms) {
  const totalSeconds = Math.max(0, Math.floor(Number(ms) / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}小时${pad2(minutes)}分${pad2(seconds)}秒`;
  return `${minutes}分${pad2(seconds)}秒`;
}

function memberDiscountText(permille) {
  const value = Number(permille);
  if (!Number.isFinite(value) || value >= 1000) return '无折扣';
  return `${(value / 100).toFixed(1)} 折`;
}

export default {
  title: '前台',
  async mount(root) {
    let alive = true;
    let keySeq = 0;
    let quoteTimer = null;
    let quoteToken = 0;
    let pollTimer = null;
    let tickTimer = null;
    let timersStarted = false;

    const state = {
      rooms: [],
      services: [],
      consoles: [],
      games: [],
      products: [],
      members: [],
      stockMap: new Map(),
      form: null,
      quote: null,
      quoteLoading: false,
      quoteError: '',
      openOrders: [],
      openMap: new Map(),
      openLoading: false,
      openError: '',
      openLoaded: false,
    };

    let leftBody = null;
    let rightBody = null;
    let quoteHost = null;
    let formErrorNode = null;
    let memberSelectNode = null;

    const head = pageHeader({
      title: '前台经营',
      subtitle: '开台、追加、关明细、结算与取消；金额由服务器报价，前端不复制计费逻辑。',
    });
    const leftCard = card({
      title: '开台建单',
      subtitle: '房间房费按规则由服务器自动计入；金额预览调用 /api/quote。',
      body: null,
    });
    const rightCard = card({
      title: '进行中',
      subtitle: '每 10 秒刷新 · 已过时长每秒更新。',
      body: null,
    });
    leftBody = leftCard.querySelector('.card-body');
    rightBody = rightCard.querySelector('.card-body');

    root.replaceChildren(
      head,
      el('div', { className: 'front-layout' }, leftCard, rightCard),
      el(
        'div',
        { className: 'form-note' },
        '提示：所有金额以服务器实时计算结果为准；开台须勾选“已提示未成年人规则/已成年”。',
      ),
    );

    /* --------------------------------------------------------- data load */

    async function loadMasterData() {
      const [rooms, services, consoles, games, products, stock, members] = await Promise.all([
        api.get('/api/rooms', { status: 'ACTIVE' }),
        api.get('/api/services', { status: 'ACTIVE' }),
        api.get('/api/consoles', { status: 'AVAILABLE' }),
        api.get('/api/games', { status: 'ACTIVE' }),
        api.get('/api/products', { status: 'ACTIVE' }),
        api.get('/api/game-stock'),
        api.get('/api/members', { status: 'ACTIVE' }),
      ]);
      state.rooms = Array.isArray(rooms) ? rooms : [];
      state.services = Array.isArray(services) ? services : [];
      state.consoles = Array.isArray(consoles) ? consoles : [];
      state.games = Array.isArray(games) ? games : [];
      state.products = Array.isArray(products) ? products : [];
      state.members = Array.isArray(members) ? members : [];
      state.stockMap = new Map();
      for (const row of Array.isArray(stock) ? stock : []) {
        state.stockMap.set(`${row.game_id}:${row.edition}`, Number(row.available_qty ?? 0));
      }
    }

    function availableQty(gameId, edition) {
      return state.stockMap.get(`${gameId}:${edition}`) ?? 0;
    }

    function findService(id) {
      return state.services.find((item) => item.id === id) || null;
    }

    function findMember(id) {
      return state.members.find((item) => item.id === id) || null;
    }

    function createServiceRow(serviceId) {
      const service = findService(serviceId) || state.services[0] || null;
      return {
        key: ++keySeq,
        serviceId: service ? service.id : '',
        consoleId: '',
        gameId: '',
        edition: defaultEdition(service),
        controllerCount: 0,
        startAt: Date.now(),
      };
    }

    function createDefaultForm() {
      return {
        roomId: state.rooms[0] ? state.rooms[0].id : '',
        memberId: '',
        memberQuery: '',
        customerName: '',
        customerPhone: '',
        adultConfirmed: false,
        operator: getOperator(),
        services: [createServiceRow()],
        products: [],
      };
    }

    /* ------------------------------------------------------- small fields */

    function field(label, control, { hint, full, className } = {}) {
      return el(
        'div',
        {
          className: `field${className ? ` ${className}` : ''}`,
          style: full ? { gridColumn: '1 / -1' } : undefined,
        },
        el('label', { className: 'field-label' }, label),
        control,
        hint ? el('div', { className: 'field-hint' }, hint) : null,
      );
    }

    function selectControl(options, value, onChange) {
      const select = el('select', { className: 'select' });
      for (const option of options) {
        select.appendChild(
          el(
            'option',
            { value: option.value, disabled: Boolean(option.disabled) },
            option.label,
          ),
        );
      }
      select.value = value === undefined || value === null ? '' : String(value);
      select.addEventListener('change', () => onChange(select.value));
      return select;
    }

    function textControl(value, onInput, { type = 'text', placeholder, min, max, step } = {}) {
      const input = el('input', {
        className: 'input',
        type,
        placeholder,
        min: min === undefined ? undefined : String(min),
        max: max === undefined ? undefined : String(max),
        step: step === undefined ? undefined : String(step),
      });
      input.value = value === undefined || value === null ? '' : String(value);
      input.addEventListener('input', () => onInput(input.value));
      return input;
    }

    /* ------------------------------------------------------ service rows */

    function consoleOptions(roomId) {
      // spec §6：按房间过滤并显示主机编号（可用状态由 GET /api/consoles?status=AVAILABLE 保证）。
      return state.consoles
        .filter((consoleRow) => consoleRow.room_id === roomId)
        .map((consoleRow) => ({
          value: consoleRow.id,
          label: `${consoleRow.code} · ${consoleRow.model}`,
        }));
    }

    function editionOptions(service, game) {
      if (!service) return [];
      const modes =
        service.play_mode === 'BOTH'
          ? ['PHYSICAL', 'DIGITAL']
          : [PLAY_MODE_EDITION[service.play_mode] || 'PHYSICAL'];
      return modes.map((edition) => {
        const qty = game ? availableQty(game.id, edition) : undefined;
        const suffix = qty === undefined ? '' : qty > 0 ? `（可玩 ${qty}）` : '（无可用）';
        return {
          value: edition,
          label: `${EDITION_LABELS[edition] || edition}${suffix}`,
          disabled: qty !== undefined && qty <= 0,
        };
      });
    }

    function gameOptions(service, edition) {
      if (!service) return [];
      const platform = GAME_PLATFORM[service.console_type];
      return state.games
        .filter((game) => !platform || game.platform === platform)
        .filter((game) => !edition || availableQty(game.id, edition) > 0)
        .map((game) => ({
          value: game.id,
          label: `${game.title} · ${EDITION_LABELS[edition] || ''}可玩 ${availableQty(game.id, edition)}`,
        }));
    }

    /** 服务行字段（开台表单与“加服务”弹窗共用）。 */
    function serviceFieldNodes(row, { roomId, onChange }) {
      const service = findService(row.serviceId);
      const games = gameOptions(service, row.edition);
      const currentGame = games.find((game) => game.value === row.gameId);

      const serviceSelect = selectControl(
        state.services.map((item) => ({
          value: item.id,
          label: `${item.name} · ${fmtMoney(item.hourly_price_cents)}/小时 · 含${item.included_controllers}手柄`,
        })),
        row.serviceId,
        (value) => {
          row.serviceId = value;
          row.consoleId = '';
          row.gameId = '';
          row.edition = defaultEdition(findService(value));
          onChange();
        },
      );

      const consoleSelect = selectControl(
        [{ value: '', label: '请选择主机（可留空）' }, ...consoleOptions(roomId)],
        row.consoleId,
        (value) => {
          row.consoleId = value;
          onChange();
        },
      );

      const gameSelect = selectControl(
        [{ value: '', label: '不使用游戏' }, ...games],
        currentGame ? row.gameId : '',
        (value) => {
          row.gameId = value;
          onChange();
        },
      );

      const editionSelect = selectControl(
        editionOptions(service, currentGame ? { id: row.gameId } : null),
        row.edition,
        (value) => {
          row.edition = value;
          if (row.gameId && availableQty(row.gameId, value) <= 0) row.gameId = '';
          onChange();
        },
      );

      const startInput = el('input', {
        className: 'input',
        type: 'datetime-local',
        value: datetimeLocalValue(row.startAt || Date.now()),
      });
      startInput.addEventListener('input', () => {
        const ms = new Date(startInput.value).getTime();
        row.startAt = Number.isFinite(ms) ? ms : Date.now();
        onChange();
      });

      const controllerInput = textControl(
        row.controllerCount ?? 0,
        (value) => {
          const parsed = Number(value);
          row.controllerCount = Number.isFinite(parsed)
            ? Math.max(0, Math.min(7, Math.round(parsed)))
            : 0;
          onChange();
        },
        { type: 'number', min: 0, max: 7, step: 1 },
      );

      return [
        field('服务', serviceSelect),
        field('主机', consoleSelect, { hint: '按房间过滤，显示主机编号' }),
        field('游戏', gameSelect),
        field('版本', editionSelect),
        field('开始时间', startInput),
        field('加手柄数(不含标配)', controllerInput, { hint: '0..7，不含标配手柄' }),
      ];
    }

    function renderServiceRow(row) {
      const rowNode = el('div', { className: 'line-row' });
      const onRemove =
        state.form.services.length > 1
          ? () => {
              state.form.services = state.form.services.filter((item) => item.key !== row.key);
              renderForm();
              scheduleQuote();
            }
          : null;
      for (const node of serviceFieldNodes(row, {
        roomId: state.form.roomId,
        onChange: () => {
          renderForm();
          scheduleQuote();
        },
      })) {
        rowNode.appendChild(node);
      }
      if (onRemove) {
        rowNode.appendChild(
          el(
            'div',
            { className: 'row-remove' },
            button('删除', { kind: 'danger', size: 'sm', onClick: onRemove }),
          ),
        );
      }
      return rowNode;
    }

    /* ------------------------------------------------------ product rows */

    function renderProductRow(row) {
      const rowNode = el('div', { className: 'line-row product-row' });
      const productSelect = selectControl(
        [{ value: '', label: '请选择商品' }, ...state.products.map((product) => ({
          value: product.id,
          label: `${product.name} · ${fmtMoney(product.price_cents)} / ${product.unit}（库存 ${product.stock_qty}）`,
        }))],
        row.productId,
        (value) => {
          row.productId = value;
          renderForm();
          scheduleQuote();
        },
      );
      const quantityInput = textControl(
        row.quantity ?? 1,
        (value) => {
          const parsed = Number(value);
          row.quantity = Number.isFinite(parsed) ? Math.max(1, Math.min(99, Math.round(parsed))) : 1;
          scheduleQuote();
        },
        { type: 'number', min: 1, max: 99, step: 1 },
      );
      rowNode.appendChild(field('商品', productSelect));
      rowNode.appendChild(field('数量', quantityInput, { hint: '1..99' }));
      rowNode.appendChild(
        el(
          'div',
          { className: 'row-remove' },
          button('删除', {
            kind: 'danger',
            size: 'sm',
            onClick: () => {
              state.form.products = state.form.products.filter((item) => item !== row);
              renderForm();
              scheduleQuote();
            },
          }),
        ),
      );
      return rowNode;
    }

    /* ------------------------------------------------------------ basics */

    function renderBasics() {
      const f = state.form;
      const grid = el('div', {
        className: 'form-grid',
        style: { gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))' },
      });

      const roomSelect = selectControl(
        [
          { value: '', label: '请选择房间' },
          ...state.rooms.map((room) => ({
            value: room.id,
            label: `${room.name} · 房费 ${fmtMoney(room.hourly_price_cents)}/小时 · 容纳 ${room.capacity} 人`,
          })),
        ],
        f.roomId,
        (value) => {
          f.roomId = value;
          for (const row of f.services) row.consoleId = '';
          renderForm();
          scheduleQuote();
        },
      );

      memberSelectNode = selectControl(
        [
          { value: '', label: '无会员（散客）' },
          ...state.members.map((member) => ({
            value: member.id,
            label: `${member.name} · ${memberDiscountText(member.discount_permille)} · 余额 ${fmtMoney(member.balance_cents)}`,
          })),
        ],
        f.memberId,
        (value) => {
          f.memberId = value;
          scheduleQuote();
        },
      );

      const memberSearchInput = el('input', {
        className: 'input',
        type: 'text',
        placeholder: '姓名 / 手机号查会员',
        value: f.memberQuery,
      });
      memberSearchInput.addEventListener('input', () => {
        f.memberQuery = memberSearchInput.value;
      });
      const searchButton = button('搜索会员', {
        kind: 'ghost',
        size: 'sm',
        onClick: () => searchMembers(f.memberQuery),
      });
      memberSearchInput.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        searchMembers(f.memberQuery);
      });

      const customerNameInput = textControl(f.customerName, (value) => {
        f.customerName = value;
      }, { placeholder: '散客可留空' });
      const customerPhoneInput = textControl(f.customerPhone, (value) => {
        f.customerPhone = value;
      }, { type: 'tel', placeholder: '手机号（可选）' });
      const operatorInput = textControl(f.operator, (value) => {
        f.operator = value;
      }, { placeholder: '操作人' });

      const adultCheckbox = el('input', { type: 'checkbox', id: `gv-adult-${keySeq}` });
      adultCheckbox.checked = Boolean(f.adultConfirmed);
      adultCheckbox.addEventListener('change', () => {
        f.adultConfirmed = adultCheckbox.checked;
      });
      const adultLine = el(
        'div',
        { className: 'checkbox-line', style: { gridColumn: '1 / -1' } },
        adultCheckbox,
        el(
          'label',
          { className: 'checkbox-text', for: adultCheckbox.id },
          el('span', { className: 'field-label' }, '已提示未成年人规则 / 顾客已成年'),
          el('div', { className: 'field-hint' }, '开台前必须确认；写入订单与审计日志。'),
        ),
      );

      grid.append(
        field('房间', roomSelect),
        field('会员', memberSelectNode, { hint: '会员折扣由服务器计算' }),
        field('会员搜索', el('div', { className: 'inline' }, memberSearchInput, searchButton)),
        field('客户姓名', customerNameInput),
        field('手机号', customerPhoneInput),
        field('操作人', operatorInput, { hint: '默认取壳侧栏操作人' }),
        adultLine,
      );
      return grid;
    }

    async function searchMembers(query) {
      try {
        const list = await api.get('/api/members', { q: query || undefined, status: 'ACTIVE' });
        if (!alive) return;
        state.members = Array.isArray(list) ? list : [];
        if (state.form.memberId && !findMember(state.form.memberId)) state.form.memberId = '';
        renderForm();
        scheduleQuote();
        toast(`找到 ${state.members.length} 位会员`, 'info');
      } catch (error) {
        toast(error && error.message ? error.message : '会员搜索失败', 'error');
      }
    }

    /* --------------------------------------------------------- quote box */

    function buildQuoteBox() {
      quoteHost = el('div', { className: 'quote-box' });
      renderQuote();
      return quoteHost;
    }

    function quoteLineNode(line) {
      const billing =
        line.billed_minutes > 0
          ? `${fmtDuration(line.duration_minutes)} → 计费 ${fmtMinutesHuman(line.billed_minutes)}`
          : '按件计价';
      return el(
        'div',
        { className: 'quote-line' },
        el(
          'div',
          { className: 'quote-desc' },
          el('div', null, line.description || '—'),
          el('div', { className: 'quote-billing' }, billing),
        ),
        el('div', { className: 'quote-amount' }, fmtMoney(line.amount_cents)),
      );
    }

    function renderQuote() {
      if (!quoteHost) return;
      const header = el(
        'div',
        { className: 'quote-head' },
        el('span', null, '实时报价'),
        badge('服务器计算', 'brand'),
      );

      if (state.quoteLoading) {
        quoteHost.replaceChildren(
          header,
          el('div', { className: 'skeleton skeleton-line skeleton-pulse' }),
          el('div', { className: 'skeleton skeleton-line skeleton-pulse', style: { width: '70%' } }),
        );
        return;
      }
      if (state.quoteError) {
        quoteHost.replaceChildren(
          header,
          el('div', { className: 'quote-error' }, `报价失败：${state.quoteError}`),
          el('div', { className: 'field-hint' }, '修正表单后会自动重试；失败不影响继续编辑。'),
        );
        return;
      }
      if (!state.quote) {
        quoteHost.replaceChildren(
          header,
          el('div', { className: 'field-hint' }, '选择房间并填写服务/商品后显示预估金额。'),
        );
        return;
      }

      const lines = Array.isArray(state.quote.lines) ? state.quote.lines : [];
      const totals = el(
        'div',
        { className: 'quote-totals' },
        el(
          'div',
          { className: 'quote-total-row' },
          el('span', null, '小计'),
          el('span', { className: 'quote-amount' }, fmtMoney(state.quote.subtotal_cents)),
        ),
        el(
          'div',
          { className: 'quote-total-row' },
          el('span', null, '会员折扣'),
          el(
            'span',
            { className: 'quote-amount' },
            state.quote.discount_cents > 0 ? `-${fmtMoney(state.quote.discount_cents)}` : fmtMoney(0),
          ),
        ),
        el(
          'div',
          { className: 'quote-total-row grand' },
          el('span', null, '应收'),
          el('span', { className: 'quote-amount' }, fmtMoney(state.quote.total_cents)),
        ),
      );

      quoteHost.replaceChildren(
        header,
        el('div', { className: 'quote-lines' }, lines.map(quoteLineNode)),
        totals,
        el(
          'div',
          { className: 'field-hint' },
          '以上为服务器按当前时刻估算，提交后以结算金额为准。',
        ),
      );
    }

    function buildPayload() {
      const f = state.form;
      const services = f.services
        .filter((row) => row.serviceId)
        .map((row) => {
          const item = { service_id: row.serviceId, controller_count: Number(row.controllerCount) || 0 };
          if (row.consoleId) item.console_id = row.consoleId;
          if (row.gameId) {
            item.game_id = row.gameId;
            if (row.edition) item.edition = row.edition;
          }
          if (row.startAt) item.start_at = row.startAt;
          return item;
        });
      const products = f.products
        .filter((row) => row.productId && Number(row.quantity) > 0)
        .map((row) => ({ product_id: row.productId, quantity: Math.round(Number(row.quantity)) }));

      const payload = {};
      if (f.roomId) payload.room_id = f.roomId;
      if (f.memberId) payload.member_id = f.memberId;
      if (f.customerName.trim()) payload.customer_name = f.customerName.trim();
      if (f.customerPhone.trim()) payload.customer_phone = f.customerPhone.trim();
      if (services.length > 0) {
        payload.services = services;
        const starts = services.map((item) => item.start_at).filter((value) => value !== undefined);
        if (starts.length > 0) payload.start_at = Math.min(...starts);
      }
      if (products.length > 0) payload.products = products;
      return payload;
    }

    function scheduleQuote() {
      if (!alive) return;
      if (quoteTimer !== null) clearTimeout(quoteTimer);
      quoteTimer = setTimeout(() => {
        quoteTimer = null;
        runQuote();
      }, 300);
    }

    async function runQuote() {
      const payload = buildPayload();
      const hasLines = Boolean(
        (payload.services && payload.services.length) || (payload.products && payload.products.length),
      );
      if (!payload.room_id || !hasLines) {
        state.quote = null;
        state.quoteError = '';
        state.quoteLoading = false;
        renderQuote();
        return;
      }
      const token = ++quoteToken;
      state.quoteLoading = true;
      state.quoteError = '';
      renderQuote();
      try {
        // 预览不落库；成年确认在提交时强制校验，这里固定 true 以便随时看到金额。
        const quote = await api.quote({ ...payload, adult_confirmed: true });
        if (!alive || token !== quoteToken) return;
        state.quote = quote;
        state.quoteError = '';
      } catch (error) {
        if (!alive || token !== quoteToken) return;
        state.quote = null;
        state.quoteError = error && error.message ? error.message : '报价失败';
      } finally {
        if (alive && token === quoteToken) {
          state.quoteLoading = false;
          renderQuote();
        }
      }
    }

    /* ------------------------------------------------------------- form */

    function renderForm() {
      if (!leftBody) return;
      const f = state.form;
      formErrorNode = el('div', { className: 'form-error', hidden: true });
      const form = el('form', { className: 'stack', novalidate: true });

      form.appendChild(renderBasics());

      const servicesSection = el('div', { className: 'stack' });
      servicesSection.appendChild(
        el(
          'div',
          { className: 'section-title' },
          el('span', null, `服务明细 · ${f.services.length}`),
          el(
            'div',
            { className: 'section-actions' },
            button('+ 添加服务', {
              kind: 'ghost',
              size: 'sm',
              onClick: () => {
                if (f.services.length >= SERVICE_LIMIT) {
                  toast(`一张单最多 ${SERVICE_LIMIT} 条服务`, 'warn');
                  return;
                }
                f.services.push(createServiceRow());
                renderForm();
                scheduleQuote();
              },
            }),
          ),
        ),
      );
      if (f.services.length === 0) {
        servicesSection.appendChild(
          emptyState('还没有服务明细。', '添加服务', () => {
            f.services.push(createServiceRow());
            renderForm();
            scheduleQuote();
          }),
        );
      } else {
        f.services.forEach((row, index) => servicesSection.appendChild(renderServiceRow(row, index)));
      }
      form.appendChild(servicesSection);

      const productsSection = el('div', { className: 'stack' });
      productsSection.appendChild(
        el(
          'div',
          { className: 'section-title' },
          el('span', null, `商品明细 · ${f.products.length}`),
          el(
            'div',
            { className: 'section-actions' },
            button('+ 添加商品', {
              kind: 'ghost',
              size: 'sm',
              onClick: () => {
                if (f.products.length >= PRODUCT_LIMIT) {
                  toast(`一张单最多 ${PRODUCT_LIMIT} 条商品`, 'warn');
                  return;
                }
                f.products.push({
                  key: ++keySeq,
                  productId: state.products[0] ? state.products[0].id : '',
                  quantity: 1,
                });
                renderForm();
                scheduleQuote();
              },
            }),
          ),
        ),
      );
      for (const row of f.products) productsSection.appendChild(renderProductRow(row));
      if (f.products.length === 0) {
        productsSection.appendChild(
          el('div', { className: 'field-hint' }, '可添加 0..n 个商品；售价与库存以服务器为准。'),
        );
      }
      form.appendChild(productsSection);

      form.appendChild(buildQuoteBox());

      const submitButton = button('开台', { kind: 'primary', size: 'lg', type: 'submit' });
      form.appendChild(formErrorNode);
      form.appendChild(
        el(
          'div',
          { className: 'spread' },
          el(
            'div',
            { className: 'field-hint' },
            `操作人：${f.operator || getOperator()} · 提交后生成进行中商单。`,
          ),
          submitButton,
        ),
      );

      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        await submitOrder(submitButton);
      });

      leftBody.replaceChildren(form);
    }

    function showFormError(message) {
      if (!formErrorNode) return;
      formErrorNode.textContent = message;
      formErrorNode.hidden = false;
      formErrorNode.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }

    function clearFormError() {
      if (!formErrorNode) return;
      formErrorNode.textContent = '';
      formErrorNode.hidden = true;
    }

    async function submitOrder(submitButton) {
      clearFormError();
      const payload = buildPayload();
      if (!payload.room_id) {
        showFormError('请选择房间');
        return;
      }
      if (!payload.services && !payload.products) {
        showFormError('至少添加一条服务或商品明细');
        return;
      }
      if (payload.services && !state.form.adultConfirmed) {
        showFormError('请先勾选“已提示未成年人规则 / 顾客已成年”');
        return;
      }
      const body = {
        ...payload,
        adult_confirmed: Boolean(state.form.adultConfirmed),
        operator: (state.form.operator || getOperator()).trim() || getOperator(),
      };
      submitButton.disabled = true;
      const originalText = submitButton.textContent;
      submitButton.textContent = '开台中…';
      try {
        const order = await api.post('/api/orders', body);
        if (!alive) return;
        toast(`开台成功：${order.order_no}`, 'success');
        state.form = createDefaultForm();
        state.quote = null;
        state.quoteError = '';
        state.quoteLoading = false;
        renderForm();
        scheduleQuote();
        await refreshOpen(false);
      } catch (error) {
        if (!alive) return;
        const message = error && error.message ? error.message : '开台失败';
        showFormError(message);
        toast(message, 'error');
      } finally {
        if (alive) {
          submitButton.disabled = false;
          submitButton.textContent = originalText;
        }
      }
    }

    /* ------------------------------------------------- open orders list */

    async function refreshOpen(showLoading = false) {
      if (!alive || !rightBody) return;
      if (showLoading) {
        state.openLoading = true;
        renderOpen();
      }
      try {
        const result = await api.get('/api/orders', { status: 'OPEN', limit: 100 });
        const items = Array.isArray(result?.items) ? result.items : [];
        const details = await Promise.all(
          items.map((order) => api.get(`/api/orders/${order.id}`).catch(() => null)),
        );
        if (!alive) return;
        state.openOrders = details.filter(Boolean);
        state.openMap = new Map(state.openOrders.map((order) => [order.id, order]));
        state.openError = '';
        state.openLoaded = true;
      } catch (error) {
        if (!alive) return;
        state.openError = error && error.message ? error.message : '无法加载进行中商单';
      } finally {
        if (alive) {
          state.openLoading = false;
          renderOpen();
        }
      }
    }

    function openOrderCard(order) {
      const member = findMember(order.member_id);
      const customerText = member
        ? `会员 ${member.name}`
        : order.customer_name
          ? order.customer_name
          : '散客';
      const lines = (order.lines || []).filter((line) => line.status !== 'CANCELLED');
      const summaryLines = lines.slice(0, 4);
      const moreCount = lines.length - summaryLines.length;

      const meta = el(
        'div',
        { className: 'order-meta' },
        el('span', null, `房间 ${order.room_name || '—'}`),
        el('span', null, customerText),
        order.customer_phone ? el('span', null, order.customer_phone) : null,
        el('span', null, `开台 ${fmtTime(order.opened_at)}`),
        el('span', null, '已过 ', el('span', { className: 'elapsed', dataset: { elapsed: order.id } }, '—')),
      );

      const linesBox = el(
        'div',
        { className: 'order-lines' },
        summaryLines.map((line) =>
          el(
            'div',
            { className: 'order-line' },
            el('span', { className: 'order-line-desc' }, line.description || '—'),
            el('span', { className: 'order-line-amount' }, fmtMoney(line.preview_amount_cents)),
          ),
        ),
        moreCount > 0 ? el('div', { className: 'text-muted' }, `… 另有 ${moreCount} 条明细`) : null,
      );

      const actions = el(
        'div',
        { className: 'order-actions' },
        button('加服务', { kind: 'ghost', size: 'sm', onClick: () => openAddService(order) }),
        button('加商品', { kind: 'ghost', size: 'sm', onClick: () => openAddProduct(order) }),
        button('关闭明细', { kind: 'ghost', size: 'sm', onClick: () => openCloseLines(order) }),
        button('结算', { kind: 'primary', size: 'sm', onClick: () => openSettle(order) }),
        button('取消', { kind: 'danger', size: 'sm', onClick: () => openCancel(order) }),
      );

      return el(
        'article',
        { className: 'order-card' },
        el(
          'div',
          { className: 'order-head' },
          el('span', { className: 'order-no' }, order.order_no),
          badge('进行中', 'warn'),
          el(
            'span',
            { className: 'order-estimate', title: '按当前时刻估算' },
            fmtMoney(order.estimate ? order.estimate.total_cents : 0),
          ),
        ),
        meta,
        linesBox,
        actions,
      );
    }

    function renderOpen() {
      if (!rightBody) return;
      if (state.openLoading && !state.openLoaded) {
        rightBody.replaceChildren(
          el('div', { className: 'skeleton skeleton-line skeleton-pulse' }),
          el('div', { className: 'skeleton skeleton-line skeleton-pulse', style: { width: '80%' } }),
          el('div', { className: 'skeleton skeleton-line skeleton-pulse', style: { width: '60%' } }),
        );
        return;
      }
      if (state.openError && !state.openLoaded) {
        rightBody.replaceChildren(
          el('div', { className: 'form-error' }, state.openError),
          emptyState('无法加载进行中商单。', '重试', () => refreshOpen(true)),
        );
        return;
      }
      if (state.openOrders.length === 0) {
        rightBody.replaceChildren(
          emptyState('当前没有进行中的商单。', '刷新', () => refreshOpen(true)),
          el(
            'div',
            { className: 'field-hint', style: { textAlign: 'center' } },
            '开台成功后，商单会自动出现在这里。',
          ),
        );
        return;
      }

      const note = state.openError
        ? el('div', { className: 'form-note' }, `刷新失败：${state.openError}（显示上次数据）`)
        : null;
      rightBody.replaceChildren(
        el(
          'div',
          { className: 'spread' },
          el(
            'span',
            { className: 'text-muted' },
            `共 ${state.openOrders.length} 单 · 更新于 ${fmtTime(Date.now(), { timeOnly: true })}`,
          ),
          button('刷新', { kind: 'ghost', size: 'sm', onClick: () => refreshOpen(true) }),
        ),
        ...(note ? [note] : []),
        el('div', { className: 'order-list' }, state.openOrders.map(openOrderCard)),
      );
      updateElapsed();
    }

    function updateElapsed() {
      if (!rightBody) return;
      const now = Date.now();
      for (const node of rightBody.querySelectorAll('[data-elapsed]')) {
        const order = state.openMap.get(node.dataset.elapsed);
        if (!order) continue;
        node.textContent = fmtElapsed(now - Number(order.opened_at));
      }
    }

    /* ------------------------------------------------------ add service */

    function openAddService(order) {
      const service = state.services[0] || null;
      const row = {
        serviceId: service ? service.id : '',
        consoleId: '',
        gameId: '',
        edition: defaultEdition(service),
        controllerCount: 0,
        startAt: Date.now(),
      };
      const body = el('div', { className: 'stack' });
      const errorBox = el('div', { className: 'form-error', hidden: true });
      const preview = el('div', { className: 'field-hint' }, '金额将在追加成功后由服务器重算。');

      function renderEditor() {
        const grid = el('div', {
          className: 'form-grid',
          style: { gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))' },
        });
        for (const node of serviceFieldNodes(row, { roomId: order.room_id, onChange: renderEditor })) {
          grid.appendChild(node);
        }
        body.replaceChildren(grid, preview, errorBox);
      }
      renderEditor();

      const submitButton = button('添加服务', {
        kind: 'primary',
        onClick: async () => {
          errorBox.hidden = true;
          if (!row.serviceId) {
            errorBox.textContent = '请选择服务';
            errorBox.hidden = false;
            return;
          }
          const payload = { service_id: row.serviceId, controller_count: Number(row.controllerCount) || 0 };
          if (row.consoleId) payload.console_id = row.consoleId;
          if (row.gameId) {
            payload.game_id = row.gameId;
            if (row.edition) payload.edition = row.edition;
          }
          if (row.startAt) payload.start_at = row.startAt;
          submitButton.disabled = true;
          try {
            await api.post(`/api/orders/${order.id}/lines/service`, {
              ...payload,
              operator: getOperator(),
            });
            toast('已追加服务明细', 'success');
            dialog.close();
            await refreshOpen(false);
          } catch (error) {
            errorBox.textContent = error && error.message ? error.message : '追加服务失败';
            errorBox.hidden = false;
          } finally {
            submitButton.disabled = false;
          }
        },
      });

      const dialog = modal({
        title: `加服务 · ${order.order_no}`,
        width: 760,
        body,
        actions: [button('取消', { kind: 'ghost', onClick: () => dialog.close() }), submitButton],
      });
    }

    /* ------------------------------------------------------ add product */

    function openAddProduct(order) {
      const body = el('div', { className: 'stack' });
      const errorBox = el('div', { className: 'form-error', hidden: true });
      const select = selectControl(
        [
          { value: '', label: '请选择商品' },
          ...state.products.map((product) => ({
            value: product.id,
            label: `${product.name} · ${fmtMoney(product.price_cents)} / ${product.unit}（库存 ${product.stock_qty}）`,
          })),
        ],
        state.products[0] ? state.products[0].id : '',
        () => {},
      );
      const quantity = textControl(1, () => {}, { type: 'number', min: 1, max: 99, step: 1 });
      body.append(
        field('商品', select),
        field('数量', quantity, { hint: '1..99，库存不足时服务器返回 409' }),
        errorBox,
      );
      const submitButton = button('添加商品', {
        kind: 'primary',
        onClick: async () => {
          errorBox.hidden = true;
          if (!select.value) {
            errorBox.textContent = '请选择商品';
            errorBox.hidden = false;
            return;
          }
          const qty = Math.max(1, Math.min(99, Math.round(Number(quantity.value) || 1)));
          submitButton.disabled = true;
          try {
            await api.post(`/api/orders/${order.id}/lines/product`, {
              product_id: select.value,
              quantity: qty,
              operator: getOperator(),
            });
            toast('已追加商品明细', 'success');
            dialog.close();
            await refreshOpen(false);
          } catch (error) {
            errorBox.textContent = error && error.message ? error.message : '追加商品失败';
            errorBox.hidden = false;
          } finally {
            submitButton.disabled = false;
          }
        },
      });
      const dialog = modal({
        title: `加商品 · ${order.order_no}`,
        width: 520,
        body,
        actions: [button('取消', { kind: 'ghost', onClick: () => dialog.close() }), submitButton],
      });
    }

    /* -------------------------------------------------------- close line */

    function openCloseLines(order) {
      const openLines = (order.lines || []).filter(
        (line) => line.status === 'OPEN' && (line.kind === 'SERVICE' || line.kind === 'ROOM'),
      );
      if (openLines.length === 0) {
        toast('没有可关闭的明细（商品行创建即关闭）', 'warn');
        return;
      }

      const list = el(
        'div',
        { className: 'stack' },
        openLines.map((line) =>
          el(
            'div',
            { className: 'order-card' },
            el(
              'div',
              { className: 'spread' },
              el(
                'div',
                { className: 'stack', style: { gap: '2px' } },
                el('div', { className: 'order-no' }, line.description || '—'),
                el(
                  'div',
                  { className: 'text-muted', style: { fontSize: '12px' } },
                  `开始 ${fmtTime(line.start_at)} · 当前估算 ${fmtMinutesHuman(line.preview_billed_minutes)} / ${fmtMoney(line.preview_amount_cents)}`,
                ),
              ),
              button('关闭', {
                kind: 'ghost',
                size: 'sm',
                onClick: () => {
                  listDialog.close();
                  openCloseLineDialog(order, line);
                },
              }),
            ),
          ),
        ),
      );

      const closeAllButton = button('全部关闭', {
        kind: 'warn',
        onClick: async () => {
          const confirmed = await confirmDialog('确定关闭全部未关闭明细？关闭后仍需结算。');
          if (!confirmed) return;
          try {
            await api.post(`/api/orders/${order.id}/close`, {
              end_at: Date.now(),
              operator: getOperator(),
            });
            toast('已关闭全部明细', 'success');
            listDialog.close();
            await refreshOpen(false);
          } catch (error) {
            toast(error && error.message ? error.message : '关闭明细失败', 'error');
          }
        },
      });

      const listDialog = modal({
        title: `关闭明细 · ${order.order_no}`,
        width: 760,
        body: list,
        actions: [
          closeAllButton,
          el('span', { className: 'grow' }),
          button('取消', { kind: 'ghost', onClick: () => listDialog.close() }),
        ],
      });
    }

    function openCloseLineDialog(order, line) {
      const body = el('div', { className: 'stack' });
      const errorBox = el('div', { className: 'form-error', hidden: true });
      const endInput = el('input', {
        className: 'input',
        type: 'datetime-local',
        value: datetimeLocalValue(Date.now()),
      });
      body.append(
        el(
          'div',
          { className: 'detail-grid' },
          el(
            'div',
            { className: 'detail-item' },
            el('span', { className: 'detail-label' }, '明细'),
            el('span', { className: 'detail-value' }, line.description || '—'),
          ),
          el(
            'div',
            { className: 'detail-item' },
            el('span', { className: 'detail-label' }, '开始时间'),
            el('span', { className: 'detail-value' }, fmtTime(line.start_at)),
          ),
          el(
            'div',
            { className: 'detail-item' },
            el('span', { className: 'detail-label' }, '当前预计计费'),
            el('span', { className: 'detail-value' }, fmtMinutesHuman(line.preview_billed_minutes)),
          ),
          el(
            'div',
            { className: 'detail-item' },
            el('span', { className: 'detail-label' }, '当前预计金额'),
            el('span', { className: 'detail-value' }, fmtMoney(line.preview_amount_cents)),
          ),
        ),
        field('结束时间（默认当前）', endInput),
        el(
          'div',
          { className: 'field-hint' },
          '按结束时间由服务器重新计费；此处展示的是打开弹窗时的预计值。',
        ),
        errorBox,
      );

      const submitButton = button('确认关闭', {
        kind: 'primary',
        onClick: async () => {
          errorBox.hidden = true;
          const endAt = new Date(endInput.value).getTime();
          if (!Number.isFinite(endAt)) {
            errorBox.textContent = '请选择有效的结束时间';
            errorBox.hidden = false;
            return;
          }
          submitButton.disabled = true;
          try {
            await api.post(`/api/orders/${order.id}/lines/${line.id}/close`, {
              end_at: endAt,
              operator: getOperator(),
            });
            toast('明细已关闭', 'success');
            dialog.close();
            await refreshOpen(false);
          } catch (error) {
            errorBox.textContent = error && error.message ? error.message : '关闭明细失败';
            errorBox.hidden = false;
          } finally {
            submitButton.disabled = false;
          }
        },
      });

      const dialog = modal({
        title: `关闭明细 · ${order.order_no}`,
        width: 600,
        body,
        actions: [button('取消', { kind: 'ghost', onClick: () => dialog.close() }), submitButton],
      });
    }

    /* ------------------------------------------------------------ settle */

    async function openSettle(order) {
      let detail = order;
      try {
        detail = await api.get(`/api/orders/${order.id}`);
      } catch (error) {
        toast(error && error.message ? error.message : '无法读取订单详情', 'error');
        return;
      }
      if (!alive) return;

      const subtotal = Number(detail.estimate?.subtotal_cents) || 0;
      const memberDiscount = Number(detail.estimate?.discount_cents) || 0;
      const member = findMember(detail.member_id);
      const memberName = detail.member_name || (member ? member.name : '');
      const lines = (detail.lines || []).filter((line) => line.status !== 'CANCELLED');

      let method = 'CASH';
      let paidEdited = false;

      const summary = el('div', { className: 'summary' });
      const manualInput = el('input', {
        className: 'input',
        type: 'number',
        min: '0',
        step: '0.01',
        value: '0.00',
      });
      const totalValue = el('span', { className: 'summary-value' }, fmtMoney(subtotal - memberDiscount));
      const changeValue = el('span', { className: 'summary-value' }, fmtMoney(0));
      const paidInput = el('input', {
        className: 'input',
        type: 'number',
        min: '0',
        step: '0.01',
      });
      const methodSelect = selectControl(PAYMENT_METHODS, method, (value) => {
        method = value;
        paidEdited = false;
        updateMemberPicker();
        recompute();
      });
      const errorBox = el('div', { className: 'form-error', hidden: true });

      let storedMemberSelect = null;
      const storedMemberWrap = el('div', { className: 'field', hidden: true });
      if (!detail.member_id) {
        storedMemberSelect = selectControl(
          [{ value: '', label: '请选择储值会员' }, ...state.members.map((item) => ({
            value: item.id,
            label: `${item.name} · 余额 ${fmtMoney(item.balance_cents)}`,
          }))],
          '',
          () => recompute(),
        );
        storedMemberWrap.append(
          el('label', { className: 'field-label' }, '储值支付会员'),
          storedMemberSelect,
        );
      }
      function updateMemberPicker() {
        storedMemberWrap.hidden = method !== 'STORED_VALUE' || Boolean(detail.member_id);
      }

      const linesTable = el('div', { className: 'table-wrap' });
      const table = el('table', { className: 'data-table' });
      table.appendChild(
        el(
          'thead',
          null,
          el(
            'tr',
            null,
            el('th', null, '项目'),
            el('th', { className: 'num' }, '时长'),
            el('th', { className: 'num' }, '计费'),
            el('th', { className: 'num' }, '金额'),
          ),
        ),
      );
      const tbody = el('tbody');
      for (const line of lines) {
        tbody.appendChild(
          el(
            'tr',
            null,
            el('td', null, line.description || '—'),
            el('td', { className: 'num' }, fmtDuration(line.duration_minutes)),
            el('td', { className: 'num' }, fmtMinutesHuman(line.preview_billed_minutes)),
            el('td', { className: 'num' }, fmtMoney(line.preview_amount_cents)),
          ),
        );
      }
      table.appendChild(tbody);
      linesTable.appendChild(table);

      function readCents(input) {
        const value = Number(input.value);
        return Number.isFinite(value) ? Math.max(0, Math.round(value * 100)) : 0;
      }

      function currentManualCents() {
        return Math.min(readCents(manualInput), Math.max(0, subtotal - memberDiscount));
      }

      function currentTotal() {
        return Math.max(0, subtotal - memberDiscount - currentManualCents());
      }

      function recompute() {
        const total = currentTotal();
        totalValue.textContent = fmtMoney(total);
        if (method !== 'CASH') {
          paidInput.disabled = true;
          paidInput.value = (total / 100).toFixed(2);
        } else {
          paidInput.disabled = false;
          if (!paidEdited) paidInput.value = (total / 100).toFixed(2);
        }
        const paid = method === 'CASH' ? readCents(paidInput) : total;
        const change = method === 'CASH' ? Math.max(0, paid - total) : 0;
        changeValue.textContent = fmtMoney(change);
      }

      paidInput.addEventListener('input', () => {
        paidEdited = true;
        recompute();
      });
      manualInput.addEventListener('input', () => {
        if (readCents(manualInput) > Math.max(0, subtotal - memberDiscount)) {
          errorBox.textContent = '手动优惠不能超过折扣后小计';
          errorBox.hidden = false;
        } else {
          errorBox.hidden = true;
        }
        recompute();
      });

      summary.append(
        el(
          'div',
          { className: 'summary-row' },
          el('span', { className: 'summary-label' }, '小计'),
          el('span', { className: 'summary-value' }, fmtMoney(subtotal)),
        ),
        el(
          'div',
          { className: 'summary-row' },
          el(
            'span',
            { className: 'summary-label' },
            memberName ? `会员折扣（${memberName}）` : '会员折扣',
            member ? ` ${memberDiscountText(member.discount_permille)}` : '',
          ),
          el(
            'span',
            { className: 'summary-value' },
            memberDiscount > 0 ? `-${fmtMoney(memberDiscount)}` : fmtMoney(0),
          ),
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

      const settleGrid = el(
        'div',
        { className: 'settle-grid' },
        field('支付方式', methodSelect),
        storedMemberWrap,
      );

      const body = el(
        'div',
        { className: 'stack' },
        linesTable,
        summary,
        settleGrid,
        el(
          'div',
          { className: 'field-hint' },
          '确认结算会先关闭所有未关闭明细，再按服务器金额收款；储值支付会写入会员流水。',
        ),
        errorBox,
      );

      const confirmButton = button('确认结算', {
        kind: 'primary',
        onClick: async () => {
          errorBox.hidden = true;
          const manual = readCents(manualInput);
          if (manual + memberDiscount > subtotal) {
            errorBox.textContent = '手动优惠不能超过折扣后小计';
            errorBox.hidden = false;
            return;
          }
          const total = Math.max(0, subtotal - memberDiscount - manual);
          let paid = total;
          if (method === 'CASH') {
            paid = readCents(paidInput);
            if (paid < total) {
              errorBox.textContent = '现金实收不能小于应收';
              errorBox.hidden = false;
              return;
            }
          }
          const payload = {
            payment_method: method,
            manual_discount_cents: manual,
            operator: getOperator(),
          };
          if (method === 'CASH') payload.paid_cents = paid;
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
            toast(
              change > 0 ? `结算成功，找零 ${fmtMoney(change)}` : '结算成功',
              'success',
            );
            dialog.close();
            await refreshOpen(false);
          } catch (error) {
            errorBox.textContent = error && error.message ? error.message : '结算失败';
            errorBox.hidden = false;
          } finally {
            confirmButton.disabled = false;
          }
        },
      });

      const dialog = modal({
        title: `结算 · ${detail.order_no}`,
        width: 780,
        body,
        actions: [
          button('取消', { kind: 'ghost', onClick: () => dialog.close() }),
          confirmButton,
        ],
      });
      updateMemberPicker();
      recompute();
    }

    /* ------------------------------------------------------------ cancel */

    async function openCancel(order) {
      const confirmed = await confirmDialog(
        `确定取消商单 ${order.order_no}？取消后不可恢复，库存与主机将自动释放。`,
        { danger: true },
      );
      if (!confirmed || !alive) return;
      openForm({
        title: `取消商单 ${order.order_no}`,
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
          await api.post(`/api/orders/${order.id}/cancel`, {
            reason: values.reason,
            operator: getOperator(),
          });
          if (alive) {
            toast('商单已取消', 'success');
            await refreshOpen(false);
          }
        },
      });
    }

    /* -------------------------------------------------------------- init */

    function renderLoadError(error) {
      const message = error && error.message ? error.message : '无法加载前台基础数据';
      root.replaceChildren(
        head,
        card({
          title: '前台数据加载失败',
          subtitle: '需要房间、服务、主机、商品等基础数据后才能开台。',
          body: el(
            'div',
            { className: 'stack' },
            el('div', { className: 'form-error' }, message),
            emptyState('请确认服务已启动后重试。', '重试', () => init()),
          ),
        }),
      );
    }

    function startTimers() {
      if (timersStarted) return;
      timersStarted = true;
      pollTimer = setInterval(() => refreshOpen(false), 10000);
      tickTimer = setInterval(updateElapsed, 1000);
    }

    async function init() {
      try {
        await loadMasterData();
        if (!alive) return;
        state.form = createDefaultForm();
        root.replaceChildren(
          head,
          el(
            'div',
            { className: 'front-layout' },
            leftCard,
            rightCard,
          ),
          el(
            'div',
            { className: 'form-note' },
            '提示：所有金额以服务器实时计算结果为准；开台须勾选“已提示未成年人规则/已成年”。',
          ),
        );
        renderForm();
        renderOpen();
        scheduleQuote();
        await refreshOpen(true);
        startTimers();
      } catch (error) {
        if (alive) renderLoadError(error);
      }
    }

    await init();

    return () => {
      alive = false;
      if (quoteTimer !== null) clearTimeout(quoteTimer);
      if (pollTimer !== null) clearInterval(pollTimer);
      if (tickTimer !== null) clearInterval(tickTimer);
      quoteTimer = null;
      pollTimer = null;
      tickTimer = null;
    };
  },
};
