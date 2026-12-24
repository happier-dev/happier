import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';

import { resolveNativeAgentLaunchEnvironment } from '@/agent/runtime/launchEnvironment';
import type { ApiClient } from '@/api/api';
import { prepareDaemonConnectedServices } from '@/daemon/spawn/prepareDaemonConnectedServices';
import { resolveScopedSessionCredentialRefusal } from '@/daemon/spawn/scopedSessionLaunch';
import { resolveSpawnChildEnvironment } from '@/daemon/spawn/resolveSpawnChildEnvironment';
import type { SpawnSessionOptions } from '@/session/shared/spawnSessionContract';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { resolveAntigravityLaunch } from '../../../../../../packages/plugins/antigravity/src/agent/runtime/factory';

async function createLaunches(allowNativeAccountCredentials: boolean) {
  const root = await mkdtemp(join(tmpdir(), 'antigravity-requester-home-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const agentId = 'antigravity';
  const runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
    runtimeOptions: { pluginIds: ['happier.agent.antigravity'] } });
  onTestFinished(() => runtime.dispose());
  const processEnv = { HOME: join(root, 'owner'), GEMINI_HOME: join(root, 'owner', '.gemini'), GEMINI_API_KEY: 'owner-key' };

  const admit = (environmentVariables: Record<string, string>, grantedSecrets?: SpawnSessionOptions['secretReferenceOverlay']) =>
    resolveScopedSessionCredentialRefusal({ agentId, registry: runtime.registry, connectedServices: undefined, environmentVariables,
      suppliedProvider: false, grantedSecrets, startsSession: true, sessionCredentialGrants: false, teamCredentialBindings: undefined });
  const launch = async (sessionId: string, environmentVariables: Record<string, string>) => {
    const options = { directory: root, existingSessionId: sessionId,
      backendTarget: { kind: 'backend', sourceKind: 'built_in', backendId: agentId } as const };
    const prepared = await prepareDaemonConnectedServices({
      options, allowNativeAccountCredentials, accountSettingsSnapshot: null, normalizedExistingSessionId: sessionId,
      requestedSessionId: '', effectiveResume: '', catalogAgentId: agentId, credentials: { token: 'synthetic', encryption: null },
      api: new Proxy({} as ApiClient, { get() { throw new Error('This launch must not read Account credentials'); } }),
      activeServerDir: join(root, 'server'), connectedServicesMaterializationBaseDir: join(root, 'homes'),
      connectedServiceRefreshCoordinator: null, processEnv, pluginRuntimeRegistry: runtime.registry,
    });
    if (!prepared.ok) throw new Error(JSON.stringify(prepared.result));
    onTestFinished(() => prepared.auth?.cleanupOnExit?.());
    const child = await resolveSpawnChildEnvironment({
      happyHomeDir: runtime.happyHomeDir, pluginRuntimeRegistry: runtime.registry, options, resolvedAgentId: agentId,
      admittedAgentCliLaunch: { ok: true }, profileEnvironmentVariables: environmentVariables, daemonSpawnHooks: null, processEnv,
      allowNativeAccountCredentials, connectedServiceAuth: prepared.auth, logDebug() {}, logInfo() {}, logWarn() {},
    });
    if (!child.ok) throw new Error(child.errorMessage);
    // The Session's process starts with both, and hands its Agent this launch environment.
    return resolveAntigravityLaunch({ launchEnvironment: resolveNativeAgentLaunchEnvironment({
      processEnv: { ...processEnv, ...child.extraEnvForChild }, environmentVariables: child.extraEnvForChild,
      unsetEnvironmentVariables: child.unsetEnvKeys }) });
  };
  return { root, processEnv, admit, launch };
}

it("leaves the computer owner's exported key and own login to Antigravity", async () => {
  const { processEnv, launch } = await createLaunches(true);
  const { connected, authenticationMethodId, geminiDir, launchEnvironment } = await launch('own-session', {});
  expect({ connected, authenticationMethodId, geminiDir }).toEqual({ connected: false, authenticationMethodId: null, geminiDir: processEnv.GEMINI_HOME });
  expect(launchEnvironment.values.GEMINI_API_KEY).toBe('owner-key');
  expect(launchEnvironment.unset).toContain('AGY_CLI_FORCE_FILE_TOKEN_STORAGE');
});

it("never lets another person's Antigravity Session fall back to the keyring of the computer's user", async () => {
  const { root, admit, launch } = await createLaunches(false);
  const expectOwnStorage = ({ geminiDir, launchEnvironment }: Awaited<ReturnType<typeof launch>>) => {
    expect(geminiDir!.startsWith(join(root, 'homes'))).toBe(true);
    expect(launchEnvironment.values.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBe('1');
    expect(launchEnvironment.unset).not.toContain('AGY_CLI_FORCE_FILE_TOKEN_STORAGE');
  };

  // Their own key admits the start: as a saved secret it names, or as a value once it is opened.
  await expect(admit({}, { v: 1, bindings: { GEMINI_API_KEY: { ref: formatSharedSavedSecretRefV1('their-saved-key'), revision: 1 } } })).resolves.toBeNull();
  await expect(admit({ GEMINI_API_KEY: 'their-key' })).resolves.toBeNull();
  // A project or a region signs nobody in.
  await expect(admit({ GOOGLE_CLOUD_PROJECT: 'their-project', GOOGLE_CLOUD_LOCATION: 'global' })).resolves.toMatchObject({ errorCode: 'agent_signed_out' });
  const started = await launch('their-session', { GEMINI_API_KEY: 'their-key' });
  expectOwnStorage(started);
  expect(started.launchEnvironment.values.GEMINI_API_KEY).toBe('their-key');

  // Reopened after the key is gone. A scoped Session is refused before this; a person admitted
  // on this computer with their own sign-in passes no such refusal, so the launch itself must hold.
  await expect(admit({})).resolves.toMatchObject({ errorCode: 'agent_signed_out' });
  const reopened = await launch('their-session', {});
  expectOwnStorage(reopened);
  expect(reopened.geminiDir).toBe(started.geminiDir);
  expect(reopened.launchEnvironment.values.GEMINI_API_KEY).toBeUndefined();
});
