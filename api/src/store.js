// Leaderboard storage. Redis when REDIS_HOST/REDIS_URL is set (shared by every api
// replica), otherwise an in-memory map (single process, for local dev only).
// One entry per callsign: we keep each racer's best time.

import { createClient } from 'redis';

const BOARD_KEY = 'hexgl:board';            // sorted set: member = name key, score = best time (ms)
const ENTRY_PREFIX = 'hexgl:racer:';        // hash per racer: display name, laps, updatedAt

const keyOf = (name) => name.toLowerCase();

export class MemoryStore {
  kind = 'memory';
  #best = new Map(); // key -> { name, timeMs, laps, updatedAt }

  async connect() {}
  async ping() { return true; }
  async close() {}

  async submit({ name, timeMs, laps }) {
    const key = keyOf(name);
    const prev = this.#best.get(key);
    const personalBest = !prev || timeMs < prev.timeMs;
    if (personalBest) this.#best.set(key, { name, timeMs, laps, updatedAt: Date.now() });
    const bestMs = personalBest ? timeMs : prev.timeMs;
    const all = this.#sorted();
    const rank = all.filter((e) => e.timeMs < bestMs).length + 1;
    return { personalBest, bestMs, rank, total: all.length };
  }

  async top(limit) {
    return this.#sorted().slice(0, limit).map(({ name, timeMs }) => ({ name, timeMs }));
  }

  #sorted() {
    return [...this.#best.values()].sort((a, b) => a.timeMs - b.timeMs);
  }
}

export class RedisStore {
  kind = 'redis';

  constructor(url) {
    this.client = createClient({
      url,
      socket: { connectTimeout: 3000, reconnectStrategy: (n) => Math.min(n * 200, 3000) },
    });
    this.client.on('error', (err) => console.error(JSON.stringify({ level: 'error', msg: 'redis', err: err.message })));
  }

  async connect() { await this.client.connect(); }
  async close() { try { await this.client.quit(); } catch { /* already closed */ } }

  async ping() {
    try { return (await this.client.ping()) === 'PONG'; } catch { return false; }
  }

  async submit({ name, timeMs, laps }) {
    const key = keyOf(name);
    // LT: only lower the stored time (Redis >= 6.2). CH: report whether it changed.
    const changed = await this.client.zAdd(BOARD_KEY, { score: timeMs, value: key }, { comparison: 'LT', CH: true });
    const personalBest = changed > 0;
    if (personalBest) {
      await this.client.hSet(ENTRY_PREFIX + key, {
        name, timeMs: String(timeMs), laps: laps.join(','), updatedAt: String(Date.now()),
      });
    }
    const [bestScore, total] = await Promise.all([
      this.client.zScore(BOARD_KEY, key),
      this.client.zCard(BOARD_KEY),
    ]);
    const bestMs = Number(bestScore);
    // Racers strictly faster than this one, +1.
    const faster = await this.client.zCount(BOARD_KEY, '-inf', `(${bestMs}`);
    return { personalBest, bestMs, rank: faster + 1, total };
  }

  async top(limit) {
    const rows = await this.client.zRangeWithScores(BOARD_KEY, 0, limit - 1);
    if (!rows.length) return [];
    const multi = this.client.multi();
    rows.forEach((r) => multi.hGet(ENTRY_PREFIX + r.value, 'name'));
    const names = await multi.exec();
    return rows.map((r, i) => ({ name: names[i] || r.value, timeMs: r.score }));
  }
}

export function storeFromEnv(env = process.env) {
  if (env.REDIS_URL) return new RedisStore(env.REDIS_URL);
  if (env.REDIS_HOST) {
    const auth = env.REDIS_PASSWORD ? `:${encodeURIComponent(env.REDIS_PASSWORD)}@` : '';
    return new RedisStore(`redis://${auth}${env.REDIS_HOST}:${env.REDIS_PORT || 6379}`);
  }
  return new MemoryStore();
}
