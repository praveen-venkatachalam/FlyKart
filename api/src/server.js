import { createApp } from './app.js';
import { createMetrics } from './metrics.js';
import { storeFromEnv } from './store.js';
import { Commentator } from './commentator.js';

const env = process.env;
const int = (v, d) => (Number.isFinite(Number.parseInt(v, 10)) ? Number.parseInt(v, 10) : d);

const config = {
  port: int(env.PORT, 3000),
  version: env.APP_VERSION || 'dev',
  trustProxy: int(env.TRUST_PROXY_HOPS, 1),
  writesPerMinutePerIp: int(env.WRITES_PER_MINUTE_PER_IP, 60),
};

const metrics = createMetrics();
const store = storeFromEnv(env);
const commentator = new Commentator({
  enabled: env.AI_ENABLED !== 'false',
  modelId: env.BEDROCK_MODEL_ID,
  region: env.AWS_REGION,
  apiKey: env.BEDROCK_API_KEY,
  perMinute: int(env.AI_CALLS_PER_MINUTE, 30),
  timeoutMs: int(env.AI_TIMEOUT_MS, 8000),
  metrics,
});

await store.connect();
const app = createApp({ store, commentator, metrics, config });
const server = app.listen(config.port, () => {
  console.log(JSON.stringify({
    level: 'info', msg: 'api listening', port: config.port, store: store.kind,
    ai: commentator.enabled ? commentator.modelId : 'off', version: config.version,
  }));
});

// Kubernetes sends SIGTERM on rollout/scale-down: stop accepting, finish in-flight, exit.
let stopping = false;
function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  console.log(JSON.stringify({ level: 'info', msg: 'shutting down', signal }));
  server.close(async () => {
    await store.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
