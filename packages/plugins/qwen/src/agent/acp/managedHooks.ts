import { isRecord } from '@happier-dev/plugin-sdk';
import type { AgentAcpRuntimeDefinition } from '@happier-dev/plugin-sdk/agents/runtime';

export const QWEN_ACP_MANAGED_HOOKS: NonNullable<AgentAcpRuntimeDefinition['managedHooks']> = {
  list: {
    methods: ['qwen/status/session/hooks'],
    buildParams: ({ providerSessionId }) => ({ sessionId: providerSessionId }),
    readResult(response, { providerSessionId }) {
      if (!isRecord(response) || response.v !== 1 || typeof response.sessionId !== 'string'
        || typeof response.disabled !== 'boolean' || !Array.isArray(response.hooks)) {
        throw new Error('Invalid Qwen Session hooks response');
      }
      if (response.sessionId !== providerSessionId) {
        return { ok: false, diagnostic: { code: 'session_unavailable', retryable: true } };
      }
      if (response.errors !== undefined && (!Array.isArray(response.errors) || response.errors.length > 0)) {
        return { ok: false, diagnostic: { code: 'operation_failed', retryable: false } };
      }
      const disabled = response.disabled;
      return { ok: true, hooks: response.hooks.map(hook => {
        if (!isRecord(hook) || hook.kind !== 'hook' || hook.source !== 'session'
          || typeof hook.hookId !== 'string' || typeof hook.eventName !== 'string' || typeof hook.enabled !== 'boolean'
          || !isRecord(hook.config) || typeof hook.config.type !== 'string') {
          throw new Error('Invalid Qwen Session hook entry');
        }
        return {
          id: hook.hookId,
          name: typeof hook.config.name === 'string' ? hook.config.name : hook.config.type,
          event: hook.eventName,
          source: 'Qwen Code Session',
          scope: 'session',
          enabled: hook.enabled && !disabled,
          policyReadOnly: false,
          restartRequired: false,
        };
      }) };
    },
  },
};
