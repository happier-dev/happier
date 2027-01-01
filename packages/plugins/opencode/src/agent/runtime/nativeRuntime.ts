import { createAcpConversationOpener, OPEN_CODE_STYLE_CONTINUE_AFTER_REJECT_CONFIG } from '@happier-dev/plugin-sdk/agents/runtime';
import {
  type AgentAcpRuntimeDefinition,
  type AgentConversationOpener,
  type AgentAcpRuntimeOptions,
  type AgentExecutionRunOpenRequest,
  type AgentExecutionRunConversationRuntimeV1,
  type AgentExecutionRunRuntimeContextV1,
  type AgentRuntimeFactory,
  type AgentSessionOpenRequest,
  type AgentSessionRuntime,
  type AgentSessionRuntimeContext,
  type AgentSessionRuntimeFactory,
  type AgentSessionConfigurationUpdate,
  type AgentSessionModelsSnapshot,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { resolveProviderAttachStartingMode } from '@happier-dev/plugin-sdk/agents/runtime';
import { PluginError } from '@happier-dev/plugin-sdk';
import { connectedAccountUnavailable } from '@happier-dev/plugin-sdk/connected-accounts';

import {
  readOpenCodeAccountCliGeneration,
  resolveOpenCodeAccountCliGeneration,
  resolveOpenCodeBackendMode,
  resolveOpenCodeSessionCliGeneration,
  resolveOpenCodeStart,
  type OpenCodeBackendModeInput,
} from './mode.js';
import {
  resolveOpenCodeSystemToolId,
} from '../systemTool.js';
import { openOpenCodeServerConversation } from './server/nativeConversation.js';
import { AGENT_DEFINITION } from '../definition.js';
import { openCodeTranscriptIdentityCodec } from './server/transcript/committedIdentities.js';
import {
  createOpenCodeNativeSessionControls,
  type OpenCodeActiveSkillsReaderRegistrar,
} from './controls.js';
import {
  readOpenCodeProviderConfigPart, requireOpenCodeProviderRequestBodySupport, withOpenCodeProviderRequestBodySupport,
} from '../providerBinding/runtime.js';
import { mergeOpenCodeConfigContent, readOpenCodeConfigPart, withoutOpenCodePermissionRules, type OpenCodeConfigPart } from './server/opencodeConfigContent.js';
import { buildOpenCodeConfigLaunchEnvironment } from './server/spawnSpec.js';
import { prepareOpenCodeQualifiedConnectedAccounts } from '../auth/services/qualifiedPurposeLaunch.js';
import { openCodeHandoffSurface } from '../surfaces/sessions/handoff/descriptor.js';
import { resolveOpenCodeReplayChildLaunch } from '../surfaces/sessions/fork/descriptor.js';
import { buildOpenCodeAcpPermissions } from '../permissions/policy.js';
import { canonicalizeOpenCodeProjectedMcpToolName } from './server/mcpRegistration.js';
import { readOpenCodeServerEndpoint } from './server/endpoint.js';
import {
  buildOpenCodeAgentRuntimeDescriptorV1,
  readCanonicalOpenCodeAgentRuntimeDescriptorV1,
  type BuildOpenCodeAgentRuntimeDescriptorParams,
} from '../identity/runtimeDescriptor.js';

export {
  openCodeExternalSessionsContribution,
} from '../surfaces/sessions/external/contribution.js';

const OPEN_CODE_ACP_RUNTIME_DEFINITION = {
  mcp: { policy: 'pass_through' },
  timeouts: {
    initMs: 60_000,
    idleMs: 1_500,
    idleWithoutAssistantMessageMs: 10_000,
  },
} satisfies AgentAcpRuntimeDefinition;

const PLAN_MODE_ID = AGENT_DEFINITION.sessionModeDescriptor.planModeId;

const OPEN_CODE_ACP_SESSION_CAPABILITIES = AGENT_DEFINITION.core.runtimeKinds.byKind.acp.overrides.sessionCapabilities;

function openCodeAcpDefinition(request: AgentSessionOpenRequest | AgentExecutionRunOpenRequest,
  catalogConfidence?: AgentSessionModelsSnapshot['catalogConfidence'], nativeProviderModelId?: unknown): AgentAcpRuntimeDefinition {
  const projection = { registrations: Object.keys(request.mcpServers ?? {}).map((key) => ({ originalName: key, projectedName: key })) };
  const boundModel = request.providerBinding?.model;
  const confidence = boundModel ? 'account_unverified' : catalogConfidence;
  return {
    ...OPEN_CODE_ACP_RUNTIME_DEFINITION,
    ...(confidence === undefined ? {} : { models: {
      catalogConfidence: confidence,
      projectModel: (_raw, model) => model,
      // OpenCode puts the launch config's source name before the bound model's own.
      ...(boundModel ? { projectModelState: ({ normalizedModelState }) => ({ ...normalizedModelState,
        availableModels: normalizedModelState.availableModels.map(model => model.id === nativeProviderModelId
          ? { ...model, name: boundModel.name } : model) }) } : {}),
    } satisfies NonNullable<AgentAcpRuntimeDefinition['models']> }),
    toolNameResolver({ toolName, input }) {
      const acp = input._acp !== null && typeof input._acp === 'object' ? input._acp as Readonly<Record<string, unknown>> : undefined;
      for (const name of [toolName, acp?.title]) {
        if (typeof name !== 'string') continue;
        const canonical = canonicalizeOpenCodeProjectedMcpToolName(name, projection, request.mcpToolPolicy);
        if (canonical !== name) return canonical;
      }
      return toolName;
    },
  };
}

function readOpenCodeModeSelection(
  request: Parameters<NonNullable<AgentSessionRuntimeFactory['resolveTerminalPresentation']>>[0],
): OpenCodeBackendModeInput {
  return {
    runtimeDescriptorV1: request.runtimeDescriptorV1,
    configuredBackendMode: request.configuration?.options.opencodeBackendMode?.value,
    configuration: request.configuration,
    env: request.launchEnvironment?.values,
  };
}

function readOpenCodeSystemToolId(
  request: AgentSessionOpenRequest | AgentExecutionRunOpenRequest,
) {
  return resolveOpenCodeSystemToolId(
    request.configuration?.options.opencodeCliGeneration?.value,
  );
}

function withOpenCodeRuntimeDescriptor(
  source: AgentSessionOpenRequest['runtimeDescriptorV1'],
  params: BuildOpenCodeAgentRuntimeDescriptorParams,
) {
  const descriptor = buildOpenCodeAgentRuntimeDescriptorV1(params);
  const existing = source && readCanonicalOpenCodeAgentRuntimeDescriptorV1(source) ? source : undefined;
  return { ...existing, ...descriptor, agent: { ...existing?.agent, ...descriptor.agent } };
}

/** A local Session reuses the tool that opened its store until its saved choice changes. */
async function withOpenCodeCliGeneration<
  Request extends AgentSessionOpenRequest | AgentExecutionRunOpenRequest,
>(request: Request, settings: AgentSessionRuntimeContext['services']['settings']): Promise<Request> {
  const { configuration } = request;
  const configured = configuration?.options.opencodeCliGeneration;
  const selection = readOpenCodeModeSelection(request);
  const backendMode = resolveOpenCodeBackendMode(selection);
  const externalAttach = backendMode === 'server'
    && readOpenCodeServerEndpoint({}, selection).mode === 'external-attach';
  const retained = readCanonicalOpenCodeAgentRuntimeDescriptorV1(selection.runtimeDescriptorV1);
  const localSession = 'sessionId' in request && backendMode === 'server' && !externalAttach;
  if (!localSession && configured) return request;
  const generation = localSession ? resolveOpenCodeSessionCliGeneration(configured, retained) : undefined;
  const value = generation?.cliGeneration
    ?? (!externalAttach && !localSession ? retained?.cliGeneration : undefined)
    ?? resolveOpenCodeAccountCliGeneration(await readOpenCodeAccountCliGeneration(settings), externalAttach);
  if (value === undefined) return request;
  const unset = { value: null, updatedAtMs: 0 };
  return {
    ...request,
    ...(!localSession || generation?.cliGeneration === undefined ? {} : {
      runtimeDescriptorV1: withOpenCodeRuntimeDescriptor(request.runtimeDescriptorV1, {
        backendMode, providerSessionId: retained?.providerSessionId, ...generation,
      }),
    }),
    configuration: { ...(configuration ?? { mode: unset, model: unset, permissionIntent: unset }),
      options: { ...configuration?.options, opencodeCliGeneration: { value, updatedAtMs: configured?.updatedAtMs ?? 0 } } },
  };
}

function withoutWorkspaceWrites({ workspaceWrites: _heldByRules, ...configuration }: AgentSessionConfigurationUpdate): AgentSessionConfigurationUpdate {
  return configuration;
}

function opensConfinedInPlan(request: AgentSessionOpenRequest | AgentExecutionRunOpenRequest): boolean {
  return 'sessionId' in request && request.configuration?.workspaceWrites === 'deny' && request.configuration.mode.value === PLAN_MODE_ID;
}

/** A Role that forbids writing repeats its ceiling in every update. In Plan this launch already holds it; an update that leaves Plan is refused. */
function withPlanCeilingInUpdates(runtime: AgentSessionRuntime): AgentSessionRuntime {
  const updateConfiguration = runtime.updateConfiguration?.bind(runtime);
  return updateConfiguration ? { ...runtime, updateConfiguration: (update, options) =>
    updateConfiguration(update.mode.value === PLAN_MODE_ID ? withoutWorkspaceWrites(update) : update, options) } : runtime;
}

function withOpenCodeConfigLaunchEnvironment<
  Request extends AgentSessionOpenRequest | AgentExecutionRunOpenRequest,
>(request: Request, providerConfig: OpenCodeConfigPart | undefined): Request {
  // OpenCode's own Plan is held by its rules below. A Role's ceiling would also have to hold in the modes the person can pick later.
  const confinesPlan = opensConfinedInPlan(request);
  if (request.configuration?.workspaceWrites === 'deny' && !confinesPlan) {
    throw new PluginError({ code: 'role_policy_unenforceable',
      message: 'OpenCode workspace-write denial requires the server runtime.' });
  }
  // OpenCode 1 keeps the position of the person's own rules in its config, so a tool they allow there can stay open under a list.
  // An empty list stays open, because Happier's own text tasks and Workflow decisions arrive that way.
  if (request.configuration?.unlistedTools === 'deny' && request.configuration.allowedTools?.length) {
    throw new PluginError({ code: 'agent_tool_list_unsupported',
      message: 'OpenCode over ACP cannot keep to a tool list. Use the OpenCode server runtime, or start without the list.',
      remediation: { kind: 'openSettings', path: '/settings/agents/opencode' } });
  }
  // The rules carry the ceiling from here on: the ACP opener takes no Session with one.
  const configuration = confinesPlan && request.configuration ? withoutWorkspaceWrites(request.configuration) : request.configuration;
  requireOpenCodeProviderRequestBodySupport(providerConfig, configuration?.options, false);
  // The admitted Provider binding installs its native model under a generated provider ID.
  // Pass that ID to ACP so catalog admission can compare it with the native session's model.
  const nativeModelId = providerConfig?.model;
  const launchRequest = configuration && configuration.model.value === request.providerBinding?.model.id
    && typeof nativeModelId === 'string'
    ? { ...request, configuration: { ...configuration, model: { ...configuration.model, value: nativeModelId } } }
    : confinesPlan ? { ...request, configuration } : request;
  // Both OpenCode versions read rules from the config. OpenCode 1 merges the variable over it, so an inherited one is emptied.
  const permission = buildOpenCodeAcpPermissions(request);
  const launchedAgent = confinesPlan ? PLAN_MODE_ID : 'build';
  const inheritedContent = request.launchEnvironment?.values.OPENCODE_CONFIG_CONTENT;
  const values = buildOpenCodeConfigLaunchEnvironment(
    { ...request.launchEnvironment?.values, OPENCODE_PERMISSION: '{}', ...(inheritedContent === undefined ? {} : {
      OPENCODE_CONFIG_CONTENT: mergeOpenCodeConfigContent([OPEN_CODE_STYLE_CONTINUE_AFTER_REJECT_CONFIG,
        withoutOpenCodePermissionRules(providerConfig ?? readOpenCodeConfigPart(inheritedContent), launchedAgent)]) }) },
    // OpenCode reads an Agent's rules after the shared ones, so they come last there, as Session rules do on the server.
    // Happier opens the conversation again when Plan begins or ends, so one Agent's copy is enough.
    [...(inheritedContent === undefined ? [OPEN_CODE_STYLE_CONTINUE_AFTER_REJECT_CONFIG] : []), { permission, agent: { [launchedAgent]: { permission } } }],
  );
  return {
    ...launchRequest,
    launchEnvironment: {
      values,
      unset: (request.launchEnvironment?.unset ?? []).filter((key) => !(key in values)),
    },
  };
}

function openCodeAcpOptions(
  request: AgentSessionOpenRequest | AgentExecutionRunOpenRequest,
  catalogConfidence?: AgentSessionModelsSnapshot['catalogConfidence'],
  nativeProviderModelId?: unknown,
): AgentAcpRuntimeOptions {
  return {
    // Without inherited or Provider content, the config is only the rules of this launch.
    ...(request.launchEnvironment?.values.OPENCODE_CONFIG_CONTENT === undefined ? { hostPolicyEnvKeys: ['OPENCODE_CONFIG_CONTENT'] } : {}),
    transport: {
      kind: 'stdio',
      executable: {
        kind: 'systemTool',
        id: readOpenCodeSystemToolId(request),
      },
      args: ['acp'],
      env: {
        NODE_ENV: 'production',
        DEBUG: '',
      },
      timeouts: {
        initializeMs: 60_000,
        idleMs: 1_500,
      },
    },
    definition: openCodeAcpDefinition(request, catalogConfidence, nativeProviderModelId),
  };
}

function openOpenCodeConversation(
  request: AgentExecutionRunOpenRequest,
  context: AgentExecutionRunRuntimeContextV1,
  bindActiveSkillsReader?: OpenCodeActiveSkillsReaderRegistrar,
): Promise<AgentExecutionRunConversationRuntimeV1>;
function openOpenCodeConversation(
  request: AgentSessionOpenRequest,
  context: AgentSessionRuntimeContext,
  bindActiveSkillsReader?: OpenCodeActiveSkillsReaderRegistrar,
): Promise<AgentSessionRuntime>;
async function openOpenCodeConversation(
  request: AgentSessionOpenRequest | AgentExecutionRunOpenRequest,
  context: AgentSessionRuntimeContext | AgentExecutionRunRuntimeContextV1,
  bindActiveSkillsReader?: OpenCodeActiveSkillsReaderRegistrar,
): Promise<AgentSessionRuntime | AgentExecutionRunConversationRuntimeV1> {
  const prepared = await prepareOpenCodeQualifiedConnectedAccounts(request, context);
  try {
    if (prepared.isInvalidated()) {
      throw connectedAccountUnavailable(context.signal);
    }
    const launch = await withOpenCodeCliGeneration(prepared.request, context.services.settings);
    const mode = resolveOpenCodeBackendMode(readOpenCodeModeSelection(launch));
    const providerConfig = mode === 'acp'
      ? readOpenCodeProviderConfigPart(launch.providerBinding, launch.launchEnvironment?.values, launch.configuration?.options) : undefined;
    const openAcp = mode === 'acp' ? createAcpConversationOpener((request) => ({
      options: openCodeAcpOptions(request, prepared.catalogConfidence, providerConfig?.model),
      request: withOpenCodeConfigLaunchEnvironment(request, providerConfig),
    })) : null;
    const serverOptions = { hasSelectedAccount: prepared.hasSelectedAccount,
      catalogConfidence: prepared.catalogConfidence, bindActiveSkillsReader };
    if ('runId' in launch && 'executionRun' in context) {
      const runtime = openAcp ? await openAcp(launch, context) : await openOpenCodeServerConversation(launch, context, serverOptions);
      return prepared.bindExecutionRun(runtime);
    }
    if (!('sessionId' in launch) || 'executionRun' in context) {
      throw new Error('OpenCode conversation request must match the admitted host scope');
    }
    if (openAcp && launch.kind !== 'fork' && launch.startupInstructions) {
      throw new PluginError({ code: 'agent_session_startup_instructions_unsupported',
        message: 'OpenCode over ACP cannot take the instructions of Happier apart from the prompt.' });
    }
    const runtime = openAcp
      ? withOpenCodeProviderRequestBodySupport(await openAcp(launch, context), providerConfig, false)
      : await openOpenCodeServerConversation(launch, context, serverOptions);
    const boundSession = prepared.bindSession(openAcp && opensConfinedInPlan(launch) ? withPlanCeilingInUpdates(runtime) : runtime);
    return {
      ...boundSession,
      ...(mode === 'acp' && typeof boundSession.compact !== 'function'
        ? {
            compact: async () => ({
              status: 'unsupported' as const,
              diagnostic: {
                code: 'opencode_acp_compaction_unsupported',
                severity: 'error' as const,
              },
              retryable: false,
            }),
          }
        : {}),
      runtimeCapabilities: {
        ...boundSession.runtimeCapabilities,
        ...(mode === 'acp'
          ? {
              tools: { delivery: 'native_mcp' as const, support: 'supported' as const },
              sessionCapabilities: {
                ...AGENT_DEFINITION.core.sessionCapabilities,
                ...OPEN_CODE_ACP_SESSION_CAPABILITIES,
                ...boundSession.runtimeCapabilities?.sessionCapabilities,
                compaction: OPEN_CODE_ACP_SESSION_CAPABILITIES.compaction,
              },
            }
          : {}),
        localControl: mode === 'server'
          ? {
            supported: true,
            topology: 'shared',
            attachStrategy: 'provider_attach',
            remoteWritable: true,
          }
          : null,
      },
    };
  } catch (error) {
    await prepared.disposeAfterFailure();
    throw error;
  }
}

export const createOpenCodeAgentRuntime: AgentRuntimeFactory = () => {
  const controlsOwner = createOpenCodeNativeSessionControls();
  function open(request: AgentExecutionRunOpenRequest, host: AgentExecutionRunRuntimeContextV1): Promise<AgentExecutionRunConversationRuntimeV1>;
  function open(request: AgentSessionOpenRequest, host: AgentSessionRuntimeContext): Promise<AgentSessionRuntime>;
  function open(request: AgentSessionOpenRequest | AgentExecutionRunOpenRequest, host: AgentSessionRuntimeContext | AgentExecutionRunRuntimeContextV1) {
    if ('runId' in request && 'executionRun' in host) return openOpenCodeConversation(request, host);
    if ('sessionId' in request && !('executionRun' in host)) return openOpenCodeConversation(request, host, controlsOwner.bindActiveSkillsReader);
    throw new Error('OpenCode conversation request must match the admitted host scope');
  }
  const opener: AgentConversationOpener = open;
  return {
    toolExecution: { capability: 'observable' },
    sessions: {
      transcriptIdentity: openCodeTranscriptIdentityCodec,
      ...controlsOwner.sessions,
      async resolveTerminalPresentation(selection, context) {
        const { backendMode, serverBaseUrl } = await resolveOpenCodeStart(
          readOpenCodeModeSelection(selection),
          { ...context, needsManagedServer: selection.needsManagedServer },
        );
        const source = selection.runtimeDescriptorV1?.agentId === 'opencode'
          ? selection.runtimeDescriptorV1
          : undefined;
        const retained = readCanonicalOpenCodeAgentRuntimeDescriptorV1(source);
        const generation = backendMode === 'server' && !serverBaseUrl
          ? resolveOpenCodeSessionCliGeneration(selection.configuration?.options.opencodeCliGeneration, retained)
          : undefined;
        const runtimeDescriptor = serverBaseUrl || generation?.cliGeneration
          ? withOpenCodeRuntimeDescriptor(source, {
              backendMode,
              providerSessionId: retained?.providerSessionId,
              ...generation,
              serverBaseUrl,
              serverBaseUrlExplicit: Boolean(serverBaseUrl),
            })
          : { ...source, v: 1 as const, agentId: 'opencode', agent: { ...source?.agent, backendMode } };
        const startingMode = resolveProviderAttachStartingMode(selection.requestedHost);
        return {
          kind: backendMode === 'server' ? 'provider_attach' : 'none',
          ...(backendMode === 'server' ? { startingMode } : {}),
          runtimeDescriptorV1: runtimeDescriptor,
          environmentOverlay: { HAPPIER_OPENCODE_BACKEND_MODE: backendMode },
        };
      },
      open: opener,
    },
    surfaces: {
      handoff: openCodeHandoffSurface,
      fork: {
        resolveReplayChildLaunch: async ({ parentMetadata }) =>
          await resolveOpenCodeReplayChildLaunch({ parentMetadata }),
      },
    },
  };
};
