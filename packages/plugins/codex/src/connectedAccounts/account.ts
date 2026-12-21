import type { PluginAccountApi } from '@happier-dev/plugin-sdk';
import { openAiCodexAccountRuntime } from './openAiCodexRuntime.js';
import { OPENAI_CODEX_CONNECTED_ACCOUNT_SERVICE } from './service.js';
import { CODEX_WORKSPACE_ACCESS_TOKEN_SERVICE, codexWorkspaceAccessTokenAccount } from './workspaceAccessToken.js';

/** Ordinary Account activation; native credential import stays daemon-only. */
export function activate(api: PluginAccountApi): void {
  api.connectedAccounts.register(OPENAI_CODEX_CONNECTED_ACCOUNT_SERVICE.localId, openAiCodexAccountRuntime);
  api.connectedAccounts.register(CODEX_WORKSPACE_ACCESS_TOKEN_SERVICE.localId, codexWorkspaceAccessTokenAccount.portableRuntime);
}
