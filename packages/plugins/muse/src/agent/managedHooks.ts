import type { AgentSessionRuntime } from '@happier-dev/plugin-sdk/agents/runtime';
import { readJsonRpcApplicationRejection } from '@happier-dev/plugin-sdk/exec/protocol-clients';

import { isMuseMspSessionNotFound, readMuseMspErrorKind, type MuseMsp } from './msp.js';
import { readMuseRecord } from './nativeInput.js';

export function createMuseManagedHooks(
  client: MuseMsp['client'],
  sessionId: string,
): NonNullable<AgentSessionRuntime['managedSessionHooks']> {
  return {
    async list(options) {
      try {
        const { hooks } = readMuseRecord(await client.request('hook/list', { sessionId }, options));
        if (!Array.isArray(hooks)) throw new Error('Invalid Muse hook inventory');
        return { ok: true, hooks: hooks.map(value => {
          const { key, event, handlerKind, enabled } = readMuseRecord(value);
          if (typeof key !== 'string' || typeof event !== 'string'
            || typeof handlerKind !== 'string' || typeof enabled !== 'boolean') {
            throw new Error('Invalid Muse hook entry');
          }
          const scope = handlerKind === 'project' ? 'workspace'
            : handlerKind === 'managed' || handlerKind === 'user' || handlerKind === 'plugin' ? handlerKind : 'unknown';
          return {
            id: key,
            name: event,
            event,
            source: 'Muse',
            scope,
            enabled,
            policyReadOnly: scope === 'managed',
            restartRequired: false,
          };
        }) };
      } catch (error) {
        if (options?.signal?.aborted) {
          return { ok: false, diagnostic: { code: 'canceled', retryable: false } };
        }
        if (isMuseMspSessionNotFound(readMuseMspErrorKind(error))) {
          return { ok: false, diagnostic: { code: 'session_unavailable', retryable: true } };
        }
        if (readJsonRpcApplicationRejection(error)?.code === -32601) {
          return { ok: false, diagnostic: { code: 'unsupported', retryable: false } };
        }
        throw error;
      }
    },
  };
}
