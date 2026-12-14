import { config, assertWuConfig } from './config.js';

const WU_API_BASE = 'https://api.weather.com';

const KNOWN_ROOT_KEYS = new Set([
  'stationID',
  'tz',
  'obsTimeUtc',
  'obsTimeLocal',
  'epoch',
  'lat',
  'lon',
  'neighborhood',
  'country',
  'softwareType',
  'realtimeFrequency',
  'qcStatus',
  'solarRadiation',
  'solarRadiationHigh',
  'uv',
  'uvHigh',
  'winddir',
  'winddirAvg',
  'humidity',
  'humidityAvg',
  'humidityHigh',
  'humidityLow',
  'metric',
]);

const KNOWN_METRIC_KEYS = new Set([
  'temp',
  'tempAvg',
  'tempHigh',
  'tempLow',
  'dewpt',
  'dewptAvg',
  'dewptHigh',
  'dewptLow',
  'heatIndex',
  'heatindexAvg',
  'heatindexHigh',
  'heatindexLow',
  'windChill',
  'windchillAvg',
  'windchillHigh',
  'windchillLow',
  'pressure',
  'pressureMin',
  'pressureMax',
  'pressureTrend',
  'windSpeed',
  'windspeedAvg',
  'windspeedHigh',
  'windspeedLow',
  'windGust',
  'windgustAvg',
  'windgustHigh',
  'windgustLow',
  'precipRate',
  'precipTotal',
  'elev',
]);

export function toNum(v) {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export function toInt(v) {
  const n = toNum(v);
  return n === null ? null : Math.round(n);
}

export function pickNum(...values) {
  for (const v of values) {
    const n = toNum(v);
    if (n !== null) return n;
  }
  return null;
}

/**
 * Normalize an observation timestamp to the start of its 5-minute UTC window (:00, :05, ..., :55).
 * Ensures /current and /all/1day (/history/all) converge onto the exact same primary key slot_at.
 */
export function floorTo5MinSlot(date) {
  const ms = date.getTime();
  return new Date(Math.floor(ms / 300_000) * 300_000);
}

export function getLocalDateKey(date, timeZone = config.timezone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const y = parts.find((p) => p.type === 'year')?.value;
  const m = parts.find((p) => p.type === 'month')?.value;
  const d = parts.find((p) => p.type === 'day')?.value;
  return `${y}-${m}-${d}`;
}

export function formatYMD(date, timeZone = config.timezone) {
  return getLocalDateKey(date, timeZone).replace(/-/g, '');
}

function extractExtra(obs) {
  const extra = {};
  for (const [k, v] of Object.entries(obs || {})) {
    if (!KNOWN_ROOT_KEYS.has(k) && v !== null && v !== undefined) {
      extra[k] = v;
    }
  }
  if (obs?.metric && typeof obs.metric === 'object') {
    const extraMetric = {};
    for (const [k, v] of Object.entries(obs.metric)) {
      if (!KNOWN_METRIC_KEYS.has(k) && v !== null && v !== undefined) {
        extraMetric[k] = v;
      }
    }
    if (Object.keys(extraMetric).length > 0) {
      extra.metric = extraMetric;
    }
  }
  return Object.keys(extra).length > 0 ? extra : null;
}

export function normalizeWuObservation(obs, source) {
  if (!obs || typeof obs !== 'object') return null;

  const observedAt = obs.obsTimeUtc
    ? new Date(obs.obsTimeUtc)
    : obs.epoch != null
      ? new Date(Number(obs.epoch) * 1000)
      : null;

  if (!observedAt || Number.isNaN(observedAt.getTime())) return null;

  const m = obs.metric || {};
  const pressureMin = toNum(m.pressureMin);
  const pressureMax = toNum(m.pressureMax);
  const pressureDirect = toNum(m.pressure);
  const pressure =
    pressureDirect !== null
      ? pressureDirect
      : pressureMin !== null && pressureMax !== null
        ? (pressureMin + pressureMax) / 2
        : pressureMin ?? pressureMax;

  return {
    stationId: obs.stationID || config.wuStationId,
    slotAt: floorTo5MinSlot(observedAt),
    observedAt,
    obsTimeLocal: typeof obs.obsTimeLocal === 'string' ? obs.obsTimeLocal : null,
    epoch: obs.epoch != null ? Math.trunc(Number(obs.epoch)) : Math.floor(observedAt.getTime() / 1000),
    qcStatus: toInt(obs.qcStatus),

    // Station metadata snapshot (used to upsert stations table)
    stationMeta: {
      stationId: obs.stationID || config.wuStationId,
      neighborhood: typeof obs.neighborhood === 'string' ? obs.neighborhood : null,
      country: typeof obs.country === 'string' ? obs.country : null,
      softwareType: typeof obs.softwareType === 'string' ? obs.softwareType : null,
      lat: toNum(obs.lat),
      lon: toNum(obs.lon),
      elevation: toNum(m.elev),
      timezone: typeof obs.tz === 'string' ? obs.tz : null,
      realtimeFrequency: toInt(obs.realtimeFrequency),
    },

    // Temperature & feels-like
    temp: pickNum(m.temp, m.tempAvg),
    tempHigh: toNum(m.tempHigh),
    tempLow: toNum(m.tempLow),
    dewPoint: pickNum(m.dewpt, m.dewptAvg),
    dewPointHigh: toNum(m.dewptHigh),
    dewPointLow: toNum(m.dewptLow),
    heatIndex: pickNum(m.heatIndex, m.heatindexAvg),
    heatIndexHigh: toNum(m.heatindexHigh),
    heatIndexLow: toNum(m.heatindexLow),
    windChill: pickNum(m.windChill, m.windchillAvg),
    windChillHigh: toNum(m.windchillHigh),
    windChillLow: toNum(m.windchillLow),

    // Humidity
    humidity: pickNum(obs.humidity, obs.humidityAvg),
    humidityHigh: toNum(obs.humidityHigh),
    humidityLow: toNum(obs.humidityLow),

    // Pressure
    pressure,
    pressureMin,
    pressureMax,
    pressureTrend: toNum(m.pressureTrend),

    // Wind
    windSpeed: pickNum(m.windSpeed, m.windspeedAvg),
    windSpeedHigh: toNum(m.windspeedHigh),
    windSpeedLow: toNum(m.windspeedLow),
    windGust: pickNum(m.windGust, m.windgustAvg),
    windGustHigh: toNum(m.windgustHigh),
    windGustLow: toNum(m.windgustLow),
    windDir: toInt(obs.winddir ?? obs.winddirAvg),

    // Precipitation
    precipRate: toNum(m.precipRate),
    precipTotal: toNum(m.precipTotal),
    precipDelta: null, // computed during ingestion

    // Solar & UV
    solarRadiation: pickNum(obs.solarRadiation, obs.solarRadiationHigh),
    uv: pickNum(obs.uv, obs.uvHigh),

    source,
    extra: extractExtra(obs),
  };
}

async function wuGet(path, extraParams = {}, { retries = 3 } = {}) {
  assertWuConfig();
  const url = new URL(path, WU_API_BASE);
  url.searchParams.set('stationId', config.wuStationId);
  url.searchParams.set('format', 'json');
  url.searchParams.set('units', 'm');
  url.searchParams.set('numericPrecision', 'decimal');
  url.searchParams.set('apiKey', config.wuApiKey);

  for (const [k, v] of Object.entries(extraParams)) {
    if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
  }

  let lastErr;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(15_000),
      });

      if (res.status === 204) return [];

      if (res.status === 429 || res.status >= 500) {
        const waitMs = attempt * 3_000;
        lastErr = new Error(`WU HTTP ${res.status} on ${path}`);
        if (attempt < retries) {
          await new Promise((r) => setTimeout(r, waitMs));
          continue;
        }
        throw lastErr;
      }

      if (!res.ok) {
        throw new Error(`WU HTTP ${res.status} on ${path}`);
      }

      const text = await res.text();
      if (!text.trim()) return [];
      const json = JSON.parse(text);
      return Array.isArray(json?.observations) ? json.observations : [];
    } catch (err) {
      lastErr = err;
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, attempt * 2_000));
        continue;
      }
    }
  }
  throw lastErr;
}

export async function fetchWuCurrent() {
  const raw = await wuGet('/v2/pws/observations/current');
  return raw.map((o) => normalizeWuObservation(o, 'wu_current')).filter(Boolean);
}

export async function fetchWuToday() {
  const raw = await wuGet('/v2/pws/observations/all/1day');
  return raw.map((o) => normalizeWuObservation(o, 'wu_1day')).filter(Boolean);
}

export async function fetchWuHistoryDay(ymd) {
  const raw = await wuGet('/v2/pws/history/all', { date: ymd });
  return raw.map((o) => normalizeWuObservation(o, 'wu_history_all')).filter(Boolean);
}
