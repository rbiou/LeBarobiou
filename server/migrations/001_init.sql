-- Dedicated schema isolating all LeBarobiou tables from other schemas (e.g. public)
CREATE SCHEMA IF NOT EXISTS lebarobiou;

CREATE TABLE IF NOT EXISTS lebarobiou.stations (
  station_id         TEXT PRIMARY KEY,
  name               TEXT,
  neighborhood       TEXT,
  country            TEXT,
  software_type      TEXT,
  lat                DOUBLE PRECISION,
  lon                DOUBLE PRECISION,
  elevation          REAL,
  timezone           TEXT NOT NULL DEFAULT 'Europe/Paris',
  realtime_frequency INTEGER,
  first_observed_at  TIMESTAMPTZ,
  last_synced_at     TIMESTAMPTZ,
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Single source of truth: 1 row per normalized 5-minute UTC slot (:00, :05, ..., :55)
CREATE TABLE IF NOT EXISTS lebarobiou.observations (
  station_id           TEXT NOT NULL REFERENCES lebarobiou.stations(station_id),
  slot_at              TIMESTAMPTZ NOT NULL,
  observed_at          TIMESTAMPTZ NOT NULL,
  obs_time_local       TEXT,
  epoch                BIGINT,
  qc_status            SMALLINT,

  -- Temperature & feels-like (°C)
  temp                 REAL,
  temp_high            REAL,
  temp_low             REAL,
  dew_point            REAL,
  dew_point_high       REAL,
  dew_point_low        REAL,
  heat_index           REAL,
  heat_index_high      REAL,
  heat_index_low       REAL,
  wind_chill           REAL,
  wind_chill_high      REAL,
  wind_chill_low       REAL,

  -- Humidity (%)
  humidity             REAL,
  humidity_high        REAL,
  humidity_low         REAL,

  -- Pressure (hPa)
  pressure             REAL,
  pressure_min         REAL,
  pressure_max         REAL,
  pressure_trend       REAL,

  -- Wind (km/h & degrees)
  wind_speed           REAL,
  wind_speed_high      REAL,
  wind_speed_low       REAL,
  wind_gust            REAL,
  wind_gust_high       REAL,
  wind_gust_low        REAL,
  wind_dir             SMALLINT,

  -- Precipitation (mm/h & mm)
  precip_rate          REAL,
  precip_total         REAL,
  precip_delta         REAL,

  -- Solar & UV
  solar_radiation      REAL,
  uv                   REAL,

  -- Source tracking & future-proof extra fields
  source               TEXT NOT NULL DEFAULT 'wu_current',
  extra                JSONB,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  PRIMARY KEY (station_id, slot_at)
);

-- Support fast lookups by exact observed_at as well
CREATE INDEX IF NOT EXISTS idx_observations_station_observed_at
  ON lebarobiou.observations (station_id, observed_at DESC);
