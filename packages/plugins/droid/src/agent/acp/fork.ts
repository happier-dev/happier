import { isRecord } from '@happier-dev/plugin-sdk';
import { readNonBlankOpaqueIdentifier, type AgentAcpRuntimeOptions } from '@happier-dev/plugin-sdk/agents/runtime';

type DroidHistory = NonNullable<NonNullable<AgentAcpRuntimeOptions['definition']>['history']>;

export const DROID_ACP_HISTORY = {
  projectAssistantMessageProviderCheckpoint(update) {
    const messageId = isRecord(update) ? readNonBlankOpaqueIdentifier(update.messageId) : null;
    return messageId ? { kind: 'droid_message_id', messageId } : null;
  },
  fork: {
    kind: 'standardMetadata',
    minimumAgentVersion: '1.33.0',
    buildTargetMetadata(checkpoint) {
      const messageId = isRecord(checkpoint) && checkpoint.kind === 'droid_message_id'
        ? readNonBlankOpaqueIdentifier(checkpoint.messageId) : null;
      return messageId ? { jetbrains: { air: { fork: { version: 1, messageId } } } } : null;
    },
    readRejection({ code, data }) {
      if (code !== -32602 || !isRecord(data)) return null;
      if (readNonBlankOpaqueIdentifier(data.messageId)) return 'target_unavailable';
      return readNonBlankOpaqueIdentifier(data.sessionId) ? 'source_unavailable' : null;
    },
  },
} satisfies DroidHistory;
