import cron from 'node-cron';
import { config } from './config.js';
import { getPool } from './db.js';
import {
  fetchWuCurrent,
  fetchWuToday,
  fetchWuHistoryDay,
  getLocalDateKey,
  formatYMD,
} from './wuClient.js';

const schema = () => config.dbSchema;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const INSERT_COLUMNS = [
  'station_id',
  'slot_at',
  'observed_at',
  'obs_time_local',
  'epoch',
  'qc_status',
  'temp',
  'temp_high',
  'temp_low',
  'dew_point',
  'dew_point_high',
  'dew_point_low',
  'heat_index',
  'heat_index_high',
  'heat_index_low',
  'wind_chill',
  'wind_chill_high',
  'wind_chill_low',
  'humidity',
  'humidity_high',
  'humidity_low',
  'pressure',
  'pressure_min',
  'pressure_max',
  'pressure_trend',
  'wind_speed',
  'wind_speed_high',
  'wind_speed_low',
  'wind_gust',
  'wind_gust_high',
  'wind_gust_low',
  'wind_dir',
  'precip_rate',
  'precip_total',
  'precip_delta',
  'solar_radiation',
  'uv',
  'source',
  'extra',
];

function prepareBatch(observations, previousSlot = null) {
  const bySlot = new Map();
  for (const obs of observations) {
    const key = obs.slotAt.getTime();
    const existing = bySlot.get(key);
    if (!existing || obs.observedAt >= existing.observedAt) {
      bySlot.set(key, obs);
    }
  }

  const sorted = Array.from(bySlot.values()).sort((a, b) => a.slotAt - b.slotAt);
  let prevTotal = previousSlot?.precipTotal ?? null;
  let prevDateKey = previousSlot?.slotAt
    ? getLocalDateKey(previousSlot.slotAt, config.timezone)
    : null;

  for (const obs of sorted) {
    const dateKey = getLocalDateKey(obs.slotAt, config.timezone);
    const total = obs.precipTotal;
    if (total != null) {
      if (prevTotal == null || dateKey !== prevDateKey || total < prevTotal) {
        obs.precipDelta = Math.max(Math.round(total * 1000) / 1000, 0);
      } else {
        obs.precipDelta = Math.max(Math.round((total - prevTotal) * 1000) / 1000, 0);
      }
      prevTotal = total;
      prevDateKey = dateKey;
    } else {
      obs.precipDelta = 0;
    }
  }

  return sorted;
}

async function upsertStation(client, meta, firstObsAt, updateLastSynced = true) {
  const s = schema();
  await client.query(
    `
    INSERT INTO ${s}.stations (
      station_id, neighborhood, country, software_type,
      lat, lon, elevation, timezone, realtime_frequency,
      first_observed_at, last_synced_at, updated_at
    )
    VALUES ($1, $2, $3, $4, $5, $6, $7, COALESCE($8, $9), $10, $11, $12, NOW())
    ON CONFLICT (station_id) DO UPDATE SET
      neighborhood       = COALESCE(EXCLUDED.neighborhood, ${s}.stations.neighborhood),
      country            = COALESCE(EXCLUDED.country, ${s}.stations.country),
      software_type      = COALESCE(EXCLUDED.software_type, ${s}.stations.software_type),
      lat                = COALESCE(EXCLUDED.lat, ${s}.stations.lat),
      lon                = COALESCE(EXCLUDED.lon, ${s}.stations.lon),
      elevation          = COALESCE(EXCLUDED.elevation, ${s}.stations.elevation),
      timezone           = COALESCE(EXCLUDED.timezone, ${s}.stations.timezone),
      realtime_frequency = COALESCE(EXCLUDED.realtime_frequency, ${s}.stations.realtime_frequency),
      first_observed_at  = LEAST(COALESCE(${s}.stations.first_observed_at, EXCLUDED.first_observed_at), EXCLUDED.first_observed_at),
      last_synced_at     = CASE
        WHEN $13::boolean THEN GREATEST(COALESCE(${s}.stations.last_synced_at, EXCLUDED.last_synced_at), EXCLUDED.last_synced_at)
        ELSE ${s}.stations.last_synced_at
      END,
      updated_at         = NOW()
    `,
    [
      meta.stationId,
      meta.neighborhood,
      meta.country,
      meta.softwareType,
      meta.lat,
      meta.lon,
      meta.elevation,
      meta.timezone,
      config.timezone,
      meta.realtimeFrequency,
      firstObsAt,
      updateLastSynced ? new Date() : null,
      updateLastSynced,
    ],
  );
}

async function getPreviousSlot(client, stationId, beforeSlotAt) {
  const s = schema();
  const res = await client.query(
    `
    SELECT slot_at, precip_total
    FROM ${s}.observations
    WHERE station_id = $1 AND slot_at < $2
    ORDER BY slot_at DESC
    LIMIT 1
    `,
    [stationId, beforeSlotAt],
  );
  if (!res.rows.length) return null;
  return {
    slotAt: new Date(res.rows[0].slot_at),
    precipTotal: res.rows[0].precip_total != null ? Number(res.rows[0].precip_total) : null,
  };
}

export async function saveObservations(observations, { updateLastSynced = true } = {}) {
  if (!observations || observations.length === 0) return 0;

  const pool = getPool();
  const client = await pool.connect();
  const s = schema();
  const tbl = `${s}.observations`;

  try {
    await client.query('BEGIN');

    const earliest = observations.reduce((min, o) => (o.slotAt < min.slotAt ? o : min), observations[0]);
    const prevSlot = await getPreviousSlot(client, earliest.stationId, earliest.slotAt);
    const prepared = prepareBatch(observations, prevSlot);

    const meta = prepared.reduce(
      (acc, o) => ({
        stationId: acc.stationId || o.stationMeta.stationId,
        neighborhood: acc.neighborhood || o.stationMeta.neighborhood,
        country: acc.country || o.stationMeta.country,
        softwareType: acc.softwareType || o.stationMeta.softwareType,
        lat: acc.lat ?? o.stationMeta.lat,
        lon: acc.lon ?? o.stationMeta.lon,
        elevation: acc.elevation ?? o.stationMeta.elevation,
        timezone: acc.timezone || o.stationMeta.timezone,
        realtimeFrequency: acc.realtimeFrequency ?? o.stationMeta.realtimeFrequency,
      }),
      { stationId: prepared[0].stationId },
    );

    await upsertStation(client, meta, prepared[0].observedAt, updateLastSynced);

    const colsCount = INSERT_COLUMNS.length;
    const chunkSize = 50;

    for (let i = 0; i < prepared.length; i += chunkSize) {
      const chunk = prepared.slice(i, i + chunkSize);
      const values = [];
      const placeholders = [];

      chunk.forEach((o, idx) => {
        const base = idx * colsCount;
        const p = Array.from({ length: colsCount }, (_, c) => `$${base + c + 1}`).join(', ');
        placeholders.push(`(${p})`);
        values.push(
          o.stationId,
          o.slotAt,
          o.observedAt,
          o.obsTimeLocal,
          o.epoch,
          o.qcStatus,
          o.temp,
          o.tempHigh,
          o.tempLow,
          o.dewPoint,
          o.dewPointHigh,
          o.dewPointLow,
          o.heatIndex,
          o.heatIndexHigh,
          o.heatIndexLow,
          o.windChill,
          o.windChillHigh,
          o.windChillLow,
          o.humidity,
          o.humidityHigh,
          o.humidityLow,
          o.pressure,
          o.pressureMin,
          o.pressureMax,
          o.pressureTrend,
          o.windSpeed,
          o.windSpeedHigh,
          o.windSpeedLow,
          o.windGust,
          o.windGustHigh,
          o.windGustLow,
          o.windDir,
          o.precipRate,
          o.precipTotal,
          o.precipDelta,
          o.solarRadiation,
          o.uv,
          o.source,
          o.extra ? JSON.stringify(o.extra) : null,
        );
      });

      await client.query(
        `
        INSERT INTO ${tbl} (${INSERT_COLUMNS.join(', ')})
        VALUES ${placeholders.join(', ')}
        ON CONFLICT (station_id, slot_at) DO UPDATE SET
          observed_at     = GREATEST(${tbl}.observed_at, EXCLUDED.observed_at),
          obs_time_local  = COALESCE(EXCLUDED.obs_time_local, ${tbl}.obs_time_local),
          epoch           = GREATEST(COALESCE(${tbl}.epoch, 0), COALESCE(EXCLUDED.epoch, 0)),
          qc_status       = COALESCE(EXCLUDED.qc_status, ${tbl}.qc_status),
          temp            = COALESCE(EXCLUDED.temp, ${tbl}.temp),
          temp_high       = COALESCE(EXCLUDED.temp_high, ${tbl}.temp_high),
          temp_low        = COALESCE(EXCLUDED.temp_low, ${tbl}.temp_low),
          dew_point       = COALESCE(EXCLUDED.dew_point, ${tbl}.dew_point),
          dew_point_high  = COALESCE(EXCLUDED.dew_point_high, ${tbl}.dew_point_high),
          dew_point_low   = COALESCE(EXCLUDED.dew_point_low, ${tbl}.dew_point_low),
          heat_index      = COALESCE(EXCLUDED.heat_index, ${tbl}.heat_index),
          heat_index_high = COALESCE(EXCLUDED.heat_index_high, ${tbl}.heat_index_high),
          heat_index_low  = COALESCE(EXCLUDED.heat_index_low, ${tbl}.heat_index_low),
          wind_chill      = COALESCE(EXCLUDED.wind_chill, ${tbl}.wind_chill),
          wind_chill_high = COALESCE(EXCLUDED.wind_chill_high, ${tbl}.wind_chill_high),
          wind_chill_low  = COALESCE(EXCLUDED.wind_chill_low, ${tbl}.wind_chill_low),
          humidity        = COALESCE(EXCLUDED.humidity, ${tbl}.humidity),
          humidity_high   = COALESCE(EXCLUDED.humidity_high, ${tbl}.humidity_high),
          humidity_low    = COALESCE(EXCLUDED.humidity_low, ${tbl}.humidity_low),
          pressure        = COALESCE(EXCLUDED.pressure, ${tbl}.pressure),
          pressure_min    = COALESCE(EXCLUDED.pressure_min, ${tbl}.pressure_min),
          pressure_max    = COALESCE(EXCLUDED.pressure_max, ${tbl}.pressure_max),
          pressure_trend  = COALESCE(EXCLUDED.pressure_trend, ${tbl}.pressure_trend),
          wind_speed      = COALESCE(EXCLUDED.wind_speed, ${tbl}.wind_speed),
          wind_speed_high = COALESCE(EXCLUDED.wind_speed_high, ${tbl}.wind_speed_high),
          wind_speed_low  = COALESCE(EXCLUDED.wind_speed_low, ${tbl}.wind_speed_low),
          wind_gust       = COALESCE(EXCLUDED.wind_gust, ${tbl}.wind_gust),
          wind_gust_high  = COALESCE(EXCLUDED.wind_gust_high, ${tbl}.wind_gust_high),
          wind_gust_low   = COALESCE(EXCLUDED.wind_gust_low, ${tbl}.wind_gust_low),
          wind_dir        = COALESCE(EXCLUDED.wind_dir, ${tbl}.wind_dir),
          precip_rate     = COALESCE(EXCLUDED.precip_rate, ${tbl}.precip_rate),
          precip_total    = COALESCE(EXCLUDED.precip_total, ${tbl}.precip_total),
          precip_delta    = COALESCE(EXCLUDED.precip_delta, ${tbl}.precip_delta),
          solar_radiation = COALESCE(EXCLUDED.solar_radiation, ${tbl}.solar_radiation),
          uv              = COALESCE(EXCLUDED.uv, ${tbl}.uv),
          source          = CASE
            WHEN ${tbl}.source = 'wu_history_all' AND EXCLUDED.source = 'wu_current' THEN ${tbl}.source
            WHEN ${tbl}.source = 'wu_1day' AND EXCLUDED.source = 'wu_current' THEN ${tbl}.source
            ELSE EXCLUDED.source
          END,
          extra           = COALESCE(EXCLUDED.extra, ${tbl}.extra),
          updated_at      = NOW()
        `,
        values,
      );
    }

    await client.query('COMMIT');
    return prepared.length;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function syncCurrent({ onSynced } = {}) {
  const obs = await fetchWuCurrent();
  const count = await saveObservations(obs, { updateLastSynced: true });
  if (onSynced) onSynced();
  return count;
}

export async function syncToday({ onSynced } = {}) {
  const obs = await fetchWuToday();
  const count = await saveObservations(obs, { updateLastSynced: true });
  if (onSynced) onSynced();
  return count;
}

export async function syncHistoryDay(ymd, { updateLastSynced = false, onSynced } = {}) {
  const obs = await fetchWuHistoryDay(ymd);
  const count = await saveObservations(obs, { updateLastSynced });
  if (onSynced) onSynced();
  return count;
}

/**
 * Checks the age of the latest observation in DB and fills any multi-hour / multi-day gap.
 */
export async function fillGaps({ maxDays = 14, onSynced } = {}) {
  const pool = getPool();
  const s = schema();
  const res = await pool.query(
    `SELECT MAX(slot_at) AS last_slot FROM ${s}.observations WHERE station_id = $1`,
    [config.wuStationId],
  );
  const lastSlot = res.rows[0]?.last_slot ? new Date(res.rows[0].last_slot) : null;
  const now = new Date();

  if (!lastSlot) {
    // Empty DB: pull today + live
    const nToday = await syncToday({ onSynced });
    const nCurr = await syncCurrent({ onSynced });
    return { mode: 'initial', rows: nToday + nCurr };
  }

  const gapMs = now.getTime() - lastSlot.getTime();
  const gapMin = gapMs / 60_000;

  if (gapMin <= 15) {
    return { mode: 'none', rows: 0 };
  }

  let totalRows = 0;
  if (gapMin > 24 * 60) {
    const gapDays = Math.min(Math.ceil(gapMs / 86_400_000), maxDays);
    for (let d = gapDays; d >= 1; d--) {
      const target = new Date(now.getTime() - d * 86_400_000);
      const ymd = formatYMD(target, config.timezone);
      totalRows += await syncHistoryDay(ymd, { updateLastSynced: false });
      await sleep(2_500);
    }
  }

  totalRows += await syncToday({ onSynced });
  totalRows += await syncCurrent({ onSynced });
  return { mode: 'gap_filled', gapMinutes: Math.round(gapMin), rows: totalRows };
}

export function startScheduler({ onSynced, logger = console } = {}) {
  let runningCurrent = false;
  let runningToday = false;

  // Startup catch-up (non-blocking)
  fillGaps({ onSynced })
    .then((info) => logger.info?.(`[collector] startup gap-check: ${JSON.stringify(info)}`) ?? console.log('[collector] startup gap-check:', info))
    .catch((err) => logger.error?.(`[collector] startup gap-check failed: ${err.message}`) ?? console.error('[collector] startup gap-check failed:', err));

  // Every 5 minutes: live observation
  const job5m = cron.schedule(
    '*/5 * * * *',
    async () => {
      if (runningCurrent) return;
      runningCurrent = true;
      try {
        const n = await syncCurrent({ onSynced });
        logger.info?.(`[collector] 5m /current synced (${n} row)`) ?? console.log(`[collector] 5m /current synced (${n} row)`);
      } catch (err) {
        logger.error?.(`[collector] 5m /current failed: ${err.message}`) ?? console.error('[collector] 5m /current failed:', err.message);
      } finally {
        runningCurrent = false;
      }
    },
    { timezone: config.timezone },
  );

  // Every 30 minutes (offset at :02 and :32): enrich today's 5-min buckets with High/Low/Avg/Trend + fill short gaps
  const job30m = cron.schedule(
    '2,32 * * * *',
    async () => {
      if (runningToday) return;
      runningToday = true;
      try {
        const n = await syncToday({ onSynced });
        logger.info?.(`[collector] 30m /all/1day synced (${n} rows)`) ?? console.log(`[collector] 30m /all/1day synced (${n} rows)`);
      } catch (err) {
        logger.error?.(`[collector] 30m /all/1day failed: ${err.message}`) ?? console.error('[collector] 30m /all/1day failed:', err.message);
      } finally {
        runningToday = false;
      }
    },
    { timezone: config.timezone },
  );

  // Daily at 00:10 local time: lock in final 23:30-23:59 slots of yesterday
  const jobMidnight = cron.schedule(
    '10 0 * * *',
    async () => {
      try {
        const yesterday = new Date(Date.now() - 12 * 3_600_000);
        const ymd = formatYMD(yesterday, config.timezone);
        const n = await syncHistoryDay(ymd, { updateLastSynced: false, onSynced });
        logger.info?.(`[collector] 00:10 yesterday (${ymd}) synced (${n} rows)`) ?? console.log(`[collector] 00:10 yesterday (${ymd}) synced (${n} rows)`);
      } catch (err) {
        logger.error?.(`[collector] 00:10 yesterday failed: ${err.message}`) ?? console.error('[collector] 00:10 yesterday failed:', err.message);
      }
    },
    { timezone: config.timezone },
  );

  return () => {
    job5m.stop();
    job30m.stop();
    jobMidnight.stop();
  };
}
