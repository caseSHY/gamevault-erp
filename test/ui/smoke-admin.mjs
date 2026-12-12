#!/usr/bin/env node
/**
 * gamevault.ui.admin@1 验收 harness（spec Internal：`test/ui/smoke-admin.mjs`）。
 *
 * 零依赖 Node 脚本，从仓库根运行：`node test/ui/smoke-admin.mjs`。
 * 全部通过 exit 0；任一失败 exit 1 并打印 JSON。
 *
 * 检查项（固定顺序）：
 *   syntax  — `node --check` 4 个后台页面模块
 *   server  — 临时 DB + scripts/seed.js --reset + 空闲端口启动 server，等 /api/health
 *   chrome  — 无头 Chrome dump-dom 校验 #/admin、#/inventory、#/members、#/finance
 *             的 spec 关键词与运行时错误；截图 /tmp/gv-ui-admin-smoke.png；无 Chrome 则 skipped
 *   api     — 房间 CRUD、商品入库、会员充值+流水、费用→利润变化、主机绑定/解绑、
 *             游戏库存 adjust+movements、一致性接口
 *   cleanup — kill server、删除临时 DB/目录
 *
 * 稀疏检出说明：GAF 节点 worktree 只检出 web/server/test/ui/docs，不含 scripts/；
 * 若找不到 scripts/seed.js，本脚本会从 `HEAD:scripts/seed.js` 把种子脚本物化到临时目录
 * （用 server 符号链接保持相对 import 可用）。在完整检出中始终直接使用 scripts/seed.js。
 *
 * 输出：`{ok, checks:[{name,ok,detail,skipped?}], screenshot:{path,bytes}|null}`。
 */
import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SCREENSHOT = '/tmp/gv-ui-admin-smoke.png';
const TIMEZONE = 'Asia/Shanghai';

const PAGE_MODULES = [
  'web/js/pages/admin.js',
  'web/js/pages/inventory.js',
  'web/js/pages/members.js',
  'web/js/pages/finance.js',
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

/* --------------------------------------------------------------- syntax */

async function checkSyntax() {
  const failures = [];
  for (const relPath of PAGE_MODULES) {
    const file = join(ROOT, relPath);
    if (!existsSync(file)) {
      failures.push(`${relPath}：文件不存在`);
      continue;
    }
    const result = spawnSync(process.execPath, ['--check', file], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 20000,
    });
    if (result.status !== 0) {
      failures.push(`${relPath}：${tail(result.stderr || result.stdout, 400)}`);
    }
  }
  if (failures.length > 0) throw new Error(`node --check 失败：\n${failures.join('\n')}`);
  return `${PAGE_MODULES.length} 个页面模块通过 node --check`;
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

/**
 * 返回可执行的 seed 脚本路径。
 * 完整检出直接使用 scripts/seed.js；稀疏 worktree 从 git HEAD 物化到临时目录。
 */
function resolveSeedScript() {
  const direct = join(ROOT, 'scripts', 'seed.js');
  if (existsSync(direct)) return direct;

  const git = spawnSync('git', ['-C', ROOT, 'show', 'HEAD:scripts/seed.js'], {
    encoding: 'utf8',
    timeout: 30000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (git.error || git.status !== 0 || !git.stdout) {
    throw new Error(
      `缺少 scripts/seed.js，且无法从 git HEAD 读取：${
        git.error ? errorText(git.error) : tail(git.stderr, 400)
      }`,
    );
  }

  // seed.js 用 `../server/*` 相对 import：把脚本放在 <tmp>/seedroot/ 下，
  // 并在 <tmp>/server 建立指向仓库 server 的符号链接。
  const stage = join(tmpDir, 'seedroot');
  mkdirSync(stage, { recursive: true });
  const staged = join(stage, 'seed.mjs');
  writeFileSync(staged, git.stdout, 'utf8');
  symlinkSync(join(ROOT, 'server'), join(tmpDir, 'server'), 'dir');
  return staged;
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
  if (!existsSync(join(ROOT, 'server', 'main.js'))) {
    throw new Error('缺少 server/main.js（请从仓库根运行）');
  }

  tmpDir = mkdtempSync(join(tmpdir(), 'gv-ui-admin-'));
  dbFile = join(tmpDir, 'smoke-admin.db');
  const seedScript = resolveSeedScript();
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
  if (!meta || !meta.version) throw new Error('/api/meta 缺少 version');
  if (!meta.timezone) throw new Error('/api/meta 缺少 timezone');
  return `seed + server 就绪（127.0.0.1:${port}，v${health.version}）；/api/health 200 & ok:true`;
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
    // Chrome 自身系统日志：[pid:tid:日期:ERROR:文件] ... —— 系统噪声，忽略。
    if (/^\[\d+:\d+:[\d/]+:(ERROR|WARNING|INFO|VERBOSE):/.test(line)) continue;
    hits.push(line);
  }
  return hits;
}

function assertContains(label, html, needles) {
  const missing = needles.filter((needle) => !html.includes(needle));
  if (missing.length > 0) throw new Error(`${label} DOM 缺少：${missing.join('、')}`);
}

function assertNoRuntimeErrors(label, html, stderr) {
  const issues = [];
  const domHits = ['Uncaught', 'TypeError', 'SyntaxError'].filter((token) => html.includes(token));
  if (domHits.length > 0) issues.push(`DOM 含 ${domHits.join('/')}`);
  if (html.includes('页面加载失败')) issues.push('DOM 出现“页面加载失败”错误卡片');
  if (html.includes('页面模块未安装')) issues.push('DOM 出现“页面模块未安装”');
  const consoleHits = pageErrorsFromStderr(stderr);
  if (consoleHits.length > 0) issues.push(`Chrome 日志：${consoleHits.slice(0, 3).join(' | ')}`);
  if (issues.length > 0) throw new Error(`${label} 存在运行时错误：${issues.join('；')}`);
}

const CHROME_PAGES = [
  {
    label: '基础数据 /#/admin',
    path: '/#/admin',
    needles: ['店铺', '房间', '服务', '商品', '游戏', '保存店铺'],
  },
  {
    label: '库存设备 /#/inventory',
    path: '/#/inventory',
    needles: ['游戏库存', '主机', '游戏账号', '库存一致性', '一键对账'],
  },
  {
    label: '会员 /#/members',
    path: '/#/members',
    needles: ['会员', '充值', '余额', '累计充值'],
  },
  {
    label: '财务 /#/finance',
    path: '/#/finance',
    needles: ['收入', '毛利', '经营利润', '费用', '成本明细'],
  },
];

async function checkChrome(serverReady) {
  if (!serverReady) throw new Error('服务未就绪，无法执行页面检查');

  for (const page of CHROME_PAGES) {
    const profile = join(
      tmpDir,
      `chrome-${page.path.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '')}`,
    );
    const run = runChrome(chromeArgs(profile, ['--dump-dom', `${baseUrl}${page.path}`]), profile);
    if (run.status !== 0) {
      throw new Error(`${page.label} Chrome 退出码 ${run.status}：${tail(run.stderr, 500)}`);
    }
    if (!run.stdout || !run.stdout.includes('<html')) {
      throw new Error(`${page.label} Chrome 未返回 DOM`);
    }
    assertContains(page.label, run.stdout, page.needles);
    assertNoRuntimeErrors(page.label, run.stdout, run.stderr);
  }

  // 截图：基础数据页最能代表后台表格/表单。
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
      `${baseUrl}/#/admin`,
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
  return `4 个后台路由 DOM 关键词通过；无运行时错误；截图 ${bytes} 字节`;
}

/* ------------------------------------------------------------------ api */

function businessToday() {
  const text = new Intl.DateTimeFormat('en-CA', { timeZone: TIMEZONE }).format(new Date());
  return text;
}

async function checkApi(serverReady) {
  if (!serverReady) throw new Error('服务未就绪，无法执行 API 冒烟');
  const suffix = Date.now().toString(36);
  const notes = [];

  /* 1. 房间：创建 → 更新 → 删除 */
  const room = await request('POST', '/api/rooms', {
    name: `冒烟房间-${suffix}`,
    room_type: 'PRIVATE_2',
    capacity: 2,
    hourly_price_cents: 3000,
    status: 'ACTIVE',
    operator: 'smoke-admin',
  });
  if (!room.id) throw new Error('POST /api/rooms 未返回 id');
  const updatedRoom = await request('PUT', `/api/rooms/${room.id}`, {
    hourly_price_cents: 3500,
    operator: 'smoke-admin',
  });
  if (Number(updatedRoom.hourly_price_cents) !== 3500) {
    throw new Error(`房间更新失败：hourly_price_cents=${updatedRoom.hourly_price_cents}`);
  }
  const deletedRoom = await request('DELETE', `/api/rooms/${room.id}`, {
    operator: 'smoke-admin',
  });
  if (!deletedRoom.deleted) throw new Error('DELETE /api/rooms/:id 未返回 deleted:true');
  const roomsAfter = await request('GET', '/api/rooms');
  if (roomsAfter.some((item) => item.id === room.id)) {
    throw new Error('房间删除后仍出现在 /api/rooms');
  }
  notes.push('房间 创建→更新→删除');

  /* 2. 商品：创建 → 入库 */
  const product = await request('POST', '/api/products', {
    name: `冒烟商品-${suffix}`,
    category: 'DRINK',
    price_cents: 500,
    cost_cents: 200,
    stock_qty: 10,
    unit: '瓶',
    operator: 'smoke-admin',
  });
  const stocked = await request('POST', `/api/products/${product.id}/stock`, {
    delta: 5,
    note: '冒烟入库',
    operator: 'smoke-admin',
  });
  if (Number(stocked.stock_qty) !== 15) {
    throw new Error(`商品入库后 stock_qty=${stocked.stock_qty}（期望 15）`);
  }
  notes.push('商品 创建→入库 10+5=15');

  /* 3. 会员：创建 → 充值 → 流水 */
  const member = await request('POST', '/api/members', {
    name: `冒烟会员-${suffix}`,
    phone: `139${String(Date.now()).slice(-8)}`,
    level: 'GOLD',
    discount_permille: 950,
    operator: 'smoke-admin',
  });
  const recharge = await request('POST', `/api/members/${member.id}/recharge`, {
    amount_cents: 10000,
    method: 'CASH',
    note: '冒烟充值',
    operator: 'smoke-admin',
  });
  if (Number(recharge.member.balance_cents) !== 10000) {
    throw new Error(`充值后余额=${recharge.member.balance_cents}（期望 10000）`);
  }
  const txns = await request('GET', `/api/members/${member.id}/transactions?limit=100`);
  if (!Array.isArray(txns) || txns.length < 1 || txns[0].kind !== 'RECHARGE') {
    throw new Error('会员充值后未查到 RECHARGE 流水');
  }
  notes.push('会员 创建→充值 100 元→流水可见');

  /* 4. 费用：新增后利润接口金额变化 */
  const today = businessToday();
  const monthStart = `${today.slice(0, 7)}-01`;
  const profitQuery = `?from=${encodeURIComponent(monthStart)}&to=${encodeURIComponent(today)}`;
  const beforeProfit = await request('GET', `/api/finance/profit${profitQuery}`);
  const expense = await request('POST', '/api/expenses', {
    expense_date: today,
    category: 'OTHER',
    amount_cents: 12345,
    note: '冒烟费用',
    operator: 'smoke-admin',
  });
  if (!expense.id) throw new Error('POST /api/expenses 未返回 id');
  const afterProfit = await request('GET', `/api/finance/profit${profitQuery}`);
  const expenseDelta = Number(afterProfit.expense_cents) - Number(beforeProfit.expense_cents);
  if (expenseDelta !== 12345) {
    throw new Error(`费用新增后 expense_cents 变化=${expenseDelta}（期望 12345）`);
  }
  const profitDelta =
    Number(beforeProfit.operating_profit_cents) - Number(afterProfit.operating_profit_cents);
  if (profitDelta !== 12345) {
    throw new Error(`费用新增后经营利润变化=${profitDelta}（期望减少 12345）`);
  }
  notes.push(`费用 新增→利润表 expense +${expenseDelta}、经营利润 -${profitDelta}`);

  /* 5. 主机：绑定 → 可玩游戏 → 解绑 */
  const consoles = await request('GET', '/api/consoles');
  const accounts = await request('GET', '/api/accounts');
  if (!Array.isArray(consoles) || consoles.length === 0) throw new Error('/api/consoles 无数据');
  if (!Array.isArray(accounts) || accounts.length === 0) throw new Error('/api/accounts 无数据');
  const targetConsole = consoles.find((item) => item.code === 'PS5-04') || consoles[0];
  const targetAccount = accounts.find((item) => item.status === 'ACTIVE') || accounts[0];
  const binding = await request(
    'POST',
    `/api/consoles/${targetConsole.id}/bind-account`,
    { account_id: targetAccount.id, note: '冒烟绑定', operator: 'smoke-admin' },
  );
  if (!binding || Number(binding.active) !== 1) {
    throw new Error('主机绑定未返回 active=1 的绑定记录');
  }
  const playable = await request('GET', `/api/consoles/${targetConsole.id}/games`);
  if (!Array.isArray(playable)) throw new Error('GET /api/consoles/:id/games 未返回数组');
  const unbound = await request('POST', `/api/consoles/${targetConsole.id}/unbind`, {
    operator: 'smoke-admin',
  });
  if (!unbound || !unbound.unbound) throw new Error('主机解绑未返回 unbound:true');
  const playableAfter = await request('GET', `/api/consoles/${targetConsole.id}/games`);
  if (playableAfter.length !== 0) {
    throw new Error(`解绑后仍返回 ${playableAfter.length} 个可玩游戏`);
  }
  notes.push(
    `主机 ${targetConsole.code} 绑定→可玩 ${playable.length} 个→解绑→可玩 0 个`,
  );

  /* 6. 游戏库存：adjust → movements → 还原 */
  const stocks = await request('GET', '/api/game-stock');
  if (!Array.isArray(stocks) || stocks.length === 0) throw new Error('/api/game-stock 无数据');
  const stock = stocks.find((item) => item.edition === 'PHYSICAL') || stocks[0];
  const beforeTotal = Number(stock.total_qty);
  const adjusted = await request(
    'POST',
    `/api/game-stock/${stock.id}/adjust`,
    { delta: 1, field: 'total', note: '冒烟盘点', operator: 'smoke-admin' },
  );
  if (Number(adjusted.total_qty) !== beforeTotal + 1) {
    throw new Error(`库存调整后 total_qty=${adjusted.total_qty}（期望 ${beforeTotal + 1}）`);
  }
  const movements = await request('GET', `/api/game-stock/${stock.id}/movements`);
  if (!Array.isArray(movements) || movements.length === 0) {
    throw new Error('库存调整后未生成 stock_movement 流水');
  }
  if (movements[0].note !== '冒烟盘点') {
    throw new Error(`库存流水首条 note=${movements[0].note}（期望“冒烟盘点”）`);
  }
  const restored = await request(
    'POST',
    `/api/game-stock/${stock.id}/adjust`,
    { delta: -1, field: 'total', note: '冒烟盘点还原', operator: 'smoke-admin' },
  );
  if (Number(restored.total_qty) !== beforeTotal) {
    throw new Error(`库存还原后 total_qty=${restored.total_qty}（期望 ${beforeTotal}）`);
  }
  notes.push(`游戏库存 ${stock.title} adjust +1→流水→-1 还原`);

  /* 7. 一致性接口 */
  const consistency = await request('GET', '/api/inventory/consistency');
  if (!Array.isArray(consistency.items) || typeof consistency.consistent !== 'boolean') {
    throw new Error('GET /api/inventory/consistency 结构不符（items/consistent）');
  }
  notes.push(`一致性 items=${consistency.items.length}、consistent=${consistency.consistent}`);

  return notes.join('；');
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
  console.log(JSON.stringify({ ok: false, checks: results, screenshot: screenshotInfo }, null, 2));
  process.exit(1);
});
