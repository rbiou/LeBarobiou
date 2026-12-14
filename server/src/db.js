import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { config, assertDbConfig } from './config.js';

const { Pool } = pg;
const __dirname = path.dirname(fileURLToPath(import.meta.url));

let pool = null;

function shouldUseSsl(uri) {
  try {
    const u = new URL(uri);
    const sslmode = u.searchParams.get('sslmode');
    if (sslmode === 'disable') return false;
    const host = u.hostname || '';
    if (host === 'localhost' || host === '127.0.0.1') return false;
    return true;
  } catch {
    return false;
  }
}

export function getPool() {
  if (pool) return pool;
  assertDbConfig();

  const useSsl = shouldUseSsl(config.dbUri);
  pool = new Pool({
    connectionString: config.dbUri,
    max: config.dbPoolMax,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    ssl: useSsl ? { rejectUnauthorized: false } : false,
  });

  pool.on('error', (err) => {
    console.error('[db] Unexpected idle client error:', err.message);
  });

  return pool;
}

export async function closePool() {
  if (pool) {
    const p = pool;
    pool = null;
    await p.end();
  }
}

export async function runMigrations() {
  const p = getPool();
  const migrationsDir = path.resolve(__dirname, '../migrations');
  const entries = (await fs.readdir(migrationsDir))
    .filter((f) => f.endsWith('.sql'))
    .sort();

  for (const filename of entries) {
    const sqlPath = path.join(migrationsDir, filename);
    const rawSql = await fs.readFile(sqlPath, 'utf8');
    // Allow custom DB_SCHEMA if overridden from default 'lebarobiou'
    const sql =
      config.dbSchema === 'lebarobiou'
        ? rawSql
        : rawSql.replace(/\blebarobiou\b/g, config.dbSchema);
    await p.query(sql);
  }
}
