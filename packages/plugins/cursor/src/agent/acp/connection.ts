import { requireAcpExecutionRunConversation } from '@happier-dev/plugin-sdk/agents/runtime';
import type {
  AgentAcpRuntimeDefinition,
  AgentAcpRuntimeOptions,
  AgentExecutionRunOpenRequest,
  AgentExecutionRunConversationRuntimeV1,
  AgentExecutionRunRuntimeContextV1,
  AgentPermissionIntent,
  AgentSessionOpenRequest,
  AgentSessionRuntime,
  AgentSessionRuntimeContext,
  AgentSessionSkillDelivery,
} from '@happier-dev/plugin-sdk/agents/runtime';

import { CURSOR_API_KEY_ENV } from '../auth/status.js';
import { projectCursorAccountOutputFailure, selectCursorAcpAuthentication } from '../connectedAccount.js';
import { prepareOpenedCursorTranscriptSource } from '../externalSessions/source.js';
import { buildCursorEndpointArgs, readCursorRuntimeSettings } from '../settings.js';
import { createCursorAcpRuntimeExtensions } from './extensions/index.js';
import { resolveCursorGeneratedMediaRoot } from './mediaRoot.js';
import { resolveCursorAcpToolName, sanitizeCursorDiffContent } from './transport.js';
import { cursorWorkspaceTrustRequiredError, isCursorWorkspaceTrustRefusal, projectCursorWorkspaceTrustEvidence } from './workspaceTrust.js';

const SKILLS_PLUGIN_DIRECTORY_FLAG = '--plugin-dir';

export const CURSOR_ACP_RUNTIME_DEFINITION = Object.freeze({
  parameterizedModelPicker: true,
  modelConfigOptionId: 'model',
  toolNameResolver: resolveCursorAcpToolName,
  sanitizeToolUpdateContent: sanitizeCursorDiffContent,
  mcp: Object.freeze({ policy: 'pass_through' }),
  sessionUpdates: Object.freeze({
    project: () => null,
    projectOutputFailureNotice: projectCursorAccountOutputFailure,
    projectTerminalEvidence: projectCursorWorkspaceTrustEvidence,
    projectOutputDiagnostic: (_text, turn) => {
      if (turn?.turnText !== '') return null;
      switch (turn.stopReason) {
        case 'end_turn':
          return {
            code: 'cursor_empty_provider_response',
            severity: 'error',
            message: 'Cursor completed the turn without returning an assistant message.',
          };
        case 'max_tokens':
        case 'max_turn_requests':
          return { code: 'acp_turn_failed', severity: 'error', details: { stopReason: turn.stopReason } };
        default:
          return null;
      }
    },
  } satisfies NonNullable<AgentAcpRuntimeDefinition['sessionUpdates']>),
} satisfies AgentAcpRuntimeDefinition);

function buildCursorPermissionIntentArgs(
  permissionIntent: AgentPermissionIntent | null,
  nativeSandbox?: 'on' | 'off',
): readonly string[] {
  const sandboxArgs = nativeSandbox === undefined ? [] : ['--sandbox', nativeSandbox === 'on' ? 'enabled' : 'disabled'];
  switch (permissionIntent) {
    case 'safe-yolo':
      return Object.freeze(['--force', ...(nativeSandbox === undefined ? ['--sandbox', 'enabled'] : sandboxArgs)]);
    case 'yolo':
      return Object.freeze(['--force', ...sandboxArgs]);
    default:
      return Object.freeze(sandboxArgs);
  }
}

export function buildCursorAcpArgs(
  permissionIntent: AgentPermissionIntent | null,
  apiEndpoint: string,
  skills?: Pick<AgentSessionSkillDelivery, 'pluginRoot'>,
  nativeSandbox?: 'on' | 'off',
): readonly string[] {
  return Object.freeze([
    ...buildCursorEndpointArgs(apiEndpoint),
    ...buildCursorPermissionIntentArgs(permissionIntent, nativeSandbox),
    ...(skills ? [SKILLS_PLUGIN_DIRECTORY_FLAG, skills.pluginRoot] : []),
    'acp',
  ]);
}

async function resolveCursorAcpOptions(
  request: Pick<AgentSessionOpenRequest, 'cwd' | 'configuration' | 'launchEnvironment' | 'skills'>,
  context: AgentSessionRuntimeContext | AgentExecutionRunRuntimeContextV1,
): Promise<AgentAcpRuntimeOptions> {
  const settings = await readCursorRuntimeSettings(context.services.settings);
  const auth = selectCursorAcpAuthentication(Boolean(request.launchEnvironment?.values[CURSOR_API_KEY_ENV]?.trim()));
  const sessionExtensions = context.session ? createCursorAcpRuntimeExtensions({
    context,
    mediaSourceRoot: resolveCursorGeneratedMediaRoot({ directory: request.cwd, env: request.launchEnvironment?.values ?? {} }) ?? undefined,
  }) : undefined;
  return {
    transport: Object.freeze({
      kind: 'stdio',
      executable: Object.freeze({
        kind: 'systemTool',
        id: settings.agentFallbackEnabled
          ? 'cursor-agent'
          : 'cursor-agent-no-fallback',
      }),
      ...(settings.binaryPath ? { preferredPath: settings.binaryPath } : {}),
      args: buildCursorAcpArgs(request.configuration?.permissionIntent.value ?? null, settings.apiEndpoint, request.skills,
        request.configuration?.nativeSandbox),
    }),
    definition: { ...CURSOR_ACP_RUNTIME_DEFINITION, ...(auth ? { auth } : {}) },
    skillsPluginDirectoryFlag: SKILLS_PLUGIN_DIRECTORY_FLAG,
    prepareExternalTranscriptSource: ({ environment }) => prepareOpenedCursorTranscriptSource(environment),
    extensions: sessionExtensions,
  };
}

async function withCursorWorkspaceTrustRefusal<T>(open: () => Promise<T>): Promise<T> {
  try {
    return await open();
  } catch (error) {
    throw isCursorWorkspaceTrustRefusal(error) ? cursorWorkspaceTrustRequiredError() : error;
  }
}

export async function openCursorAcpSession(
  request: AgentSessionOpenRequest,
  context: AgentSessionRuntimeContext,
): Promise<AgentSessionRuntime> {
  const options = await resolveCursorAcpOptions(request, context);
  return await withCursorWorkspaceTrustRefusal(() => context.protocols.acp.open(request, options));
}

export async function openCursorAcpExecutionRunConversation(
  request: AgentExecutionRunOpenRequest,
  context: AgentExecutionRunRuntimeContextV1,
): Promise<AgentExecutionRunConversationRuntimeV1> {
  const open = requireAcpExecutionRunConversation(context.protocols.acp);
  const options = await resolveCursorAcpOptions(request, context);
  return await withCursorWorkspaceTrustRefusal(() => open(request, options));
}
