import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol/spawnSession';
import type { ApiClient } from '@/api/api';
import { resolveNativeAgentLaunchEnvironment } from '@/agent/runtime/launchEnvironment';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { REQUESTER_AGENT_HOME_UNAVAILABLE_MESSAGE } from '@/session/shared/spawnSessionContract';
import { writeExecutableShimSync } from '@/testkit/fs/executableShim';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { buildSpawnChildProcessEnv } from './buildSpawnChildProcessEnv';
import { prepareDaemonConnectedServices } from './prepareDaemonConnectedServices';
import { resolveSpawnChildEnvironment } from './resolveSpawnChildEnvironment';
import { resolveScopedSessionCredentialRefusal } from './scopedSessionLaunch';

/**
 * Somebody else's Session on this computer, for the Agents that keep one sign-in per home. Real: the
 * admitted plugins and every owner of the launch environment. Only the program is a stand-in.
 */
type Row = Readonly<{
  agentId: string;
  /** What the owner exported for their own Agent. */
  exported: Readonly<Record<string, string>>;
  /** Where the owner's own sign-in lies, from their home folder. */
  signInFile: string;
  /** The name a guest's saved key arrives under; null where only an account or a Provider signs in. */
  keyName: string | null;
  /** Every variable the program follows to its sign-in, from the guest's own home. */
  homeKeys: Readonly<Record<string, string>>;
  values?: Readonly<Record<string, string>>;
}>;
const ROWS: readonly Row[] = [
  { agentId: 'auggie', exported: { AUGMENT_SESSION_AUTH: 'owner-sign-in' }, signInFile: '.augment/session.json',
    keyName: 'AUGMENT_SESSION_AUTH', homeKeys: { HOME: '', USERPROFILE: '' } },
  { agentId: 'cursor', exported: { CURSOR_API_KEY: 'owner-sign-in', CURSOR_AUTH_TOKEN: 'owner-sign-in' }, signInFile: '.config/cursor/auth.json',
    keyName: 'CURSOR_API_KEY', homeKeys: { HOME: '', USERPROFILE: '' }, values: { AGENT_CLI_CREDENTIAL_STORE: 'memory' } },
  { agentId: 'kiro', exported: { KIRO_API_KEY: 'owner-sign-in' }, signInFile: '.local/share/kiro-cli/data.sqlite3',
    keyName: 'KIRO_API_KEY', homeKeys: { HOME: '', USERPROFILE: '', XDG_DATA_HOME: '' } },
  { agentId: 'qwen', exported: { OPENAI_API_KEY: 'owner-sign-in', DASHSCOPE_API_KEY: 'owner-sign-in' }, signInFile: '.qwen/oauth_creds.json',
    keyName: null, homeKeys: { HOME: '', USERPROFILE: '', QWEN_HOME: '' } },
];

let fixture: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>;
let root: string;
let ownerHome: string;

beforeAll(async () => {
  root = await createTempDir('happier-guest-own-home-', tmpdir());
  ownerHome = join(root, 'owner');
  for (const { signInFile } of ROWS) {
    await mkdir(dirname(join(ownerHome, signInFile)), { recursive: true });
    await writeFile(join(ownerHome, signInFile), 'owner-sign-in');
  }
  fixture = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
    runtimeOptions: { pluginIds: [...ROWS.map(row => row.agentId), 'copilot', 'codebuddy'].map(id => `happier.agent.${id}`) } });
});
afterAll(async () => {
  await fixture.dispose();
  await removeTempDir(root);
});

const refusal = async (agentId: string, start: Readonly<{ key?: string | null; provider?: boolean }>) =>
  await resolveScopedSessionCredentialRefusal({ agentId, registry: fixture.registry, connectedServices: undefined,
    environmentVariables: start.key ? { [start.key]: 'guest-sign-in' } : {}, suppliedProvider: start.provider === true,
    grantedSecrets: undefined, sessionCredentialGrants: false, teamCredentialBindings: undefined });

/** The environment the Agent's program starts with, after the daemon's and the runner's owners. */
async function launch(row: Row, guest: boolean) {
  const program = writeExecutableShimSync({ dir: root, fileName: row.agentId, contents: '#!/bin/sh\necho 1.0.0\n' });
  const processEnv = { PATH: '/usr/bin:/bin', HOME: ownerHome, HAPPIER_HOME_DIR: fixture.happyHomeDir,
    [`HAPPIER_${row.agentId.toUpperCase()}_PATH`]: program, ...row.exported };
  const chosen: Record<string, string> = guest && row.keyName ? { [row.keyName]: 'guest-sign-in' } : {};
  const options = { directory: root, existingSessionId: 'session', environmentVariables: chosen,
    backendTarget: { kind: 'backend' as const, backendId: row.agentId, sourceKind: 'built_in' as const } };
  const prepared = await prepareDaemonConnectedServices({
    options, allowNativeAccountCredentials: !guest, accountSettingsSnapshot: null,
    normalizedExistingSessionId: 'session', requestedSessionId: '', effectiveResume: '', catalogAgentId: row.agentId,
    credentials: { token: 'synthetic', encryption: null },
    api: new Proxy({} as ApiClient, { get() { throw new Error('This launch must not read Account credentials'); } }),
    activeServerDir: join(root, 'server'), connectedServicesMaterializationBaseDir: join(root, 'materialized'),
    connectedServiceRefreshCoordinator: null, processEnv, pluginRuntimeRegistry: fixture.registry,
  });
  if (!prepared.ok) throw new Error(JSON.stringify(prepared.result));
  const child = await resolveSpawnChildEnvironment({
    happyHomeDir: fixture.happyHomeDir, pluginRuntimeRegistry: fixture.registry, options,
    profileEnvironmentVariables: chosen, daemonSpawnHooks: null, processEnv,
    ...(guest ? { allowNativeAccountCredentials: false } : {}), connectedServiceAuth: prepared.auth,
    logDebug() {}, logInfo() {}, logWarn() {},
  });
  if (!child.ok) throw new Error(child.errorMessage);
  return { home: prepared.auth?.targetMaterializedRoot ?? null,
    values: resolveNativeAgentLaunchEnvironment({ processEnv: buildSpawnChildProcessEnv({
      processEnv, extraEnv: child.extraEnvForChild, unsetEnvKeys: child.unsetEnvKeys }),
      environmentVariables: child.extraEnvForChild, unsetEnvironmentVariables: child.unsetEnvKeys }).values };
}

describe.skipIf(process.platform === 'win32')('an Agent on somebody else\'s computer', () => {
  it.each(ROWS)('gives $agentId a home of its own and nothing of the owner\'s sign-in', async row => {
    await expect(refusal(row.agentId, { key: row.keyName, provider: row.keyName === null })).resolves.toBeNull();
    const { home, values } = await launch(row, true);
    expect(home).toEqual(expect.stringContaining(join(root, 'materialized')));
    expect(values).toMatchObject({ ...Object.fromEntries(Object.entries(row.homeKeys).map(([key, path]) => [key, join(home!, path)])),
      ...row.values, ...(row.keyName ? { [row.keyName]: 'guest-sign-in' } : {}) });
    expect(Object.entries(values).filter(([, value]) => value === 'owner-sign-in')).toEqual([]);
    // The Agent's own program is the one installed here; nothing else leads into the owner's folder but their plain HOME.
    expect(Object.entries(values).filter(([key, value]) => value.startsWith(ownerHome) && !(key === 'HOME' && !('HOME' in row.homeKeys)))).toEqual([]);
    expect(await readdir(home!)).not.toContain(row.signInFile.split('/')[0]);
  });

  it.each(ROWS)('leaves the owner\'s own $agentId as it was', async row => {
    const { home, values } = await launch(row, false);
    expect(home).toBeNull();
    expect(values).toMatchObject({ HOME: ownerHome, ...row.exported });
    for (const key of [...Object.keys(row.homeKeys), ...Object.keys(row.values ?? {})].filter(key => key !== 'HOME')) {
      expect(values, key).not.toHaveProperty(key);
    }
  });

  it.each(ROWS)('asks a guest without a sign-in for $agentId to choose one', async row => {
    await expect(refusal(row.agentId, {})).resolves.toMatchObject({ errorCode: SPAWN_SESSION_ERROR_CODES.AGENT_SIGNED_OUT,
      errorDetail: { failureCause: { code: 'requester_agent_credential_required' } } });
  });

  // Qwen Code takes these names from a `.env` above the project first, so a guest's key under them could lose to the owner's.
  it.each(['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'DASHSCOPE_API_KEY'])('takes no saved %s as a guest\'s sign-in for Qwen Code', async key => {
    await expect(refusal('qwen', { key })).resolves.toMatchObject({ errorCode: SPAWN_SESSION_ERROR_CODES.AGENT_SIGNED_OUT });
  });

  it.each([
    ['copilot', 'COPILOT_GITHUB_TOKEN'], // asks the computer's keychain
    ['codebuddy', 'CODEBUDDY_API_KEY'], // takes the owner's settings for the project's when the project is their home folder
  ])('refuses %s, which can\'t be kept apart from the owner\'s sign-in, in words a person can act on', async (agentId, key) => {
    await expect(refusal(agentId, { key, provider: true })).resolves.toMatchObject({
      errorMessage: REQUESTER_AGENT_HOME_UNAVAILABLE_MESSAGE, errorDetail: { code: 'requester_agent_credential_isolation_unavailable' } });
  });
});
