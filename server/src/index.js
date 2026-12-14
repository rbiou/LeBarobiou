import { config, assertDbConfig, assertWuConfig } from './config.js';
import { runMigrations, closePool } from './db.js';
import { buildApi } from './api.js';
import { startScheduler } from './collector.js';

async function main() {
  assertDbConfig();
  assertWuConfig();

  console.log(`[server] Running migrations on schema "${config.dbSchema}"...`);
  await runMigrations();
  console.log('[server] Migrations complete.');

  const { app, cache } = buildApi();

  let stopScheduler = null;
  if (config.enableScheduler) {
    stopScheduler = startScheduler({
      onSynced: () => cache.clear(),
      logger: app.log,
    });
    console.log('[server] CRON collector started (5m /current, 30m /all/1day, 00:10 /history/all).');
  }

  await app.listen({ port: config.port, host: config.host });
  console.log(`[server] API listening on http://${config.host}:${config.port}`);

  const shutdown = async (signal) => {
    console.log(`[server] Received ${signal}, shutting down...`);
    try {
      stopScheduler?.();
      await app.close();
      await closePool();
    } finally {
      process.exit(0);
    }
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('[server] Fatal startup error:', err);
  process.exit(1);
});
