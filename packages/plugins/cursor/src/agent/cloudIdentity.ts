import { AGENT_DEFINITION } from './definition.js';

export const CURSOR_CLOUD_SESSION_PURPOSE = Object.freeze({
  consumer: Object.freeze({ pluginId: 'happier.agent.cursor', localId: AGENT_DEFINITION.id }),
  purpose: 'cloud-session',
});
export const CURSOR_CLOUD_AGENTS_URL = 'https://cursor.com/agents';

export function readCursorCloudAgentId(value: unknown): string | null {
  return typeof value === 'string' && /^bc-[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/iu.test(value) ? value : null;
}

export function readCursorCloudNavigation(
  descriptor: Readonly<{ agentId: string; agent: Readonly<Record<string, unknown>> }>,
  providerSessionId?: string | null,
) {
  if (descriptor.agentId !== AGENT_DEFINITION.id || descriptor.agent.source !== 'cloud') return null;
  const id = readCursorCloudAgentId(providerSessionId ?? descriptor.agent.providerSessionId);
  return { id, url: id ? CURSOR_CLOUD_AGENTS_URL + '/' + id : null };
}
