import type {
  AgentAcpRuntimeOptions, AgentLaunchEnvironment, AgentRuntimeFactory,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { PluginError } from '@happier-dev/plugin-sdk/errors';

import { GEMINI_API_KEY_ENV } from '@happier-dev/plugin-sdk/connected-accounts';
import { ANTIGRAVITY_CLI_SYSTEM_TOOL_ID } from '../systemTool.js';
import { projectAntigravityAutoReview } from './autoReview.js';
import { createAntigravityBackgroundContinuation } from './backgroundContinuation.js';
import { createAntigravityEphemeralRunIsolation } from './ephemeralRunIsolation.js';
import { adoptAntigravityLegacyConversation } from './legacyConversation.js';
import { ANTIGRAVITY_MODEL_CONFIG_ID, antigravityModelControls } from './modelControls.js';
import { isUnlinkedAntigravityVerificationFailure, projectAntigravityMissingSession, projectAntigravityNativeFailure } from './nativeFailures.js';
import { readAntigravityTurnErrorRecord } from './turnErrorRecord.js';
import { ANTIGRAVITY_PERMISSION_MODE_MAPPING } from './permissionModes.js';
import { createAntigravitySubagentActivity } from './subagentActivity.js';
import { createAntigravityManagedHookFiles } from './managedHookFiles.js';
import { resolveAntigravityProfileDir } from './subagents/brainRecords.js';
import { createAntigravitySubagentWork } from './subagents/subagentWork.js';
import { resolveAntigravityAcpToolName } from '../normalize/toolNames.js';
import {
  ANTIGRAVITY_APP_DATA_DIR, ANTIGRAVITY_FILE_TOKEN_STORAGE_ENV,
} from '../install/cliRuntime.js';
import { antigravityCliUpdateRequired, isAntigravityCliAtLeast, readAntigravityCliVersion } from '../install/cliReleases.js';
import { createAntigravityNativeTerminalSurface } from '../terminal/nativeSurface.js';

export { antigravityExternalSessionsContribution } from '../cliPrint/externalSessions.js';

const GEMINI_HOME_ENV = 'GEMINI_HOME';
const ANTIGRAVITY_VERIFICATION_NOTICE = 'Google needs to verify this Antigravity account before it can be used. '
  + 'Verify it with Google (sign in with this account in the Antigravity app or `agy`), then resend your message.';
const GEMINI_API_KEY_METHOD = 'gemini-api-key';

/** The one Antigravity launch decision for Sessions, resume and Execution Runs. */
export type AntigravityLaunch = Readonly<{
  /** Selected Connected Account (Google OAuth or Gemini API key). */
  connected: boolean;
  apiKey: boolean;
  /** Native `--gemini-dir` root; null keeps agy's default `~/.gemini`. */
  geminiDir: string | null;
  launchEnvironment: AgentLaunchEnvironment;
  options: AgentAcpRuntimeOptions;
}>;

function nonBlank(value: string | undefined): string | null {
  return value?.trim() ? value : null;
}

/** The one native authentication decision for an opened agy process (Sessions, Execution Runs and preflight). */
export function selectAntigravityAuthentication(input: Readonly<{
  agentVersion: string | null | undefined;
  connected: boolean;
  apiKey: boolean;
}>): Readonly<{ methodId: string }> | null {
  const { agentVersion } = input;
  if (input.connected && !isAntigravityCliAtLeast(agentVersion, 'connectedAccounts')) {
    throw antigravityCliUpdateRequired(agentVersion, 'connectedAccounts', 'to use a connected account');
  }
  // A peer reporting no version is let through; 1.5.0 serves an unknown client Gemini models only.
  if (readAntigravityCliVersion(agentVersion) !== null && !isAntigravityCliAtLeast(agentVersion, 'sessions')) {
    throw antigravityCliUpdateRequired(agentVersion, 'sessions', 'for Happier sessions');
  }
  // OAuth reads the profile token file; machine sign-in keeps agy's own selection.
  return input.apiKey ? { methodId: GEMINI_API_KEY_METHOD } : null;
}

export function resolveAntigravityLaunch(input: Readonly<{
  launchEnvironment?: AgentLaunchEnvironment;
  /** Inherited GEMINI_HOME read through the host; native agy ignores the variable itself. */
  inheritedGeminiHome?: string;
  /** Reports a conversation store whose recorded turn error could not be read. */
  onTurnErrorRecordUnreadable?: (reason: string) => void;
}>): AntigravityLaunch {
  const values = input.launchEnvironment?.values ?? {};
  const unset = input.launchEnvironment?.unset ?? [];
  const apiKey = nonBlank(values[GEMINI_API_KEY_ENV]) !== null;
  const connected = apiKey || values[ANTIGRAVITY_FILE_TOKEN_STORAGE_ENV] === '1';
  // A Connected Account always runs in its host-materialized home. Gemini API-key
  // authentication persists its method into the profile, so it must never touch
  // the machine profile or another account's profile.
  const materializedHome = Object.hasOwn(values, GEMINI_HOME_ENV) ? nonBlank(values[GEMINI_HOME_ENV]) : null;
  if (connected && !materializedHome) {
    throw new PluginError({ code: 'antigravity_connected_home_unavailable',
      message: 'The selected Antigravity account has no private profile on this machine. Select the account again to prepare it.' });
  }
  const geminiDir = materializedHome
    ?? (unset.includes(GEMINI_HOME_ENV) ? null : nonBlank(input.inheritedGeminiHome));
  const launchEnvironment: AgentLaunchEnvironment = connected
    ? { values: { ...values, [ANTIGRAVITY_FILE_TOKEN_STORAGE_ENV]: '1' }, unset: unset.filter(key => key !== ANTIGRAVITY_FILE_TOKEN_STORAGE_ENV) }
    // Machine sign-in keeps agy's own keyring selection.
    : {
        values: Object.fromEntries(Object.entries(values).filter(([key]) => key !== ANTIGRAVITY_FILE_TOKEN_STORAGE_ENV)),
        unset: [...new Set([...unset, ANTIGRAVITY_FILE_TOKEN_STORAGE_ENV])],
      };
  return {
    connected, apiKey, geminiDir, launchEnvironment,
    options: {
      transport: {
        kind: 'stdio',
        executable: { kind: 'systemTool', id: ANTIGRAVITY_CLI_SYSTEM_TOOL_ID },
        args: ['acp', ...(geminiDir ? ['--gemini-dir', geminiDir, '--app-data-dir', ANTIGRAVITY_APP_DATA_DIR] : [])],
      },
      // Live-verified on agy 1.5.25: session/load replays the whole conversation, session/resume does not.
      preferSessionResume: true,
      definition: {
        delivery: { steerByPrompt: true },
        managedHookFiles: createAntigravityManagedHookFiles(geminiDir),
        auth: {
          selectMethod: ({ agentVersion }) => selectAntigravityAuthentication({ agentVersion, connected, apiKey }),
        },
        modelConfigOptionId: ANTIGRAVITY_MODEL_CONFIG_ID,
        models: antigravityModelControls,
        permissionModeMapping: ANTIGRAVITY_PERMISSION_MODE_MAPPING,
        toolNameResolver: resolveAntigravityAcpToolName,
        subagentActivity: createAntigravitySubagentActivity({ geminiDir }),
        sessionUpdates: {
          project: projectAntigravityAutoReview,
          projectOutputDiagnostic: (text, turn) => projectAntigravityNativeFailure({ text, turnText: turn?.turnText,
            readRecord: () => readAntigravityTurnErrorRecord(geminiDir, turn?.providerSessionId, input.onTurnErrorRecordUnreadable ?? (() => {})) }),
          projectTerminalEvidence: (evidence, turn) => evidence.kind === 'request_error'
            ? projectAntigravityMissingSession(evidence)
            : evidence.stopReason === 'refusal'
            ? projectAntigravityNativeFailure({ refusal: true,
              readRecord: () => readAntigravityTurnErrorRecord(geminiDir, turn?.providerSessionId, input.onTurnErrorRecordUnreadable ?? (() => {})) })
            : null,
        },
        mcp: { policy: 'pass_through' },
      },
    },
  };
}

function readInheritedGeminiHome(context: Readonly<{ services?: { exec?: { readEnvironment?(keys: readonly string[]): Readonly<Record<string, string>> } } }>): string | undefined {
  return context.services?.exec?.readEnvironment?.([GEMINI_HOME_ENV])[GEMINI_HOME_ENV];
}

export const createAntigravityAgentRuntime: AgentRuntimeFactory = () => ({
  surfaces: { terminal: createAntigravityNativeTerminalSurface() },
  sessions: {
    async open(request, context) {
      const launch = resolveAntigravityLaunch({
        launchEnvironment: request.launchEnvironment, inheritedGeminiHome: readInheritedGeminiHome(context),
        onTurnErrorRecordUnreadable: reason => context.services.logger.warn('[antigravity] Turn error record unreadable', { reason }),
      });
      if (request.kind === 'resume') {
        await adoptAntigravityLegacyConversation({ geminiDir: launch.geminiDir, conversationId: request.providerSessionId });
      }
      const definition = launch.options.definition;
      // A connected Google account whose verification failure carried no link is told where to verify;
      // Happier never asks Google for the link.
      const sessionUpdates = launch.connected && !launch.apiKey && definition?.sessionUpdates ? {
        ...definition.sessionUpdates,
        projectOutputDiagnostic(text: string, turn?: Readonly<{ providerSessionId: string | null; turnText?: string }>) {
          const diagnostic = definition.sessionUpdates?.projectOutputDiagnostic?.(text, turn) ?? null;
          if (isUnlinkedAntigravityVerificationFailure(diagnostic)) {
            void context.session.services.transcripts.publishSessionEvent({ type: 'message', message: ANTIGRAVITY_VERIFICATION_NOTICE })
              .catch(() => { context.services.logger.warn('[antigravity] Verification notice not shown'); });
          }
          return diagnostic;
        },
      } : definition?.sessionUpdates;
      // One owner of this session's subagent state: the transport keeps a launch open, the continuation closes it.
      const subagents = createAntigravitySubagentWork();
      return await context.protocols.acp.open({ ...request, launchEnvironment: launch.launchEnvironment }, {
        ...launch.options,
        ...(definition ? { definition: { ...definition, sessionUpdates, sanitizeToolUpdateContent: subagents.reviseToolUpdate } } : {}),
        providerTurnSource: createAntigravityBackgroundContinuation({}, {
          profileDir: resolveAntigravityProfileDir(launch.geminiDir), subagents,
          warn: message => context.services.logger.warn(message),
        }),
      });
    },
    ephemeralRunIsolation: createAntigravityEphemeralRunIsolation(
      launchEnvironment => resolveAntigravityLaunch({ launchEnvironment }).geminiDir),
    executionRunContextV1: {
      async open(request, context) {
        const launch = resolveAntigravityLaunch({
          launchEnvironment: request.launchEnvironment, inheritedGeminiHome: readInheritedGeminiHome(context),
          onTurnErrorRecordUnreadable: reason => context.services.logger.warn('[antigravity] Turn error record unreadable', { reason }),
        });
        return await context.protocols.acp.openExecutionRunV1({ ...request, launchEnvironment: launch.launchEnvironment }, launch.options);
      },
    },
  },
});
