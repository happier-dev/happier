import { buildQualifiedPluginContributionKey } from '@happier-dev/plugin-sdk';
import { buildAgentProviderLimitDiagnostic, SESSION_OPEN_URL_ACTION_LABEL_KEYS } from '@happier-dev/plugin-sdk/agents/runtime';
import type { AgentConnectedAccountLaunchContributionV1 } from '@happier-dev/plugin-sdk/agents/runtime';

import { CURSOR_API_KEY_ENV } from './auth/status.js';
import { CURSOR_CLOUD_ACCOUNT_SERVICE } from './cloudIdentity.js';
import { CURSOR_AUTH_TOKEN_ENV, CURSOR_CREDENTIAL_STORE_ENV } from '../connectedAccounts/subscription.js';
import { resolveCursorResumeAction } from './resume/session.js';

export const CURSOR_NATIVE_PURPOSE_ID = 'cursor-native';
export const CURSOR_CLOUD_HISTORY_PURPOSE_ID = 'cloud-external-history';
export const CURSOR_CLOUD_ORIGIN = 'https://api.cursor.com';
export const CURSOR_CLOUD_SOURCE_KIND = 'cursorCloud';
export const CURSOR_ACCOUNT_DASHBOARD_URL = 'https://cursor.com/dashboard';

const CURSOR_CLI_LOGIN = Object.freeze({ methodId: 'cursor_login' });

export function selectCursorAcpAuthentication(apiKeyAvailable: boolean): typeof CURSOR_CLI_LOGIN | null {
  // Cursor consumes the API key from its environment. This ACP method authenticates with the stored CLI login.
  return apiKeyAvailable ? null : CURSOR_CLI_LOGIN;
}

/**
 * Cursor CLI 2026.12.15 ends a turn whose usage is used up as an ordinary answer: it adds this notice as the last
 * paragraph, also after half an answer. Quoted or mentioned text never matches. Cursor also shows it for a request
 * rate, so the account's own usage reading decides.
 */
export function projectCursorUsageLimitNotice(text: string) {
  const message = /(?:^|\n\n)(Upgrade your plan to continue)$/u.exec(text.trimEnd())?.[1];
  return message ? buildAgentProviderLimitDiagnostic({
    message,
    limitCategory: 'usage_limit',
    quotaScope: 'account',
    usageLimitEvidence: 'terminal_text',
    connectedServiceId: buildQualifiedPluginContributionKey(CURSOR_CLOUD_ACCOUNT_SERVICE),
  }) : null;
}

/** Cursor CLI 2026.11.05-86047df sends this billing refusal as one ordinary ACP chunk. */
export function projectCursorAccountOutputFailure(text: string) {
  if (text.trim() !== 'Add a payment method to continue') return null;
  return {
    code: 'cursor_payment_method_required',
    severity: 'error' as const,
    message: 'Add a payment method in the Cursor dashboard.',
    details: {
      v: 1,
      source: 'agent_status_error',
      runtimeAuthClassification: {
        kind: 'plan',
        limitCategory: 'plan_invalid',
        serviceId: buildQualifiedPluginContributionKey(CURSOR_CLOUD_ACCOUNT_SERVICE),
        connectedServiceRecovery: 'unavailable',
        profileId: null,
        groupId: null,
        resetsAtMs: null,
        quotaScope: 'account',
        planType: null,
        action: { kind: 'open_url', labelKey: SESSION_OPEN_URL_ACTION_LABEL_KEYS.cursorBilling, url: CURSOR_ACCOUNT_DASHBOARD_URL },
        source: 'stable_provider_message',
      },
    },
  };
}

/** The host materializes the selected key once; both ACP opens retain that environment. */
export const CURSOR_CONNECTED_ACCOUNT_LAUNCH = {
  // Somebody else's Session on this computer gets a home of its own. Nothing is shared with the computer's own Cursor.
  // Cursor CLI 2026.12.23 keeps its sign-in under the home directory whatever its folder variables say, and on macOS
  // in the keychain unless its credential store is named. In memory it also writes this Session's sign-in to no file.
  stateSharingDescriptor: {
    nativeHome: { environmentKey: 'HOME', defaultRelativePath: '.',
      requesterEnvironment: { paths: { USERPROFILE: '.' }, values: { [CURSOR_CREDENTIAL_STORE_ENV]: 'memory' } } },
    providerSupportStatus: 'unsupported',
    config: { supported: false, modes: ['isolated'], entries: [], unavailableReason: 'not_implemented' },
    state: { supported: false, modes: ['isolated'], entries: [], symlinkUnavailableDegradePolicy: 'block_continuity', unavailableReason: 'not_implemented' },
    authIsolation: { mode: 'process_env', secretEntries: [CURSOR_API_KEY_ENV, CURSOR_AUTH_TOKEN_ENV, '.config/cursor/auth.json', '.cursor/auth.json'] },
  },
  environmentUses: [CURSOR_API_KEY_ENV, CURSOR_AUTH_TOKEN_ENV, CURSOR_CREDENTIAL_STORE_ENV].map(environmentKey => ({ purpose: CURSOR_NATIVE_PURPOSE_ID, environmentKey })),
  environmentUnsetUses: [CURSOR_API_KEY_ENV, CURSOR_AUTH_TOKEN_ENV, CURSOR_CREDENTIAL_STORE_ENV].map(environmentKey => ({ purpose: CURSOR_NATIVE_PURPOSE_ID, environmentKey })),
  switchContinuity: {
    continuityMode: 'restart_same_home',
    supportedTransitions: ['native_to_connected', 'connected_to_native', 'connected_to_connected', 'same_connected_group'],
  },
  continuity: {
    generationApplicationScope: 'per_session_runtime',
    async verifyResumeReachable({ vendorResumeId }) {
      // Key selection never relocates native state. Cursor's existing session/load
      // remains the existence authority, as in the native-default resume path.
      return resolveCursorResumeAction({ cursorSessionId: vendorResumeId }).action === 'load'
        ? { ok: true }
        : { ok: false, reason: 'vendor_resume_id_missing' };
    },
  },
} satisfies AgentConnectedAccountLaunchContributionV1;
