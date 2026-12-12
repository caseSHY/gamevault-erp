/**
 * 看板页（spec §5）：4 KPI + 本月经营利润 + 低库存 + 快捷入口，15s 自动刷新。
 * 数据只来自 GET /api/dashboard；不在前端重算金额。
 */
import { api } from '../api.js';
import {
  badge,
  button,
  card,
  el,
  emptyState,
  fmtMoney,
  fmtTime,
  kpi,
  pageHeader,
} from '../ui.js';

const REFRESH_MS = 15000;

const EDITION_LABELS = { PHYSICAL: '实体', DIGITAL: '数字' };

export default {
  title: '看板',
  async mount(root) {
    let alive = true;
    let timer = null;
    let data = null;
    let lastError = '';
    let loading = false;

    const lastUpdated = el('span', { className: 'text-muted' }, '尚未刷新');
    const refreshButton = button('刷新', {
      kind: 'ghost',
      size: 'sm',
      onClick: () => load(true),
    });
    const head = pageHeader({
      title: '今日经营概览',
      subtitle: el(
        'p',
        null,
        '数据来自经营看板接口，每 15 秒自动刷新。',
        el('span', { className: 'nowrap' }, ' 最后更新：'),
        lastUpdated,
      ),
      actions: refreshButton,
    });
    const body = el('div', { className: 'stack' });
    root.replaceChildren(head, body);

    body.replaceChildren(
      (() => {
        const grid = el('div', { className: 'kpi-grid' });
        for (let index = 0; index < 4; index += 1) {
          grid.appendChild(el('div', { className: 'skeleton skeleton-card skeleton-pulse' }));
        }
        return grid;
      })(),
    );

    function renderError(message) {
      body.replaceChildren(
        card({
          title: '看板数据加载失败',
          subtitle: '服务不可用时页面保持可操作，请检查服务后重试。',
          body: el(
            'div',
            { className: 'stack' },
            el('div', { className: 'form-error' }, message || '无法加载看板数据'),
            emptyState('暂无数据可展示。', '重试', () => load(true)),
          ),
        }),
      );
    }

    function renderLowStock(lowStock) {
      const games = Array.isArray(lowStock?.games) ? lowStock.games : [];
      const products = Array.isArray(lowStock?.products) ? lowStock.products : [];
      if (games.length === 0 && products.length === 0) {
        return emptyState('当前没有低库存游戏或商品。', '查看库存设备', () => {
          window.location.hash = '#/inventory';
        });
      }
      const blocks = [];
      if (games.length > 0) {
        blocks.push(
          el(
            'div',
            { className: 'stack' },
            el('div', { className: 'section-title' }, `低库存游戏 · ${games.length}`),
            el(
              'div',
              { className: 'order-lines' },
              games.map((game) =>
                el(
                  'div',
                  { className: 'order-line' },
                  el(
                    'span',
                    { className: 'order-line-desc' },
                    `${game.title}（${EDITION_LABELS[game.edition] || game.edition || '—'}）`,
                  ),
                  el(
                    'span',
                    { className: 'order-line-amount' },
                    badge(`可用 ${game.available_qty}`, game.available_qty <= 0 ? 'danger' : 'warn'),
                  ),
                ),
              ),
            ),
          ),
        );
      }
      if (products.length > 0) {
        blocks.push(
          el(
            'div',
            { className: 'stack' },
            el('div', { className: 'section-title' }, `低库存商品 · ${products.length}`),
            el(
              'div',
              { className: 'order-lines' },
              products.map((product) =>
                el(
                  'div',
                  { className: 'order-line' },
                  el('span', { className: 'order-line-desc' }, product.name),
                  el(
                    'span',
                    { className: 'order-line-amount' },
                    badge(`库存 ${product.stock_qty}`, product.stock_qty <= 0 ? 'danger' : 'warn'),
                  ),
                ),
              ),
            ),
          ),
        );
      }
      return el('div', { className: 'stack' }, blocks);
    }

    function render(dashboard) {
      const today = dashboard.today || {};
      const open = dashboard.open || {};
      const consoles = dashboard.consoles || {};
      const month = dashboard.month || {};
      const store = dashboard.store || {};
      const revenue = Number(today.revenue_cents) || 0;
      const orders = Number(today.orders) || 0;

      const kpiGrid = el(
        'div',
        { className: 'kpi-grid' },
        kpi({
          label: '今日营业额',
          value: fmtMoney(revenue),
          hint: `服务 ${today.service_hours ?? 0} 小时 · ${orders} 单`,
          tone: 'brand',
        }),
        kpi({
          label: '今日单量',
          value: `${orders} 单`,
          hint: orders > 0 ? `平均单额 ${fmtMoney(Math.round(revenue / orders))}` : '今日还没有结算单',
          tone: 'ok',
        }),
        kpi({
          label: '进行中',
          value: `${open.orders ?? 0} 单`,
          hint: `${open.sessions ?? 0} 场服务未关闭`,
          tone: 'warn',
        }),
        kpi({
          label: '空闲主机',
          value: `${consoles.available ?? 0}/${consoles.total ?? 0}`,
          hint: `使用中 ${consoles.in_use ?? 0} · 维护 ${consoles.maintenance ?? 0}`,
          tone: (consoles.available ?? 0) > 0 ? 'ok' : 'danger',
        }),
      );

      const profit = Number(month.operating_profit_cents) || 0;
      const monthCard = card({
        title: '本月经营利润',
        subtitle: `${month.from || '—'} ~ ${month.to || '—'} · 收入 ${fmtMoney(month.revenue_cents)}`,
        actions: el('a', { href: '#/finance' }, '查看财务 →'),
        body: el(
          'div',
          { className: 'stack' },
          el(
            'div',
            { className: `kpi-value ${profit < 0 ? 'negative' : 'positive'}` },
            fmtMoney(profit),
          ),
          el(
            'div',
            { className: 'text-muted' },
            profit < 0 ? '本月支出高于收入（含折旧、摊销与费用）。' : '本月收入覆盖成本与费用。',
          ),
        ),
      });

      const lowStockCard = card({
        title: '低库存提醒',
        subtitle: '游戏可用 ≤ 1 或 商品库存 ≤ 5',
        actions: el('a', { href: '#/inventory' }, '库存设备 →'),
        body: renderLowStock(dashboard.low_stock),
      });

      const shortcuts = [
        { href: '#/front', title: '前台开台', desc: '选房间/主机/服务/商品，实时报价' },
        { href: '#/orders', title: '营业记录', desc: '筛选订单、查看计费明细与交班' },
        { href: '#/finance', title: '财务', desc: '期间利润、收入构成与费用' },
        { href: '#/members', title: '会员', desc: '充值、退款与储值流水' },
      ];
      const shortcutCard = card({
        title: '快捷操作',
        subtitle: store.name ? `${store.name} · 营业日 ${dashboard.business_date || '—'}` : undefined,
        body: el(
          'div',
          { className: 'grid grid-2' },
          shortcuts.map((shortcut) =>
            el(
              'a',
              { className: 'order-card', href: shortcut.href, style: { textDecoration: 'none' } },
              el('div', { className: 'order-no' }, shortcut.title),
              el('div', { className: 'text-muted', style: { fontSize: '12px' } }, shortcut.desc),
            ),
          ),
        ),
      });

      return el(
        'div',
        { className: 'stack' },
        kpiGrid,
        el('div', { className: 'grid grid-2' }, monthCard, lowStockCard),
        shortcutCard,
      );
    }

    async function load(manual = false) {
      if (!alive || loading) return;
      loading = true;
      refreshButton.disabled = true;
      try {
        const dashboard = await api.get('/api/dashboard');
        if (!alive) return;
        data = dashboard;
        lastError = '';
        body.replaceChildren(render(dashboard));
        lastUpdated.textContent = fmtTime(Date.now());
      } catch (error) {
        if (!alive) return;
        const message = error && error.message ? error.message : '无法加载看板数据';
        if (data) {
          if (message !== lastError) {
            lastError = message;
            const note = el('div', { className: 'form-note' }, `刷新失败：${message}（显示上次数据）`);
            body.prepend(note);
          }
        } else {
          renderError(message);
        }
        if (manual) {
          lastUpdated.textContent = fmtTime(Date.now());
        }
      } finally {
        loading = false;
        if (alive) refreshButton.disabled = false;
      }
    }

    await load(false);
    timer = setInterval(() => load(false), REFRESH_MS);

    return () => {
      alive = false;
      if (timer !== null) clearInterval(timer);
      timer = null;
    };
  },
};
