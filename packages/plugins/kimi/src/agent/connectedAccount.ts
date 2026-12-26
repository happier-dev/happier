import type { AgentConnectedAccountLaunchContributionV1, AgentConnectedAccountResumeReachabilityInputV1, AgentConnectedAccountSharedStateFileMergeV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import { resolveConfiguredPath, resolveHomeDirFromEnvironment } from '@happier-dev/plugin-sdk/fs';
import { join } from 'node:path';
import { KIMI_ACCESS_TOKEN_ENV, KIMI_ACCESS_TOKEN_EXPIRY_ENV } from '../connectedAccounts/service.js';

export function resolveKimiConfiguredHome(env: NodeJS.ProcessEnv, cwd?: string): string {
  const { environmentKey, defaultRelativePath } = KIMI_CONNECTED_ACCOUNT_LAUNCH.stateSharingDescriptor.nativeHome;
  const homeDir = resolveHomeDirFromEnvironment(env);
  const configured = env[environmentKey]?.trim() || join(homeDir, defaultRelativePath);
  return resolveConfiguredPath(configured, { cwd, homeDir });
}

export async function verifyResumeReachableKimi(input: AgentConnectedAccountResumeReachabilityInputV1) {
  const id = input.vendorResumeId;
  if (!id || id === '.' || id === '..' || /[/\\]/u.test(id)) return { ok: false as const, reason: 'kimi_session_state_not_found' };
  const candidate = await input.sessionFiles.findDeclaredCandidate({ includeNativeSessionId: false,
    matchesCandidate: value => value.stateEntryPath === 'sessions' && value.relativePath?.split('/').slice(-2).join('/') === `${id}/state.json` });
  return candidate.found ? { ok: true as const } : { ok: false as const, reason: 'kimi_session_state_not_found', proof: 'conversation_gone' as const };
}

/** Kimi lists a conversation only when the index names it, so the shared index takes the lines it doesn't have yet. */
const mergeKimiSessionIndex: AgentConnectedAccountSharedStateFileMergeV1 = ({ entryPath, currentContents, incomingContents }) => {
  if (entryPath !== 'session_index.jsonl') return null;
  const current = currentContents ?? '';
  const known = new Set(current.split(/\r?\n/u));
  const missing = incomingContents.split(/\r?\n/u).filter(line => line && !known.has(line));
  if (missing.length === 0) return { appendText: '' };
  return { appendText: `${current && !current.endsWith('\n') ? '\n' : ''}${missing.join('\n')}\n` };
};

export const KIMI_CONNECTED_ACCOUNT_LAUNCH = {
  environmentUses: [KIMI_ACCESS_TOKEN_ENV, KIMI_ACCESS_TOKEN_EXPIRY_ENV].map(environmentKey => ({ purpose: 'primary' as const, environmentKey })),
  environmentUnsetUses: ['KIMI_CODE_BASE_URL', 'KIMI_CODE_OAUTH_HOST', 'KIMI_OAUTH_HOST', 'KIMI_API_KEY', 'MOONSHOT_API_KEY',
    'KIMI_WEB_SEARCH_BASE_URL', 'KIMI_WEB_SEARCH_API_KEY', 'KIMI_WEB_FETCH_BASE_URL', 'KIMI_WEB_FETCH_API_KEY']
    .map(environmentKey => ({ purpose: 'primary' as const, environmentKey })),
  switchContinuity: { continuityMode: 'restart_shared_state_required',
    supportedTransitions: ['native_to_connected', 'connected_to_native', 'connected_to_connected', 'same_connected_group'] },
  stateSharingDescriptor: {
    nativeHome: { environmentKey: 'KIMI_CODE_HOME', defaultRelativePath: '.kimi-code', materializedDirectoryName: 'kimi-code', groupHome: 'selectedAccount' },
    providerSupportStatus: 'supported',
    config: { supported: true, modes: ['linked', 'copied', 'isolated'], entries: [{ path: 'config.toml', mode: 'force_copied' }] },
    state: { supported: true, modes: ['isolated', 'shared'],
      entries: [{ path: 'sessions', mode: 'linked', createIfMissing: 'directory' }, { path: 'session_index.jsonl', mode: 'linked', createIfMissing: 'file' }],
      sharedStatePrivacyRiskAcknowledgementRequired: true, symlinkUnavailableDegradePolicy: 'block_continuity' },
    authIsolation: { mode: 'materialized_home', secretEntries: ['config.toml', 'credentials'] },
  },
  continuity: { generationApplicationScope: 'per_session_runtime', mergeSharedStateFile: mergeKimiSessionIndex, verifyResumeReachable: verifyResumeReachableKimi },
} as const satisfies AgentConnectedAccountLaunchContributionV1;
