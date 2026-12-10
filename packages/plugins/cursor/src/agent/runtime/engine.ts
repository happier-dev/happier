import type { AgentRuntimeFactory } from '@happier-dev/plugin-sdk/agents/runtime';

import { openCursorAcpExecutionRun, openCursorAcpSession } from '../acp/connection.js';
import { CURSOR_CLOUD_SESSION_PURPOSE, readCursorCloudAgentId } from '../cloudIdentity.js';
import { buildCursorCloudDescriptor, openCursorCloudSession, readCursorCloudDescriptor } from './cloud.js';

export const createCursorAgentRuntime: AgentRuntimeFactory = () => ({
  sessions: {
    cloudCredentialPurpose: CURSOR_CLOUD_SESSION_PURPOSE,
    resolveRetainedSourceDescriptor(selection) {
      if (!('source' in selection) || selection.source !== 'cloud' || 'repository' in selection) return null;
      if (!('providerSessionId' in selection)) {
        return selection.savedEnvironmentId ? buildCursorCloudDescriptor({ savedEnvironmentId: selection.savedEnvironmentId }) : null;
      }
      const providerSessionId = readCursorCloudAgentId(selection.providerSessionId);
      return providerSessionId ? buildCursorCloudDescriptor({ providerSessionId }) : null;
    },
    async open(request, context) {
      return readCursorCloudDescriptor(request.runtimeDescriptorV1)
        ? openCursorCloudSession(request, context)
        : await openCursorAcpSession(request, context);
    },
    executionRunContextV1: { open: openCursorAcpExecutionRun },
  },
});
export { cursorExternalSessionsContribution } from '../externalSessions/contribution.js';
