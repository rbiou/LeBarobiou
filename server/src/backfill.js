import { config, assertDbConfig, assertWuConfig } from './config.js';
import { runMigrations, getPool, closePool } from './db.js';
import { syncHistoryDay, syncToday, syncCurrent } from './collector.js';
import { getLocalDateKey } from './wuClient.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function parseArgs(argv) {
  const args = {
    from: '2025-07-19',
    to: null,
    delayMs: 2200,
    force: false,
  };
  for (const a of argv) {
    if (a.startsWith('--from=')) args.from = a.slice('--from='.length);
    else if (a.startsWith('--to=')) args.to = a.slice('--to='.length);
    else if (a.startsWith('--delay-ms=')) args.delayMs = Number(a.slice('--delay-ms='.length)) || 2200;
    else if (a === '--force') args.force = true;
  }
  return args;
}

function enumerateDays(fromIso, toIso) {
  const days = [];
  const cur = new Date(`${fromIso}T12:00:00Z`);
  const end = new Date(`${toIso}T12:00:00Z`);
  while (cur <= end) {
    days.push(cur.toISOString().slice(0, 10));
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return days;
}

async function getExistingDayCounts() {
  const pool = getPool();
  const s = config.dbSchema;
  const res = await pool.query(
    `
    SELECT (slot_at AT TIME ZONE $2)::date AS local_day, COUNT(*)::int AS cnt
    FROM ${s}.observations
    WHERE station_id = $1
    GROUP BY 1
    `,
    [config.wuStationId, config.timezone],
  );
  const map = new Map();
  for (const row of res.rows) {
    const dayStr =
      row.local_day instanceof Date
        ? row.local_day.toISOString().slice(0, 10)
        : String(row.local_day).slice(0, 10);
    map.set(dayStr, row.cnt);
  }
  return map;
}

async function main() {
  assertDbConfig();
  assertWuConfig();
  await runMigrations();

  const args = parseArgs(process.argv.slice(2));
  const todayStr = getLocalDateKey(new Date(), config.timezone);
  const toStr = args.to || todayStr;

  const allDays = enumerateDays(args.from, toStr);
  const existingCounts = args.force ? new Map() : await getExistingDayCounts();

  // Always refresh today via all/1day + current at the end; backfill past days via history/all
  const pastDays = allDays.filter((d) => d < todayStr);
  const pending = pastDays.filter((d) => args.force || (existingCounts.get(d) || 0) < 200);

  console.log(
    `[backfill] Range ${args.from}..${toStr}: ${pastDays.length} past days total, ${pending.length} to fetch (${pastDays.length - pending.length} already populated), delay=${args.delayMs}ms`,
  );

  let fetchedDays = 0;
  let emptyDays = 0;
  let failedDays = 0;
  let totalRows = 0;

  for (let i = 0; i < pending.length; i++) {
    const day = pending[i];
    const ymd = day.replace(/-/g, '');
    try {
      const count = await syncHistoryDay(ymd, { updateLastSynced: false });
      fetchedDays++;
      totalRows += count;
      if (count === 0) emptyDays++;

      if ((i + 1) % 20 === 0 || i + 1 === pending.length) {
        console.log(
          `[backfill] Progress ${i + 1}/${pending.length} (last=${day}, rows=${count}, totalRows=${totalRows}, emptyDays=${emptyDays}, failed=${failedDays})`,
        );
      }
    } catch (err) {
      failedDays++;
      console.error(`[backfill] Error on ${day}: ${err.message}`);
    }

    if (i + 1 < pending.length) {
      await sleep(args.delayMs);
    }
  }

  console.log('[backfill] Syncing today (/all/1day) and live (/current)...');
  const nToday = await syncToday();
  const nCurr = await syncCurrent();
  totalRows += nToday + nCurr;

  console.log(
    `[backfill] Finished! fetchedDays=${fetchedDays}, emptyDays=${emptyDays}, failedDays=${failedDays}, totalRowsUpserted=${totalRows}`,
  );
}

main()
  .catch((err) => {
    console.error('[backfill] Fatal error:', err.message);
    process.exitCode = 1;
  })
  .finally(() => closePool());
