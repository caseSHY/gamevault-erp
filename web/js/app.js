/**
 * SPA 壳（spec §4）：
 * - 侧栏 7 导航 + 操作人（localStorage `gv.operator`）；
 * - 顶栏页面标题 / 营业日 / 刷新 / 在线离线；
 * - hash 路由动态 import 页面模块；模块缺失显示“页面模块未安装：<name>”，
 *   mount 抛错显示错误卡片+重试；任何失败都不白屏。
 */
import { api, getOperator, setOperator } from './api.js';
import { card, el, emptyState, toast } from './ui.js';

const ROUTES = [
  { hash: '#/', name: 'dashboard', label: '看板', icon: '▦' },
  { hash: '#/front', name: 'front', label: '前台', icon: '▣' },
  { hash: '#/orders', name: 'orders', label: '营业记录', icon: '≡' },
  { hash: '#/admin', name: 'admin', label: '基础数据', icon: '▤' },
  { hash: '#/inventory', name: 'inventory', label: '库存设备', icon: '▥' },
  { hash: '#/members', name: 'members', label: '会员', icon: '♟' },
  { hash: '#/finance', name: 'finance', label: '财务', icon: '¥' },
];

const state = {
  token: 0,
  cleanup: null,
  meta: null,
  businessDate: null,
};

const app = document.getElementById('app');
let titleNode = null;
let businessDayNode = null;
let statusNode = null;
let statusTextNode = null;
let contentNode = null;
const navNodes = new Map();

function localBusinessDate() {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function setStatus(mode, label) {
  if (!statusNode || !statusTextNode) return;
  statusNode.className = `status-pill ${mode}`;
  statusTextNode.textContent = label;
}

function buildSidebar() {
  const operatorInput = el('input', {
    className: 'operator-input',
    id: 'gv-operator',
    type: 'text',
    maxlength: '40',
    value: getOperator(),
    placeholder: '操作人',
    'aria-label': '当前操作人',
  });
  operatorInput.addEventListener('change', () => {
    const saved = setOperator(operatorInput.value);
    operatorInput.value = saved;
    toast(`操作人已切换为 ${saved}`, 'success');
  });

  const nav = el('nav', { className: 'nav', 'aria-label': '主导航' });
  for (const route of ROUTES) {
    const item = el(
      'a',
      {
        className: 'nav-item',
        href: route.hash,
        dataset: { route: route.name },
        title: route.label,
      },
      el('span', { className: 'nav-icon', 'aria-hidden': 'true' }, route.icon),
      el('span', { className: 'nav-label' }, route.label),
    );
    navNodes.set(route.name, item);
    nav.appendChild(item);
  }

  return el(
    'aside',
    { className: 'sidebar' },
    el(
      'div',
      { className: 'brand' },
      el('div', { className: 'brand-mark' }, 'GV'),
      el(
        'div',
        { className: 'brand-text' },
        el('div', { className: 'brand-name' }, 'GameVault'),
        el('div', { className: 'brand-sub' }, '电玩店 ERP'),
      ),
    ),
    nav,
    el(
      'div',
      { className: 'sidebar-footer' },
      el('label', { className: 'operator-label', for: 'gv-operator' }, '操作人'),
      operatorInput,
    ),
  );
}

function buildTopbar() {
  titleNode = el('h1', { className: 'page-title' }, '看板');
  businessDayNode = el('span', { className: 'business-day' }, '营业日 —');
  statusTextNode = el('span', { className: 'status-text' }, '门店：连接中…');
  statusNode = el(
    'span',
    { className: 'status-pill' },
    el('span', { className: 'status-dot', 'aria-hidden': 'true' }),
    statusTextNode,
  );

  const refreshButton = el(
    'button',
    {
      type: 'button',
      className: 'btn btn-ghost btn-sm',
      onClick: () => refreshAll(),
    },
    '刷新',
  );

  return el(
    'header',
    { className: 'topbar' },
    el('div', null, titleNode, el('div', { className: 'topbar-meta' }, businessDayNode, statusNode)),
    el('div', { className: 'topbar-actions' }, refreshButton),
  );
}

function buildSkeleton() {
  const grid = el('div', { className: 'kpi-grid' });
  for (let index = 0; index < 4; index += 1) {
    grid.appendChild(el('div', { className: 'skeleton skeleton-card skeleton-pulse' }));
  }
  return el(
    'div',
    { className: 'page' },
    grid,
    el(
      'div',
      { className: 'card' },
      el(
        'div',
        { className: 'card-body' },
        el('div', { className: 'skeleton skeleton-line skeleton-pulse' }),
        el('div', { className: 'skeleton skeleton-line skeleton-pulse' }),
        el('div', { className: 'skeleton skeleton-line skeleton-pulse', style: { width: '60%' } }),
      ),
    ),
  );
}

function updateNavActive(routeName) {
  for (const [name, node] of navNodes) {
    node.classList.toggle('active', name === routeName);
  }
}

function renderModuleMissing(route) {
  titleNode.textContent = route.label;
  document.title = `${route.label} · GameVault`;
  contentNode.replaceChildren(
    el(
      'div',
      { className: 'page' },
      card({
        title: `页面模块未安装：${route.name}`,
        subtitle: `路由 ${route.hash}（${route.label}）尚未安装到当前版本。`,
        body: emptyState(
          '该页面由其他交付节点提供，当前版本没有安装它的模块文件。侧栏与其它页面仍可正常使用。',
          '重新尝试加载',
          () => navigate(),
        ),
      }),
    ),
  );
}

function renderMountError(route, error) {
  contentNode.replaceChildren(
    el(
      'div',
      { className: 'page' },
      card({
        title: '页面加载失败',
        subtitle: `路由 ${route.hash}（${route.label}）`,
        body: el(
          'div',
          { className: 'stack' },
          el(
            'div',
            { className: 'form-error' },
            error && error.message ? error.message : '页面渲染时发生未知错误',
          ),
          emptyState('页面渲染出错，可重试或切换到其它页面。', '重试', () => navigate()),
        ),
      }),
    ),
  );
}

function renderNotFound(hash) {
  titleNode.textContent = '页面不存在';
  document.title = '页面不存在 · GameVault';
  contentNode.replaceChildren(
    el(
      'div',
      { className: 'page' },
      card({
        title: '页面不存在',
        subtitle: `无法识别的路由：${hash}`,
        body: emptyState('请从左侧导航选择页面。', '返回看板', () => {
          window.location.hash = '#/';
        }),
      }),
    ),
  );
}

function closePageModals() {
  for (const overlay of document.querySelectorAll('.modal-overlay')) {
    if (typeof overlay.close === 'function') {
      try {
        overlay.close();
      } catch {
        overlay.remove();
      }
    } else {
      overlay.remove();
    }
  }
  document.body.classList.remove('modal-open');
}

async function navigate() {
  const token = ++state.token;
  closePageModals();
  if (typeof state.cleanup === 'function') {
    try {
      state.cleanup();
    } catch {
      /* 页面清理失败不阻塞导航 */
    }
    state.cleanup = null;
  }

  const hash = window.location.hash || '#/';
  const route = ROUTES.find((item) => item.hash === hash);
  updateNavActive(route ? route.name : null);

  if (!contentNode) return;
  contentNode.replaceChildren(buildSkeleton());
  if (!route) {
    renderNotFound(hash);
    return;
  }

  titleNode.textContent = route.label;
  document.title = `${route.label} · GameVault`;

  let pageModule;
  try {
    pageModule = await import(`./pages/${route.name}.js`);
  } catch {
    if (token === state.token) renderModuleMissing(route);
    return;
  }
  if (token !== state.token) return;

  const page = pageModule && pageModule.default;
  if (!page || typeof page.mount !== 'function') {
    renderModuleMissing(route);
    return;
  }

  if (page.title) {
    titleNode.textContent = page.title;
    document.title = `${page.title} · GameVault`;
  }

  const root = el('div', { className: 'page' });
  contentNode.replaceChildren(root);
  try {
    const cleanup = await page.mount(root);
    if (token !== state.token) {
      if (typeof cleanup === 'function') {
        try {
          cleanup();
        } catch {
          /* 已切页，忽略清理异常 */
        }
      }
      return;
    }
    state.cleanup = typeof cleanup === 'function' ? cleanup : null;
  } catch (error) {
    if (token !== state.token) return;
    console.error('[shell] 页面渲染失败：', error);
    renderMountError(route, error);
  }
}

async function loadMeta() {
  setStatus('loading', '门店：连接中…');
  try {
    const meta = await api.get('/api/meta');
    state.meta = meta;
    setStatus('online', `门店：在线${meta && meta.version ? ` · v${meta.version}` : ''}`);
  } catch {
    state.meta = null;
    setStatus('offline', '门店：离线');
  }
}

async function loadBusinessDate() {
  try {
    const dashboard = await api.get('/api/dashboard');
    state.businessDate = dashboard.business_date || localBusinessDate();
  } catch {
    state.businessDate = localBusinessDate();
  }
  if (businessDayNode) {
    businessDayNode.textContent = `营业日 ${state.businessDate || '—'}`;
  }
}

async function refreshAll() {
  await Promise.all([loadMeta(), loadBusinessDate()]);
  await navigate();
  toast('已刷新', 'info');
}

function start() {
  if (!app) return;
  const main = el('div', { className: 'main' }, buildTopbar(), null);
  contentNode = el('div', { className: 'content' });
  main.appendChild(contentNode);
  app.replaceChildren(buildSidebar(), main);

  if (!window.location.hash) {
    window.history.replaceState(null, '', '#/');
  }
  window.addEventListener('hashchange', () => {
    navigate();
  });

  navigate();
  loadMeta();
  loadBusinessDate();
}

start();
