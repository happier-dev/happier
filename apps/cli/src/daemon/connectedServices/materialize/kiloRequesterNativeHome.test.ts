import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';

import { buildSpawnChildProcessEnv } from '@/daemon/spawn/buildSpawnChildProcessEnv';
import { prepareDaemonConnectedServices } from '@/daemon/spawn/prepareDaemonConnectedServices';
import { resolveSpawnChildEnvironment } from '@/daemon/spawn/resolveSpawnChildEnvironment';
import { resolveScopedSessionCredentialRefusal } from '@/daemon/spawn/scopedSessionLaunch';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import type { ApiClient } from '@/api/api';

it('starts Kilo Local with the requester credential and reopens without the custodian native sign-in', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kilo-requester-home-'));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const ownerHome = join(root, 'owner');
    const ownerData = join(ownerHome, 'data');
    const ownerAuth = join(ownerData, 'kilo', 'auth.json');
    await mkdir(join(ownerData, 'kilo'), { recursive: true });
    await writeFile(ownerAuth, 'owner-native-sign-in');

    const agentId = 'kilo';
    const pluginId = 'happier.agent.kilo';
    const runtime = await createAdmittedPluginRuntimeFixture({
        controller: pluginReloadController,
        runtimeOptions: { pluginIds: [pluginId],
            scopedActionRuntime: { credentials: null, actionsSettingsProvider: createActionSettingsProvider() } },
    });
    onTestFinished(() => runtime.dispose());
    const activation = await runtime.registry.activateContributionsOnDemand([
        { pluginId, family: 'agents', localId: agentId },
    ]);
    const profileEnvironmentVariables = { KILO_AUTH_CONTENT: '{"requester-provider":{"type":"api","key":"requester-fixture"}}' };
    const admitted = await resolveScopedSessionCredentialRefusal({
        agentId, registry: runtime.registry, connectedServices: undefined,
        environmentVariables: profileEnvironmentVariables,
        suppliedProvider: false, grantedSecrets: undefined, startsSession: true, sessionCredentialGrants: false, teamCredentialBindings: undefined,
    });
    expect(admitted, JSON.stringify(activation)).toBeNull();
    const processEnv = {
        HOME: ownerHome,
        USERPROFILE: ownerHome,
        XDG_DATA_HOME: ownerData,
        XDG_CONFIG_HOME: join(ownerHome, 'config'),
        KILO_AUTH_CONTENT: 'owner-environment-sign-in',
        KILO_CONFIG_DIR: join(ownerHome, 'config'),
        KILO_DB: join(ownerData, 'kilo', 'kilo.db'),
    };
    const launch = async (sessionId: string) => {
        const options = { directory: root, existingSessionId: sessionId,
            backendTarget: { kind: 'backend', sourceKind: 'built_in', backendId: agentId } as const };
        const prepared = await prepareDaemonConnectedServices({
            options, allowNativeAccountCredentials: false, accountSettingsSnapshot: null,
            normalizedExistingSessionId: sessionId, requestedSessionId: '', effectiveResume: '',
            catalogAgentId: agentId, credentials: { token: 'synthetic', encryption: null },
            api: new Proxy({} as ApiClient, { get() { throw new Error('Requester launch read custodian credentials'); } }),
            activeServerDir: join(root, 'server'), connectedServicesMaterializationBaseDir: join(root, 'requester-homes'),
            connectedServiceRefreshCoordinator: null, processEnv, pluginRuntimeRegistry: runtime.registry,
        });
        if (!prepared.ok) throw new Error(JSON.stringify(prepared.result));
        const child = await resolveSpawnChildEnvironment({
            happyHomeDir: runtime.happyHomeDir, pluginRuntimeRegistry: runtime.registry, options, resolvedAgentId: agentId,
            admittedAgentCliLaunch: { ok: true }, profileEnvironmentVariables, daemonSpawnHooks: null, processEnv,
            allowNativeAccountCredentials: false, connectedServiceAuth: prepared.auth,
            logDebug() {}, logInfo() {}, logWarn() {},
        });
        if (!child.ok) throw new Error(child.errorMessage);
        onTestFinished(() => prepared.auth?.cleanupOnExit?.());
        return buildSpawnChildProcessEnv({ processEnv, extraEnv: child.extraEnvForChild, unsetEnvKeys: child.unsetEnvKeys });
    };

    const first = await launch('requester-session');
    expect(first.XDG_DATA_HOME).toBeTruthy();
    expect(first.XDG_DATA_HOME).not.toBe(ownerData);
    expect(first.HOME).not.toBe(ownerHome);
    expect(first.XDG_CONFIG_HOME).not.toBe(processEnv.XDG_CONFIG_HOME);
    expect(first.KILO_CONFIG_DIR).toBeUndefined();
    expect(first.KILO_DB).toBeUndefined();
    expect(first.KILO_AUTH_CONTENT).toBe(profileEnvironmentVariables.KILO_AUTH_CONTENT);
    await expect(readFile(join(first.XDG_DATA_HOME!, 'kilo', 'auth.json'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });

    const reopened = await launch('requester-session');
    expect(reopened).toMatchObject({
        XDG_DATA_HOME: first.XDG_DATA_HOME, HOME: first.HOME, KILO_AUTH_CONTENT: profileEnvironmentVariables.KILO_AUTH_CONTENT,
    });
    const another = await launch('different-session');
    expect(another.XDG_DATA_HOME).not.toBe(first.XDG_DATA_HOME);
    await expect(readFile(ownerAuth, 'utf8')).resolves.toBe('owner-native-sign-in');
});
