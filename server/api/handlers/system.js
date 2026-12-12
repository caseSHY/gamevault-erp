/**
 * 系统域：健康检查、元信息、看板、审计查询。
 * 只读，不产生审计。
 */
import { loadConfig } from '../../config.js';
import { getSchemaVersion } from '../../db/index.js';
import { listAudit } from '../../db/repos/audit.js';
import { dashboard } from '../../services/reports.js';
import { optionalInt, optionalStr } from '../util.js';

export function routes(db) {
  const config = loadConfig();
  const host = process.env.HOST ?? config.host ?? '127.0.0.1';

  return [
    {
      method: 'GET',
      path: '/api/health',
      handler: () => ({ status: 'ok', now: Date.now(), version: config.appVersion }),
    },
    {
      method: 'GET',
      path: '/api/meta',
      handler: () => ({
        name: config.appName,
        version: config.appVersion,
        schema_version: getSchemaVersion(db),
        timezone: config.timezone,
        host,
        port: config.port,
      }),
    },
    {
      method: 'GET',
      path: '/api/dashboard',
      handler: () => dashboard(db),
    },
    {
      method: 'GET',
      path: '/api/audit',
      handler: ({ query }) => ({
        items: listAudit(db, {
          limit: optionalInt(query.limit, 'limit', { min: 1 }),
          entity: optionalStr(query.entity, 'entity', { max: 40 }),
          action: optionalStr(query.action, 'action', { max: 60 }),
        }),
      }),
    },
  ];
}
