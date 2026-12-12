#!/usr/bin/env node
/**
 * gamevault.ui.op@3 验收 harness（spec §8）。
 *
 * 零依赖 Node 脚本，从仓库根运行：`node test/ui/smoke.mjs`。
 * 全部通过 exit 0；任一失败 exit 1 并打印 JSON。
 *
 * 检查项（固定顺序）：
 *   syntax  — `node --check` 全部 web/js/*.js
 *   static  — index.html 资源引用、无外链/CDN/@import、无原生 alert/confirm
 *   server  — 临时 DB + seed + 空闲端口启动 server，health/meta/dashboard 均 200 & ok:true
 *   chrome  — 无头 Chrome dump-dom 校验 5 个路由 DOM（未知路由降级 + admin 自适应），
 *             截图并报告字节数；无 Chrome 则 skipped
 *   api     — 真实 id 开台 → quote → settle → 订单列表 → 日结
 *   cleanup — kill server、删除临时 DB/目录
 *
 * 未知路由 `/#/__missing__`：冻结壳对未注册的 hash 走 not-found 分支，渲染“页面不存在”；
 * “页面模块未安装”只出现在“已注册路由但页面模块文件缺失/加载失败”时。检查接受两种降级
 * 卡片之一（壳不白屏），并断言侧栏 7 个导航仍在。
 *
 * 输出：`{ok, checks:[{name,ok,detail,skipped?}], screenshot:{path,bytes}|null}`。
 */
import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  unlinkSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SCREENSHOT = '/tmp/gv-ui-smoke.png';
const TIMEZONE = 'Asia/Shanghai';
const NAV_ROUTES = [
  'dashboard',
  'front',
  'orders',
  'admin',
  'inventory',
  'members',
  'finance',
];

const results = [];
let screenshotInfo = null;

let tmpDir = null;
let dbFile = null;
let port = null;
let baseUrl = '';
let serverChild = null;
let serverStdout = '';
let serverStderr = '';

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

function errorText(error) {
  const message = error && error.message ? error.message : String(error);
  return message.length > 1200 ? `${message.slice(0, 1200)}…` : message;
}

function tail(text, limit = 1200) {
  const value = String(text ?? '').trim();
  return value.length > limit ? `…${value.slice(-limit)}` : value;
}

async function check(name, fn) {
  try {
    const detail = await fn();
    results.push({ name, ok: true, detail: detail ?? '' });
    return true;
  } catch (error) {
    results.push({ name, ok: false, detail: errorText(error) });
    return false;
  }
}

/* --------------------------------------------------------------- static */

function listJsFiles(dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...listJsFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.js')) files.push(full);
  }
  return files.sort();
}

function walkFiles(dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...walkFiles(full));
    else if (entry.isFile()) files.push(full);
  }
  return files.sort();
}

async function checkSyntax() {
  const files = listJsFiles(join(ROOT, 'web', 'js'));
  if (files.length === 0) throw new Error('web/js 下没有找到任何 .js 文件');
  const failures = [];
  for (const file of files) {
    const result = spawnSync(process.execPath, ['--check', file], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 20000,
    });
    if (result.status !== 0) {
      failures.push(`${relative(ROOT, file)}：${tail(result.stderr || result.stdout, 300)}`);
    }
  }
  if (failures.length > 0) throw new Error(`node --check 失败：\n${failures.join('\n')}`);
  return `${files.length} 个 JS 文件通过 node --check`;
}

async function checkStatic() {
  const indexHtml = readFileSync(join(ROOT, 'web', 'index.html'), 'utf8');
  const missingRefs = [];
  if (!indexHtml.includes('./css/app.css')) missingRefs.push('./css/app.css');
  if (!indexHtml.includes('./js/app.js')) missingRefs.push('./js/app.js');
  if (!indexHtml.includes('id="app"')) missingRefs.push('id="app"');
  if (missingRefs.length > 0) throw new Error(`index.html 缺少：${missingRefs.join('、')}`);

  const files = walkFiles(join(ROOT, 'web'));
  const external = [];
  const dialogs = [];
  for (const file of files) {
    const content = readFileSync(file, 'utf8');
    const name = relative(ROOT, file);
    if (/https?:\/\//.test(content)) external.push(`${name}（http/https 外链）`);
    if (/@import/.test(content)) external.push(`${name}（@import）`);
    if (/\b(alert|confirm)\s*\(/.test(content)) dialogs.push(name);
  }
  if (external.length > 0) throw new Error(`web 存在外部资源依赖：${external.join('、')}`);
  if (dialogs.length > 0) throw new Error(`web 存在原生 alert/confirm 调用：${dialogs.join('、')}`);
  return `index.html 引用正确；${files.length} 个 web 文件无 http/https、@import、原生 alert/confirm`;
}

/* --------------------------------------------------------------- server */

function freePort() {
  return new Promise((resolvePort, reject) => {
    const probe = createServer();
    probe.unref();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const found = address && typeof address === 'object' ? address.port : null;
      probe.close((error) => {
        if (error) reject(error);
        else if (!found) reject(new Error('无法获取空闲端口'));
        else resolvePort(found);
      });
    });
  });
}

async function request(method, path, body) {
  let response;
  try {
    response = await fetch(`${baseUrl}${path}`, {
      method,
      headers:
        body === undefined
          ? { Accept: 'application/json' }
          : { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
  } catch (error) {
    throw new Error(`${method} ${path} 请求失败：${errorText(error)}`);
  }
  const raw = await response.text();
  let payload = null;
  try {
    payload = JSON.parse(raw);
  } catch {
    payload = null;
  }
  if (!response.ok) {
    throw new Error(`${method} ${path} → HTTP ${response.status}：${tail(raw, 400)}`);
  }
  if (!payload || payload.ok !== true) {
    throw new Error(`${method} ${path} 响应信封不是 ok:true：${tail(raw, 400)}`);
  }
  return payload.data;
}

async function startServer() {
  const seedScript = join(ROOT, 'scripts', 'seed.js');
  if (!existsSync(seedScript)) {
    throw new Error('缺少 scripts/seed.js（请从仓库根运行，并确保 scripts/ 已检出）');
  }
  if (!existsSync(join(ROOT, 'server', 'main.js'))) {
    throw new Error('缺少 server/main.js（请从仓库根运行）');
  }

  tmpDir = mkdtempSync(join(tmpdir(), 'gv-ui-smoke-'));
  dbFile = join(tmpDir, 'smoke.db');
  const env = { ...process.env, DB_FILE: dbFile, TZ: TIMEZONE };

  const seed = spawnSync(process.execPath, [seedScript, '--reset'], {
    cwd: ROOT,
    env,
    encoding: 'utf8',
    timeout: 120000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (seed.error) throw new Error(`seed 执行失败：${errorText(seed.error)}`);
  if (seed.status !== 0) {
    throw new Error(`seed 退出码 ${seed.status}：${tail(seed.stderr || seed.stdout)}`);
  }
  if (!existsSync(dbFile)) throw new Error(`seed 未生成数据库文件：${dbFile}`);

  port = await freePort();
  baseUrl = `http://127.0.0.1:${port}`;
  serverChild = spawn(process.execPath, [join(ROOT, 'server', 'main.js')], {
    cwd: ROOT,
    env: { ...env, PORT: String(port), HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  serverChild.stdout.on('data', (chunk) => {
    serverStdout = `${serverStdout}${chunk}`.slice(-32768);
  });
  serverChild.stderr.on('data', (chunk) => {
    serverStderr = `${serverStderr}${chunk}`.slice(-32768);
  });
  serverChild.once('error', (error) => {
    serverStderr = `${serverStderr}\nspawn error: ${errorText(error)}`.slice(-32768);
  });

  const deadline = Date.now() + 30000;
  let health = null;
  while (Date.now() < deadline) {
    if (serverChild.exitCode !== null) {
      throw new Error(
        `server/main.js 提前退出（code=${serverChild.exitCode}）：${tail(serverStderr || serverStdout)}`,
      );
    }
    try {
      const response = await fetch(`${baseUrl}/api/health`, {
        signal: AbortSignal.timeout(1500),
      });
      if (response.ok) {
        const payload = await response.json();
        if (payload && payload.ok === true) {
          health = payload.data;
          break;
        }
      }
    } catch {
      /* 服务尚未就绪，继续等待 */
    }
    await sleep(150);
  }
  if (!health) {
    throw new Error(`等待 /api/health 超时：${tail(serverStderr || serverStdout)}`);
  }
  if (health.status !== 'ok') throw new Error(`/api/health status=${String(health.status)}`);

  const meta = await request('GET', '/api/meta');
  if (!meta || typeof meta !== 'object' || !meta.version) {
    throw new Error('/api/meta 缺少 version');
  }
  if (!meta.timezone) throw new Error('/api/meta 缺少 timezone');
  const dashboard = await request('GET', '/api/dashboard');
  if (!dashboard || typeof dashboard !== 'object' || !dashboard.today) {
    throw new Error('/api/dashboard 缺少 today');
  }
  return `seed + server 就绪（127.0.0.1:${port}，v${health.version}）；/api/health、/api/meta、/api/dashboard 均 200 & ok:true`;
}

/* --------------------------------------------------------------- chrome */

function runChrome(args, profileDir, timeout = 60000) {
  const result = spawnSync(CHROME, args, {
    cwd: ROOT,
    encoding: 'utf8',
    timeout,
    maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, TZ: TIMEZONE },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.error) {
    if (result.error.code === 'ETIMEDOUT') throw new Error(`Chrome 超时（>${timeout}ms）`);
    throw new Error(`Chrome 执行失败：${errorText(result.error)}`);
  }
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    profileDir,
  };
}

function chromeArgs(profileDir, extra) {
  return [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    `--user-data-dir=${profileDir}`,
    '--virtual-time-budget=8000',
    ...extra,
  ];
}

function pageErrorsFromStderr(stderr) {
  const tokens = ['Uncaught', 'TypeError', 'SyntaxError'];
  const hits = [];
  for (const rawLine of String(stderr ?? '').split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    if (!tokens.some((token) => line.includes(token))) continue;
    // 页面 console 输出：...:INFO:CONSOLE(行号)] "错误信息" —— 必须报出。
    if (/INFO:CONSOLE\(|ERROR:CONSOLE\(/.test(line)) {
      hits.push(line);
      continue;
    }
    // Chrome 自身系统日志：[pid:tid:日期:ERROR:文件] ... —— 属于 spec 允许忽略的噪声。
    if (/^\[\d+:\d+:[\d/]+:(ERROR|WARNING|INFO|VERBOSE):/.test(line)) continue;
    hits.push(line);
  }
  return hits;
}

function assertContains(label, html, needles) {
  const missing = needles.filter((needle) => !html.includes(needle));
  if (missing.length > 0) {
    throw new Error(`${label} DOM 缺少：${missing.join('、')}`);
  }
}

function assertSidebar(label, html) {
  if (!html.includes('class="sidebar"')) {
    throw new Error(`${label} DOM 缺少侧栏（壳降级失败，可能白屏）`);
  }
  const navMissing = NAV_ROUTES.filter(
    (route) => (html.match(new RegExp(`data-route="${route}"`, 'g')) ?? []).length !== 1,
  );
  if (navMissing.length > 0) {
    throw new Error(`${label} 侧栏导航缺失/重复：${navMissing.join('、')}`);
  }
}

function assertNoRuntimeErrors(label, html, stderr) {
  const domHits = ['Uncaught', 'TypeError', 'SyntaxError'].filter((token) =>
    html.includes(token),
  );
  const issues = [];
  if (domHits.length > 0) issues.push(`DOM 含 ${domHits.join('/')}`);
  if (html.includes('页面加载失败')) issues.push('DOM 出现“页面加载失败”错误卡片');
  const consoleHits = pageErrorsFromStderr(stderr);
  if (consoleHits.length > 0) issues.push(`Chrome 日志：${consoleHits.slice(0, 3).join(' | ')}`);
  if (issues.length > 0) {
    throw new Error(`${label} 存在运行时错误：${issues.join('；')}`);
  }
}

async function checkChrome(serverReady) {
  if (!serverReady) throw new Error('服务未就绪，无法执行页面检查');

  const adminInstalled = existsSync(join(ROOT, 'web', 'js', 'pages', 'admin.js'));
  const pages = [
    {
      label: '看板 /',
      path: '/',
      needles: ['今日营业额', '今日单量', '进行中', '空闲主机'],
      navRoutes: NAV_ROUTES,
    },
    {
      label: '前台 /#/front',
      path: '/#/front',
      needles: ['开台建单', '进行中', '实时报价', '加手柄数'],
    },
    {
      label: '营业记录 /#/orders',
      path: '/#/orders',
      needles: ['营业记录与交班', '筛选', '交班'],
    },
    {
      label: '未知路由 /#/__missing__',
      path: '/#/__missing__',
      // 未知 hash → 壳的 not-found 降级卡（“页面不存在”）；已注册路由模块缺失时才是
      // “页面模块未安装：<name>”。两种都算降级成功，关键是不白屏且侧栏保留。
      anyNeedles: ['页面模块未安装', '页面不存在'],
      sidebar: true,
    },
    {
      label: adminInstalled
        ? '基础数据 /#/admin（admin.js 已安装）'
        : '基础数据 /#/admin（admin.js 未安装）',
      path: '/#/admin',
      needles: adminInstalled
        ? ['店铺', '房间', '服务', '商品', '游戏']
        : ['页面模块未安装：admin'],
    },
  ];

  for (const page of pages) {
    const profile = join(
      tmpDir,
      `chrome-${page.path.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '') || 'root'}`,
    );
    const run = runChrome(chromeArgs(profile, ['--dump-dom', `${baseUrl}${page.path}`]), profile);
    if (run.status !== 0) {
      throw new Error(`${page.label} Chrome 退出码 ${run.status}：${tail(run.stderr, 500)}`);
    }
    if (!run.stdout || !run.stdout.includes('<html')) {
      throw new Error(`${page.label} Chrome 未返回 DOM`);
    }
    assertContains(page.label, run.stdout, page.needles ?? []);
    if (page.anyNeedles && !page.anyNeedles.some((needle) => run.stdout.includes(needle))) {
      throw new Error(
        `${page.label} DOM 缺少降级卡片文案：${page.anyNeedles.join(' 或 ')}`,
      );
    }
    if (page.sidebar) assertSidebar(page.label, run.stdout);
    if (page.navRoutes) {
      assertSidebar(page.label, run.stdout);
      const kpiCount = (run.stdout.match(/class="kpi kpi-[a-z]+"/g) ?? []).length;
      if (kpiCount !== 4) throw new Error(`${page.label} KPI 数量为 ${kpiCount}，期望 4`);
    }
    assertNoRuntimeErrors(page.label, run.stdout, run.stderr);
  }

  // 截图（前台页最能代表核心界面；虚拟时间让异步报价/列表渲染完成）。
  try {
    unlinkSync(SCREENSHOT);
  } catch {
    /* 不存在则忽略 */
  }
  const shotProfile = join(tmpDir, 'chrome-screenshot');
  const shot = runChrome(
    chromeArgs(shotProfile, [
      '--window-size=1440,1100',
      `--screenshot=${SCREENSHOT}`,
      `${baseUrl}/#/front`,
    ]),
    shotProfile,
  );
  if (shot.status !== 0) {
    throw new Error(`截图 Chrome 退出码 ${shot.status}：${tail(shot.stderr, 500)}`);
  }
  if (!existsSync(SCREENSHOT)) throw new Error(`截图未生成：${SCREENSHOT}`);
  const bytes = statSync(SCREENSHOT).size;
  if (bytes <= 0) throw new Error(`截图文件为空：${SCREENSHOT}`);
  const signature = readFileSync(SCREENSHOT).subarray(0, 8);
  if (!signature.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    throw new Error(`截图不是 PNG：${SCREENSHOT}`);
  }
  screenshotInfo = { path: SCREENSHOT, bytes };
  return (
    `看板/前台/营业记录/未知路由/基础数据 5 个路由 DOM 通过` +
    `（未知路由降级卡片+7 导航保留；admin.js ${adminInstalled ? '存在→Tab 文案' : '缺失→未安装提示'}）` +
    `；无运行时错误；截图 ${bytes} 字节`
  );
}

/* ------------------------------------------------------------------ api */

async function checkApi(serverReady) {
  if (!serverReady) throw new Error('服务未就绪，无法执行 API 冒烟');

  const rooms = await request('GET', '/api/rooms?status=ACTIVE');
  const services = await request('GET', '/api/services?status=ACTIVE');
  if (!Array.isArray(rooms) || rooms.length === 0) throw new Error('/api/rooms 无 ACTIVE 房间');
  if (!Array.isArray(services) || services.length === 0) {
    throw new Error('/api/services 无 ACTIVE 服务');
  }
  const room = rooms.find((item) => Number(item.hourly_price_cents) === 0) ?? rooms[0];
  const service = services[0];

  const startAt = Date.now() - 61 * 60 * 1000;
  const payload = {
    room_id: room.id,
    customer_name: '冒烟测试',
    customer_phone: '13800000000',
    adult_confirmed: true,
    operator: 'smoke',
    start_at: startAt,
    services: [
      {
        service_id: service.id,
        controller_count: 1,
        start_at: startAt,
      },
    ],
    products: [],
  };

  const quote = await request('POST', '/api/quote', payload);
  if (!quote || typeof quote.total_cents !== 'number') {
    throw new Error('/api/quote 缺少 total_cents');
  }

  const order = await request('POST', '/api/orders', payload);
  if (!order || order.status !== 'OPEN') {
    throw new Error(`/api/orders 开台失败：${JSON.stringify(order).slice(0, 300)}`);
  }

  const settled = await request('POST', `/api/orders/${encodeURIComponent(order.id)}/settle`, {
    end_at: Date.now(),
    payment_method: 'CASH',
    paid_cents: quote.total_cents,
    manual_discount_cents: 0,
    operator: 'smoke',
  });
  if (settled.status !== 'SETTLED') throw new Error(`结算后状态为 ${settled.status}`);
  if (
    settled.subtotal_cents !== quote.subtotal_cents ||
    settled.total_cents !== quote.total_cents
  ) {
    throw new Error(
      `quote 与 settle 金额不一致：quote=${quote.subtotal_cents}/${quote.total_cents}，` +
        `settle=${settled.subtotal_cents}/${settled.total_cents}`,
    );
  }
  if (settled.paid_cents !== quote.total_cents || settled.change_cents !== 0) {
    throw new Error(
      `现金实收/找零异常：paid=${settled.paid_cents} change=${settled.change_cents}`,
    );
  }

  const meta = await request('GET', '/api/meta');
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: meta.timezone || TIMEZONE,
  }).format(new Date());

  const list = await request(
    'GET',
    `/api/orders?from=${encodeURIComponent(today)}&to=${encodeURIComponent(today)}`,
  );
  const found = Array.isArray(list.items)
    ? list.items.find((item) => item.id === order.id && item.status === 'SETTLED')
    : null;
  if (!found) {
    throw new Error(`/api/orders?from=${today}&to=${today} 未包含已结算单 ${order.order_no}`);
  }

  const daily = await request('GET', `/api/finance/daily?date=${encodeURIComponent(today)}`);
  if (!(Number(daily.revenue_cents) > 0)) {
    throw new Error(`/api/finance/daily?date=${today} 收入为 ${daily.revenue_cents}`);
  }

  return (
    `quote=settle=${quote.total_cents} 分（小计 ${quote.subtotal_cents}）；` +
    `订单 ${order.order_no} 已 CASH 结算；日结收入 ${daily.revenue_cents} 分 / ${daily.orders} 单`
  );
}

/* --------------------------------------------------------------- cleanup */

function emergencyCleanup() {
  try {
    if (serverChild && serverChild.exitCode === null) serverChild.kill('SIGKILL');
  } catch {
    /* 忽略 */
  }
  try {
    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    /* 忽略 */
  }
}

async function waitExit(child, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) return true;
    await sleep(100);
  }
  return child.exitCode !== null || child.signalCode !== null;
}

async function cleanup() {
  const notes = [];
  if (serverChild) {
    if (serverChild.exitCode === null && serverChild.signalCode === null) {
      serverChild.kill('SIGTERM');
      let exited = await waitExit(serverChild, 5000);
      if (!exited) {
        serverChild.kill('SIGKILL');
        exited = await waitExit(serverChild, 2000);
      }
      if (!exited) throw new Error('server 进程无法结束（SIGTERM/SIGKILL 均失败）');
      notes.push('server 已停止');
    } else {
      notes.push('server 已退出');
    }
    serverChild = null;
  } else {
    notes.push('server 未启动');
  }

  if (tmpDir) {
    rmSync(tmpDir, { recursive: true, force: true });
    if (existsSync(tmpDir)) throw new Error(`临时目录未清理：${tmpDir}`);
    notes.push('临时 DB 与 Chrome profile 已删除');
    tmpDir = null;
    dbFile = null;
  } else {
    notes.push('无临时目录');
  }
  return notes.join('；');
}

/* ----------------------------------------------------------------- main */

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    emergencyCleanup();
    process.exit(signal === 'SIGINT' ? 130 : 143);
  });
}

async function main() {
  await check('syntax', checkSyntax);
  await check('static', checkStatic);

  const serverReady = await check('server', startServer);

  if (!existsSync(CHROME)) {
    results.push({
      name: 'chrome',
      ok: true,
      skipped: true,
      detail: `Chrome 不存在（${CHROME}），页面检查已跳过`,
    });
  } else {
    await check('chrome', () => checkChrome(serverReady));
  }

  await check('api', () => checkApi(serverReady));

  try {
    const detail = await cleanup();
    results.push({ name: 'cleanup', ok: true, detail });
  } catch (error) {
    results.push({ name: 'cleanup', ok: false, detail: errorText(error) });
    emergencyCleanup();
  }

  const ok = results.length > 0 && results.every((item) => item.ok !== false);
  console.log(JSON.stringify({ ok, checks: results, screenshot: screenshotInfo }, null, 2));
  process.exit(ok ? 0 : 1);
}

main().catch(async (error) => {
  results.push({ name: 'harness', ok: false, detail: errorText(error) });
  try {
    results.push({ name: 'cleanup', ok: true, detail: await cleanup() });
  } catch (cleanupError) {
    results.push({ name: 'cleanup', ok: false, detail: errorText(cleanupError) });
  }
  console.log(
    JSON.stringify({ ok: false, checks: results, screenshot: screenshotInfo }, null, 2),
  );
  process.exit(1);
});
