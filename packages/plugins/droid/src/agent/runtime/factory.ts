import { buildAgentResumeStateMissingDiagnostic, createAcpConversationOpener } from '@happier-dev/plugin-sdk/agents/runtime';
import { PluginError } from '@happier-dev/plugin-sdk';
import type { AgentAcpConversationLaunch, AgentAcpRuntimeOptions, AgentExecutionRunOpenRequest, AgentRuntimeContext, AgentRuntimeFactory, AgentSessionOpenRequest } from '@happier-dev/plugin-sdk/agents/runtime';

import { createDroidChildTaskUpdates } from '../acp/childTasks.js';
import { DROID_ACP_HISTORY } from '../acp/fork.js';
import { DROID_ACP_MANAGED_HOOK_FILES } from '../acp/managedHookFiles.js';
import { DROID_ASK_MODE_ID, DROID_PERMISSION_MODE_MAPPING } from '../acp/permissionModes.js';
import { DROID_ACP_COMMAND } from '../preflight.js';
import { droidProviderModelDisplayName } from '../providerBinding/settings.js';
import { DROID_TERMINAL_CONTRIBUTION } from '../terminal/contribution.js';
import { prepareDroidConnectedAccount, type DroidConnectedAccountLaunch } from './connectedAccount.js';
import { openFactoryCloudSession, resolveFactoryCloudDescriptor } from './cloud.js';
import { FACTORY_CLOUD_QUALIFIED_PURPOSE } from '../../connectedAccounts/cloudIdentity.js';
import { prepareOpenedDroidTranscriptSource } from '../externalSessions/source.js';
export { droidExternalSessionsContribution } from '../externalSessions/contribution.js';

/** Droid's own refusal of session/load for a conversation it doesn't have, for example one that never got a message. Observed on 1.40.0. */
const MISSING_SESSION_REQUEST_ERROR = Object.freeze({ code: -32602, message: 'Invalid params: Unknown session identifier' });

export function createDroidAcpDefinition(restrictsTools = false) {
  return {
    modelConfigOptionId: 'model',
    permissionModeMapping: restrictsTools
      ? { ...DROID_PERMISSION_MODE_MAPPING, default: DROID_ASK_MODE_ID }
      : DROID_PERMISSION_MODE_MAPPING,
    mcp: { policy: 'pass_through' },
    history: DROID_ACP_HISTORY,
    managedHookFiles: DROID_ACP_MANAGED_HOOK_FILES,
    sessionUpdates: {
      ...createDroidChildTaskUpdates(),
      projectTerminalEvidence: evidence => evidence.kind === 'request_error' && evidence.code === MISSING_SESSION_REQUEST_ERROR.code
        && evidence.message === MISSING_SESSION_REQUEST_ERROR.message
        ? buildAgentResumeStateMissingDiagnostic({ providerErrorCode: evidence.code }) : null,
    },
  } satisfies NonNullable<AgentAcpRuntimeOptions['definition']>;
}

function launch<TRequest extends AgentSessionOpenRequest | AgentExecutionRunOpenRequest>(request: TRequest, customModel?: DroidConnectedAccountLaunch<TRequest>['customModel']) {
  const args: string[] = [...DROID_ACP_COMMAND.args];
  const restrictsTools = request.configuration?.unlistedTools === 'deny';
  const definition: NonNullable<AgentAcpRuntimeOptions['definition']> = createDroidAcpDefinition(restrictsTools);
  const options = {
    transport: { kind: 'stdio', executable: { kind: 'systemTool', id: DROID_ACP_COMMAND.toolId }, args },
    ...(restrictsTools ? { initialSessionModeId: DROID_ASK_MODE_ID } : {}),
    prepareExternalTranscriptSource: ({ environment }) => prepareOpenedDroidTranscriptSource(environment),
    definition,
  } satisfies AgentAcpRuntimeOptions;
  if (!customModel) return { request, options };
  const { model } = customModel;
  if (!request.configuration) throw new Error('Droid requires the host-projected Agent session configuration');
  // --settings merges this file for this process without writing user settings.
  // https://docs.factory.com/droid-cli/cli-reference
  args.push(...customModel.commandArgsSuffix);
  let advertisedNativeModelId: string | null = null;
  const unavailable = () => new PluginError({ code: 'droid_provider_model_unavailable', message: 'Droid did not advertise the selected Provider model unambiguously.' });
  return {
    request: { ...request, configuration: { ...request.configuration, model: { ...request.configuration.model, value: model.id } } },
    options: { ...options,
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

async function prepareDroid(
  request: AgentSessionOpenRequest | AgentExecutionRunOpenRequest,
  context: Pick<AgentRuntimeContext, 'services' | 'signal'>,
): Promise<AgentAcpConversationLaunch> {
  const account = await prepareDroidConnectedAccount(request, context, request.configuration?.model.value);
  try {
    const { request: { launchEnvironment, configuration }, options } = launch(account.request, account.customModel);
    return { options, request: { launchEnvironment, configuration }, dispose: account.dispose };
  } catch (error) { account.dispose(); throw error; }
}

export const createDroidAgentRuntime = ((_context: Parameters<AgentRuntimeFactory>[0]) => ({ surfaces: { terminal: DROID_TERMINAL_CONTRIBUTION }, sessions: {
  cloudCredentialPurpose: FACTORY_CLOUD_QUALIFIED_PURPOSE,
  resolveCloudSourceDescriptor: resolveFactoryCloudDescriptor,
  open: createAcpConversationOpener(prepareDroid, { openCloudSession: openFactoryCloudSession }),
} })) satisfies AgentRuntimeFactory;
