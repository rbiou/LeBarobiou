import { config, assertDbConfig } from './config.js';
import { runMigrations, closePool } from './db.js';

async function main() {
  assertDbConfig();
  console.log(`[migrate] Applying migrations to schema "${config.dbSchema}"...`);
  await runMigrations();
  console.log('[migrate] Done.');
}

main()
  .catch((err) => {
    console.error('[migrate] Failed:', err.message);
    process.exitCode = 1;
  })
  .finally(() => closePool());
