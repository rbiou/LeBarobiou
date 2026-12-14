const API_BASE = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/+$/, '');

const sunCache = new Map();
const moonCache = new Map();

const pad = (n) => String(n).padStart(2, '0');

const toNumber = (val) => {
  if (val === undefined || val === null) return null;
  const num = Number(val);
  return Number.isFinite(num) ? num : null;
};

const getTimezoneDateParts = (date, timeZone = 'Europe/Paris') => {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const parts = formatter.formatToParts(date);
  const year = parts.find((p) => p.type === 'year')?.value;
  const month = parts.find((p) => p.type === 'month')?.value;
  const day = parts.find((p) => p.type === 'day')?.value;
  return { year, month, day, iso: `${year}-${month}-${day}` };
};

const getTimezoneOffsetMinutes = (date, timeZone = 'Europe/Paris') => {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const get = (type) => Number(parts.find((p) => p.type === type)?.value);
  const asUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour'),
    get('minute'),
    get('second'),
  );
  return Math.round((asUtc - date.getTime()) / 60000);
};

const getTimezoneOffsetString = (date, timeZone = 'Europe/Paris') => {
  const offsetMinutes = getTimezoneOffsetMinutes(date, timeZone);
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  const hours = pad(Math.floor(abs / 60));
  const minutes = pad(abs % 60);
  return `${sign}${hours}:${minutes}`;
};

const getParisMidnightUtc = (date = new Date()) => {
  const { iso } = getTimezoneDateParts(date, 'Europe/Paris');
  const probe = new Date(`${iso}T00:00:00Z`);
  const offset = getTimezoneOffsetString(probe, 'Europe/Paris');
  return new Date(`${iso}T00:00:00${offset}`);
};

const shiftParisDaysUtc = (parisIsoDate, deltaDays) => {
  const base = new Date(`${parisIsoDate}T12:00:00Z`);
  base.setUTCDate(base.getUTCDate() + deltaDays);
  const { iso } = getTimezoneDateParts(base, 'Europe/Paris');
  const probe = new Date(`${iso}T00:00:00Z`);
  const offset = getTimezoneOffsetString(probe, 'Europe/Paris');
  return new Date(`${iso}T00:00:00${offset}`);
};

const buildApiUrl = (path, params = {}) => {
  if (!API_BASE) {
    throw new Error('VITE_API_BASE_URL doit être définie');
  }
  const url = new URL(`${API_BASE}${path}`);
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
  });
  return url.toString();
};

async function apiGet(path, params = {}) {
  const url = buildApiUrl(path, params);
  const res = await fetch(url, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    throw new Error(`Erreur API ${path} (${res.status})`);
  }
  return res.json();
}

export async function fetchCurrentObservation() {
  const data = await apiGet('/api/current');
  const obs = data?.observation || {};
  const station = data?.station || {};

  return {
    ts: obs.ts ? new Date(obs.ts) : new Date(),
    temp: toNumber(obs.temp),
    humidity: toNumber(obs.humidity),
    pressure: toNumber(obs.pressure),
    pressureTrend: toNumber(obs.pressureTrend),
    windSpeed: toNumber(obs.windSpeed),
    windGust: toNumber(obs.windGust),
    windDir: toNumber(obs.windDir),
    precip1h: toNumber(obs.precipRate) ?? 0,
    precip24h: toNumber(obs.precipTotal) ?? 0,
    solarRadiation: toNumber(obs.solarRadiation),
    uv: toNumber(obs.uv),
    dewPoint: toNumber(obs.dewPoint),
    heatIndex: toNumber(obs.heatIndex),
    windChill: toNumber(obs.windChill),
    lat: toNumber(station.lat),
    lon: toNumber(station.lon),
    lastSyncedAt: station.lastSyncedAt ? new Date(station.lastSyncedAt) : null,
    trends1h: data?.trends1h || null,
    raw: data,
  };
}

export async function fetchSeries({ from, to, step } = {}) {
  return apiGet('/api/series', {
    from: from instanceof Date ? from.toISOString() : from,
    to: to instanceof Date ? to.toISOString() : to,
    step,
  });
}

// Today's 5-min series since 00:00 Europe/Paris
export async function fetchHourly() {
  const now = new Date();
  const from = getParisMidnightUtc(now);
  const payload = await fetchSeries({ from, to: now, step: 'raw' });
  const points = Array.isArray(payload?.points) ? payload.points : [];

  return points
    .map((p) => {
      const ts = p.ts ? new Date(p.ts) : null;
      const intervalPrecip = Math.max(toNumber(p.precip) ?? 0, 0);
      return {
        ts,
        temp: toNumber(p.temp),
        tempMin: toNumber(p.tempMin),
        tempMax: toNumber(p.tempMax),
        humidity: toNumber(p.humidity),
        pressure: toNumber(p.pressure),
        pressureMin: toNumber(p.pressureMin),
        pressureMax: toNumber(p.pressureMax),
        windSpeed: toNumber(p.windSpeed),
        windGust: toNumber(p.windGust),
        precip: intervalPrecip,
        precipAmount: intervalPrecip,
        precipTotal: toNumber(p.precipTotal),
      };
    })
    .filter((d) => d.ts instanceof Date && !Number.isNaN(d.ts.getTime()))
    .sort((a, b) => a.ts - b.ts);
}

// Hourly aggregated series over the last 7 days
export async function fetchHourly7Day() {
  const now = new Date();
  const from = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const payload = await fetchSeries({ from, to: now, step: 'hour' });
  const points = Array.isArray(payload?.points) ? payload.points : [];

  return points
    .map((p) => {
      const ts = p.ts ? new Date(p.ts) : null;
      const intervalPrecip = Math.max(toNumber(p.precip) ?? 0, 0);
      return {
        ts,
        temp: toNumber(p.temp),
        humidity: toNumber(p.humidity),
        pressure: toNumber(p.pressure),
        precip: intervalPrecip,
        precipAmount: intervalPrecip,
        precipTotal: toNumber(p.precipTotal),
      };
    })
    .filter((d) => d.ts instanceof Date && !Number.isNaN(d.ts.getTime()))
    .sort((a, b) => a.ts - b.ts);
}

// Daily aggregated series over at least `days` days (and always covering from 1st of current Paris month)
export async function fetchPrecipHistoryDays(days = 30) {
  if (days <= 0) return [];
  const now = new Date();
  const { year, month, iso } = getTimezoneDateParts(now, 'Europe/Paris');

  const rangeStart = shiftParisDaysUtc(iso, -(days - 1));
  const monthStartProbe = new Date(`${year}-${month}-01T00:00:00Z`);
  const monthStart = new Date(
    `${year}-${month}-01T00:00:00${getTimezoneOffsetString(monthStartProbe, 'Europe/Paris')}`,
  );
  const from = monthStart < rangeStart ? monthStart : rangeStart;

  const payload = await fetchSeries({ from, to: now, step: 'day' });
  const points = Array.isArray(payload?.points) ? payload.points : [];

  return points
    .map((p) => {
      const date = p.ts ? new Date(p.ts) : null;
      const gustHighTime = p.windGustAt ? new Date(p.windGustAt) : null;
      const precipTotal = toNumber(p.precipTotal ?? p.precip) ?? 0;
      return {
        date,
        day: p.day || null,
        precipTotal,
        tempAvg: toNumber(p.temp),
        tempHigh: toNumber(p.tempMax),
        tempLow: toNumber(p.tempMin),
        humidityAvg: toNumber(p.humidity),
        pressureAvg: toNumber(p.pressure),
        gustHigh: toNumber(p.windGust),
        gustHighTime:
          gustHighTime instanceof Date && !Number.isNaN(gustHighTime.getTime())
            ? gustHighTime
            : null,
      };
    })
    .filter((entry) => entry.date instanceof Date && !Number.isNaN(entry.date.getTime()))
    .sort((a, b) => a.date - b.date);
}

// Sunrise/Sunset via met.no API (no key required) if lat/lon known; fallback to null
export async function fetchSunTimes(lat, lon, date = new Date()) {
  try {
    if (typeof lat !== 'number' || typeof lon !== 'number') return null;
    const dateObj = new Date(date);
    if (Number.isNaN(dateObj.getTime())) return null;
    const { iso } = getTimezoneDateParts(dateObj, 'Europe/Paris');
    const cacheKey = `${lat}:${lon}:${iso}:sun`;
    if (sunCache.has(cacheKey)) return sunCache.get(cacheKey);

    const offset = getTimezoneOffsetString(dateObj, 'Europe/Paris');
    const url = `https://api.met.no/weatherapi/sunrise/3.0/sun?lat=${lat}&lon=${lon}&date=${iso}&offset=${offset}`;

    const request = (async () => {
      const res = await fetch(url);
      if (!res.ok) return null;
      const json = await res.json();
      const first = json?.properties?.sunrise?.[0] || json?.properties;
      const sunrise = first?.sunrise?.time || first?.rise?.time;
      const sunset = first?.sunset?.time || first?.set?.time;
      return sunrise && sunset ? { sunrise: new Date(sunrise), sunset: new Date(sunset) } : null;
    })();

    sunCache.set(cacheKey, request);
    return request;
  } catch (_) {
    return null;
  }
}

// Moon info (phase, rise/set) via met.no sunrise API
export async function fetchMoonInfo(lat, lon, date = new Date()) {
  try {
    if (typeof lat !== 'number' || typeof lon !== 'number') return null;
    const dateObj = new Date(date);
    if (Number.isNaN(dateObj.getTime())) return null;
    const { iso } = getTimezoneDateParts(dateObj, 'Europe/Paris');
    const cacheKey = `${lat}:${lon}:${iso}:moon`;
    if (moonCache.has(cacheKey)) return moonCache.get(cacheKey);

    const offset = getTimezoneOffsetString(dateObj, 'Europe/Paris');
    const url = `https://api.met.no/weatherapi/sunrise/3.0/moon?lat=${lat}&lon=${lon}&date=${iso}&offset=${offset}`;

    const request = (async () => {
      const res = await fetch(url);
      if (!res.ok) return null;
      const json = await res.json();
      const props = json?.properties || {};
      const src = props.moonrise?.[0] || props.moonset?.[0] || props.moonphase?.[0] || props;
      const rise = src?.moonrise?.time || src?.rise?.time || null;
      const set = src?.moonset?.time || src?.set?.time || null;
      const phaseFracRaw = src?.moonphase ?? NaN;
      const phaseFrac = Number(phaseFracRaw);
      const getPhaseInfo = () => {
        if (isNaN(phaseFrac)) return { key: null, name: null };
        const angle = phaseFrac % 360;
        if (angle === 0) return { key: 'new', name: 'Nouvelle lune' };
        if (angle > 0 && angle < 90) return { key: 'waxingCrescent', name: 'Croissant' };
        if (angle === 90) return { key: 'firstQuarter', name: 'Premier quartier' };
        if (angle > 90 && angle < 180) return { key: 'waxingGibbous', name: 'Presque pleine' };
        if (angle === 180) return { key: 'full', name: 'Pleine lune' };
        if (angle > 180 && angle < 270) return { key: 'waningGibbous', name: 'Presque nouvelle' };
        if (angle >= 270 && angle < 360) return { key: 'waningCrescent', name: 'Dernier croissant' };
        return { key: null, name: null };
      };

      const { key: phaseKey, name: phaseName } = getPhaseInfo();

      const phaseEmoji = (() => {
        switch (phaseKey) {
          case 'new': return '🌑';
          case 'waxingCrescent': return '🌒';
          case 'firstQuarter': return '🌓';
          case 'waxingGibbous': return '🌔';
          case 'full': return '🌕';
          case 'waningGibbous': return '🌖';
          case 'waningCrescent': return '🌘';
          default: return '';
        }
      })();
      const illuminated = isNaN(phaseFrac) ? null : Math.round(phaseFrac * 1000) / 10;
      return {
        moonrise: rise ? new Date(rise) : null,
        moonset: set ? new Date(set) : null,
        phaseName,
        phaseKey,
        phaseEmoji,
        phaseValue: isNaN(phaseFrac) ? null : phaseFrac,
        illuminated,
      };
    })();

    moonCache.set(cacheKey, request);
    return request;
  } catch (_) {
    return null;
  }
}

// Lunar phase helpers: compute coarse phase and next new/full moon dates (approx.)
const SYNODIC_MONTH_DAYS = 29.530588853;
const MS_PER_DAY = 86400000;
const NEW_MOON_REF = Date.UTC(2000, 0, 6, 18, 14, 0, 0);

export function getMoonAgeDays(date = new Date()) {
  const t = date.getTime();
  const daysSinceRef = (t - NEW_MOON_REF) / MS_PER_DAY;
  let age = daysSinceRef % SYNODIC_MONTH_DAYS;
  if (age < 0) age += SYNODIC_MONTH_DAYS;
  return age;
}

export function getMoonPhaseInfo(date = new Date()) {
  const age = getMoonAgeDays(date);
  const thresholds = {
    new: 0,
    firstQuarter: SYNODIC_MONTH_DAYS * 0.25,
    full: SYNODIC_MONTH_DAYS * 0.5,
    lastQuarter: SYNODIC_MONTH_DAYS * 0.75,
  };
  let phaseKey = 'new';
  if (age >= thresholds.lastQuarter - 1 && age < SYNODIC_MONTH_DAYS - 1) phaseKey = 'lastQuarter';
  else if (age >= thresholds.full - 1 && age < thresholds.lastQuarter - 1) phaseKey = 'full';
  else if (age >= thresholds.firstQuarter - 1 && age < thresholds.full - 1) phaseKey = 'firstQuarter';
  else phaseKey = 'new';

  const phaseName = ({
    new: 'Nouvelle lune',
    firstQuarter: 'Premier quartier',
    full: 'Pleine lune',
    lastQuarter: 'Dernier quartier',
  })[phaseKey];

  return { ageDays: age, phaseKey, phaseName };
}

export function getNextMoonPhases(fromDate = new Date()) {
  const age = getMoonAgeDays(fromDate);
  const cycle = SYNODIC_MONTH_DAYS;
  const half = cycle / 2;
  const daysToNextNew = (age === 0 ? 0 : cycle - age);
  const daysToNextFull = age <= half ? (half - age) : (cycle - age + half);
  const nextNew = new Date(fromDate.getTime() + daysToNextNew * MS_PER_DAY);
  const nextFull = new Date(fromDate.getTime() + daysToNextFull * MS_PER_DAY);
  return { nextNew, nextFull };
}
