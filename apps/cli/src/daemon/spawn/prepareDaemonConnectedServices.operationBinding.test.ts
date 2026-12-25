import { afterEach, expect, it, vi } from 'vitest';
import * as filesystem from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { rawSession, metadata } from '@/agent/catalog/nativeInactiveSessionControlAdapters.testkit';
import { reloadConfiguration } from '@/configuration';
import { createCodexForegroundConnectedAccountFixture } from '@/daemon/agentRuntime/prepareForegroundAdmission.codexConnectedServices.testkit';
import { installForegroundAgentCliFixture } from '@/daemon/agentRuntime/foregroundAdmission.testkit';
import { resolveConnectedServiceMaterializedRootDir } from '@/daemon/connectedServices/materialize/resolveConnectedServiceMaterializedRootDir';
import { generateConnectedServiceMaterializationIdentityV1 } from '@/daemon/connectedServices/materialization/identity';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { prepareDaemonConnectedServices } from './prepareDaemonConnectedServices';
import { prepareInactiveSessionControlLaunchScope } from './prepareInactiveSessionControlLaunchScope';

afterEach(() => vi.restoreAllMocks());

it('preserves the identity repair refusal when retiring its prepared Connected Account home also fails', async () => {
    await withTempDir('happier-resume-identity-repair-', async root => {
        const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'CODEX_HOME']);
        let runtime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | null = null;
        try {
            env.patch({ HAPPIER_HOME_DIR: join(root, 'home'), CODEX_HOME: undefined });
            reloadConfiguration();
            const account = await createCodexForegroundConnectedAccountFixture();
            runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: account.runtimeOptions });
            await account.dependenciesFor(runtime.registry, root);
            const snapshot = { source: 'network' as const, settings: accountSettingsParse({
                connectedServicesProviderStateSharingSettingsV1: { v: 1, defaults: { configMode: 'isolated', stateMode: 'isolated' },
                    byAgentId: {}, acknowledgedRisksByAgentId: {} },
            }), settingsVersion: 1, loadedAtMs: Date.now(), settingsSecretsReadKeys: [] };
            const identity = generateConnectedServiceMaterializationIdentityV1();
            const materializationRoot = join(root, 'materials');
            const preparedHome = resolveConnectedServiceMaterializedRootDir({
                baseDir: materializationRoot, materializationKey: identity.id, agentId: 'codex',
            });
            const stat = vi.spyOn(filesystem, 'lstat');
            try {
                const prepared = await prepareDaemonConnectedServices({
                    credentials: account.credentials, api: account.api, activeServerDir: join(root, 'server'),
                    connectedServicesMaterializationBaseDir: materializationRoot, connectedServiceRefreshCoordinator: null,
                    connectedAccountsOwner: account.owner, activatePurposeBindings: account.owner.activatePurposeBindings,
                    accountSettingsSnapshot: snapshot, processEnv: process.env,
                    options: { directory: root, connectedServices: account.connectedServices },
                    normalizedExistingSessionId: 'stopped-session', requestedSessionId: '', effectiveResume: 'native-resume-fixture', catalogAgentId: 'codex',
                    pluginRuntimeRegistry: runtime.registry,
                    repairMissingMaterializationIdentity: async () => ({
                        identity,
                        persistAfterMaterialization: async () => {
                            stat.mockClear();
                            stat.mockRejectedValueOnce(Object.assign(new Error('fixture cleanup failure'), { code: 'EACCES' }));
                            throw new Error('fixture Home persistence failure');
                        },
                    }),
                });
                expect(prepared).toMatchObject({
                    ok: false,
                    result: { errorDetail: {
                        kind: 'connected_service_ux_diagnostic',
                        uxDiagnostic: {
                            code: 'connected_service_materialization_identity_missing',
                            diagnostics: { reason: 'identity_repair_persist_failed' },
                        },
                    } },
                });
                expect(stat).toHaveBeenNthCalledWith(1, dirname(preparedHome));
            } finally {
                stat.mockRestore();
            }
        } finally {
            await runtime?.dispose();
            env.restore();
            reloadConfiguration();
        }
    });
});

it('resumes a stopped Session while an inactive native control still owns its admitted Account scope', async () => {
    await withTempDir('happier-resume-operation-', async root => {
        const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'CODEX_HOME']);
        let runtime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | null = null;
        let restoreCli: (() => void) | undefined;
        let inactive: Awaited<ReturnType<typeof prepareInactiveSessionControlLaunchScope>> | undefined;
        let resume: Extract<Awaited<ReturnType<typeof prepareDaemonConnectedServices>>, { ok: true }> | undefined;
        try {
            env.patch({ HAPPIER_HOME_DIR: join(root, 'home'), CODEX_HOME: undefined });
            reloadConfiguration();
            // Canonical fixture substitutes only Home HTTP; codecs, catalog,
            // materialization, purpose admission and native-control custody stay real.
            const account = await createCodexForegroundConnectedAccountFixture();
            runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: account.runtimeOptions });
            await account.dependenciesFor(runtime.registry, root);
            restoreCli = await installForegroundAgentCliFixture(runtime.registry, root);
            const connectedServices = { v: 2 as const, bindingsByServiceId: {
                'happier.agent.codex/openai-codex': { source: 'connected' as const, selection: 'profile' as const, profileId: 'work' },
            } };
            const materialization = { v: 1 as const, id: 'retained-session-home', createdAt: 1 };
            const snapshot = { source: 'network' as const, settings: accountSettingsParse({
                connectedServicesProviderStateSharingSettingsV1: { v: 1, defaults: { configMode: 'isolated', stateMode: 'isolated' },
                    byAgentId: {}, acknowledgedRisksByAgentId: {} },
            }), settingsVersion: 1, loadedAtMs: Date.now(), settingsSecretsReadKeys: [] };
            const admission = { credentials: account.credentials, api: account.api, activeServerDir: join(root, 'server'),
                connectedServicesMaterializationBaseDir: join(root, 'materials'), connectedServiceRefreshCoordinator: null,
                connectedAccountsOwner: account.owner, activatePurposeBindings: account.owner.activatePurposeBindings,
                processEnv: process.env, readAccountSettingsSnapshot: () => snapshot, async assertCurrent() {},
            };
            inactive = await prepareInactiveSessionControlLaunchScope({ agentId: 'codex', runtimeRegistryLease: runtime.lease,
                adapterParams: { sessionId: 'stopped-session', rawSession: { ...rawSession('stopped-session'), path: root },
                    metadata: { ...metadata(), path: root, connectedServices, connectedServiceMaterializationIdentityV1: materialization },
                    cwd: root, credentials: account.credentials }, signal: new AbortController().signal,
            }, admission);
            const prepared = await prepareDaemonConnectedServices({ ...admission,
                accountSettingsSnapshot: snapshot, options: { directory: root, connectedServices, connectedServiceMaterializationIdentityV1: materialization },
                normalizedExistingSessionId: 'stopped-session', requestedSessionId: '', effectiveResume: '', catalogAgentId: 'codex',
                pluginRuntimeRegistry: runtime.registry,
            });
            expect(prepared, !prepared.ok ? JSON.stringify(prepared.result) : undefined).toMatchObject({ ok: true });
            if (!prepared.ok) throw new Error('Resume admission refused');
            resume = prepared;
            expect(resume.materializationKey).toBe(materialization.id);
            const lease = resume.auth?.materializationPurposeLease;
            if (!lease || !('isCurrent' in lease) || typeof lease.isCurrent !== 'function') throw new Error('Expected the purpose lease');
            expect(lease.isCurrent()).toBe(true);
            // A short native control cannot reserve the live Session's binding.
            const canonical = account.owner.activateSessionPurposeBindings({ sessionId: 'stopped-session',
                purposes: resume.qualifiedPurposeBindingSnapshot!.purposes, bindings: resume.qualifiedPurposeBindingSnapshot!.bindings });
            try {
                await inactive.dispose();
                expect(canonical.isCurrent()).toBe(true);
            } finally { canonical.dispose(); }
        } finally {
            await inactive?.dispose();
            await resume?.auth?.materializationPurposeLease?.dispose();
            await resume?.auth?.cleanupOnFailure?.();
            restoreCli?.();
            await runtime?.dispose();
            env.restore();
            reloadConfiguration();
        }
    });
});
