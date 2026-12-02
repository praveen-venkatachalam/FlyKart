import os from 'node:os';
import express from 'express';
import { validateScore, clampLimit } from './validate.js';
import { validateRace } from './commentator.js';

/** Tiny fixed-window limiter keyed by client IP. Per pod; good enough as an abuse brake. */
export function rateLimiter({ windowMs, max }) {
  const hits = new Map();
  setInterval(() => hits.clear(), windowMs).unref();
  return (req, res, next) => {
    const key = req.ip || 'unknown';
    const n = (hits.get(key) || 0) + 1;
    hits.set(key, n);
    if (n > max) {
      res.set('Retry-After', String(Math.ceil(windowMs / 1000)));
      return res.status(429).json({ error: 'too many requests, slow down' });
    }
    next();
  };
}

/**
 * @param {object} deps
 * @param {import('./store.js').MemoryStore | import('./store.js').RedisStore} deps.store
 * @param {import('./commentator.js').Commentator} deps.commentator
 * @param {ReturnType<import('./metrics.js').createMetrics>} deps.metrics
 * @param {object} deps.config
 */
export function createApp({ store, commentator, metrics, config }) {
  const app = express();
  app.disable('x-powered-by');
  // Requests arrive through the game's nginx (and maybe an ingress / load balancer).
  app.set('trust proxy', config.trustProxy);
  app.use(express.json({ limit: '4kb' }));

  app.use((req, res, next) => {
    const end = metrics.http.startTimer();
    res.on('finish', () => {
      end({ method: req.method, route: req.route?.path ?? 'unmatched', status: res.statusCode });
    });
    next();
  });

  // ---- probes & metrics (not exposed through the game's /api/ proxy) ----
  app.get('/healthz', (_req, res) => res.json({ ok: true }));
  app.get('/readyz', async (_req, res) => {
    const ok = await store.ping();
    res.status(ok ? 200 : 503).json({ ok, store: store.kind });
  });
  app.get('/metrics', async (_req, res) => {
    res.set('Content-Type', metrics.registry.contentType);
    res.send(await metrics.registry.metrics());
  });

  // ---- public API ----
  const api = express.Router();
  const writeLimit = rateLimiter({ windowMs: 60_000, max: config.writesPerMinutePerIp });

  api.get('/info', (_req, res) => {
    res.json({
      pod: os.hostname(),
      version: config.version,
      store: store.kind,
      ai: commentator.enabled ? 'bedrock' : 'off',
    });
  });

  api.get('/scores', async (req, res, next) => {
    try {
      const limit = clampLimit(req.query.limit);
      res.set('Cache-Control', 'no-store');
      res.json({ scores: await store.top(limit) });
    } catch (err) { next(err); }
  });

  api.post('/scores', writeLimit, async (req, res, next) => {
    const v = validateScore(req.body);
    if (!v.ok) {
      metrics.rejected.inc({ reason: 'invalid' });
      return res.status(400).json({ error: v.error });
    }
    try {
      const result = await store.submit(v.value);
      metrics.scores.inc({ personal_best: String(result.personalBest) });
      const top = await store.top(10);
      res.status(201).json({ ...result, top });
    } catch (err) { next(err); }
  });

  api.post('/commentary', writeLimit, async (req, res, next) => {
    const race = validateRace(req.body);
    if (!race) return res.status(400).json({ error: 'invalid race result' });
    try {
      res.json(await commentator.comment(race));
    } catch (err) { next(err); }
  });

  app.use('/api', api);

  app.use((_req, res) => res.status(404).json({ error: 'not found' }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    console.error(JSON.stringify({ level: 'error', msg: 'request failed', err: err.message }));
    res.status(err.status && err.status < 500 ? err.status : 500).json({ error: 'internal error' });
  });

  return app;
}
