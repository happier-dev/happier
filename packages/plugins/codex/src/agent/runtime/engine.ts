import { requireAcpExecutionRunConversation } from '@happier-dev/plugin-sdk/agents/runtime';
import type {
  AgentRuntime,
  AgentRuntimeFactory,
  AgentExecutionRunOpenRequest,
  AgentExecutionRunConversationRuntimeV1,
  AgentExecutionRunRuntime,
  AgentExecutionRunRuntimeContextV1,
  AgentSessionOpenRequest,
  AgentSessionRuntime,
  AgentSessionRuntimeContext,
  AgentSessionRuntimeFactory,
} from '@happier-dev/plugin-sdk/agents/runtime';
import {
  createExecutionRunHostBackendFromConversationRuntime,
  resolveProviderAttachStartingMode,
  readNonBlankOpaqueIdentifier,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { isRecord, PluginError } from '@happier-dev/plugin-sdk';
import type { AgentSessionCloudLaunchV1 } from '@happier-dev/protocol/runtime';

import { buildCodexNativeAcpRuntimeOptions } from '../acp/backend.js';
import { resolveCanonicalCodexBackendModeFromCompatInput } from '../lifecycle/backendMode.js';
import {
  openCodexNativeAppServerExecutionRunConversation,
  openCodexNativeAppServerSession,
} from './appServer/native.js';
import { createCodexNativeSessionControls, type CodexSessionCatalogBinder } from './controls.js';
import { createCodexGoalProjection, type CodexGoalProjection } from './appServer/work/goalProjection.js';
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

async function openCodexExecutionRun(
  request: AgentExecutionRunOpenRequest,
  context: AgentExecutionRunRuntimeContextV1,
): Promise<AgentExecutionRunRuntime> {
  if (readCodexBackendMode(request) === 'acp') {
    return await context.protocols.acp.openExecutionRunV1(
      request,
      buildCodexNativeAcpRuntimeOptions(request, context.services.exec),
    );
  }
  return await createExecutionRunHostBackendFromConversationRuntime({
    request: request.kind === 'fork'
      ? {
          ...request,
          kind: 'resume',
          checkpointId: request.checkpointId
            ?? (() => { throw new Error('Codex detached fork requires an exact provider checkpoint.'); })(),
        }
      : request,
    openConversation: async () => await openCodexNativeAppServerExecutionRunConversation(request, context),
    readCheckpointId: (event) => event.kind === 'provider-session-id'
      ? event.providerSessionId
      : null,
  });
}

async function openCodexExecutionRunConversation(
  request: AgentExecutionRunOpenRequest,
  context: AgentExecutionRunRuntimeContextV1,
): Promise<AgentExecutionRunConversationRuntimeV1> {
  if (readCodexBackendMode(request) === 'acp') {
    const open = requireAcpExecutionRunConversation(context.protocols.acp);
    return await open(
      request, buildCodexNativeAcpRuntimeOptions(request, context.services.exec),
    );
  }
  return await openCodexNativeAppServerExecutionRunConversation(request, context);
}

function requestHasStartupInstructions(request: AgentSessionOpenRequest): boolean {
  return 'startupInstructions' in request && request.startupInstructions !== undefined;
}

async function openCodexSession(
  request: AgentSessionOpenRequest,
  context: AgentSessionRuntimeContext,
  goalProjection: CodexGoalProjection,
  bindSessionCatalog: CodexSessionCatalogBinder,
): Promise<AgentSessionRuntime> {
  if (readCanonicalCodexAgentRuntimeDescriptorV1(request.runtimeDescriptorV1)?.appServerTransport === 'cloud') {
    return await openCodexNativeAppServerSession(request, context);
  }
  const selectedBackendMode = readCodexBackendMode(request);
  // Fresh host-function Sessions require the native implementation. Retained
  // Sessions keep their captured backend identity when resuming or forking.
  const backendMode = request.kind === 'create' && request.functionTools?.length
    ? 'appServer' : selectedBackendMode;
  if (backendMode === 'acp') {
    if (requestHasStartupInstructions(request)) {
      throw new PluginError({
        code: 'codex_startup_instructions_unsupported_in_acp',
        message: 'Codex ACP does not support Agent session startup instructions. Switch the Codex routing mode to App Server.',
        remediation: { kind: 'openSettings', path: '/settings/agents/codex' },
      });
    }
    if (Object.prototype.hasOwnProperty.call(request, 'providerBinding')) {
      throw new Error('Codex Provider binding is unavailable in ACP mode.');
    }
  }
  const session = backendMode === 'acp'
    ? await context.protocols.acp.open(
        request,
        buildCodexNativeAcpRuntimeOptions(request, context.services.exec),
      )
    : await openCodexNativeAppServerSession(request, context, goalProjection, bindSessionCatalog);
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
  return {
    sessions: {
      ...controls,
      resolveCloudSourceDescriptor(selection: AgentSessionCloudLaunchV1) {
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
      open: async (request, context) => await openCodexSession(request, context, goalProjection, bindSessionCatalog),
      executionRunContextV1: {
        open: async (request, context) => await openCodexExecutionRun(request, context),
        openConversation: openCodexExecutionRunConversation,
      },
    },
    surfaces: {
      handoff: codexHandoffSurface,
    },
  } satisfies AgentRuntime;
}) satisfies AgentRuntimeFactory;
