import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateScore } from '../src/validate.js';
import { MemoryStore } from '../src/store.js';
import { Commentator, sanitizeLine, validateRace, formatTime } from '../src/commentator.js';
import { createApp } from '../src/app.js';
import { createMetrics } from '../src/metrics.js';

const race = { name: 'Ada', timeMs: 270_000, laps: [92_000, 90_000, 88_000] };

test('validateScore accepts a real race and rejects tampering', () => {
  assert.equal(validateScore(race).ok, true);
  assert.equal(validateScore({ ...race, name: '<script>' }).ok, false);
  assert.equal(validateScore({ ...race, timeMs: 1000, laps: [400, 300, 300] }).ok, false);
  assert.equal(validateScore({ ...race, laps: [10_000, 10_000, 250_000] }).ok, false);
  assert.equal(validateScore({ ...race, timeMs: 200_000 }).ok, false);
  assert.equal(validateScore(null).ok, false);
});

test('MemoryStore keeps best time per callsign and ranks', async () => {
  const s = new MemoryStore();
  let r = await s.submit(race);
  assert.deepEqual([r.rank, r.total, r.personalBest], [1, 1, true]);
  r = await s.submit({ ...race, timeMs: 300_000 });
  assert.deepEqual([r.rank, r.total, r.personalBest, r.bestMs], [1, 1, false, 270_000]);
  r = await s.submit({ ...race, name: 'Bob', timeMs: 260_000 });
  assert.deepEqual([r.rank, r.total], [1, 2]);
  assert.deepEqual((await s.top(10)).map((e) => e.name), ['Bob', 'Ada']);
});

test('sanitizeLine strips quotes, newlines and caps length', () => {
  assert.equal(sanitizeLine('"Hello\nworld"'), 'Hello world');
  assert.ok(sanitizeLine('word '.repeat(100)).length <= 201);
});

test('validateRace only lets numbers through', () => {
  assert.ok(validateRace({ timeMs: 1, rank: 1, total: 1, laps: [1, 1, 1] }));
  assert.equal(validateRace({ timeMs: 'x', rank: 1, total: 1, laps: [1, 1, 1] }), null);
  assert.equal(validateRace({ timeMs: 1, rank: 5, total: 2, laps: [1, 1, 1] }), null);
});

test('Commentator falls back when disabled, on error and on refusal', async () => {
  const metrics = createMetrics();
  const r = { timeMs: 270_000, laps: [92_000, 90_000, 88_000], rank: 1, total: 3, personalBest: true };
  const off = new Commentator({ enabled: false, metrics });
  assert.equal((await off.comment(r)).source, 'fallback');

  const failing = { messages: { create: async () => { throw new Error('boom'); } } };
  const c1 = new Commentator({ enabled: true, modelId: 'm', perMinute: 5, timeoutMs: 100, metrics, client: failing });
  assert.equal((await c1.comment(r)).source, 'fallback');

  const refusing = { messages: { create: async () => ({ stop_reason: 'refusal', content: [] }) } };
  const c2 = new Commentator({ enabled: true, modelId: 'm', perMinute: 5, timeoutMs: 100, metrics, client: refusing });
  assert.equal((await c2.comment(r)).source, 'fallback');

  const ok = { messages: { create: async () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: '"What a run!"' }], usage: { input_tokens: 10, output_tokens: 5 } }) } };
  const c3 = new Commentator({ enabled: true, modelId: 'm', perMinute: 1, timeoutMs: 100, metrics, client: ok });
  assert.deepEqual(await c3.comment(r), { line: 'What a run!', source: 'ai' });
  assert.equal((await c3.comment(r)).source, 'fallback', 'budget of 1/min is exhausted');
  assert.equal(formatTime(270_000), '4:30.0');
});

test('HTTP API: post score, read board, commentary, metrics', async () => {
  const metrics = createMetrics();
  const app = createApp({
    store: new MemoryStore(),
    commentator: new Commentator({ enabled: false, metrics }),
    metrics,
    config: { version: 't', trustProxy: 1, writesPerMinutePerIp: 100 },
  });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const post = (p, b) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
    let res = await post('/api/scores', race);
    assert.equal(res.status, 201);
    const body = await res.json();
    assert.equal(body.rank, 1);
    assert.equal(body.top[0].name, 'Ada');

    res = await post('/api/scores', { ...race, timeMs: 5 });
    assert.equal(res.status, 400);

    res = await fetch(base + '/api/scores?limit=5');
    assert.equal((await res.json()).scores.length, 1);

    res = await post('/api/commentary', { timeMs: race.timeMs, laps: race.laps, rank: 1, total: 1, personalBest: true });
    const cm = await res.json();
    assert.equal(cm.source, 'fallback');
    assert.ok(cm.line.includes('4:30.0'));

    res = await fetch(base + '/metrics');
    assert.match(await res.text(), /hexgl_scores_submitted_total/);
    assert.equal((await fetch(base + '/readyz')).status, 200);
  } finally {
    server.close();
  }
});
