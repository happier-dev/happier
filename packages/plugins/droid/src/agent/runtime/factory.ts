import { requireAcpExecutionRunConversation } from '@happier-dev/plugin-sdk/agents/runtime';
import { PluginError } from '@happier-dev/plugin-sdk';
import type { AgentAcpRuntimeOptions, AgentExecutionRunOpenRequest, AgentRuntimeContext, AgentRuntimeFactory, AgentSessionOpenRequest, AgentSessionRuntime } from '@happier-dev/plugin-sdk/agents/runtime';

import { createDroidChildTaskUpdates } from '../acp/childTasks.js';
import { DROID_ACP_HISTORY } from '../acp/fork.js';
import { DROID_ACP_MANAGED_HOOK_FILES } from '../acp/managedHookFiles.js';
import { DROID_ACP_COMMAND } from '../preflight.js';
import { droidProviderModelDisplayName } from '../providerBinding/settings.js';
import { DROID_TERMINAL_CONTRIBUTION } from '../terminal/contribution.js';
import { prepareDroidConnectedAccount, type DroidConnectedAccountLaunch } from './connectedAccount.js';
import { openFactoryCloudSession, resolveFactoryCloudDescriptor } from './cloud.js';
import { FACTORY_CLOUD_QUALIFIED_PURPOSE } from '../../connectedAccounts/cloudIdentity.js';
import { prepareOpenedDroidTranscriptSource } from '../externalSessions/source.js';
export { droidExternalSessionsContribution } from '../externalSessions/contribution.js';

function launch<TRequest extends AgentSessionOpenRequest | AgentExecutionRunOpenRequest>(request: TRequest, customModel?: DroidConnectedAccountLaunch<TRequest>['customModel']) {
  const args: string[] = [...DROID_ACP_COMMAND.args];
  const definition: NonNullable<AgentAcpRuntimeOptions['definition']> = {
    modelConfigOptionId: 'model',
    mcp: { policy: 'pass_through' },
    history: DROID_ACP_HISTORY,
    managedHookFiles: DROID_ACP_MANAGED_HOOK_FILES,
    sessionUpdates: {
      ...createDroidChildTaskUpdates(),
    },
  };
  if (!customModel) return { request, options: { transport: { kind: 'stdio' as const, executable: { kind: 'systemTool' as const, id: DROID_ACP_COMMAND.toolId }, args }, definition } };
  const { model } = customModel;
  if (!request.configuration) throw new Error('Droid requires the host-projected Agent session configuration');
  // --settings merges this file for this process without writing user settings.
  // https://docs.factory.com/droid-cli/cli-reference
  args.push(...customModel.commandArgsSuffix);
  let advertisedNativeModelId: string | null = null;
  const unavailable = () => new PluginError({ code: 'droid_provider_model_unavailable', message: 'Droid did not advertise the selected Provider model unambiguously.' });
  return {
    request: { ...request, configuration: { ...request.configuration, model: { ...request.configuration.model, value: model.id } } },
    options: { transport: { kind: 'stdio' as const, executable: { kind: 'systemTool' as const, id: DROID_ACP_COMMAND.toolId }, args },
      definition: { ...definition, models: {
        catalogConfidence: customModel.catalogConfidence,
        projectModel: (_raw, normalized) => normalized,
        projectModelState({ normalizedModelState }) {
          const matches = normalizedModelState.availableModels.filter(option => option.id.startsWith('custom:') && option.name === droidProviderModelDisplayName(model.id));
          if (matches.length !== 1) throw unavailable();
          advertisedNativeModelId = matches[0]!.id;
          return { ...normalizedModelState,
            currentModelId: normalizedModelState.currentModelId === advertisedNativeModelId ? model.id : normalizedModelState.currentModelId,
            availableModels: normalizedModelState.availableModels
              .filter(option => option.id === advertisedNativeModelId)
              .map(option => option.id === advertisedNativeModelId ? { ...option, id: model.id, name: model.name } : option),
          };
        },
        projectModelId: ({ modelId }) => modelId === advertisedNativeModelId ? model.id : modelId,
        resolveModelUpdate({ modelId, modelState }) {
          if (advertisedNativeModelId === null || !modelState?.availableModels.some(option => option.id === model.id && option.name === model.name)) throw unavailable();
          if (modelId !== model.id && modelId !== advertisedNativeModelId) throw new PluginError({
            code: 'droid_provider_model_unavailable', message: 'Restart Droid to apply a different configured model.',
            details: { status: 'requires_restart' } });
          return { modelId: advertisedNativeModelId };
        },
      } },
    } satisfies AgentAcpRuntimeOptions,
  };
}

type DisposeReason = Parameters<AgentSessionRuntime['dispose']>[0];

async function openDroid<Request extends AgentSessionOpenRequest | AgentExecutionRunOpenRequest, Runtime extends { dispose(reason?: DisposeReason): void | Promise<void> }>(
  request: Request,
  context: Pick<AgentRuntimeContext, 'services' | 'signal'>,
  open: (prepared: ReturnType<typeof launch<Request>>) => Promise<Runtime> | Runtime,
): Promise<Runtime> {
  const account = await prepareDroidConnectedAccount(request, context, request.configuration?.model.value);
  try {
    const runtime = await open(launch(account.request, account.customModel));
    if (!account.customModel) return runtime;
    // Canonical ACP handles use closure methods and live getters on frozen
    // objects. Preserve descriptors without snapshotting negotiated capabilities.
    return Object.create(Object.getPrototypeOf(runtime), {
      ...Object.getOwnPropertyDescriptors(runtime),
      dispose: { enumerable: true, async value(reason?: DisposeReason) {
        try { await runtime.dispose(reason); } finally { account.dispose(); }
      } },
    });
  } catch (error) {
    account.dispose();
    throw error;
  }
}

export const createDroidAgentRuntime: AgentRuntimeFactory = () => ({ surfaces: { terminal: DROID_TERMINAL_CONTRIBUTION }, sessions: {
  cloudCredentialPurpose: FACTORY_CLOUD_QUALIFIED_PURPOSE,
  resolveCloudSourceDescriptor: resolveFactoryCloudDescriptor,
  open(request, context) {
    if (request.runtimeDescriptorV1?.agent.source === 'cloud') return openFactoryCloudSession(request, context, request.runtimeDescriptorV1);
    return openDroid(request, context, prepared => context.protocols.acp.open(prepared.request, {
      ...prepared.options,
      prepareExternalTranscriptSource: ({ environment }) => prepareOpenedDroidTranscriptSource(environment),
    }));
  },
  executionRunContextV1: {
    openConversation(request, context) {
      const open = requireAcpExecutionRunConversation(context.protocols.acp);
      return openDroid(request, context, prepared => open(prepared.request, prepared.options));
    },
  },
} });
