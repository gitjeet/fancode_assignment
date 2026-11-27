// Central configuration. Every value can be overridden by an environment variable.
const env = process.env;

export function loadConfig() {
  return {
    port: Number(env.PORT ?? 8080),
    host: env.HOST ?? '127.0.0.1',
    dbPath: env.DB_PATH ?? './data/fancode.db',

    
    primaryProvider: env.PRIMARY_PROVIDER ?? 'provider-a',
    providers: ['provider-a', 'provider-b'],

    matches: [
      {
        id: 'match-1001',
        providerMatchIds: { 'provider-a': 'a-match-1001', 'provider-b': 'b-match-1001' },
      },
    ],

    pollIntervalMs: Number(env.POLL_INTERVAL_MS ?? 5000),
    providerBBaseUrl: env.PROVIDER_B_BASE_URL ?? null, 
    webhookUrl: env.WEBHOOK_URL ?? null, 
  };
}

export function providerOrder(config) {
  return [config.primaryProvider, ...config.providers.filter((p) => p !== config.primaryProvider)];
}
