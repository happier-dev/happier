import { createAcpSessionLoadResumeReachabilityProbe } from '@happier-dev/plugin-sdk/agents/runtime';
import type { AgentConnectedAccountLaunchContributionV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import { CODEBUDDY_ACP_COMMAND } from '../acp/preflight.js';
import { CODEBUDDY_NATIVE_HOME } from '../externalSessions/source.js';

const restartRequired = () => ({
  supported: false, supportsInTurnApply: false, applied: false,
  status: 'unsupported' as const, recovery: 'restart_resume' as const,
  reason: 'codebuddy_static_access_token_requires_restart',
});

export const CODEBUDDY_CONNECTED_ACCOUNT_LAUNCH = {
  // Somebody else's Session on this computer gets a home of its own. Nothing is shared with the computer's own CodeBuddy.
  // CodeBuddy 2.191.6 keeps its sign-in in CODEBUDDY_CONFIG_DIR, so HOME needn't move.
  stateSharingDescriptor: {
    nativeHome: { ...CODEBUDDY_NATIVE_HOME, requesterEnvironment: {} },
    providerSupportStatus: 'unsupported',
    config: { supported: false, modes: ['isolated'], entries: [], unavailableReason: 'not_implemented' },
    state: { supported: false, modes: ['isolated'], entries: [], symlinkUnavailableDegradePolicy: 'block_continuity', unavailableReason: 'not_implemented' },
    authIsolation: { mode: 'process_env', secretEntries: ['CODEBUDDY_API_KEY', 'CODEBUDDY_AUTH_TOKEN'] },
  },
  switchContinuity: { continuityMode: 'restart_same_home',
    supportedTransitions: ['native_to_connected', 'connected_to_native', 'connected_to_connected', 'same_connected_group'] },
  continuity: {
    generationApplicationScope: 'per_session_runtime',
    runtimeAuthAdapter: {
      classifyRuntimeAuthFailure: () => null,
      materializeActiveProfile: async () => restartRequired(),
      canHotApply: restartRequired,
      hotApply: async () => restartRequired(),
      verifyActiveAccount: async () => ({ status: 'unavailable' as const, retryable: false,
        reason: 'codebuddy_native_account_adoption_unverifiable' }),
      probeQuota: async () => ({ supported: false, status: 'unsupported' as const,
        reason: 'codebuddy_native_account_quota_unavailable' }),
      refreshActiveProfile: async () => restartRequired(),
    },
    verifyResumeReachable: createAcpSessionLoadResumeReachabilityProbe(CODEBUDDY_ACP_COMMAND, {
      inspectionUnavailable: 'codebuddy_resume_inspection_unavailable',
      unreachable: 'codebuddy_resume_unreachable',
    }),
  },
} satisfies AgentConnectedAccountLaunchContributionV1;
