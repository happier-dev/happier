import type { AgentAcpRuntimeOptions } from '@happier-dev/plugin-sdk/agents/runtime';
import { isRecord, PluginError } from '@happier-dev/plugin-sdk';

import { AUGGIE_ACP_TIMEOUTS, AUGGIE_TOOL_NAME_INFERENCE } from './transport.js';

const AUGGIE_NATIVE_SESSION_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export const AUGGIE_ACP_RUNTIME_DEFINITION = Object.freeze({
  modelConfigOptionId: 'model',
  timeouts: AUGGIE_ACP_TIMEOUTS,
  toolNameInference: AUGGIE_TOOL_NAME_INFERENCE,
  stderrRules: {
    authenticationErrorDetail: 'Authentication error. Run `auggie login` or set AUGMENT_SESSION_AUTH in your environment.',
  },
  mcp: { policy: 'pass_through' },
  history: {
    forkCommand: {
      kind: 'jsonStream',
      childSessionMethod: 'resume',
      buildArgs(source) {
        // The vendor also accepts prefixes and paths. Request only the exact persisted identity.
        if (!AUGGIE_NATIVE_SESSION_ID.test(source)) {
          throw new PluginError({
            code: 'agent_session_fork_unavailable',
            message: 'Auggie requires the complete native session ID to fork.',
            retryable: false,
            effectAttempted: false,
          });
        }
        return ['--fork', source, '--mode', 'rpc'];
      },
      request: { type: 'get_state' },
      readProviderSessionId(response) {
        return isRecord(response) && response.command === 'get_state' && response.success === true
          && isRecord(response.data) && typeof response.data.sessionId === 'string'
          ? response.data.sessionId : null;
      },
      isSourceUnavailable: (stderr, source) => stderr.trim() === `No session found matching '${source}'`,
    },
  },
} satisfies NonNullable<AgentAcpRuntimeOptions['definition']>);
