import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';

import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { metadata, rawSession } from '@/agent/catalog/nativeInactiveSessionControlAdapters.testkit';
import { reloadConfiguration } from '@/configuration';
import { installForegroundAgentCliFixture } from '@/daemon/agentRuntime/foregroundAdmission.testkit';
import { createCodexForegroundConnectedAccountFixture } from '@/daemon/agentRuntime/prepareForegroundAdmission.codexConnectedServices.testkit';
import type { AdmittedRequesterSessionBootstrap } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { prepareInactiveSessionControlLaunchScope } from './prepareInactiveSessionControlLaunchScope';

const EXPORTED_BY_OWNER = { OPENAI_API_KEY: 'owner-exported-key', OWNER_EXPORTED_SETTING: 'owner-exported-setting' };
const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'CODEX_HOME']);

afterEach(() => { env.restore(); reloadConfiguration(); });

const restrictedToken = `header.${Buffer.from(JSON.stringify({
    sub: 'installed-account', sid: 'installed-sign-in',
    restrictedMachine: { v: 1, homeId: 'srv_cliFixture', machineId: 'machine-local', installationId: 'install-1' },
    provenance: { v: 1, kind: 'restricted_machine', authority: 'account_automation' },
})).toString('base64url')}.signature`;

/** What a control of a stopped Session hands its Agent, for each person it can run for. */
async function readControlEnvironment(launch: Readonly<{
    session?: Readonly<Record<string, unknown>>; token?: string; guest?: true;
}>): Promise<Readonly<Record<string, string>>> {
    return await withTempDir('happier-stopped-control-environment-', async root => {
        env.patch({ HAPPIER_HOME_DIR: join(root, 'home'), CODEX_HOME: undefined });
        reloadConfiguration();
        const account = await createCodexForegroundConnectedAccountFixture();
        const runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: account.runtimeOptions });
        let restoreCli: (() => void) | undefined;
        try {
            await account.dependenciesFor(runtime.registry, root);
            restoreCli = await installForegroundAgentCliFixture(runtime.registry, root);
            const credentials = launch.token ? { ...account.credentials, token: launch.token } : account.credentials;
            const snapshot = { source: 'network' as const, settings: accountSettingsParse({}), settingsVersion: 1,
                loadedAtMs: Date.now(), settingsSecretsReadKeys: [] };
            const scope = await prepareInactiveSessionControlLaunchScope({ agentId: 'codex', runtimeRegistryLease: runtime.lease,
                adapterParams: { sessionId: 'stopped-session', rawSession: { ...rawSession('stopped-session'), path: root, ...launch.session },
                    metadata: { ...metadata(), path: root }, cwd: root, credentials },
                signal: new AbortController().signal,
            }, {
                credentials, api: account.api, activeServerDir: join(root, 'server'),
                connectedServicesMaterializationBaseDir: join(root, 'materials'), connectedServiceRefreshCoordinator: null,
                connectedAccountsOwner: account.owner, activatePurposeBindings: account.owner.activatePurposeBindings,
                processEnv: { ...process.env, ...EXPORTED_BY_OWNER },
                readAccountSettingsSnapshot: () => snapshot, async assertCurrent() {},
                // Only the admitted facts this road reads; admitting a requester has its own tests.
                ...(launch.guest ? { requesterSessionBootstrap: {
                    credentials, allowNativeAccountCredentials: false, homeServerIdentityId: 'home',
                    attribution: { serverId: 'home', accountId: 'guest', machineId: 'machine-local', installationId: 'install-1' },
                    isCurrent: async () => true, getBoundSessionId: () => 'stopped-session',
                } as AdmittedRequesterSessionBootstrap } : {}),
            });
            try { return scope.environment; } finally { await scope.dispose(); }
        } finally {
            restoreCli?.();
            await runtime.dispose();
        }
    });
}

it('gives a control of the person\'s own stopped Session what they exported on this computer', async () => {
    expect(await readControlEnvironment({ session: { share: null } })).toMatchObject(EXPORTED_BY_OWNER);
});

it.each([
    ['a guest signed in here', { guest: true, session: { share: null } }],
    ['a guest started without a sign-in', { token: restrictedToken, session: { share: null } }],
    ['the Machine owner in a Session somebody shared with them', { session: { share: { accessLevel: 'admin', canApprovePermissions: true } } }],
] as const)('keeps the owner\'s exports out of a stopped Session control for %s', async (_who, launch) => {
    const environment = await readControlEnvironment(launch);
    expect(environment.PATH).toBe(process.env.PATH);
    for (const name of Object.keys(EXPORTED_BY_OWNER)) expect(environment).not.toHaveProperty(name);
});
