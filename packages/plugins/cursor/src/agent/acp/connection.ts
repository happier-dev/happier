import { createAcpConversationOpener } from '@happier-dev/plugin-sdk/agents/runtime';
import type {
  AgentAcpRuntimeDefinition,
  AgentAcpRuntimeOptions,
  AgentExecutionRunOpenRequest,
  AgentExecutionRunRuntimeContextV1,
  AgentPermissionIntent,
  AgentSessionOpenRequest,
  AgentSessionRuntimeContext,
  AgentSessionSkillDelivery,
} from '@happier-dev/plugin-sdk/agents/runtime';

import { CURSOR_API_KEY_ENV } from '../auth/status.js';
import { openCursorCloudSession } from '../runtime/cloud.js';
import { projectCursorAccountOutputFailure, projectCursorUsageLimitNotice, selectCursorAcpAuthentication } from '../connectedAccount.js';
import { prepareOpenedCursorTranscriptSource } from '../externalSessions/source.js';
import { buildCursorEndpointArgs, readCursorRuntimeSettings, selectCursorCliToolId } from '../settings.js';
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
    projectOutputFailureNotice: (text, chunk) => chunk?.startsAssistantSegment === false ? null
      : projectCursorAccountOutputFailure(text) ?? projectCursorUsageLimitNotice(text),
    projectTerminalEvidence: projectCursorWorkspaceTrustEvidence,
    projectOutputDiagnostic: (text, turn) => {
      if (turn?.turnText !== '') {
        if (turn?.stopReason !== 'end_turn') return null;
        // Cursor reports these transport resets as a standalone final paragraph with no ACP error metadata.
        if (/(?:^|\n\n)Error: RetriableError: \[(?:unavailable|aborted)\] read ECONNRESET$/u.test(text)) {
          return {
            code: 'cursor_provider_connection_reset',
            severity: 'error',
            message: 'Cursor lost its connection before finishing the answer.',
          };
        }
        return projectCursorUsageLimitNotice(text);
      }
      switch (turn.stopReason) {
        case 'end_turn':
          if (turn.isExecutionRun || turn.hasCompletedTool) return null;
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
  trustWorkspace = false,
): readonly string[] {
  const sandboxArgs = nativeSandbox === undefined ? [] : ['--sandbox', nativeSandbox === 'on' ? 'enabled' : 'disabled'];
  switch (permissionIntent) {
    case 'safe-yolo':
      return Object.freeze(['--force', ...(nativeSandbox === undefined ? ['--sandbox', 'enabled'] : sandboxArgs)]);
    case 'yolo':
      return Object.freeze(['--force', ...sandboxArgs]);
    default:
      return Object.freeze(trustWorkspace ? ['--trust', ...sandboxArgs] : sandboxArgs);
  }
}

export function buildCursorAcpArgs(
  permissionIntent: AgentPermissionIntent | null,
  apiEndpoint: string,
  skills?: Pick<AgentSessionSkillDelivery, 'pluginRoot'>,
  nativeSandbox?: 'on' | 'off',
  trustWorkspace = false,
): readonly string[] {
  return Object.freeze([
    ...buildCursorEndpointArgs(apiEndpoint),
    ...buildCursorPermissionIntentArgs(permissionIntent, nativeSandbox, trustWorkspace),
    ...(skills ? [SKILLS_PLUGIN_DIRECTORY_FLAG, skills.pluginRoot] : []),
    'acp',
  ]);
}

async function resolveCursorAcpOptions(
  request: AgentSessionOpenRequest | AgentExecutionRunOpenRequest,
  context: AgentSessionRuntimeContext | AgentExecutionRunRuntimeContextV1,
): Promise<AgentAcpRuntimeOptions> {
  const settings = await readCursorRuntimeSettings(context.services.settings);
  const auth = selectCursorAcpAuthentication(Boolean(request.launchEnvironment?.values[CURSOR_API_KEY_ENV]?.trim()));
  const isRun = 'runId' in request;
  const permissionIntent = request.configuration?.permissionIntent.value ?? null;
  return {
    transport: Object.freeze({
      kind: 'stdio',
      executable: Object.freeze({
        kind: 'systemTool',
        id: selectCursorCliToolId(settings),
      }),
      args: buildCursorAcpArgs(permissionIntent, settings.apiEndpoint, request.skills, request.configuration?.nativeSandbox, isRun),
    }),
    definition: {
      ...CURSOR_ACP_RUNTIME_DEFINITION,
      ...(auth ? { auth } : {}),
      ...(isRun && permissionIntent !== 'yolo' && permissionIntent !== 'safe-yolo'
        ? { permissionModeMapping: { 'read-only': 'ask', plan: 'plan' } } : {}),
    },
    skillsPluginDirectoryFlag: SKILLS_PLUGIN_DIRECTORY_FLAG,
    prepareExternalTranscriptSource: ({ environment }) => prepareOpenedCursorTranscriptSource(environment),
    extensions: createCursorAcpRuntimeExtensions({
      context,
      mediaSourceRoot: resolveCursorGeneratedMediaRoot({ directory: request.cwd, env: request.launchEnvironment?.values ?? {} }) ?? undefined,
    }),
  };
}

export const openCursorConversation = createAcpConversationOpener(async (request, context) => ({
  options: await resolveCursorAcpOptions(request, context),
  projectOpenError: error => isCursorWorkspaceTrustRefusal(error) ? cursorWorkspaceTrustRequiredError() : error,
}), { openCloudSession: openCursorCloudSession });
