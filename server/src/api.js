import Fastify from 'fastify';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import { config } from './config.js';
import { TtlCache } from './cache.js';
import { getCurrentSnapshot, getSeries, getHealthStatus } from './queries.js';

export function buildApi({ cache = new TtlCache({ ttlMs: config.cacheTtlMs }) } = {}) {
  const inFlight = new Map();

  // Coalesce concurrent cache-miss requests for the same key into a single DB execution
  const cachedOrLoad = async (key, loader) => {
    const cached = cache.get(key);
    if (cached !== undefined) {
      return { value: cached, hit: true };
    }
    if (inFlight.has(key)) {
      const value = await inFlight.get(key);
      return { value, hit: true };
    }
    const promise = (async () => {
      try {
        const value = await loader();
        if (value !== null && value !== undefined) {
          cache.set(key, value);
        }
        return value;
      } finally {
        inFlight.delete(key);
      }
    })();
    inFlight.set(key, promise);
    const value = await promise;
    return { value, hit: false };
  };

  const app = Fastify({
    logger: {
      level: process.env.LOG_LEVEL || 'info',
    },
    trustProxy: true,
  });

  app.register(cors, {
    origin: (origin, cb) => {
      // Allow non-browser clients (curl/healthchecks) and whitelisted origins
      if (!origin) return cb(null, true);
      if (config.corsOrigins.includes('*') || config.corsOrigins.includes(origin)) {
        return cb(null, true);
      }
      return cb(null, false);
    },
    methods: ['GET', 'OPTIONS'],
  });

  app.register(rateLimit, {
    max: config.rateLimitMax,
    timeWindow: config.rateLimitWindowMs,
    allowList: ['127.0.0.1', '::1'],
  });

  // Read-only health check for Docker / monitoring
  app.get('/api/health', async (_request, reply) => {
    try {
      const health = await getHealthStatus();
      return reply.code(200).send(health);
    } catch (err) {
      app.log.error(err);
      return reply.code(503).send({ ok: false, error: 'Database unavailable' });
    }
  });

  // Latest observation + station metadata + 1h trends
  app.get('/api/current', async (_request, reply) => {
    const { value: data, hit } = await cachedOrLoad('current', () => getCurrentSnapshot());
    if (!data) {
      return reply.code(404).send({ error: 'No observations stored yet' });
    }

    reply.header('X-Cache', hit ? 'HIT' : 'MISS');
    reply.header('Cache-Control', 'public, max-age=30');
    return data;
  });

  // Generic time-series endpoint: GET /api/series?from=...&to=...&step=raw|hour|day|month
  app.get('/api/series', async (request, reply) => {
    const { from, to, step } = request.query || {};

    // Round cache key timestamps to the minute so concurrent dashboard loads hit cache
    const roundMinKey = (val) => {
      if (!val) return 'default';
      const d = new Date(val);
      if (Number.isNaN(d.getTime())) return String(val);
      return String(Math.floor(d.getTime() / 60_000));
    };
    const cacheKey = `series:${step || 'auto'}:${roundMinKey(from)}:${roundMinKey(to)}`;

    try {
      const { value: payload, hit } = await cachedOrLoad(cacheKey, () =>
        getSeries({ from, to, step }),
      );
      reply.header('X-Cache', hit ? 'HIT' : 'MISS');
      reply.header('Cache-Control', 'public, max-age=60');
      return payload;
    } catch (err) {
      if (err.statusCode === 400) {
        return reply.code(400).send({ error: err.message });
      }
      throw err;
    }
  });

  return { app, cache };
}
