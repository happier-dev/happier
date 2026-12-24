import { createAcpConversationOpener } from '@happier-dev/plugin-sdk/agents/runtime';
import type {
  AgentConversationOpener,
  AgentRuntime,
  AgentRuntimeFactory,
  AgentExecutionRunOpenRequest,
  AgentExecutionRunConversationRuntimeV1,
  AgentExecutionRunRuntimeContextV1,
  AgentSessionOpenRequest,
  AgentSessionRuntime,
  AgentSessionRuntimeContext,
  AgentSessionRuntimeFactory,
} from '@happier-dev/plugin-sdk/agents/runtime';
import {
  resolveProviderAttachStartingMode,
  readNonBlankOpaqueIdentifier,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { isRecord, PluginError } from '@happier-dev/plugin-sdk';

import { buildCodexNativeAcpRuntimeOptions } from '../acp/backend.js';
import { resolveCanonicalCodexBackendModeFromCompatInput } from '../lifecycle/backendMode.js';
import { openCodexNativeAppServerConversation } from './appServer/native.js';
import { prepareCodexConnectedAccountKeyRequest } from './connectedAccountKeys.js';
import { createCodexNativeSessionControls } from './controls.js';
import { createCodexGoalProjection } from './appServer/work/goalProjection.js';
import { codexHandoffSurface } from '../surfaces/sessions/handoff/providerOps.js';
import {
  buildCodexAgentRuntimeDescriptorV1,
  readCanonicalCodexAgentRuntimeDescriptorV1,
  readCodexCloudThreadId,
} from '../../protocol/runtimeDescriptorV1.js';

export {
  codexExternalSessionsContribution,
} from '../surfaces/sessions/external/contribution.js';

function readRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>>
    : null;
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function readStringArray(value: unknown): readonly string[] | undefined {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string')
    ? value
    : undefined;
}

function readCodexBackendMode(
  request: Parameters<NonNullable<AgentSessionRuntimeFactory['resolveTerminalPresentation']>>[0],
): 'appServer' | 'acp' {
  const environment = request.launchEnvironment?.values ?? {};
  const resolved = resolveCanonicalCodexBackendModeFromCompatInput({
    runtimeDescriptorV1: request.runtimeDescriptorV1,
    codexBackendMode: request.configuration?.options.codexBackendMode?.value
      ?? environment.HAPPIER_CODEX_BACKEND_MODE
      ?? environment.CODEX_BACKEND_MODE,
  });
  return resolved === 'acp' ? 'acp' : 'appServer';
}

const openCodexAcpConversation = createAcpConversationOpener((request, context) => ({
  options: buildCodexNativeAcpRuntimeOptions(request, context.services.exec),
}));

function projectCodexSessionCapabilities(
  session: AgentSessionRuntime,
  backendMode: 'appServer' | 'acp',
): AgentSessionRuntime {
  return {
    ...session,
    // ACP exposes no native Goal port. Let the host use its unsupported/Goal
    // fallback path instead of selecting the app-server-only factory facet.
    ...(backendMode === 'acp' ? { nativeGoalControlsSupported: false } : {}),
    runtimeCapabilities: {
      ...session.runtimeCapabilities,
      localControl: backendMode === 'appServer'
        ? session.runtimeCapabilities?.localControl ?? null
        : null,
      sessionCapabilities: {
        ...session.runtimeCapabilities?.sessionCapabilities,
        sessionListing: 'supported',
        sessionFork: {
          conversation: backendMode === 'appServer' ? 'supported' : 'unsupported',
          fromMessage: backendMode === 'appServer' ? 'supported' : 'unsupported',
          ...(backendMode === 'acp' ? { protocol: 'acp' as const } : {}),
        },
        sessionRollback: {
          conversation: backendMode === 'appServer' ? 'supported' : 'unsupported',
        },
      },
    },
  };
}

export const createCodexAgentRuntime = ((_context: Parameters<AgentRuntimeFactory>[0]) => {
  const goalProjection = createCodexGoalProjection();
  const { bindSessionCatalog, ...controls } = createCodexNativeSessionControls(goalProjection);
  function open(request: AgentExecutionRunOpenRequest, host: AgentExecutionRunRuntimeContextV1): Promise<AgentExecutionRunConversationRuntimeV1>;
  function open(request: AgentSessionOpenRequest, host: AgentSessionRuntimeContext): Promise<AgentSessionRuntime>;
  async function open(
    incoming: AgentSessionOpenRequest | AgentExecutionRunOpenRequest,
    host: AgentSessionRuntimeContext | AgentExecutionRunRuntimeContextV1,
  ): Promise<AgentSessionRuntime | AgentExecutionRunConversationRuntimeV1> {
    const request = prepareCodexConnectedAccountKeyRequest(incoming);
    const backendMode = readCodexBackendMode(request);
    if ('runId' in request && 'executionRun' in host) {
      return backendMode === 'acp'
        ? await openCodexAcpConversation(request, host)
        : await openCodexNativeAppServerConversation(request, host);
    }
    if (!('sessionId' in request) || 'executionRun' in host) {
      throw new Error('Codex conversation request must match the admitted host scope');
    }
    if (readCanonicalCodexAgentRuntimeDescriptorV1(request.runtimeDescriptorV1)?.appServerTransport === 'cloud') {
      return await openCodexNativeAppServerConversation(request, host);
    }
    // Fresh host-function Sessions require App Server. Reopened Sessions keep their native backend.
    const sessionMode = request.kind === 'create' && request.functionTools?.length ? 'appServer' : backendMode;
    if (sessionMode === 'acp') {
      if ('startupInstructions' in request && request.startupInstructions !== undefined) {
        throw new PluginError({
          code: 'agent_session_startup_instructions_unsupported',
          message: 'Codex ACP does not support Agent session startup instructions. Switch the Codex routing mode to App Server.',
          remediation: { kind: 'openSettings', path: '/settings/agents/codex' },
        });
      }
      if (Object.prototype.hasOwnProperty.call(request, 'providerBinding')) {
        throw new Error('Codex Provider binding is unavailable in ACP mode.');
      }
      return projectCodexSessionCapabilities(await openCodexAcpConversation(request, host), sessionMode);
    }
    return projectCodexSessionCapabilities(
      await openCodexNativeAppServerConversation(request, host, goalProjection, bindSessionCatalog), sessionMode,
    );
  }
  return {
    sessions: {
      ...controls,
      resolveCloudSourceDescriptor(selection: Parameters<NonNullable<AgentSessionRuntimeFactory['resolveCloudSourceDescriptor']>>[0]) {
        if (selection.kind === 'environment') {
          if (selection.selection === undefined) {
            return buildCodexAgentRuntimeDescriptorV1({ backendMode: 'appServer', appServerTransport: 'cloud' });
          }
          const environment = selection.selection;
          const savedEnvironmentId = isRecord(environment) && Object.keys(environment).length === 1
            ? readNonBlankOpaqueIdentifier(environment.savedEnvironmentId) : null;
          return savedEnvironmentId ? buildCodexAgentRuntimeDescriptorV1({
            backendMode: 'appServer', appServerTransport: 'cloud', savedEnvironmentId,
          }) : null;
        }
        const providerSessionId = readCodexCloudThreadId(selection.providerSessionId);
        return providerSessionId ? buildCodexAgentRuntimeDescriptorV1({
          backendMode: 'appServer', appServerTransport: 'cloud', providerSessionId,
        }) : null;
      },
      async resolveTerminalPresentation(selection) {
        const backendMode = readCodexBackendMode(selection);
        const source = selection.runtimeDescriptorV1;
        if (readCanonicalCodexAgentRuntimeDescriptorV1(source)?.appServerTransport === 'cloud') {
          return { kind: 'none', runtimeDescriptorV1: source, compaction: null };
        }
        const startingMode = resolveProviderAttachStartingMode(selection.requestedHost);
        return {
          kind: backendMode === 'appServer' ? 'provider_attach' : 'none',
          ...(backendMode === 'appServer' ? { startingMode } : {}),
          runtimeDescriptorV1: {
            ...(source?.agentId === 'codex' ? source : {}), v: 1, agentId: 'codex',
            agent: { ...(source?.agentId === 'codex' ? source.agent : {}), backendMode },
          },
          environmentOverlay: { HAPPIER_CODEX_BACKEND_MODE: backendMode },
        };
      },
      open: Object.assign(open, { acceptsExecutionRunContextV1: true as const }) satisfies AgentConversationOpener,
    },
    surfaces: {
      handoff: codexHandoffSurface,
    },
  } satisfies AgentRuntime;
}) satisfies AgentRuntimeFactory;
