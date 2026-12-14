import { config } from './config.js';
import { getPool } from './db.js';

const schema = () => config.dbSchema;

const num = (v) => (v === null || v === undefined ? null : Number(v));
const iso = (v) => (v ? new Date(v).toISOString() : null);
const round = (v, decimals = 2) => {
  const n = num(v);
  if (n === null || !Number.isFinite(n)) return null;
  const f = 10 ** decimals;
  return Math.round(n * f) / f;
};

export async function getHealthStatus() {
  const pool = getPool();
  const s = schema();
  const res = await pool.query(
    `
    SELECT
      NOW() AS db_now,
      (SELECT MAX(observed_at) FROM ${s}.observations WHERE station_id = $1) AS last_observed_at,
      (SELECT last_synced_at FROM ${s}.stations WHERE station_id = $1) AS last_synced_at,
      (SELECT COUNT(*)::int FROM ${s}.observations WHERE station_id = $1) AS total_observations
    `,
    [config.wuStationId],
  );
  const row = res.rows[0] || {};
  const lastObs = row.last_observed_at ? new Date(row.last_observed_at) : null;
  const ageMinutes = lastObs ? Math.round((Date.now() - lastObs.getTime()) / 60_000) : null;

  return {
    ok: true,
    dbNow: iso(row.db_now),
    lastObservedAt: iso(row.last_observed_at),
    lastSyncedAt: iso(row.last_synced_at),
    ageMinutes,
    stale: ageMinutes !== null ? ageMinutes > 30 : true,
    totalObservations: row.total_observations ?? 0,
  };
}

export async function getCurrentSnapshot() {
  const pool = getPool();
  const s = schema();
  const stationId = config.wuStationId;

  const latestRes = await pool.query(
    `
    SELECT
      o.*,
      st.name AS station_name,
      st.neighborhood,
      st.country,
      st.lat,
      st.lon,
      st.elevation,
      st.timezone,
      st.first_observed_at,
      st.last_synced_at
    FROM ${s}.observations o
    JOIN ${s}.stations st ON st.station_id = o.station_id
    WHERE o.station_id = $1
    ORDER BY o.slot_at DESC
    LIMIT 1
    `,
    [stationId],
  );

  if (!latestRes.rows.length) {
    return null;
  }

  const r = latestRes.rows[0];
  const latestTs = new Date(r.observed_at);

  // Reference point closest to 1 hour earlier (within [30 min, 90 min] ago)
  const refRes = await pool.query(
    `
    SELECT observed_at, temp, humidity, pressure
    FROM ${s}.observations
    WHERE station_id = $1
      AND observed_at BETWEEN ($2::timestamptz - INTERVAL '90 minutes')
                          AND ($2::timestamptz - INTERVAL '30 minutes')
    ORDER BY ABS(EXTRACT(EPOCH FROM (observed_at - ($2::timestamptz - INTERVAL '60 minutes')))) ASC
    LIMIT 1
    `,
    [stationId, latestTs],
  );

  const ref = refRes.rows[0] || null;
  const diff = (a, b) => {
    const na = num(a);
    const nb = num(b);
    return na !== null && nb !== null ? round(na - nb, 2) : null;
  };

  return {
    station: {
      stationId: r.station_id,
      name: r.station_name,
      neighborhood: r.neighborhood,
      country: r.country,
      lat: num(r.lat),
      lon: num(r.lon),
      elevation: num(r.elevation),
      timezone: r.timezone || config.timezone,
      firstObservedAt: iso(r.first_observed_at),
      lastSyncedAt: iso(r.last_synced_at),
    },
    observation: {
      ts: iso(r.observed_at),
      slotAt: iso(r.slot_at),
      temp: num(r.temp),
      tempHigh: num(r.temp_high),
      tempLow: num(r.temp_low),
      dewPoint: num(r.dew_point),
      heatIndex: num(r.heat_index),
      windChill: num(r.wind_chill),
      humidity: num(r.humidity),
      pressure: num(r.pressure),
      pressureMin: num(r.pressure_min),
      pressureMax: num(r.pressure_max),
      pressureTrend: num(r.pressure_trend),
      windSpeed: num(r.wind_speed),
      windGust: num(r.wind_gust_high ?? r.wind_gust),
      windDir: num(r.wind_dir),
      precipRate: num(r.precip_rate),
      precipTotal: num(r.precip_total),
      precipDelta: num(r.precip_delta),
      solarRadiation: num(r.solar_radiation),
      uv: num(r.uv),
      qcStatus: num(r.qc_status),
      source: r.source,
    },
    trends1h: {
      temp: ref ? diff(r.temp, ref.temp) : null,
      humidity: ref ? diff(r.humidity, ref.humidity) : null,
      pressure: ref ? diff(r.pressure, ref.pressure) : null,
      referenceTs: ref ? iso(ref.observed_at) : null,
    },
  };
}

const STEP_MAX_DAYS = {
  raw: 4,
  hour: 35,
  day: 735,
  month: 3660,
};

export function resolveSeriesParams({ from, to, step }) {
  const now = new Date();
  let toDate = to ? new Date(to) : now;
  if (Number.isNaN(toDate.getTime())) {
    throw Object.assign(new Error('Invalid "to" date parameter'), { statusCode: 400 });
  }

  let fromDate;
  if (from) {
    fromDate = new Date(from);
    if (Number.isNaN(fromDate.getTime())) {
      throw Object.assign(new Error('Invalid "from" date parameter'), { statusCode: 400 });
    }
  } else {
    // Default: last 24 hours
    fromDate = new Date(toDate.getTime() - 24 * 3_600_000);
  }

  if (fromDate > toDate) {
    throw Object.assign(new Error('"from" must be before or equal to "to"'), { statusCode: 400 });
  }

  const spanDays = (toDate.getTime() - fromDate.getTime()) / 86_400_000;

  let effectiveStep = step;
  if (!effectiveStep) {
    if (spanDays <= 2) effectiveStep = 'raw';
    else if (spanDays <= 14) effectiveStep = 'hour';
    else if (spanDays <= 400) effectiveStep = 'day';
    else effectiveStep = 'month';
  }

  if (!STEP_MAX_DAYS[effectiveStep]) {
    throw Object.assign(new Error('Invalid "step" parameter (expected: raw, hour, day, month)'), { statusCode: 400 });
  }

  const maxAllowed = STEP_MAX_DAYS[effectiveStep];
  if (spanDays > maxAllowed) {
    throw Object.assign(
      new Error(`Date range (${Math.ceil(spanDays)}d) exceeds maximum allowed for step="${effectiveStep}" (${maxAllowed}d)`),
      { statusCode: 400 },
    );
  }

  return { fromDate, toDate, step: effectiveStep };
}

async function querySummary(pool, stationId, fromDate, toDate, tz, step) {
  const s = schema();
  const res = await pool.query(
    `
    WITH scoped AS (
      SELECT
        observed_at,
        slot_at,
        (slot_at AT TIME ZONE $4)::date AS local_day,
        temp,
        COALESCE(temp_low, temp) AS temp_min_v,
        COALESCE(temp_high, temp) AS temp_max_v,
        humidity,
        COALESCE(humidity_low, humidity) AS hum_min_v,
        COALESCE(humidity_high, humidity) AS hum_max_v,
        pressure,
        COALESCE(pressure_min, pressure) AS pres_min_v,
        COALESCE(pressure_max, pressure) AS pres_max_v,
        wind_speed,
        COALESCE(wind_gust_high, wind_gust) AS gust_v,
        precip_total,
        precip_delta,
        solar_radiation,
        uv
      FROM ${s}.observations
      WHERE station_id = $1
        AND slot_at >= $2
        AND slot_at <= $3
    ),
    daily_precip AS (
      SELECT
        local_day,
        GREATEST(COALESCE(MAX(precip_total), 0), COALESCE(SUM(precip_delta), 0)) AS day_precip
      FROM scoped
      GROUP BY local_day
    )
    SELECT
      COUNT(*)::int AS obs_count,
      AVG(temp) AS temp_avg,
      MIN(temp_min_v) AS temp_min,
      (SELECT observed_at FROM scoped WHERE temp_min_v IS NOT NULL ORDER BY temp_min_v ASC, observed_at ASC LIMIT 1) AS temp_min_at,
      MAX(temp_max_v) AS temp_max,
      (SELECT observed_at FROM scoped WHERE temp_max_v IS NOT NULL ORDER BY temp_max_v DESC, observed_at ASC LIMIT 1) AS temp_max_at,

      AVG(humidity) AS humidity_avg,
      MIN(hum_min_v) AS humidity_min,
      (SELECT observed_at FROM scoped WHERE hum_min_v IS NOT NULL ORDER BY hum_min_v ASC, observed_at ASC LIMIT 1) AS humidity_min_at,
      MAX(hum_max_v) AS humidity_max,
      (SELECT observed_at FROM scoped WHERE hum_max_v IS NOT NULL ORDER BY hum_max_v DESC, observed_at ASC LIMIT 1) AS humidity_max_at,

      AVG(pressure) AS pressure_avg,
      MIN(pres_min_v) AS pressure_min,
      (SELECT observed_at FROM scoped WHERE pres_min_v IS NOT NULL ORDER BY pres_min_v ASC, observed_at ASC LIMIT 1) AS pressure_min_at,
      MAX(pres_max_v) AS pressure_max,
      (SELECT observed_at FROM scoped WHERE pres_max_v IS NOT NULL ORDER BY pres_max_v DESC, observed_at ASC LIMIT 1) AS pressure_max_at,

      AVG(wind_speed) AS wind_speed_avg,
      MAX(gust_v) AS wind_gust_max,
      (SELECT observed_at FROM scoped WHERE gust_v IS NOT NULL ORDER BY gust_v DESC, observed_at ASC LIMIT 1) AS wind_gust_max_at,

      COALESCE(SUM(precip_delta), 0) AS precip_delta_sum,
      COALESCE((SELECT SUM(day_precip) FROM daily_precip), 0) AS precip_daily_sum,

      MAX(solar_radiation) AS solar_radiation_max,
      MAX(uv) AS uv_max
    FROM scoped
    `,
    [stationId, fromDate, toDate, tz],
  );

  const r = res.rows[0] || {};
  const precipTotal =
    step === 'day' || step === 'month' ? round(r.precip_daily_sum, 2) : round(r.precip_delta_sum, 2);

  return {
    count: r.obs_count ?? 0,
    temp: {
      avg: round(r.temp_avg, 2),
      min: round(r.temp_min, 2),
      minAt: r.temp_min != null ? iso(r.temp_min_at) : null,
      max: round(r.temp_max, 2),
      maxAt: r.temp_max != null ? iso(r.temp_max_at) : null,
    },
    humidity: {
      avg: round(r.humidity_avg, 1),
      min: round(r.humidity_min, 1),
      minAt: r.humidity_min != null ? iso(r.humidity_min_at) : null,
      max: round(r.humidity_max, 1),
      maxAt: r.humidity_max != null ? iso(r.humidity_max_at) : null,
    },
    pressure: {
      avg: round(r.pressure_avg, 2),
      min: round(r.pressure_min, 2),
      minAt: r.pressure_min != null ? iso(r.pressure_min_at) : null,
      max: round(r.pressure_max, 2),
      maxAt: r.pressure_max != null ? iso(r.pressure_max_at) : null,
    },
    wind: {
      avg: round(r.wind_speed_avg, 2),
      gustMax: round(r.wind_gust_max, 2),
      gustMaxAt: r.wind_gust_max != null ? iso(r.wind_gust_max_at) : null,
    },
    precip: {
      total: precipTotal ?? 0,
    },
    solarRadiationMax: round(r.solar_radiation_max, 1),
    uvMax: round(r.uv_max, 1),
  };
}

async function queryPoints(pool, stationId, fromDate, toDate, tz, step) {
  const s = schema();

  if (step === 'raw') {
    const res = await pool.query(
      `
      SELECT
        slot_at,
        observed_at,
        temp,
        COALESCE(temp_low, temp) AS temp_min,
        COALESCE(temp_high, temp) AS temp_max,
        dew_point,
        heat_index,
        wind_chill,
        humidity,
        pressure,
        pressure_min,
        pressure_max,
        pressure_trend,
        wind_speed,
        COALESCE(wind_gust_high, wind_gust) AS wind_gust,
        wind_dir,
        precip_rate,
        precip_delta,
        precip_total,
        solar_radiation,
        uv
      FROM ${s}.observations
      WHERE station_id = $1
        AND slot_at >= $2
        AND slot_at <= $3
      ORDER BY slot_at ASC
      `,
      [stationId, fromDate, toDate],
    );

    return res.rows.map((r) => ({
      ts: iso(r.observed_at),
      slotAt: iso(r.slot_at),
      temp: num(r.temp),
      tempMin: num(r.temp_min),
      tempMax: num(r.temp_max),
      dewPoint: num(r.dew_point),
      heatIndex: num(r.heat_index),
      windChill: num(r.wind_chill),
      humidity: num(r.humidity),
      pressure: num(r.pressure),
      pressureMin: num(r.pressure_min),
      pressureMax: num(r.pressure_max),
      pressureTrend: num(r.pressure_trend),
      windSpeed: num(r.wind_speed),
      windGust: num(r.wind_gust),
      windDir: num(r.wind_dir),
      precipRate: num(r.precip_rate),
      precip: round(r.precip_delta, 3) ?? 0,
      precipTotal: num(r.precip_total),
      solarRadiation: num(r.solar_radiation),
      uv: num(r.uv),
    }));
  }

  if (step === 'hour') {
    const res = await pool.query(
      `
      SELECT
        date_trunc('hour', slot_at) AS bucket,
        AVG(temp) AS temp,
        MIN(COALESCE(temp_low, temp)) AS temp_min,
        MAX(COALESCE(temp_high, temp)) AS temp_max,
        AVG(humidity) AS humidity,
        AVG(pressure) AS pressure,
        MIN(COALESCE(pressure_min, pressure)) AS pressure_min,
        MAX(COALESCE(pressure_max, pressure)) AS pressure_max,
        AVG(wind_speed) AS wind_speed,
        MAX(COALESCE(wind_gust_high, wind_gust)) AS wind_gust,
        COALESCE(SUM(precip_delta), 0) AS precip,
        MAX(precip_total) AS precip_total,
        MAX(solar_radiation) AS solar_radiation_max,
        MAX(uv) AS uv_max
      FROM ${s}.observations
      WHERE station_id = $1
        AND slot_at >= $2
        AND slot_at <= $3
      GROUP BY 1
      ORDER BY 1 ASC
      `,
      [stationId, fromDate, toDate],
    );

    return res.rows.map((r) => ({
      ts: iso(r.bucket),
      temp: round(r.temp, 2),
      tempMin: round(r.temp_min, 2),
      tempMax: round(r.temp_max, 2),
      humidity: round(r.humidity, 1),
      pressure: round(r.pressure, 2),
      pressureMin: round(r.pressure_min, 2),
      pressureMax: round(r.pressure_max, 2),
      windSpeed: round(r.wind_speed, 2),
      windGust: round(r.wind_gust, 2),
      precip: round(r.precip, 3) ?? 0,
      precipTotal: round(r.precip_total, 2),
      solarRadiationMax: round(r.solar_radiation_max, 1),
      uvMax: round(r.uv_max, 1),
    }));
  }

  if (step === 'day') {
    const res = await pool.query(
      `
      SELECT
        (slot_at AT TIME ZONE $4)::date AS local_day,
        ((slot_at AT TIME ZONE $4)::date::timestamp AT TIME ZONE $4) AS bucket_utc,
        AVG(temp) AS temp,
        MIN(COALESCE(temp_low, temp)) AS temp_min,
        MAX(COALESCE(temp_high, temp)) AS temp_max,
        AVG(humidity) AS humidity,
        AVG(pressure) AS pressure,
        MIN(COALESCE(pressure_min, pressure)) AS pressure_min,
        MAX(COALESCE(pressure_max, pressure)) AS pressure_max,
        AVG(wind_speed) AS wind_speed,
        MAX(COALESCE(wind_gust_high, wind_gust)) AS wind_gust,
        (ARRAY_AGG(observed_at ORDER BY COALESCE(wind_gust_high, wind_gust) DESC NULLS LAST, observed_at ASC))[1] AS wind_gust_at,
        GREATEST(COALESCE(MAX(precip_total), 0), COALESCE(SUM(precip_delta), 0)) AS precip,
        MAX(solar_radiation) AS solar_radiation_max,
        MAX(uv) AS uv_max
      FROM ${s}.observations
      WHERE station_id = $1
        AND slot_at >= $2
        AND slot_at <= $3
      GROUP BY 1, 2
      ORDER BY 1 ASC
      `,
      [stationId, fromDate, toDate, tz],
    );

    return res.rows.map((r) => {
      const dayStr =
        r.local_day instanceof Date
          ? r.local_day.toISOString().slice(0, 10)
          : String(r.local_day).slice(0, 10);
      return {
        ts: iso(r.bucket_utc),
        day: dayStr,
        temp: round(r.temp, 2),
        tempMin: round(r.temp_min, 2),
        tempMax: round(r.temp_max, 2),
        humidity: round(r.humidity, 1),
        pressure: round(r.pressure, 2),
        pressureMin: round(r.pressure_min, 2),
        pressureMax: round(r.pressure_max, 2),
        windSpeed: round(r.wind_speed, 2),
        windGust: round(r.wind_gust, 2),
        windGustAt: r.wind_gust != null ? iso(r.wind_gust_at) : null,
        precip: round(r.precip, 2) ?? 0,
        precipTotal: round(r.precip, 2) ?? 0,
        solarRadiationMax: round(r.solar_radiation_max, 1),
        uvMax: round(r.uv_max, 1),
      };
    });
  }

  // step === 'month'
  const res = await pool.query(
    `
    WITH daily AS (
      SELECT
        (slot_at AT TIME ZONE $4)::date AS local_day,
        date_trunc('month', (slot_at AT TIME ZONE $4))::date AS local_month,
        AVG(temp) AS temp_avg,
        MIN(COALESCE(temp_low, temp)) AS temp_min,
        MAX(COALESCE(temp_high, temp)) AS temp_max,
        AVG(humidity) AS humidity_avg,
        AVG(pressure) AS pressure_avg,
        MIN(COALESCE(pressure_min, pressure)) AS pressure_min,
        MAX(COALESCE(pressure_max, pressure)) AS pressure_max,
        AVG(wind_speed) AS wind_speed_avg,
        MAX(COALESCE(wind_gust_high, wind_gust)) AS wind_gust_max,
        (ARRAY_AGG(observed_at ORDER BY COALESCE(wind_gust_high, wind_gust) DESC NULLS LAST, observed_at ASC))[1] AS wind_gust_at,
        GREATEST(COALESCE(MAX(precip_total), 0), COALESCE(SUM(precip_delta), 0)) AS day_precip,
        MAX(solar_radiation) AS solar_radiation_max,
        MAX(uv) AS uv_max
      FROM ${s}.observations
      WHERE station_id = $1
        AND slot_at >= $2
        AND slot_at <= $3
      GROUP BY 1, 2
    )
    SELECT
      local_month,
      (local_month::timestamp AT TIME ZONE $4) AS bucket_utc,
      AVG(temp_avg) AS temp,
      MIN(temp_min) AS temp_min,
      MAX(temp_max) AS temp_max,
      AVG(humidity_avg) AS humidity,
      AVG(pressure_avg) AS pressure,
      MIN(pressure_min) AS pressure_min,
      MAX(pressure_max) AS pressure_max,
      AVG(wind_speed_avg) AS wind_speed,
      MAX(wind_gust_max) AS wind_gust,
      (ARRAY_AGG(wind_gust_at ORDER BY wind_gust_max DESC NULLS LAST, local_day ASC))[1] AS wind_gust_at,
      COALESCE(SUM(day_precip), 0) AS precip,
      MAX(solar_radiation_max) AS solar_radiation_max,
      MAX(uv_max) AS uv_max
    FROM daily
    GROUP BY 1, 2
    ORDER BY 1 ASC
    `,
    [stationId, fromDate, toDate, tz],
  );

  return res.rows.map((r) => {
    const monthDate =
      r.local_month instanceof Date
        ? r.local_month.toISOString().slice(0, 7)
        : String(r.local_month).slice(0, 7);
    return {
      ts: iso(r.bucket_utc),
      month: monthDate,
      temp: round(r.temp, 2),
      tempMin: round(r.temp_min, 2),
      tempMax: round(r.temp_max, 2),
      humidity: round(r.humidity, 1),
      pressure: round(r.pressure, 2),
      pressureMin: round(r.pressure_min, 2),
      pressureMax: round(r.pressure_max, 2),
      windSpeed: round(r.wind_speed, 2),
      windGust: round(r.wind_gust, 2),
      windGustAt: r.wind_gust != null ? iso(r.wind_gust_at) : null,
      precip: round(r.precip, 2) ?? 0,
      precipTotal: round(r.precip, 2) ?? 0,
      solarRadiationMax: round(r.solar_radiation_max, 1),
      uvMax: round(r.uv_max, 1),
    };
  });
}

export async function getSeries({ from, to, step }) {
  const { fromDate, toDate, step: effectiveStep } = resolveSeriesParams({ from, to, step });
  const pool = getPool();
  const stationId = config.wuStationId;
  const tz = config.timezone;

  const [points, summary] = await Promise.all([
    queryPoints(pool, stationId, fromDate, toDate, tz, effectiveStep),
    querySummary(pool, stationId, fromDate, toDate, tz, effectiveStep),
  ]);

  return {
    stationId,
    from: fromDate.toISOString(),
    to: toDate.toISOString(),
    step: effectiveStep,
    count: points.length,
    summary,
    points,
  };
}
