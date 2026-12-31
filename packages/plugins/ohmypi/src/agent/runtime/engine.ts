import { createAcpConversationOpener } from '@happier-dev/plugin-sdk/agents/runtime';
import { isRecord } from '@happier-dev/plugin-sdk';
import { connectedAccountUnavailable } from '@happier-dev/plugin-sdk/connected-accounts';
import type {
  AgentAcpRuntimeDefinition,
  AgentRuntimeFactory,
} from '@happier-dev/plugin-sdk/agents/runtime';

import { prepareOhMyPiQualifiedAccounts } from '../auth/services/preparation.js';
import { AGENT_DEFINITION } from '../definition.js';
import { OH_MY_PI_SYSTEM_TOOL_ID } from '../systemTool.js';
import { OH_MY_PI_ACP_COMMAND } from '../preflight/models.js';
import { ohMyPiProviderLaunch, ohMyPiProviderModelControls } from '../providerBinding.js';
import { projectOhMyPiElicitationPlanReview } from './planReview.js';
import { prepareOhMyPiApprovalLaunch } from './approvals.js';
import { createOhMyPiOutputDiagnosticProjector } from './providerFailures.js';
import { prepareOpenedOhMyPiTranscriptSource } from '../surfaces/sessions/external/source.js';
import { ohMyPiRetryNotifications, projectOhMyPiTaskChildren } from './sessionUpdates.js';

export {
  ohMyPiExternalSessionsContribution,
} from '../surfaces/sessions/external/contribution.js';

const OH_MY_PI_ACP_RUNTIME_DEFINITION = Object.freeze({
  acceptsVerifiedImageInput: true,
  modelConfigOptionId: 'model',
  permissions: { projectElicitationPlanReview: projectOhMyPiElicitationPlanReview },
  mcp: { policy: 'pass_through' as const },
  sessionUpdates: { project: () => null, projectToolChildObservations: projectOhMyPiTaskChildren },
  delivery: {
    steer: {
      method: '_session/steering',
      isSupported(_capabilities, metadata) {
        return isRecord(metadata) && isRecord(metadata.steering) && metadata.steering.supported === true;
      },
      buildParams({ providerSessionId, content }) {
        return { sessionId: providerSessionId, prompt: [...content] };
      },
      isAccepted(response) {
        return isRecord(response) && response.outcome === 'injected';
      },
      isRejected(response) {
        return isRecord(response) && response.outcome === 'promptRequired';
      },
    },
  },
}) satisfies AgentAcpRuntimeDefinition;

export const createOhMyPiAgentRuntime = ((_context: Parameters<AgentRuntimeFactory>[0]) => ({
  sessions: {
    open: createAcpConversationOpener(async (request, context) => {
      const { providerBinding } = request;
      const providerLaunch = ohMyPiProviderLaunch(providerBinding);
      const prepared = await prepareOhMyPiQualifiedAccounts(request, context);
      if (prepared.isInvalidated()) {
        prepared.cleanup();
        throw connectedAccountUnavailable(context.signal);
      }
      let approvals: ReturnType<typeof prepareOhMyPiApprovalLaunch>;
      try {
        approvals = prepareOhMyPiApprovalLaunch(request.configuration);
      } catch (error) {
        prepared.cleanup();
        throw error;
      }
      return {
        request: { launchEnvironment: prepared.request.launchEnvironment },
        options: {
          extensions: { notifications: ohMyPiRetryNotifications },
          prepareExternalTranscriptSource: ({ environment }) => prepareOpenedOhMyPiTranscriptSource(environment),
          requiredFiles: [...providerLaunch.requiredFiles, ...approvals.requiredFiles],
          transport: {
            kind: 'stdio',
            executable: { kind: 'systemTool', id: OH_MY_PI_SYSTEM_TOOL_ID },
            args: [...OH_MY_PI_ACP_COMMAND.args, ...approvals.args, ...providerLaunch.args],
          },
          definition: {
            ...OH_MY_PI_ACP_RUNTIME_DEFINITION,
            models: ohMyPiProviderModelControls(providerBinding, prepared.nativeModelProvider),
            sessionUpdates: {
              ...OH_MY_PI_ACP_RUNTIME_DEFINITION.sessionUpdates,
              projectOutputDiagnostic: createOhMyPiOutputDiagnosticProjector(prepared.servicesByNativeProvider),
            },
          },
        },
        overrides: () => ({ runtimeCapabilities: { sessionCapabilities: { ...AGENT_DEFINITION.core.sessionCapabilities } } }),
        dispose: () => {
          try {
            approvals.dispose();
          } finally {
            prepared.cleanup();
          }
        },
      };
    }),
  },
})) satisfies AgentRuntimeFactory;
