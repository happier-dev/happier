import { isRecord } from '@happier-dev/plugin-sdk';
import type { AgentCliAuthContributionV1, AgentCliAuthStatusV1 } from '@happier-dev/plugin-sdk/agents/runtime';

import { buildCodexAppServerBaseArgs, initializeCodexAppServerClient } from '../../runtime/appServer/connection.js';
import { codexCloudExecHelpSupportsSavedEnvironments } from '../cloudExecOptions.js';

export const CODEX_CLI_AUTH_STATUS_ARGS = ['login', 'status'] as const;
export const DEFAULT_CODEX_CLI_AUTH_PROBE_TIMEOUT_MS = 6_000;

export type CodexCliAuthCommandStatus = Readonly<{
  ok: boolean;
  exitCode: number | null;
}>;

export type CodexCliAuthStatusDraft = Readonly<{
  state: 'logged_in' | 'logged_out' | 'unknown';
  method?: 'api_key_env' | 'credentials_file' | 'oauth_cli' | null;
  accountLabel?: string | null;
  reason?: 'missing_credentials' | 'probe_failed' | null;
  source?: 'env' | 'file' | 'command' | null;
}>;

export function resolveCodexCliAuthStatus(params: Readonly<{
  commandStatus: CodexCliAuthCommandStatus;
}>): CodexCliAuthStatusDraft {
  if (params.commandStatus.ok) {
    return {
      state: 'logged_in',
      method: 'oauth_cli',
      source: 'command',
    };
  }

  return {
    state: params.commandStatus.exitCode === null ? 'unknown' : 'logged_out',
    reason: params.commandStatus.exitCode === null ? 'probe_failed' : 'missing_credentials',
    ...(params.commandStatus.exitCode === null ? { source: 'command' as const } : {}),
  };
}

/**
 * `codex login status` knows OpenAI sign-ins only. Whether the model provider in use needs one is
 * Codex's own answer, read from its app-server without a request to that provider.
 */
async function codexNeedsOpenAiSignIn(
  withDeclaredJsonRpcClient: Parameters<AgentCliAuthContributionV1['detectAuthStatus']>[0]['withDeclaredJsonRpcClient'],
): Promise<boolean> {
  if (!withDeclaredJsonRpcClient) return true;
  try {
    return await withDeclaredJsonRpcClient({
      toolId: 'codex-cli', args: buildCodexAppServerBaseArgs(false), timeoutMs: DEFAULT_CODEX_CLI_AUTH_PROBE_TIMEOUT_MS,
    }, async (client) => {
      await initializeCodexAppServerClient(client);
      const answer = await client.request('account/read', { refreshToken: false });
      return !isRecord(answer) || answer.requiresOpenaiAuth !== false;
    });
  } catch {
    // Codex's signed-out answer stands when this one can't be read.
    return true;
  }
}

export async function detectCodexCliAuthStatus({
  runDeclaredSystemToolCommand,
  withDeclaredJsonRpcClient,
  sessionSource,
}: Parameters<AgentCliAuthContributionV1['detectAuthStatus']>[0]): Promise<AgentCliAuthStatusV1> {
  const run = (args: readonly string[]) => runDeclaredSystemToolCommand({
    toolId: 'codex-cli',
    args,
    timeoutMs: DEFAULT_CODEX_CLI_AUTH_PROBE_TIMEOUT_MS,
  });
  if (sessionSource !== 'cloud') {
    const status = resolveCodexCliAuthStatus({ commandStatus: await run(CODEX_CLI_AUTH_STATUS_ARGS) });
    return status.state !== 'logged_out' || await codexNeedsOpenAiSignIn(withDeclaredJsonRpcClient)
      ? status : { state: 'unknown', signInRequired: false, source: 'command' };
  }
  const [login, help] = await Promise.all([run(CODEX_CLI_AUTH_STATUS_ARGS), run(['exec', '--help'])]);
  // Codex 0.175.0 writes the native login product to stderr. API keys and
  // access tokens also exit zero, but are ineligible for native Cloud exec.
  const chatGptLogin = login.ok && login.stderr.split(/\r?\n/).some(line => line.trim() === 'Logged in using ChatGPT');
  const auth = resolveCodexCliAuthStatus({ commandStatus: { ok: chatGptLogin, exitCode: login.exitCode } });
  const cloudSupport = codexCloudExecHelpSupportsSavedEnvironments(help.stdout)
    ? 'supported' : 'agent_cli_update_required';
  return help.ok ? { ...auth, cloudSupport } : auth;
}
