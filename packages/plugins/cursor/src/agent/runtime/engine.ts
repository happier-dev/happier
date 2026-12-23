import { isRecord } from '@happier-dev/plugin-sdk';
import { readNonBlankOpaqueIdentifier } from '@happier-dev/plugin-sdk/agents/runtime';
import type { AgentRuntimeFactory } from '@happier-dev/plugin-sdk/agents/runtime';

import { openCursorConversation } from '../acp/connection.js';
import { CURSOR_CLOUD_SESSION_PURPOSE, readCursorCloudAgentId } from '../cloudIdentity.js';
import { buildCursorCloudDescriptor } from './cloud.js';

export const createCursorAgentRuntime = ((_context: Parameters<AgentRuntimeFactory>[0]) => ({
  sessions: {
    cloudCredentialPurpose: CURSOR_CLOUD_SESSION_PURPOSE,
    resolveCloudSourceDescriptor(selection) {
      if (selection.kind === 'environment') {
        const environment = selection.selection;
        const savedEnvironmentId = isRecord(environment) && Object.keys(environment).length === 1
          ? readNonBlankOpaqueIdentifier(environment.savedEnvironmentId) : null;
        return savedEnvironmentId ? buildCursorCloudDescriptor({ savedEnvironmentId }) : null;
      }
      const providerSessionId = readCursorCloudAgentId(selection.providerSessionId);
      return providerSessionId ? buildCursorCloudDescriptor({ providerSessionId }) : null;
    },
    open: openCursorConversation,
  },
})) satisfies AgentRuntimeFactory;
export { cursorExternalSessionsContribution } from '../externalSessions/contribution.js';
