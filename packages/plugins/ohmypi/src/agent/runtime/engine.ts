import { requireAcpExecutionRunConversation } from '@happier-dev/plugin-sdk/agents/runtime';
import { isRecord } from '@happier-dev/plugin-sdk';
import type {
  AgentAcpRuntimeDefinition,
  AgentAcpRuntimeOptions,
  AgentExecutionRunOpenRequest,
  AgentExecutionRunConversationRuntimeV1,
  AgentExecutionRunRuntimeContextV1,
  AgentRuntimeContext,
  AgentRuntimeFactory,
  AgentSessionOpenRequest,
  AgentSessionRuntime,
} from '@happier-dev/plugin-sdk/agents/runtime';

import { prepareOhMyPiQualifiedAccounts } from '../auth/services/preparation.js';
import { OH_MY_PI_SYSTEM_TOOL_ID } from '../systemTool.js';
import { OH_MY_PI_ACP_COMMAND } from '../preflight/models.js';
import { ohMyPiProviderLaunch, ohMyPiProviderModelControls } from '../providerBinding.js';
import { createOhMyPiOutputDiagnosticProjector } from './providerFailures.js';
import { prepareOpenedOhMyPiTranscriptSource } from '../surfaces/sessions/external/source.js';
import { ohMyPiRetryNotifications, projectOhMyPiTaskChildren } from './sessionUpdates.js';

export {
  ohMyPiExternalSessionsContribution,
} from '../surfaces/sessions/external/contribution.js';

const OH_MY_PI_ACP_RUNTIME_DEFINITION = Object.freeze({
  acceptsVerifiedImageInput: true,
  modelConfigOptionId: 'model',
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

async function openOhMyPiAcp<
  Request extends AgentSessionOpenRequest | AgentExecutionRunOpenRequest,
  Runtime extends AgentSessionRuntime | AgentExecutionRunConversationRuntimeV1,
>(
  request: Request,
  context: AgentRuntimeContext,
  open: (request: Request, options: AgentAcpRuntimeOptions) => Promise<Runtime>,
  bind: (prepared: Awaited<ReturnType<typeof prepareOhMyPiQualifiedAccounts>>, runtime: Runtime) => Runtime,
): Promise<Runtime> {
  const prepared = await prepareOhMyPiQualifiedAccounts(request, context);
  try {
    if (prepared.isInvalidated()) {
      throw new Error('Oh My Pi qualified Connected Account launch was invalidated before opening the runtime.');
    }
    const providerLaunch = ohMyPiProviderLaunch(prepared.request.providerBinding);
    const runtime = await open(prepared.request, {
      ...('sessionId' in request ? { extensions: { notifications: ohMyPiRetryNotifications } } : {}),
      requiredFiles: providerLaunch.requiredFiles,
      transport: {
        kind: 'stdio',
        executable: { kind: 'systemTool', id: OH_MY_PI_SYSTEM_TOOL_ID },
        args: [...OH_MY_PI_ACP_COMMAND.args, ...providerLaunch.args],
      },
      definition: {
        ...OH_MY_PI_ACP_RUNTIME_DEFINITION,
        models: ohMyPiProviderModelControls(prepared.request.providerBinding, prepared.nativeModelProvider),
        sessionUpdates: {
          ...OH_MY_PI_ACP_RUNTIME_DEFINITION.sessionUpdates,
          projectOutputDiagnostic: createOhMyPiOutputDiagnosticProjector(prepared.servicesByNativeProvider),
        },
      },
    });
    return bind(prepared, runtime);
  } catch (error) {
    prepared.cleanup();
    throw error;
  }
}

export const createOhMyPiAgentRuntime: AgentRuntimeFactory = () => ({
  sessions: {
    open: (request, context) => openOhMyPiAcp(request, context,
      (prepared, options) => context.protocols.acp.open(prepared, {
        ...options,
        prepareExternalTranscriptSource: ({ environment }) => prepareOpenedOhMyPiTranscriptSource(environment),
      }),
      (prepared, runtime) => prepared.bind(runtime)),
    executionRunContextV1: {
      openConversation: (request, context: AgentExecutionRunRuntimeContextV1) =>
        openOhMyPiAcp(request, context, requireAcpExecutionRunConversation(context.protocols.acp),
          (prepared, runtime) => prepared.bindExecutionRun(runtime)),
    },
  },
});
