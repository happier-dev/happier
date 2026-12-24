import { createAcpConversationOpener } from '@happier-dev/plugin-sdk/agents/runtime';
import { resolve } from 'node:path';
import { canonicalizePathSync } from '@happier-dev/plugin-sdk/fs';
import type {
  AgentAcpConversationLaunch, AgentAcpRuntimeOptions, AgentExecutionRunOpenRequest, AgentExecutionRunRuntimeContextV1,
  AgentLaunchEnvironment, AgentRuntimeFactory, AgentSessionOpenRequest, AgentSessionRuntimeContext,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { PluginError } from '@happier-dev/plugin-sdk/errors';

import {
  GEMINI_API_KEY_ENV, GEMINI_SERVICE_ACCOUNT_MATERIALIZATION_V1, HAPPIER_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_JSON_ENV,
} from '@happier-dev/plugin-sdk/connected-accounts';
import { ANTIGRAVITY_GOOGLE_ACCOUNT_SERVICE_ID } from '../connectedServices/continuity.js';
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
  ANTIGRAVITY_ADC_AUTH_ENV, ANTIGRAVITY_APP_DATA_DIR, ANTIGRAVITY_FILE_TOKEN_STORAGE_ENV,
} from '../install/cliRuntime.js';
import { antigravityCliUpdateRequired, isAntigravityCliAtLeast, readAntigravityCliVersion } from '../install/cliReleases.js';
import { createAntigravityNativeTerminalSurface } from '../terminal/nativeSurface.js';
import { isSafeAntigravityConversationId, resolveAntigravityBrainDir } from '../cliPrint/conversationStore.js';

export { antigravityExternalSessionsContribution } from '../cliPrint/externalSessions.js';

const GEMINI_HOME_ENV = 'GEMINI_HOME';
const ANTIGRAVITY_VERIFICATION_NOTICE = 'Google needs to verify this Antigravity account before it can be used. '
  + 'Verify it with Google (sign in with this account in the Antigravity app or `agy`), then resend your message.';
const GEMINI_API_KEY_METHOD = 'gemini-api-key';
const AGENT_PLATFORM_METHOD = 'agent-platform';
const geminiAdc = GEMINI_SERVICE_ACCOUNT_MATERIALIZATION_V1;
/** The host lists the names it prepared for a launch here; a person's exported value is never listed. */
export const PREPARED_NAMES_ENV = HAPPIER_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_JSON_ENV;
const PREPARED_SIGN_IN_NAMES = [GEMINI_API_KEY_ENV, ANTIGRAVITY_FILE_TOKEN_STORAGE_ENV, geminiAdc.vertexEnvironmentKey];

/** The one Antigravity launch decision for Sessions, resume and Execution Runs. */
export type AntigravityLaunch = Readonly<{
  /** Runs in a private profile the host prepared: a selected Connected Account, or another person's own home. */
  connected: boolean;
  authenticationMethodId: string | null;
  /** Native `--gemini-dir` root; null keeps agy's default `~/.gemini`. */
  geminiDir: string | null;
  launchEnvironment: AgentLaunchEnvironment;
  options: AgentAcpRuntimeOptions;
}>;

function nonBlank(value: string | undefined): string | null {
  return value?.trim() ? value : null;
}

export function resolveAntigravityAuthentication(input: Readonly<{
  /** The host prepared this sign-in. Without it, exported keys and settings stay agy's own choice. */
  prepared: boolean;
  has(key: string): boolean;
  matches(key: string, value: string): boolean;
}>): Readonly<{ connected: boolean; methodId: string | null }> {
  const apiKey = input.prepared && input.has(GEMINI_API_KEY_ENV);
  const selectedOauth = input.prepared && input.matches(ANTIGRAVITY_FILE_TOKEN_STORAGE_ENV, '1');
  const serviceAccount = input.prepared && input.matches(geminiAdc.vertexEnvironmentKey, '1');
  if (serviceAccount && ![geminiAdc.fileEnvironmentKey, geminiAdc.projectEnvironmentKey, geminiAdc.locationEnvironmentKey].every(input.has)) {
    throw new PluginError({
      code: 'antigravity_service_account_unavailable',
      message: 'Reconnect the selected Gemini service account to prepare its Google Cloud credentials.',
    });
  }
  if (serviceAccount) return { connected: true, methodId: AGENT_PLATFORM_METHOD };
  if (apiKey) return { connected: true, methodId: GEMINI_API_KEY_METHOD };
  if (selectedOauth) return { connected: true, methodId: null };
  return { connected: false, methodId: input.matches(ANTIGRAVITY_ADC_AUTH_ENV, 'true') ? AGENT_PLATFORM_METHOD : null };
}

/** The one native authentication decision for an opened agy process (Sessions, Execution Runs and preflight). */
export function selectAntigravityAuthentication(input: Readonly<{
  agentVersion: string | null | undefined;
  connected: boolean;
  methodId: string | null;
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
  return input.methodId ? { methodId: input.methodId } : null;
}

export function resolveAntigravityLaunch(input: Readonly<{
  launchEnvironment?: AgentLaunchEnvironment;
  inheritedEnvironment?: Readonly<Record<string, string>>;
  /** Reports a conversation store whose recorded turn error could not be read. */
  onTurnErrorRecordUnreadable?: (reason: string) => void;
}>): AntigravityLaunch {
  const values = input.launchEnvironment?.values ?? {};
  const unset = input.launchEnvironment?.unset ?? [];
  const { connected, methodId } = resolveAntigravityAuthentication({
    prepared: PREPARED_SIGN_IN_NAMES.some(name => values[PREPARED_NAMES_ENV]?.includes(JSON.stringify(name))),
    has: key => nonBlank(values[key]) !== null,
    matches: (key, value) => (values[key] ?? (
      key === ANTIGRAVITY_ADC_AUTH_ENV && !unset.includes(key) ? input.inheritedEnvironment?.[key] : undefined
    )) === value,
  });
  // agy may persist the method. Keep selected authentication in its own profile.
  const materializedHome = Object.hasOwn(values, GEMINI_HOME_ENV) ? nonBlank(values[GEMINI_HOME_ENV]) : null;
  if (connected && !materializedHome) {
    throw new PluginError({ code: 'antigravity_connected_home_unavailable',
      message: 'The selected Antigravity account has no private profile on this machine. Select the account again to prepare it.' });
  }
  const geminiDir = materializedHome
    ?? (unset.includes(GEMINI_HOME_ENV) ? null : nonBlank(input.inheritedEnvironment?.[GEMINI_HOME_ENV]));
  const launchEnvironment: AgentLaunchEnvironment = connected
    ? { values: { ...values, [ANTIGRAVITY_FILE_TOKEN_STORAGE_ENV]: '1' }, unset: unset.filter(key => key !== ANTIGRAVITY_FILE_TOKEN_STORAGE_ENV) }
    // Machine sign-in keeps agy's own keyring selection.
    : {
        values: Object.fromEntries(Object.entries(values).filter(([key]) => key !== ANTIGRAVITY_FILE_TOKEN_STORAGE_ENV)),
        unset: [...new Set([...unset, ANTIGRAVITY_FILE_TOKEN_STORAGE_ENV])],
      };
  const connectedServiceId = connected && methodId === null ? ANTIGRAVITY_GOOGLE_ACCOUNT_SERVICE_ID : undefined;
  return {
    connected, authenticationMethodId: methodId, geminiDir, launchEnvironment,
    options: {
      transport: {
        kind: 'stdio',
        executable: { kind: 'systemTool', id: ANTIGRAVITY_CLI_SYSTEM_TOOL_ID },
        args: ['acp', ...(geminiDir ? ['--gemini-dir', geminiDir, '--app-data-dir', ANTIGRAVITY_APP_DATA_DIR] : [])],
      },
      prepareExternalTranscriptSource({ cwd, environment }) {
        const brainDir = canonicalizePathSync(resolveAntigravityBrainDir(environment, geminiDir ? resolve(cwd, geminiDir) : null));
        return ({ providerSessionId }) => isSafeAntigravityConversationId(providerSessionId)
          ? { kind: 'antigravityCliPrint', brainDir, conversationId: providerSessionId }
          : undefined;
      },
      // Live-verified on agy 1.5.25: session/load replays the whole conversation, session/resume does not.
      preferSessionResume: true,
      definition: {
        delivery: { steerByPrompt: true },
        managedHookFiles: createAntigravityManagedHookFiles(geminiDir),
        auth: {
          selectMethod: ({ agentVersion }) => selectAntigravityAuthentication({ agentVersion, connected, methodId }),
        },
        modelConfigOptionId: ANTIGRAVITY_MODEL_CONFIG_ID,
        models: antigravityModelControls,
        permissionModeMapping: ANTIGRAVITY_PERMISSION_MODE_MAPPING,
        toolNameResolver: resolveAntigravityAcpToolName,
        subagentActivity: createAntigravitySubagentActivity({ geminiDir }),
        sessionUpdates: {
          project: projectAntigravityAutoReview,
          projectOutputDiagnostic: (text, turn) => projectAntigravityNativeFailure({ text, turnText: turn?.turnText, connectedServiceId,
            readRecord: () => readAntigravityTurnErrorRecord(geminiDir, turn?.providerSessionId, input.onTurnErrorRecordUnreadable ?? (() => {})) }),
          projectTerminalEvidence: (evidence, turn) => evidence.kind === 'request_error'
            ? projectAntigravityMissingSession(evidence)
            : evidence.stopReason === 'refusal'
            ? projectAntigravityNativeFailure({ refusal: true, connectedServiceId,
              readRecord: () => readAntigravityTurnErrorRecord(geminiDir, turn?.providerSessionId, input.onTurnErrorRecordUnreadable ?? (() => {})) })
            : null,
        },
        mcp: { policy: 'pass_through' },
      },
    },
  };
}

async function prepareAntigravityConversation(
  request: AgentSessionOpenRequest | AgentExecutionRunOpenRequest,
  context: AgentSessionRuntimeContext | AgentExecutionRunRuntimeContextV1,
): Promise<AgentAcpConversationLaunch> {
  const launch = resolveAntigravityLaunch({
    launchEnvironment: request.launchEnvironment,
    inheritedEnvironment: context.services.exec.readEnvironment?.([GEMINI_HOME_ENV, ANTIGRAVITY_ADC_AUTH_ENV]),
    onTurnErrorRecordUnreadable: reason => context.services.logger.warn('[antigravity] Turn error record unreadable', { reason }),
  });
  const launched = { request: { launchEnvironment: launch.launchEnvironment }, options: launch.options };
  // The rest writes into a Session, or needs the conversation id that only a Session resumes with.
  if ('runId' in request || !context.session) return launched;
  if (request.kind === 'resume') {
    await adoptAntigravityLegacyConversation({ geminiDir: launch.geminiDir, conversationId: request.providerSessionId });
  }
  const { transcripts } = context.session.services;
  const definition = launch.options.definition;
  // A connected Google account whose verification failure carried no link is told where to verify;
  // Happier never asks Google for the link.
  const reportUnlinkedVerification = <Diagnostic extends Readonly<{ details?: unknown }>>(diagnostic: Diagnostic | null) => {
    if (isUnlinkedAntigravityVerificationFailure(diagnostic)) {
      void transcripts.publishSessionEvent({ type: 'message', message: ANTIGRAVITY_VERIFICATION_NOTICE })
        .catch(() => { context.services.logger.warn('[antigravity] Verification notice not shown'); });
    }
    return diagnostic;
  };
  const sessionUpdates = launch.connected && launch.authenticationMethodId === null && definition?.sessionUpdates ? {
    ...definition.sessionUpdates,
    projectOutputDiagnostic: (text, turn) =>
      reportUnlinkedVerification(definition.sessionUpdates?.projectOutputDiagnostic?.(text, turn) ?? null),
    projectTerminalEvidence: (evidence, turn) =>
      reportUnlinkedVerification(definition.sessionUpdates?.projectTerminalEvidence?.(evidence, turn) ?? null),
  } satisfies NonNullable<typeof definition.sessionUpdates> : definition?.sessionUpdates;
  // One owner of this session's subagent state: the transport keeps a launch open, the continuation closes it.
  const subagents = createAntigravitySubagentWork();
  return { ...launched, options: {
    ...launch.options,
    ...(definition ? { definition: { ...definition, sessionUpdates, sanitizeToolUpdateContent: subagents.reviseToolUpdate } } : {}),
    providerTurnSource: createAntigravityBackgroundContinuation({}, {
      profileDir: resolveAntigravityProfileDir(launch.geminiDir), subagents,
      warn: message => context.services.logger.warn(message),
    }),
  } };
}

export const createAntigravityAgentRuntime = ((_context: Parameters<AgentRuntimeFactory>[0]) => ({
  surfaces: { terminal: createAntigravityNativeTerminalSurface() },
  sessions: {
    open: createAcpConversationOpener(prepareAntigravityConversation),
    ephemeralRunIsolation: createAntigravityEphemeralRunIsolation(
      launchEnvironment => resolveAntigravityLaunch({ launchEnvironment }).geminiDir),
  },
})) satisfies AgentRuntimeFactory;
