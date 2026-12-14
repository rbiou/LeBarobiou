import test from 'node:test';
import assert from 'node:assert/strict';
import { floorTo5MinSlot, normalizeWuObservation } from './wuClient.js';
import { resolveSeriesParams } from './queries.js';

test('floorTo5MinSlot aligns /current and /all/1day onto the same 5-min UTC slot', () => {
  const fromCurrent = floorTo5MinSlot(new Date('2026-12-14T18:52:11Z'));
  const fromAll1Day = floorTo5MinSlot(new Date('2026-12-14T18:54:18Z'));
  assert.equal(fromCurrent.toISOString(), '2026-12-14T18:50:00.000Z');
  assert.equal(fromAll1Day.toISOString(), '2026-12-14T18:50:00.000Z');
});

test('normalizeWuObservation maps all current + aggregated fields and captures unknown fields in extra', () => {
  const obs = normalizeWuObservation(
    {
      stationID: 'ITEST1',
      obsTimeUtc: '2026-12-14T18:54:18Z',
      obsTimeLocal: '2026-12-14 19:54:18',
      epoch: 1797274458,
      lat: 45.0,
      lon: 0.0,
      solarRadiationHigh: 120.5,
      uvHigh: 2.0,
      winddirAvg: 245,
      humidityAvg: 88,
      humidityHigh: 90,
      humidityLow: 86,
      qcStatus: 1,
      futureSensor: 42,
      metric: {
        tempAvg: 11.2,
        tempHigh: 11.4,
        tempLow: 11.0,
        dewptAvg: 9.3,
        heatindexAvg: 11.2,
        windchillAvg: 11.2,
        pressureMin: 1015.0,
        pressureMax: 1015.4,
        pressureTrend: 0.2,
        windspeedAvg: 5.5,
        windgustHigh: 12.8,
        precipRate: 0.5,
        precipTotal: 1.25,
      },
    },
    'wu_1day',
  );

  assert.equal(obs.slotAt.toISOString(), '2026-12-14T18:50:00.000Z');
  assert.equal(obs.temp, 11.2);
  assert.equal(obs.tempHigh, 11.4);
  assert.equal(obs.tempLow, 11.0);
  assert.equal(obs.pressure, 1015.2);
  assert.equal(obs.pressureTrend, 0.2);
  assert.equal(obs.windGustHigh, 12.8);
  assert.equal(obs.solarRadiation, 120.5);
  assert.equal(obs.uv, 2.0);
  assert.deepEqual(obs.extra, { futureSensor: 42 });
});

test('resolveSeriesParams auto-selects step and enforces safety caps', () => {
  const autoDay = resolveSeriesParams({
    from: '2026-12-14T00:00:00Z',
    to: '2026-12-14T20:00:00Z',
  });
  assert.equal(autoDay.step, 'raw');

  const autoWeek = resolveSeriesParams({
    from: '2026-12-07T00:00:00Z',
    to: '2026-12-14T00:00:00Z',
  });
  assert.equal(autoWeek.step, 'hour');

  const autoMonth = resolveSeriesParams({
    from: '2026-11-14T00:00:00Z',
    to: '2026-12-14T00:00:00Z',
  });
  assert.equal(autoMonth.step, 'day');

  const autoMultiYear = resolveSeriesParams({
    from: '2024-01-01T00:00:00Z',
    to: '2026-12-14T00:00:00Z',
  });
  assert.equal(autoMultiYear.step, 'month');

  assert.throws(
    () =>
      resolveSeriesParams({
        from: '2026-01-01T00:00:00Z',
        to: '2026-12-14T00:00:00Z',
        step: 'raw',
      }),
    (err) => err.statusCode === 400,
  );
});
