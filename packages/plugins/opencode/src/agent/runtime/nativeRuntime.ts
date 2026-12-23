import { requireAcpExecutionRunConversation } from '@happier-dev/plugin-sdk/agents/runtime';
import {
  type AgentAcpRuntimeDefinition,
  type AgentAcpRuntimeOptions,
  type AgentExecutionRunOpenRequest,
  type AgentExecutionRunConversationRuntimeV1,
  type AgentExecutionRunRuntimeContextV1,
  type AgentRuntimeFactory,
  type AgentRuntimeContext,
  type AgentSessionOpenRequest,
  type AgentSessionRuntime,
  type AgentSessionRuntimeContext,
  type AgentSessionRuntimeFactory,
  type AgentSessionModelsSnapshot,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { resolveProviderAttachStartingMode } from '@happier-dev/plugin-sdk/agents/runtime';
import { PluginError } from '@happier-dev/plugin-sdk';

import {
  resolveOpenCodeBackendMode,
} from './mode.js';
import {
  resolveOpenCodeSystemToolId,
} from '../systemTool.js';
import { openOpenCodeServerSession } from './server/nativeSession.js';
import { AGENT_DEFINITION } from '../definition.js';
import { openCodeTranscriptIdentityCodec } from './server/transcript/committedIdentities.js';
import { openOpenCodeServerExecutionRunConversation } from './server/nativeExecutionRun.js';
import {
  createOpenCodeNativeSessionControls,
  type OpenCodeActiveSkillsReaderRegistrar,
} from './controls.js';
import {
  readOpenCodeProviderConfigPart, requireOpenCodeProviderRequestBodySupport, withOpenCodeProviderRequestBodySupport,
} from '../providerBinding/runtime.js';
import type { OpenCodeConfigPart } from './server/opencodeConfigContent.js';
import { buildOpenCodeConfigLaunchEnvironment } from './server/spawnSpec.js';
import { prepareOpenCodeQualifiedConnectedAccounts } from '../auth/services/qualifiedPurposeLaunch.js';
import { openCodeHandoffSurface } from '../surfaces/sessions/handoff/descriptor.js';
import { resolveOpenCodeReplayChildLaunch } from '../surfaces/sessions/fork/descriptor.js';
import { buildOpenCodeMcpPermissionRules } from '../permissions/policy.js';
import { canonicalizeOpenCodeProjectedMcpToolName } from './server/mcpRegistration.js';
import { readOpenCodeServerEndpoint } from './server/endpoint.js';
import {
  buildOpenCodeAgentRuntimeDescriptorV1,
  readCanonicalOpenCodeAgentRuntimeDescriptorV1,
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

const OPEN_CODE_ACP_SESSION_CAPABILITIES = AGENT_DEFINITION.core.runtimeKinds.byKind.acp.overrides.sessionCapabilities;

function openCodeAcpDefinition(request: AgentSessionOpenRequest | AgentExecutionRunOpenRequest,
  catalogConfidence?: AgentSessionModelsSnapshot['catalogConfidence']): AgentAcpRuntimeDefinition {
  const projection = { registrations: Object.keys(request.mcpServers ?? {}).map((key) => ({ originalName: key, projectedName: key })) };
  const confidence = request.providerBinding ? 'account_unverified' : catalogConfidence;
  return {
    ...OPEN_CODE_ACP_RUNTIME_DEFINITION,
    ...(confidence === undefined ? {} : { models: {
      catalogConfidence: confidence,
      projectModel: (_raw, model) => model,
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

function readOpenCodeNativeMode(
  request: Parameters<NonNullable<AgentSessionRuntimeFactory['resolveTerminalPresentation']>>[0],
): 'server' | 'acp' {
  const modeOption = request.configuration?.options.opencodeBackendMode?.value;
  return resolveOpenCodeBackendMode({
    runtimeDescriptorV1: request.runtimeDescriptorV1,
    configuredBackendMode: modeOption,
    env: request.launchEnvironment?.values,
  });
}

function readOpenCodeSystemToolId(
  request: AgentSessionOpenRequest | AgentExecutionRunOpenRequest,
) {
  return resolveOpenCodeSystemToolId(
    request.configuration?.options.opencodeCliGeneration?.value,
  );
}

function withOpenCodeConfigLaunchEnvironment<
  Request extends AgentSessionOpenRequest | AgentExecutionRunOpenRequest,
>(request: Request, providerConfig: OpenCodeConfigPart | undefined): Request {
  if (request.configuration?.workspaceWrites === 'deny') {
    throw new PluginError({ code: 'role_policy_unenforceable',
      message: 'OpenCode workspace-write denial requires the server runtime.' });
  }
  const configuration = request.configuration;
  requireOpenCodeProviderRequestBodySupport(providerConfig, configuration?.options, false);
  // The admitted Provider binding installs its native model under a generated provider ID.
  // Pass that ID to ACP so catalog admission can compare it with the native session's model.
  const nativeModelId = providerConfig?.model;
  const launchRequest = configuration && configuration.model.value === request.providerBinding?.model.id
    && typeof nativeModelId === 'string'
    ? { ...request, configuration: { ...configuration, model: { ...configuration.model, value: nativeModelId } } }
    : request;
  const mcpRules = buildOpenCodeMcpPermissionRules(request.mcpToolPolicy,
    Object.keys(request.mcpServers ?? {}).map((key) => ({ originalName: key, projectedName: key })));
  if (mcpRules.length === 0) return launchRequest;
  const values = buildOpenCodeConfigLaunchEnvironment(
    request.launchEnvironment?.values,
    [{ permission: Object.fromEntries(mcpRules.map(({ permission, action }) => [permission, action])) }],
  );
  return {
    ...launchRequest,
    launchEnvironment: {
      values,
      unset: (request.launchEnvironment?.unset ?? []).filter((key) => !(key in values)),
    },
  };
}

async function openOpenCodeAcpExecutionRunConversation(
  request: AgentExecutionRunOpenRequest,
  context: AgentExecutionRunRuntimeContextV1,
  catalogConfidence?: AgentSessionModelsSnapshot['catalogConfidence'],
): Promise<AgentExecutionRunConversationRuntimeV1> {
  const open = requireAcpExecutionRunConversation(context.protocols.acp);
  const providerConfig = readOpenCodeProviderConfigPart(request.providerBinding, request.launchEnvironment?.values);
  const launchRequest = withOpenCodeConfigLaunchEnvironment(request, providerConfig);
  return await open(launchRequest, openCodeAcpOptions(request, catalogConfidence));
}

async function openOpenCodeExecutionRunConversation(
  request: AgentExecutionRunOpenRequest,
  context: AgentExecutionRunRuntimeContextV1,
): Promise<AgentExecutionRunConversationRuntimeV1> {
  const prepared = await prepareOpenCodeQualifiedConnectedAccounts(request, context);
  try {
    if (prepared.isInvalidated()) {
      throw new Error('OpenCode qualified Connected Account launch was invalidated before opening the runtime.');
    }
    const runtime = readOpenCodeNativeMode(prepared.request) === 'acp'
      ? await openOpenCodeAcpExecutionRunConversation(prepared.request, context, prepared.catalogConfidence)
      : await openOpenCodeServerExecutionRunConversation(prepared.request, context);
    return prepared.bindExecutionRun(runtime);
  } catch (error) {
    await prepared.disposeAfterFailure();
    throw error;
  }
}

async function openOpenCodeAcpSession(
  request: AgentSessionOpenRequest,
  context: AgentRuntimeContext,
  catalogConfidence?: AgentSessionModelsSnapshot['catalogConfidence'],
) {
  const providerConfig = readOpenCodeProviderConfigPart(request.providerBinding, request.launchEnvironment?.values);
  const launchRequest = withOpenCodeConfigLaunchEnvironment(request, providerConfig);
  const runtime = await context.protocols.acp.open(launchRequest, openCodeAcpOptions(request, catalogConfidence));
  return withOpenCodeProviderRequestBodySupport(runtime, providerConfig, false);
}

function openCodeAcpOptions(
  request: AgentSessionOpenRequest | AgentExecutionRunOpenRequest,
  catalogConfidence?: AgentSessionModelsSnapshot['catalogConfidence'],
): AgentAcpRuntimeOptions {
  return {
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
    definition: openCodeAcpDefinition(request, catalogConfidence),
  };
}

async function openOpenCodeSession(
  request: AgentSessionOpenRequest,
  context: AgentRuntimeContext,
  bindActiveSkillsReader: OpenCodeActiveSkillsReaderRegistrar,
): Promise<AgentSessionRuntime> {
  const prepared = await prepareOpenCodeQualifiedConnectedAccounts(request, context);
  try {
    if (prepared.isInvalidated()) {
      throw new Error('OpenCode qualified Connected Account launch was invalidated before opening the runtime.');
    }
    const mode = readOpenCodeNativeMode(prepared.request);
    const session = mode === 'acp'
      ? await openOpenCodeAcpSession(prepared.request, context, prepared.catalogConfidence)
      : await openOpenCodeServerSession(
          prepared.request,
          context,
          (context as Partial<AgentSessionRuntimeContext>).workState,
          bindActiveSkillsReader,
          prepared.catalogConfidence,
        );
    const boundSession = prepared.bindSession(session);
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
  return {
    toolExecution: { capability: 'observable' },
    sessions: {
      transcriptIdentity: openCodeTranscriptIdentityCodec,
      ...controlsOwner.sessions,
      async resolveTerminalPresentation(selection) {
        const backendMode = readOpenCodeNativeMode(selection);
        const source = selection.runtimeDescriptorV1?.agentId === 'opencode'
          ? selection.runtimeDescriptorV1
          : undefined;
        const endpoint = backendMode === 'server' ? readOpenCodeServerEndpoint({}, {
          configuration: selection.configuration,
          env: selection.launchEnvironment?.values,
          runtimeDescriptorV1: source,
        }) : undefined;
        const attach = endpoint?.mode === 'external-attach' ? buildOpenCodeAgentRuntimeDescriptorV1({
          backendMode,
          providerSessionId: readCanonicalOpenCodeAgentRuntimeDescriptorV1(source)?.providerSessionId,
          serverBaseUrl: endpoint.baseUrl,
          serverBaseUrlExplicit: true,
        }) : undefined;
        const startingMode = resolveProviderAttachStartingMode(selection.requestedHost);
        return {
          kind: backendMode === 'server' ? 'provider_attach' : 'none',
          ...(backendMode === 'server' ? { startingMode } : {}),
          runtimeDescriptorV1: {
            ...source, v: 1, agentId: 'opencode',
            agent: { ...source?.agent, ...attach?.agent, backendMode },
          },
          environmentOverlay: { HAPPIER_OPENCODE_BACKEND_MODE: backendMode },
        };
      },
      open: (request, context) => openOpenCodeSession(
        request,
        context,
        controlsOwner.bindActiveSkillsReader,
      ),
      executionRunContextV1: {
        openConversation: (request, context) => openOpenCodeExecutionRunConversation(request, context),
      },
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
