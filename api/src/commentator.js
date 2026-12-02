// AI race commentator: one line of trackside commentary per finished race, written
// by Claude on Amazon Bedrock. Any failure (no credentials, timeout, refusal, budget
// exhausted) falls back to a prewritten line, so the game never depends on the model.

import { AnthropicBedrockMantle } from '@anthropic-ai/bedrock-sdk';

const SYSTEM_PROMPT = [
  'You are the trackside commentator for "HexGL: Cluster Cup", an anti-gravity racing game',
  'played at a cloud engineering workshop. Write ONE line of energetic, playful commentary',
  '(at most 25 words) reacting to the race result you are given. Light cloud or Kubernetes',
  'puns are welcome. Call the racer "the pilot". Plain text only: no quotation marks, emoji,',
  'hashtags, or names of real people, brands or franchises.',
].join(' ');

const MAX_LINE_CHARS = 200;

export function formatTime(ms) {
  const m = Math.floor(ms / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const t = Math.floor((ms % 1000) / 100);
  return `${m}:${String(s).padStart(2, '0')}.${t}`;
}

/** Keep the model's output to one short plain-text line. */
export function sanitizeLine(text) {
  let line = String(text ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/["“”«»`*_#]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (line.length > MAX_LINE_CHARS) {
    line = line.slice(0, MAX_LINE_CHARS);
    line = line.slice(0, Math.max(line.lastIndexOf(' '), 0) || MAX_LINE_CHARS).replace(/[,;:\s]+$/, '') + '…';
  }
  return line;
}

const FALLBACKS = {
  first: [
    'New track record at {time}! The whole cluster just scaled up to watch that one.',
    'Top of the board at {time}. Somebody page the other pilots, this is an incident.',
  ],
  podium: [
    'A podium finish at {time}. Zero downtime, all speed.',
    '{time} and straight onto the podium. That line through the final corner was pure GitOps: declarative and fast.',
  ],
  personalBest: [
    'Personal best at {time}! That is what a clean rolling update looks like.',
    'The pilot just beat their own record with {time}. Promote that build to production!',
  ],
  steady: [
    '{time} on the clock. Stable, observable, and still hungry for more.',
    'Three laps, {time}, no crashes. The SREs approve.',
    'The pilot crosses the line at {time}. Plenty of headroom left to autoscale that speed.',
    '{time}! Steady pace, healthy probes, and a leaderboard waiting to be conquered.',
  ],
};

function pick(list) { return list[Math.floor(Math.random() * list.length)]; }

export function fallbackLine({ timeMs, rank, personalBest }) {
  const bucket = rank === 1 ? 'first' : rank <= 3 ? 'podium' : personalBest ? 'personalBest' : 'steady';
  return pick(FALLBACKS[bucket]).replace('{time}', formatTime(timeMs));
}

/** Validate the numbers the browser sends for commentary. Only numbers reach the prompt. */
export function validateRace(body) {
  const timeMs = Number(body?.timeMs);
  const rank = Number(body?.rank);
  const total = Number(body?.total);
  const laps = Array.isArray(body?.laps) ? body.laps.map(Number) : [];
  const ok =
    Number.isInteger(timeMs) && timeMs > 0 && timeMs < 3_600_000 &&
    Number.isInteger(rank) && rank >= 1 &&
    Number.isInteger(total) && total >= rank && total < 1_000_000 &&
    laps.length === 3 && laps.every((l) => Number.isInteger(l) && l > 0 && l < 3_600_000);
  if (!ok) return null;
  return { timeMs, rank, total, laps, personalBest: body.personalBest === true };
}

function describe(race) {
  const fastest = race.laps.indexOf(Math.min(...race.laps)) + 1;
  return [
    `Race time: ${formatTime(race.timeMs)} over 3 laps.`,
    `Lap times: ${race.laps.map(formatTime).join(', ')} (fastest was lap ${fastest}).`,
    `Leaderboard position: ${race.rank} of ${race.total} pilots.`,
    race.personalBest ? 'This is a new personal best for the pilot.' : 'Not a personal best this time.',
  ].join('\n');
}

export class Commentator {
  #client;
  #calls = [];

  /**
   * @param {object} o
   * @param {boolean} o.enabled
   * @param {string} o.modelId     Bedrock model ID, e.g. anthropic.claude-opus-5-5
   * @param {string} [o.region]
   * @param {string} [o.apiKey]    Bedrock API key; otherwise the AWS credential chain (Pod Identity / IRSA / env)
   * @param {number} o.perMinute   max model calls per minute per pod (cost guard)
   * @param {number} o.timeoutMs
   * @param {object} [o.metrics]
   * @param {object} [o.client]    injectable for tests
   */
  constructor({ enabled, modelId, region, apiKey, perMinute, timeoutMs, metrics, client }) {
    this.enabled = Boolean(enabled && modelId);
    this.modelId = modelId;
    this.perMinute = perMinute;
    this.timeoutMs = timeoutMs;
    this.metrics = metrics;
    if (this.enabled) {
      this.#client = client ?? new AnthropicBedrockMantle({
        awsRegion: region || undefined,
        ...(apiKey ? { apiKey } : {}),
        maxRetries: 0,
        timeout: timeoutMs,
      });
    }
  }

  #withinBudget() {
    const now = Date.now();
    this.#calls = this.#calls.filter((t) => now - t < 60_000);
    if (this.#calls.length >= this.perMinute) return false;
    this.#calls.push(now);
    return true;
  }

  #fallback(race, reason) {
    this.metrics?.commentary.inc({ source: 'fallback', reason });
    return { line: fallbackLine(race), source: 'fallback' };
  }

  async comment(race) {
    if (!this.enabled) return this.#fallback(race, 'disabled');
    if (!this.#withinBudget()) return this.#fallback(race, 'budget');

    const stop = this.metrics?.latency.startTimer();
    try {
      const response = await this.#client.messages.create(
        {
          model: this.modelId,
          max_tokens: 1024,
          output_config: { effort: 'low' },
          system: SYSTEM_PROMPT,
          messages: [{ role: 'user', content: describe(race) }],
        },
        { timeout: this.timeoutMs },
      );
      stop?.({ outcome: 'ok' });

      if (response.stop_reason === 'refusal') return this.#fallback(race, 'refusal');
      const text = response.content
        .filter((b) => b.type === 'text')
        .map((b) => b.text)
        .join(' ');
      const line = sanitizeLine(text);
      if (!line) return this.#fallback(race, 'empty');

      this.metrics?.commentary.inc({ source: 'ai', reason: 'ok' });
      this.metrics?.tokens.inc({ direction: 'input' }, response.usage?.input_tokens ?? 0);
      this.metrics?.tokens.inc({ direction: 'output' }, response.usage?.output_tokens ?? 0);
      return { line, source: 'ai' };
    } catch (err) {
      stop?.({ outcome: 'error' });
      console.error(JSON.stringify({ level: 'warn', msg: 'commentary failed', err: err?.message, status: err?.status }));
      return this.#fallback(race, 'error');
    }
  }
}
