export const KILO_CLOUD_ORIGIN = 'https://kilo.ai';
export const KILO_CLOUD_GATEWAY_ORIGIN = 'https://ai-gateway.kilo.ai';
export const KILO_CLOUD_GATEWAY_BASE = `${KILO_CLOUD_GATEWAY_ORIGIN}/api/v1`;
export const KILO_CLOUD_SELECTED_KEY_ENV = {
  KILO_AUTH_CONTENT: '{}',
  KILO_WEB_APP_URL: KILO_CLOUD_ORIGIN,
  CLOUD_AGENT_NEXT_BASE_URL: 'https://cloud-agent-next.kilosessions.ai',
  KILO_API_URL: 'https://api.kilo.ai',
  KILO_AI_GATEWAY_URL: KILO_CLOUD_GATEWAY_BASE,
};
export const KILO_CLOUD_KEY_ENV = 'KILO_API_KEY';
export const KILO_CLOUD_ACCOUNT = { pluginId: 'happier.agent.kilo', localId: 'kilo-cloud' } as const;
export const KILO_CLOUD_PURPOSE = 'kilo-cloud';
export const KILO_CLOUD_QUALIFIED_PURPOSE = {
  consumer: { pluginId: KILO_CLOUD_ACCOUNT.pluginId, localId: 'kilo' },
  purpose: KILO_CLOUD_PURPOSE,
} as const;
