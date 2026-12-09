import { isRecord, readString } from '@happier-dev/plugin-sdk';
import { createManualTokenConnectedAccount, OPENAI_CODEX_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugin-sdk/connected-accounts';

export const CODEX_WORKSPACE_ACCESS_TOKEN_SERVICE = {
  pluginId: OPENAI_CODEX_CONNECTED_ACCOUNT_SERVICE.pluginId,
  localId: 'openai-codex-access-token',
} as const;
export const CODEX_WORKSPACE_ACCESS_TOKEN_PURPOSE = 'workspace-access-token';
export const CODEX_WORKSPACE_ACCESS_TOKEN_ORIGIN = 'https://auth.openai.com';

export const codexWorkspaceAccessTokenAccount = createManualTokenConnectedAccount({
  name: 'Codex workspace access token',
  keyDescription: 'a Codex access token from an enabled ChatGPT Enterprise workspace',
  codePrefix: 'codex_access_token',
  headers: [{ origin: CODEX_WORKSPACE_ACCESS_TOKEN_ORIGIN, headerName: 'Authorization', scheme: 'bearer' }],
  // Codex infers the workspace-token login from this field in a file-backed home.
  files: { 'auth.json': token => new TextEncoder().encode(JSON.stringify({ personal_access_token: token })) },
  probe: {
    request: { url: `${CODEX_WORKSPACE_ACCESS_TOKEN_ORIGIN}/api/accounts/v1/user-auth-credential/whoami`, method: 'GET' },
    read(value) {
      if (!isRecord(value) || !readString(value.chatgpt_account_id) || !readString(value.chatgpt_user_id)
        || !readString(value.chatgpt_plan_type) || typeof value.chatgpt_account_is_fedramp !== 'boolean') return undefined;
      return { status: 'connected', credentialKind: 'token', displayName: 'Codex workspace access token', scopes: [] };
    },
  },
});
