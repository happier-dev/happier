import { isRecord } from '@happier-dev/plugin-sdk';
import { readNonBlankOpaqueIdentifier } from '@happier-dev/plugin-sdk/agents/runtime';
import type { AgentRuntimeFactory } from '@happier-dev/plugin-sdk/agents/runtime';

import { openCursorAcpExecutionRunConversation, openCursorAcpSession } from '../acp/connection.js';
import { CURSOR_CLOUD_SESSION_PURPOSE, readCursorCloudAgentId } from '../cloudIdentity.js';
import { buildCursorCloudDescriptor, openCursorCloudSession, readCursorCloudDescriptor } from './cloud.js';

export const createCursorAgentRuntime: AgentRuntimeFactory = () => ({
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
    async open(request, context) {
      return readCursorCloudDescriptor(request.runtimeDescriptorV1)
        ? openCursorCloudSession(request, context)
        : await openCursorAcpSession(request, context);
    },
    executionRunContextV1: { openConversation: openCursorAcpExecutionRunConversation },
  },
});
export { cursorExternalSessionsContribution } from '../externalSessions/contribution.js';
