import { createAcpSessionLoadResumeReachabilityProbe } from '@happier-dev/plugin-sdk/agents/runtime';
import type { AgentConnectedAccountLaunchContributionV1, AgentConnectedAccountRuntimeAuthAdapterV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import { COPILOT_GITHUB_PURPOSE_ID } from './accountPurposes.js';
import { COPILOT_AUTH_ENV_VARS, COPILOT_GITHUB_TOKEN_ENV_VAR, COPILOT_NATIVE_HOME } from './copilotAuth.js';
import { COPILOT_ACP_COMMAND } from '../../acp/command.js';

const restartRequired = () => ({
  supported: false, supportsInTurnApply: false, applied: false,
  status: 'unsupported' as const, recovery: 'restart_resume' as const,
  reason: 'copilot_static_access_token_requires_restart',
});

/** Native ACP exposes no account adoption proof or live access-token replacement. */
export const COPILOT_CONNECTED_ACCOUNT_RUNTIME_AUTH: AgentConnectedAccountRuntimeAuthAdapterV1 = {
  classifyRuntimeAuthFailure: () => null,
  materializeActiveProfile: async () => restartRequired(),
  canHotApply: restartRequired,
  hotApply: async () => restartRequired(),
  verifyActiveAccount: async () => ({
    status: 'unavailable', retryable: false, reason: 'copilot_native_account_adoption_unverifiable',
  }),
  probeQuota: async () => ({ supported: false, status: 'unsupported', reason: 'copilot_native_account_quota_unavailable' }),
  refreshActiveProfile: async () => restartRequired(),
};

export const COPILOT_CONNECTED_ACCOUNT_LAUNCH = {
  // Somebody else's Session on this computer gets a home of its own. Nothing is shared with the computer's own Copilot.
  // The home folder moves too, because the GitHub CLI that Copilot asks for a sign-in follows it.
  stateSharingDescriptor: {
    nativeHome: { ...COPILOT_NATIVE_HOME, requesterEnvironment: { paths: { HOME: '.', USERPROFILE: '.' } } },
    providerSupportStatus: 'unsupported',
    config: { supported: false, modes: ['isolated'], entries: [], unavailableReason: 'not_implemented' },
    state: { supported: false, modes: ['isolated'], entries: [], symlinkUnavailableDegradePolicy: 'block_continuity', unavailableReason: 'not_implemented' },
    authIsolation: { mode: 'process_env', secretEntries: [...COPILOT_AUTH_ENV_VARS, 'config.json'] },
  },
  environmentUses: [{ purpose: COPILOT_GITHUB_PURPOSE_ID, environmentKey: COPILOT_GITHUB_TOKEN_ENV_VAR }],
  environmentUnsetUses: COPILOT_AUTH_ENV_VARS
    .map(environmentKey => ({ purpose: COPILOT_GITHUB_PURPOSE_ID, environmentKey })),
  switchContinuity: { continuityMode: 'restart_same_home',
    supportedTransitions: ['native_to_connected', 'connected_to_native', 'connected_to_connected'] },
  continuity: {
    generationApplicationScope: 'per_session_runtime',
    runtimeAuthAdapter: COPILOT_CONNECTED_ACCOUNT_RUNTIME_AUTH,
    verifyResumeReachable: createAcpSessionLoadResumeReachabilityProbe(COPILOT_ACP_COMMAND, {
      inspectionUnavailable: 'copilot_native_resume_inspection_unavailable',
      unreachable: 'copilot_native_resume_unreachable',
    }),
  },
} satisfies AgentConnectedAccountLaunchContributionV1;
