import Fastify from 'fastify';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import { config } from './config.js';
import { TtlCache } from './cache.js';
import { getCurrentSnapshot, getSeries, getHealthStatus } from './queries.js';

export function buildApi({ cache = new TtlCache({ ttlMs: config.cacheTtlMs }) } = {}) {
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
      return cb(new Error('CORS origin not allowed'), false);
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
    const cacheKey = 'current';
    const cached = cache.get(cacheKey);
    if (cached) {
      reply.header('X-Cache', 'HIT');
      reply.header('Cache-Control', 'public, max-age=30');
      return cached;
    }

    const data = await getCurrentSnapshot();
    if (!data) {
      return reply.code(404).send({ error: 'No observations stored yet' });
    }

    cache.set(cacheKey, data);
    reply.header('X-Cache', 'MISS');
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
    const cached = cache.get(cacheKey);
    if (cached) {
      reply.header('X-Cache', 'HIT');
      reply.header('Cache-Control', 'public, max-age=60');
      return cached;
    }

    try {
      const payload = await getSeries({ from, to, step });
      cache.set(cacheKey, payload);
      reply.header('X-Cache', 'MISS');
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
