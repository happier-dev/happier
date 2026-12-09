import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { AgentAcpRuntimeDefinition } from '@happier-dev/plugin-sdk/agents/runtime';

function vendorRecord(value: JsonValue): Readonly<Record<string, JsonValue>> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid Grok hook response');
  }
  return value;
}

function readHook(value: JsonValue) {
  const { name, event, sourceDir, disabled = false, pinned = false } = vendorRecord(value);
  if (typeof name !== 'string' || typeof event !== 'string' || typeof sourceDir !== 'string'
    || typeof disabled !== 'boolean' || typeof pinned !== 'boolean') {
    throw new Error('Invalid Grok hook entry');
  }
  return {
    id: name,
    name,
    event,
    source: sourceDir,
    scope: pinned ? 'managed' : name.startsWith('global/') ? 'user'
      : name.startsWith('project/') ? 'workspace' : 'unknown',
    enabled: !disabled,
    policyReadOnly: pinned,
    restartRequired: false,
  } as const;
}

export const GROK_ACP_MANAGED_HOOKS: NonNullable<AgentAcpRuntimeDefinition['managedHooks']> = {
  list: {
    methods: ['_x.ai/hooks/list'],
    buildParams: ({ providerSessionId }) => ({ sessionId: providerSessionId }),
    readResult(response) {
      const { hooks, loadErrors } = vendorRecord(response);
      if (!Array.isArray(hooks) || (loadErrors !== undefined && (!Array.isArray(loadErrors) || loadErrors.length > 0))) {
        return { ok: false, diagnostic: { code: 'operation_failed', retryable: false } };
      }
      return { ok: true, hooks: hooks.map(readHook) };
    },
  },
  setEnabled: {
    methods: ['_x.ai/hooks/action'],
    buildParams: ({ providerSessionId, hookId, enabled }) => ({
      sessionId: providerSessionId,
      action: { type: enabled ? 'enable' : 'disable', hook_name: hookId },
    }),
    readResult(response, { enabled }) {
      const { status, requiresRestart } = vendorRecord(response);
      switch (status) {
        case 'success':
          if (typeof requiresRestart !== 'boolean') throw new Error('Invalid Grok hook receipt');
          return { ok: true, enabled, restartRequired: requiresRestart };
        case 'not_found': return { ok: false, diagnostic: { code: 'hook_not_found', retryable: false } };
        case 'confirmation_required': return { ok: false, diagnostic: { code: 'permission_denied', retryable: false } };
        case 'validation_error': return { ok: false, diagnostic: { code: 'operation_failed', retryable: false } };
        case 'unsupported': return { ok: false, diagnostic: { code: 'unsupported', retryable: false } };
        case 'internal_error': return { ok: false, diagnostic: { code: 'outcome_unknown', retryable: false } };
        default: throw new Error('Invalid Grok hook receipt');
      }
    },
  },
};
