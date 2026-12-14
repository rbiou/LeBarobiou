import { assertDbConfig, assertWuConfig } from './config.js';
import { runMigrations, closePool } from './db.js';
import { syncToday, syncCurrent } from './collector.js';

async function main() {
  assertDbConfig();
  assertWuConfig();
  await runMigrations();

  const nToday = await syncToday();
  const nCurrent = await syncCurrent();
  console.log(`[sync] Completed: all/1day=${nToday} rows, current=${nCurrent} row`);
}

main()
  .catch((err) => {
    console.error('[sync] Failed:', err.message);
    process.exitCode = 1;
  })
  .finally(() => closePool());
