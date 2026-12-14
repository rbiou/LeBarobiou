const parseList = (raw, fallback) => {
  if (!raw) return fallback;
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
};

const parseIntEnv = (raw, fallback) => {
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) ? n : fallback;
};

export const config = {
  dbUri: (process.env.DB_URI || '').trim(),
  dbSchema: (process.env.DB_SCHEMA || 'lebarobiou').trim(),
  dbPoolMax: parseIntEnv(process.env.DB_POOL_MAX, 2),
  dbIdleTimeoutMs: parseIntEnv(process.env.DB_IDLE_TIMEOUT_MS, 15_000),

  wuApiKey: (process.env.WU_API_KEY || '').trim(),
  wuStationId: (process.env.WU_STATION_ID || '').trim(),

  port: parseIntEnv(process.env.PORT, 3000),
  host: (process.env.HOST || '127.0.0.1').trim(),
  timezone: (process.env.STATION_TIMEZONE || 'Europe/Paris').trim(),

  corsOrigins: parseList(process.env.CORS_ORIGINS, [
    'https://rbiou.github.io',
    'http://localhost:5173',
    'http://127.0.0.1:5173',
  ]),

  cacheTtlMs: parseIntEnv(process.env.CACHE_TTL_MS, 60_000),
  rateLimitMax: parseIntEnv(process.env.RATE_LIMIT_MAX, 60),
  rateLimitWindowMs: parseIntEnv(process.env.RATE_LIMIT_WINDOW_MS, 60_000),

  enableScheduler: (process.env.ENABLE_SCHEDULER || 'true').toLowerCase() !== 'false',
};

export function assertDbConfig() {
  if (!config.dbUri) {
    throw new Error('Missing required environment variable: DB_URI');
  }
  if (!/^[a-z_][a-z0-9_]*$/i.test(config.dbSchema)) {
    throw new Error(`Invalid DB_SCHEMA identifier: ${config.dbSchema}`);
  }
}

export function assertWuConfig() {
  if (!config.wuApiKey || !config.wuStationId) {
    throw new Error('Missing required environment variables: WU_API_KEY and WU_STATION_ID');
  }
}
