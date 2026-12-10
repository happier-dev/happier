import { isRecord } from '@happier-dev/plugin-sdk';

export function cursorCloudAgentPath(agentId: string): string {
  return '/v1/agents/' + encodeURIComponent(agentId);
}

export function readCursorCloudRun(value: unknown, agentId: string) {
  return isRecord(value) && value.agentId === agentId && typeof value.id === 'string' && value.id
    && value.id !== '.' && value.id !== '..'
    && typeof value.status === 'string' ? { id: value.id, status: value.status, result: value.result, git: value.git } : null;
}
