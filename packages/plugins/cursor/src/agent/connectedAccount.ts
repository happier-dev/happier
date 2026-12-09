import type { AgentConnectedAccountLaunchContributionV1 } from '@happier-dev/plugin-sdk/agents/runtime';

import { CURSOR_API_KEY_ENV } from './auth/status.js';
import { CURSOR_AUTH_TOKEN_ENV, CURSOR_CREDENTIAL_STORE_ENV } from '../connectedAccounts/subscription.js';
import { resolveCursorResumeAction } from './resume/session.js';

export const CURSOR_NATIVE_PURPOSE_ID = 'cursor-native';
export const CURSOR_CLOUD_HISTORY_PURPOSE_ID = 'cloud-external-history';
export const CURSOR_CLOUD_ORIGIN = 'https://api.cursor.com';
export const CURSOR_CLOUD_SOURCE_KIND = 'cursorCloud';

const CURSOR_CLI_LOGIN = Object.freeze({ methodId: 'cursor_login' });

export function selectCursorAcpAuthentication(apiKeyAvailable: boolean): typeof CURSOR_CLI_LOGIN | null {
  // Cursor consumes the API key from its environment. This ACP method authenticates with the stored CLI login.
  return apiKeyAvailable ? null : CURSOR_CLI_LOGIN;
}

/** The host materializes the selected key once; both ACP opens retain that environment. */
export const CURSOR_CONNECTED_ACCOUNT_LAUNCH = {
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
