/**
 * 运行时配置：端口、数据库文件、时区、静态根与版本。
 * 版本号只从 package.json 读取，避免多字面量漂移。
 */
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

/**
 * 读取配置（纯函数，不产生副作用）。
 * @param {Record<string, string | undefined>} [env] 默认 process.env，测试可注入
 */
export function loadConfig(env = process.env) {
  return {
    port: Number(env.PORT ?? 5180),
    dbFile: env.DB_FILE ?? 'data/gamevault.db',
    timezone: env.TZ ?? 'Asia/Shanghai',
    webRoot: new URL('../web/', import.meta.url).pathname,
    appName: 'GameVault 电玩店 ERP',
    appVersion: pkg.version,
  };
}
