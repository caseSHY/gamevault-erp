/**
 * GameVault API 客户端（spec §2）。
 *
 * - 统一解析服务端信封 `{ok:true,data}` / `{ok:false,error:{code,message}}`；
 * - 非 2xx 或 ok:false → Error(message)，并带 `err.code`（服务端错误码）/`err.status`；
 * - 网络错误 → “无法连接服务器，请确认 npm start 正在运行”；
 * - 操作人只放在业务 payload 的 `operator` 字段（服务端由 body.operator 推导 actor）。
 *   不使用 X-Operator 头：HTTP 头只允许 ISO-8859-1，中文操作人会令浏览器 fetch 直接抛错。
 */

const DEFAULT_OPERATOR = '店长';
const OPERATOR_KEY = 'gv.operator';

/** localStorage 可能被隐私模式禁用，读写都吞掉异常。 */
function readStorage(key) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key, value) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* 忽略：操作人仍有内存默认值 */
  }
}

/** 当前操作人（默认“店长”）。 */
export function getOperator() {
  const stored = readStorage(OPERATOR_KEY);
  const name = stored === null ? '' : String(stored).trim();
  return name || DEFAULT_OPERATOR;
}

/** 持久化当前操作人，返回实际生效的值。 */
export function setOperator(name) {
  const value = String(name ?? '').trim() || DEFAULT_OPERATOR;
  writeStorage(OPERATOR_KEY, value);
  return value;
}

/** 查询对象 → `?a=1&b=2`（空值跳过）。 */
function buildQuery(query) {
  if (query === undefined || query === null) return '';
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue;
    params.set(key, String(value));
  }
  const text = params.toString();
  return text ? `?${text}` : '';
}

/**
 * 底层请求。
 * @param {string} method
 * @param {string} path
 * @param {{query?:object, body?:unknown, headers?:object}} [options]
 */
async function request(method, path, options = {}) {
  const { query, body, headers } = options;
  const url = `${path}${buildQuery(query)}`;
  const requestHeaders = {
    Accept: 'application/json',
    ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    ...(headers ?? {}),
  };

  let response;
  try {
    response = await fetch(url, {
      method,
      headers: requestHeaders,
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin',
    });
  } catch {
    const error = new Error('无法连接服务器，请确认 npm start 正在运行');
    error.code = 'E_NETWORK';
    throw error;
  }

  let payload = null;
  const contentType = response.headers.get('content-type') ?? '';
  if (contentType.includes('application/json')) {
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
  }

  if (!response.ok || (payload !== null && payload.ok === false)) {
    const info = payload && payload.error ? payload.error : {};
    const error = new Error(info.message || `请求失败（HTTP ${response.status}）`);
    error.code = info.code || `E_HTTP_${response.status}`;
    error.status = response.status;
    if (info.details !== undefined) error.details = info.details;
    throw error;
  }

  if (payload !== null && payload.ok === true) return payload.data;
  return payload;
}

/** 默认 GET 直通；`api.post(...)` 等挂在函数对象上（spec 冻结签名）。 */
export function api(path, options = {}) {
  return request('GET', path, options);
}

api.get = (path, query) => request('GET', path, { query });
api.post = (path, body) => request('POST', path, { body });
api.put = (path, body) => request('PUT', path, { body });
api.patch = (path, body) => request('PATCH', path, { body });
api.del = (path) => request('DELETE', path);
api.quote = (payload) => request('POST', '/api/quote', { body: payload });
api.request = request;

export default api;
