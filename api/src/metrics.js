import client from 'prom-client';

export function createMetrics() {
  const registry = new client.Registry();
  client.collectDefaultMetrics({ register: registry, prefix: 'hexgl_api_' });

  const http = new client.Histogram({
    name: 'hexgl_http_request_duration_seconds',
    help: 'API request duration',
    labelNames: ['method', 'route', 'status'],
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
    registers: [registry],
  });

  const scores = new client.Counter({
    name: 'hexgl_scores_submitted_total',
    help: 'Race results submitted',
    labelNames: ['personal_best'],
    registers: [registry],
  });

  const rejected = new client.Counter({
    name: 'hexgl_scores_rejected_total',
    help: 'Score submissions rejected by validation or rate limit',
    labelNames: ['reason'],
    registers: [registry],
  });

  const commentary = new client.Counter({
    name: 'hexgl_commentary_total',
    help: 'Commentary lines served, by source (ai or fallback) and reason',
    labelNames: ['source', 'reason'],
    registers: [registry],
  });

  const latency = new client.Histogram({
    name: 'hexgl_bedrock_request_duration_seconds',
    help: 'Latency of Bedrock model calls',
    labelNames: ['outcome'],
    buckets: [0.25, 0.5, 1, 2, 3, 5, 8, 13],
    registers: [registry],
  });

  const tokens = new client.Counter({
    name: 'hexgl_bedrock_tokens_total',
    help: 'Tokens used by Bedrock model calls',
    labelNames: ['direction'],
    registers: [registry],
  });

  return { registry, http, scores, rejected, commentary, latency, tokens };
}
