import { createPreflightCatalogCleanupScope } from './preflightCatalogCleanupScope';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import axios from 'axios';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

import {
    accountSettingsParse,
    FeaturesResponseSchema,
    formatSharedSavedSecretRefV1,
    PluginManifestV2Schema,
    sealSavedSecretResourceStoredContentV1,
} from '@happier-dev/protocol';
import { ProfileRecordV1Schema } from '@happier-dev/protocol/profiles/profileRecordV1';
import { definePlugin } from '@happier-dev/plugin-sdk';
import type { AgentCatalogEntry } from '@/agent/catalog/types';
import type { ApiClient } from '@/api/api';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { reloadConfiguration } from '@/configuration';
import {
    createExternalConnectedAccountForegroundFixture,
} from '@/daemon/agentRuntime/prepareForegroundAdmission.connectedServices.testkit';
import * as persistence from '@/persistence';
import { loadInstalledPlugins } from '@/plugins/discovery/load/installed';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { resolvePluginContributes } from '@/plugins/projection/registry/resolvePluginContributions';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import {
    createAuthoredAdmittedPluginRuntimeFixture,
    retireAdmittedPluginRuntimeRegistry,
} from '@/plugins/testkit/admittedRuntime';
import {
    resetActiveAccountSettingsSnapshotForTests,
    setActiveAccountSettingsSnapshot,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { deriveSettingsSecretsReadKeysForCredentials } from '@/settings/secrets/settingsSecretsKey';
import { artifactListResponse } from '@/testkit/http/artifactHome';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { writeExecutableShimSync } from '@/testkit/fs/executableShim';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { invokeCliProbeOrInstallMethod } from '@/rpc/handlers/capabilities';
import { logger } from '@/ui/logger';
import { resetAgentModelsProbeCacheForTests } from './agentModelsProbe';
import { invokeCliPreflightMethod } from './agentPreflight';

const admissionBoundaryMetrics = vi.hoisted(() => ({
    directAdmitCalls: 0,
    resolveAuthCalls: 0,
    admissions: 0,
}));

vi.mock('@/daemon/connectedServices/resolveConnectedServiceAuthForSpawn', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/daemon/connectedServices/resolveConnectedServiceAuthForSpawn')>();
    return {
        ...actual,
        admitConnectedServiceAuthForSpawn: async (...args: Parameters<typeof actual.admitConnectedServiceAuthForSpawn>) => {
            admissionBoundaryMetrics.directAdmitCalls += 1;
            admissionBoundaryMetrics.admissions += 1;
            return await actual.admitConnectedServiceAuthForSpawn(...args);
        },
        resolveConnectedServiceAuthForSpawn: async (...args: Parameters<typeof actual.resolveConnectedServiceAuthForSpawn>) => {
            admissionBoundaryMetrics.resolveAuthCalls += 1;
            if (!args[0]?.admittedAuth) {
                admissionBoundaryMetrics.admissions += 1;
            }
            return await actual.resolveConnectedServiceAuthForSpawn(...args);
        },
    };
});

const PREFLIGHT_SERVER_URL = 'https://preflight-lazy-prep.example.test';
const EXTERNAL_SERVICE = { pluginId: 'acme.preflight-account', localId: 'credential' } as const;

afterEach(() => {
    resetAgentModelsProbeCacheForTests();
    resetActiveAccountSettingsSnapshotForTests();
    admissionBoundaryMetrics.directAdmitCalls = 0;
    admissionBoundaryMetrics.resolveAuthCalls = 0;
    admissionBoundaryMetrics.admissions = 0;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    reloadConfiguration();
});

afterAll(async () => {
    await pluginReloadController.shutdown();
});

type ExternalAccountRow = {
    accountId: string;
    status: 'connected' | 'needs_reauth';
    credentialRevision: string;
};

async function createExternalProbeFixture(options: Readonly<{
    preparedHookMode?: 'refusal' | 'toggle_unverified';
    materializeDelayMs?: number;
    probeDelayMs?: number;
    onProbeRaw?: (input: Readonly<{ signal?: AbortSignal; env?: NodeJS.ProcessEnv; cwd: string; includeConfiguredDefaultModel?: boolean }>) => Promise<void>;
    onLaunchDispose?: () => Promise<void> | void;
    onPurposeLeaseDispose?: () => void;
}> = {}) {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'happier-preflight-lazy-prep-')));
    const happyHomeDir = join(root, 'home');
    await mkdir(happyHomeDir, { recursive: true });
    vi.stubEnv('HAPPIER_HOME_DIR', happyHomeDir);
    vi.stubEnv('HAPPIER_SERVER_URL', PREFLIGHT_SERVER_URL);
    reloadConfiguration();

    const accountsById = new Map<string, ExternalAccountRow>([
        ['account-a', { accountId: 'account-a', status: 'connected', credentialRevision: 'csr_accounta00000000000001' }],
        ['account-b', { accountId: 'account-b', status: 'connected', credentialRevision: 'csr_accountb00000000000001' }],
    ]);

    const accountListCalls: string[] = [];
    const axiosSpy = vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
        const pathname = new URL(url).pathname;
        if (pathname.endsWith('/qualified/accounts')) {
            accountListCalls.push(pathname);
            return {
                status: 200,
                data: {
                    service: EXTERNAL_SERVICE,
                    accounts: [...accountsById.values()].map(row => ({
                        ref: { service: EXTERNAL_SERVICE, accountId: row.accountId },
                        status: row.status,
                        authenticationModeId: 'fixture',
                        revisionSemantics: 'revisioned',
                        credentialRevision: row.credentialRevision,
                        configurationRevision: null,
                        configurationReady: true,
                        displayName: `Account ${row.accountId}`,
                        scopes: [],
                    })),
                },
            };
        }
        throw new Error(`Unexpected preflight HTTP GET ${pathname}`);
    });

    const materializedAccounts: string[] = [];
    const account = createExternalConnectedAccountForegroundFixture({
        service: EXTERNAL_SERVICE,
        materializationKinds: options.preparedHookMode ? ['httpHeaders'] : ['environment'],
        launch: options.preparedHookMode
            ? undefined
            : {
                environmentUses: [{ purpose: 'primary', environmentKey: 'ACME_TOKEN' }],
                environmentUnsetUses: [{ purpose: 'primary', environmentKey: 'ACME_TOKEN' }],
            },
        materializeAccount: async ({ account: targetAccount, request }) => {
            if (options.materializeDelayMs) {
                await new Promise(resolve => setTimeout(resolve, options.materializeDelayMs));
            }
            materializedAccounts.push(targetAccount.accountId);
            if (request.kind === 'httpHeaders') {
                return { kind: 'httpHeaders', headers: { authorization: `Bearer token-${targetAccount.accountId}` } };
            }
            return { kind: 'environment', env: { ACME_TOKEN: `token-${targetAccount.accountId}` } };
        },
    });

    let toggleRefusalMode: 'ok' | 'model_selection_required' | 'account_unverified' = 'ok';
    const plugins = account.plugins.map(plugin => options.preparedHookMode !== 'refusal' ? plugin : {
        ...plugin,
        files: {
            ...plugin.files,
            'daemon.mjs': String(plugin.files['daemon.mjs']).replace('sessionRunnerFactory:', `preflightSessionControls: {
                prepareLaunchEnvironment: async ({ environment, connectedAccounts, signal, modelId }) => {
                    if (modelId === undefined) throw Object.assign(new Error('credential-bearing native preparation error'), {
                        code: 'agent_startup_model_reconciliation_failed',
                        details: { failureCause: { phase: 'client_start', failureReason: 'model_selection_required', retryable: false } },
                    });
                    const binding = await connectedAccounts.getBinding('primary', { signal });
                    const materialized = await connectedAccounts.materialize('primary', {
                        kind: 'httpHeaders', origin: ${JSON.stringify(PREFLIGHT_SERVER_URL)}, headerNames: ['authorization'],
                    }, { signal, expectedAccount: binding.account });
                    return {
                        environment: { ...environment, ACME_TOKEN: materialized.headers.authorization.slice(7) },
                        catalogConfidence: 'account_unverified',
                        dispose() {},
                    };
                },
            }, sessionRunnerFactory:`),
        },
    });

    const runtime = await createAuthoredAdmittedPluginRuntimeFixture({
        plugins,
        happyHomeDir,
        controller: pluginReloadController,
        runtimeOptions: { connectedAccounts: account.owner },
        resolveContributes: async home => createResolvedContributionRegistry(await resolvePluginContributes({ happyHomeDir: home })),
    });
    const { agentId } = account.requestFor(runtime.registry);
    const baseEntry = runtime.registry.contributes.agentDefinitionsById.get(agentId)?.catalogEntry;
    if (!baseEntry) throw new Error('Missing admitted preflight Agent');

    let probeRawCalls = 0;
    let modelEpoch = 1;
    let apiClientCreations = 0;
    let prepareDisposals = 0;

    const catalogEntry: AgentCatalogEntry = {
        ...baseEntry,
        ...(options.preparedHookMode === 'toggle_unverified' ? {
            preparePreflightLaunchEnvironment: async ({ environment, connectedAccounts, signal }) => {
                const binding = await connectedAccounts.getBinding('primary', { signal });
                if (!binding) throw new Error('Expected the fixture primary Account binding');
                const materialized = await connectedAccounts.materialize('primary', {
                    kind: 'httpHeaders', origin: PREFLIGHT_SERVER_URL, headerNames: ['authorization'],
                }, { signal, expectedAccount: binding.account });
                if (materialized.kind !== 'httpHeaders') throw new Error('Expected HTTP headers from the fixture Account');
                if (toggleRefusalMode === 'model_selection_required') {
                    throw Object.assign(new Error('credential-bearing model selection required'), {
                        code: 'agent_startup_model_reconciliation_failed',
                        details: { failureCause: { phase: 'client_start', failureReason: 'model_selection_required', retryable: false } },
                    });
                }
                return {
                    environment: { ...environment, ACME_TOKEN: materialized.headers.authorization.slice(7) },
                    ...(toggleRefusalMode === 'account_unverified' ? { catalogConfidence: 'account_unverified' as const } : {}),
                    async dispose() {
                        prepareDisposals += 1;
                        await options.onLaunchDispose?.();
                    },
                };
            },
        } : {}),
        getPreflightSessionControlsProbeAdapter: async () => ({
            observesConfiguredDefaultModel: true,
            probeModelsRaw: async ({ env, cwd, includeConfiguredDefaultModel, signal }) => {
                probeRawCalls += 1;
                if (options.onProbeRaw) {
                    await options.onProbeRaw({ signal, env, cwd, includeConfiguredDefaultModel });
                } else if (options.probeDelayMs) {
                    await new Promise(resolve => setTimeout(resolve, options.probeDelayMs));
                }
                signal?.throwIfAborted();
                const token = env?.ACME_TOKEN ?? 'none';
                return {
                    source: 'dynamic' as const,
                    availableModels: [{
                        id: `model-${token}-v${modelEpoch}`,
                        name: `Model ${token} v${modelEpoch}`,
                    }],
                    ...(includeConfiguredDefaultModel
                        ? { configuredDefaultModel: { cwd, modelId: `default-${token}-v${modelEpoch}` } }
                        : {}),
                };
            },
        }),
    };

    const activatePurposeBindings: typeof account.owner.activatePurposeBindings = (input) => {
        const lease = account.owner.activatePurposeBindings(input);
        let disposed = false;
        return {
            ...lease,
            dispose() {
                if (!disposed) {
                    disposed = true;
                    options.onPurposeLeaseDispose?.();
                }
                return lease.dispose();
            },
        };
    };

    const invoke = (input: Readonly<{
        profileId: string;
        token?: string;
        bypassCache?: boolean;
        currentOnly?: boolean;
        includeConfiguredDefaultModel?: boolean;
        modelId?: string;
        signal?: AbortSignal;
    }>) => runWithServerHttpBaseUrl(PREFLIGHT_SERVER_URL, () => invokeCliPreflightMethod(
        agentId,
        'probeModels',
        {
            cwd: root,
            ...(input.bypassCache !== undefined ? { bypassCache: input.bypassCache } : {}),
            ...(input.currentOnly !== undefined ? { currentOnly: input.currentOnly } : {}),
            ...(input.includeConfiguredDefaultModel !== undefined ? { includeConfiguredDefaultModel: input.includeConfiguredDefaultModel } : {}),
            ...(input.modelId !== undefined ? { modelId: input.modelId } : {}),
            connectedServices: {
                v: 2,
                bindingsByServiceId: {
                    [`${EXTERNAL_SERVICE.pluginId}/${EXTERNAL_SERVICE.localId}`]: {
                        source: 'connected',
                        selection: 'profile',
                        profileId: input.profileId,
                    },
                },
            },
        },
        {
            agentCatalogEntry: catalogEntry,
            agentRegistrySnapshot: runtime.registry.contributes,
            accountContext: {
                credentials: { token: input.token ?? 'requester-token-alpha', encryption: null },
                accountSettings: null,
            },
            createApiClient: async () => {
                apiClientCreations += 1;
                return {} as ApiClient;
            },
            connectedAccountsOwner: account.owner,
            activatePurposeBindings,
            isAgentRegistryCurrent: () => true,
            createAgentInvocationServices: runtime.registry.createAgentInvocationServices,
            agentRuntimeCacheKey: runtime.registry.readPluginOccurrenceId?.('acme.foreground') ?? undefined,
        },
        { ...(input.signal ? { signal: input.signal } : {}) },
    ));

    return {
        root,
        happyHomeDir,
        agentId,
        accountsById,
        invoke,
        setToggleRefusalMode(mode: 'ok' | 'model_selection_required' | 'account_unverified') {
            toggleRefusalMode = mode;
        },
        bumpModelEpoch() {
            modelEpoch += 1;
        },
        resetCounters() {
            accountListCalls.length = 0;
            materializedAccounts.length = 0;
            probeRawCalls = 0;
            apiClientCreations = 0;
            prepareDisposals = 0;
            admissionBoundaryMetrics.directAdmitCalls = 0;
            admissionBoundaryMetrics.resolveAuthCalls = 0;
            admissionBoundaryMetrics.admissions = 0;
        },
        metrics() {
            return {
                apiClientCreations,
                admissions: admissionBoundaryMetrics.admissions,
                directAdmitCalls: admissionBoundaryMetrics.directAdmitCalls,
                resolveAuthCalls: admissionBoundaryMetrics.resolveAuthCalls,
                accountListCalls: accountListCalls.length,
                materializationInvocations: materializedAccounts.length,
                materializedAccounts: [...materializedAccounts],
                probeRawCalls,
                prepareDisposals,
            };
        },
        async dispose() {
            await runtime.dispose();
            axiosSpy.mockRestore();
            await rm(root, { recursive: true, force: true });
        },
    };
}

describe('agentPreflight probeModels lazy preparation & coalescing cost contract', () => {
    it('coalesces 12 concurrent identical cold probeModels calls into 12 admissions and <= 1 materialization invocation', async () => {
        const fixture = await createExternalProbeFixture({ materializeDelayMs: 15, probeDelayMs: 25 });
        try {
            const responses = await Promise.all(
                Array.from({ length: 12 }, () => fixture.invoke({ profileId: 'account-a' })),
            );
            for (const response of responses) {
                expect(response, JSON.stringify(response)).toMatchObject({
                    ok: true,
                    result: {
                        source: 'dynamic',
                        availableModels: expect.arrayContaining([
                            expect.objectContaining({ id: 'model-token-account-a-v1' }),
                        ]),
                    },
                });
            }
            const metrics = fixture.metrics();
            expect({
                apiClientCreations: metrics.apiClientCreations,
                admissions: metrics.admissions,
                directAdmitCalls: metrics.directAdmitCalls,
                resolveAuthCalls: metrics.resolveAuthCalls,
                accountListCalls: metrics.accountListCalls,
                materializationInvocations: metrics.materializationInvocations,
                probeRawCalls: metrics.probeRawCalls,
            }).toEqual({
                apiClientCreations: 12,
                admissions: 12,
                directAdmitCalls: 12,
                resolveAuthCalls: 1,
                accountListCalls: 12,
                materializationInvocations: 1,
                probeRawCalls: 1,
            });
        } finally {
            await fixture.dispose();
        }
    }, 30_000);

    it('runs 0 materializations on warm cache hit and currentOnly: true while still admitting each caller', async () => {
        const fixture = await createExternalProbeFixture();
        try {
            const cold = await fixture.invoke({ profileId: 'account-a' });
            expect(cold, JSON.stringify(cold)).toMatchObject({
                ok: true,
                result: {
                    source: 'dynamic',
                    availableModels: expect.arrayContaining([
                        expect.objectContaining({ id: 'model-token-account-a-v1' }),
                    ]),
                },
            });
            expect(fixture.metrics().materializationInvocations).toBe(1);

            fixture.resetCounters();
            const warm = await fixture.invoke({ profileId: 'account-a' });
            expect(warm, JSON.stringify(warm)).toMatchObject({
                ok: true,
                result: {
                    source: 'dynamic',
                    availableModels: expect.arrayContaining([
                        expect.objectContaining({ id: 'model-token-account-a-v1' }),
                    ]),
                },
            });
            const warmMetrics = fixture.metrics();

            fixture.resetCounters();
            const currentOnly = await fixture.invoke({ profileId: 'account-a', currentOnly: true });
            expect(currentOnly, JSON.stringify(currentOnly)).toMatchObject({
                ok: true,
                result: {
                    source: 'dynamic',
                    availableModels: expect.arrayContaining([
                        expect.objectContaining({ id: 'model-token-account-a-v1' }),
                    ]),
                },
            });
            const currentOnlyMetrics = fixture.metrics();

            expect({
                warm: {
                    apiClientCreations: warmMetrics.apiClientCreations,
                    admissions: warmMetrics.admissions,
                    directAdmitCalls: warmMetrics.directAdmitCalls,
                    resolveAuthCalls: warmMetrics.resolveAuthCalls,
                    accountListCalls: warmMetrics.accountListCalls,
                    materializationInvocations: warmMetrics.materializationInvocations,
                    probeRawCalls: warmMetrics.probeRawCalls,
                },
                currentOnly: {
                    apiClientCreations: currentOnlyMetrics.apiClientCreations,
                    admissions: currentOnlyMetrics.admissions,
                    directAdmitCalls: currentOnlyMetrics.directAdmitCalls,
                    resolveAuthCalls: currentOnlyMetrics.resolveAuthCalls,
                    accountListCalls: currentOnlyMetrics.accountListCalls,
                    materializationInvocations: currentOnlyMetrics.materializationInvocations,
                    probeRawCalls: currentOnlyMetrics.probeRawCalls,
                },
            }).toEqual({
                warm: { apiClientCreations: 1, admissions: 1, directAdmitCalls: 1, resolveAuthCalls: 0, accountListCalls: 1, materializationInvocations: 0, probeRawCalls: 0 },
                currentOnly: { apiClientCreations: 1, admissions: 1, directAdmitCalls: 1, resolveAuthCalls: 0, accountListCalls: 1, materializationInvocations: 0, probeRawCalls: 0 },
            });
        } finally {
            await fixture.dispose();
        }
    }, 30_000);

    it('isolates cache by connected-account selection, credential revision, requester scope, bypassCache, and includeConfiguredDefaultModel', async () => {
        const fixture = await createExternalProbeFixture();
        try {
            const warmA = await fixture.invoke({ profileId: 'account-a', token: 'requester-token-alpha' });
            expect(warmA, JSON.stringify(warmA)).toMatchObject({
                ok: true,
                result: {
                    source: 'dynamic',
                    availableModels: expect.arrayContaining([
                        expect.objectContaining({ id: 'model-token-account-a-v1' }),
                    ]),
                },
            });

            // 1. Changed connected-account selection after a warm hit MUST miss cache and materialize account-b.
            fixture.resetCounters();
            const switchedToB = await fixture.invoke({ profileId: 'account-b', token: 'requester-token-alpha' });
            expect(switchedToB, JSON.stringify(switchedToB)).toMatchObject({
                ok: true,
                result: {
                    source: 'dynamic',
                    availableModels: expect.arrayContaining([
                        expect.objectContaining({ id: 'model-token-account-b-v1' }),
                    ]),
                },
            });
            expect(JSON.stringify(switchedToB)).not.toContain('model-token-account-a-v1');
            expect(fixture.metrics().materializationInvocations).toBe(1);
            expect(fixture.metrics().materializedAccounts).toEqual(['account-b']);
            expect(fixture.metrics().probeRawCalls).toBe(1);

            // 2. Credential revision rotation on the same profileId MUST miss cache.
            fixture.resetCounters();
            fixture.bumpModelEpoch();
            fixture.accountsById.set('account-a', {
                accountId: 'account-a',
                status: 'connected',
                credentialRevision: 'csr_accounta00000000000002',
            });
            const rotatedRevision = await fixture.invoke({ profileId: 'account-a', token: 'requester-token-alpha' });
            expect(rotatedRevision, JSON.stringify(rotatedRevision)).toMatchObject({
                ok: true,
                result: {
                    source: 'dynamic',
                    availableModels: expect.arrayContaining([
                        expect.objectContaining({ id: 'model-token-account-a-v2' }),
                    ]),
                },
            });
            expect(fixture.metrics().materializationInvocations).toBe(1);
            expect(fixture.metrics().probeRawCalls).toBe(1);

            // 3. Different requester scope / credentials MUST NOT share cache entry.
            fixture.resetCounters();
            fixture.bumpModelEpoch();
            const otherRequester = await fixture.invoke({ profileId: 'account-a', token: 'requester-token-beta' });
            expect(otherRequester, JSON.stringify(otherRequester)).toMatchObject({
                ok: true,
                result: {
                    source: 'dynamic',
                    availableModels: expect.arrayContaining([
                        expect.objectContaining({ id: 'model-token-account-a-v3' }),
                    ]),
                },
            });
            expect(fixture.metrics().materializationInvocations).toBe(1);
            expect(fixture.metrics().probeRawCalls).toBe(1);

            // 4. bypassCache: true still performs native read.
            fixture.resetCounters();
            fixture.bumpModelEpoch();
            const bypassed = await fixture.invoke({
                profileId: 'account-a',
                token: 'requester-token-alpha',
                bypassCache: true,
            });
            expect(bypassed, JSON.stringify(bypassed)).toMatchObject({
                ok: true,
                result: {
                    source: 'dynamic',
                    availableModels: expect.arrayContaining([
                        expect.objectContaining({ id: 'model-token-account-a-v4' }),
                    ]),
                },
            });
            expect(fixture.metrics().materializationInvocations).toBe(1);
            expect(fixture.metrics().probeRawCalls).toBe(1);

            // 5. includeConfiguredDefaultModel: true still performs native read.
            fixture.resetCounters();
            const configuredDefault = await fixture.invoke({
                profileId: 'account-a',
                token: 'requester-token-alpha',
                includeConfiguredDefaultModel: true,
            });
            expect(configuredDefault, JSON.stringify(configuredDefault)).toMatchObject({
                ok: true,
                result: {
                    source: 'dynamic',
                    configuredDefaultModel: {
                        cwd: fixture.root,
                        modelId: 'default-token-account-a-v4',
                    },
                },
            });
            expect(fixture.metrics().materializationInvocations).toBe(1);
            expect(fixture.metrics().probeRawCalls).toBe(1);
        } finally {
            await fixture.dispose();
        }
    }, 30_000);

    it('refuses a warm cache hit when the selected account is revoked before admission', async () => {
        const fixture = await createExternalProbeFixture();
        try {
            const warm = await fixture.invoke({ profileId: 'account-a' });
            expect(warm, JSON.stringify(warm)).toMatchObject({
                ok: true,
                result: { source: 'dynamic' },
            });

            // Revoke the account after warming the cache.
            fixture.accountsById.set('account-a', {
                accountId: 'account-a',
                status: 'needs_reauth',
                credentialRevision: 'csr_accounta00000000000001',
            });
            fixture.resetCounters();

            const revoked = await fixture.invoke({ profileId: 'account-a' });
            expect(revoked, JSON.stringify(revoked)).toMatchObject({ ok: false });
            expect(JSON.stringify(revoked)).not.toContain('model-token-account-a-v1');
            expect(fixture.metrics().apiClientCreations).toBe(1);
            expect(fixture.metrics().admissions).toBe(1);
            expect(fixture.metrics().materializationInvocations).toBe(0);
            expect(fixture.metrics().probeRawCalls).toBe(0);
        } finally {
            await fixture.dispose();
        }
    }, 30_000);

    it('carries typed preparation refusals and account_unverified around last-good fallback without swallowing into stale cache', async () => {
        const fixture = await createExternalProbeFixture({ preparedHookMode: 'toggle_unverified' });
        try {
            const initial = await fixture.invoke({ profileId: 'account-a', modelId: 'chosen-model' });
            expect(initial, JSON.stringify(initial)).toMatchObject({
                ok: true,
                result: {
                    source: 'dynamic',
                    availableModels: expect.arrayContaining([
                        expect.objectContaining({ id: 'model-token-account-a-v1' }),
                    ]),
                },
            });
            expect(fixture.metrics().prepareDisposals).toBe(1);

            fixture.resetCounters();
            fixture.setToggleRefusalMode('model_selection_required');
            const selectionRequired = await fixture.invoke({ profileId: 'account-a', modelId: 'chosen-model', bypassCache: true });
            expect(selectionRequired, JSON.stringify(selectionRequired)).toMatchObject({
                ok: false,
                error: {
                    code: 'model_selection_required',
                    failureCause: {
                        phase: 'client_start',
                        failureReason: 'model_selection_required',
                        retryable: false,
                    },
                },
            });
            expect(JSON.stringify(selectionRequired)).not.toContain('model-token-account-a-v1');
            expect(fixture.metrics().probeRawCalls).toBe(0);

            fixture.resetCounters();
            fixture.setToggleRefusalMode('account_unverified');
            const unverified = await fixture.invoke({ profileId: 'account-a', modelId: 'chosen-model', bypassCache: true });
            expect(unverified, JSON.stringify(unverified)).toMatchObject({
                ok: true,
                result: {
                    availableModels: [],
                    source: 'unavailable',
                    refreshError: true,
                    cacheable: false,
                    refreshErrorMessage: expect.stringContaining('account_unverified'),
                },
            });
            expect(JSON.stringify(unverified)).not.toContain('model-token-account-a-v1');
            expect(fixture.metrics().probeRawCalls).toBe(0);
            expect(fixture.metrics().prepareDisposals).toBe(1);
        } finally {
            await fixture.dispose();
        }
    }, 30_000);

    it('preserves model_selection_required and account_unverified refusals from authored plugin preparePreflightLaunchEnvironment', async () => {
        const fixture = await createExternalProbeFixture({ preparedHookMode: 'refusal' });
        try {
            const missingModel = await fixture.invoke({ profileId: 'account-a' });
            expect(missingModel, JSON.stringify(missingModel)).toMatchObject({
                ok: false,
                error: {
                    code: 'model_selection_required',
                    failureCause: {
                        phase: 'client_start',
                        failureReason: 'model_selection_required',
                        retryable: false,
                    },
                },
            });
            expect(fixture.metrics().probeRawCalls).toBe(0);

            const unverified = await fixture.invoke({ profileId: 'account-a', modelId: 'chosen-model' });
            expect(unverified, JSON.stringify(unverified)).toMatchObject({
                ok: true,
                result: {
                    availableModels: [],
                    source: 'unavailable',
                    refreshError: true,
                    cacheable: false,
                    refreshErrorMessage: expect.stringContaining('account_unverified'),
                },
            });
            expect(fixture.metrics().probeRawCalls).toBe(0);
        } finally {
            await fixture.dispose();
        }
    }, 30_000);

    it('cancels cleanly when a profile secret read is in flight: keeps reading when 1 of 2 observers leaves, and aborts without caching when all observers leave', async () => {
        const root = await realpath(await mkdtemp(join(tmpdir(), 'happier-preflight-profile-secret-cancel-')));
        const happyHomeDir = join(root, 'home');
        await mkdir(happyHomeDir, { recursive: true });
        vi.stubEnv('HAPPIER_HOME_DIR', happyHomeDir);
        vi.stubEnv('HAPPIER_SERVER_URL', PREFLIGHT_SERVER_URL);
        reloadConfiguration();

        let secretAcquisitions = 0;
        let secretReadStarted = Promise.withResolvers<AbortSignal>();
        let secretReadRelease = Promise.withResolvers<void>();

        const vaultPlugin = definePlugin({
            id: 'acme.vault',
            version: '1.0.0',
            displayName: 'Vault',
            entrypoints: { daemon: './daemon.mjs' },
            secretSources: {
                main: {
                    declaration: { title: 'Vault' },
                    runtime: {
                        async acquire(_input, context) {
                            secretAcquisitions += 1;
                            secretReadStarted.resolve(context.signal);
                            await new Promise<void>((resolve, reject) => {
                                const onAbort = () => reject(context.signal.reason ?? new Error('secret-read-aborted'));
                                if (context.signal.aborted) {
                                    onAbort();
                                    return;
                                }
                                context.signal.addEventListener('abort', onAbort, { once: true });
                                void secretReadRelease.promise.then(() => {
                                    context.signal.removeEventListener('abort', onAbort);
                                    resolve();
                                });
                            });
                            return { ok: true, value: 'vault-secret-token' };
                        },
                    },
                },
            },
        });

        const account = createExternalConnectedAccountForegroundFixture({
            service: EXTERNAL_SERVICE,
            materializationKinds: ['environment'],
            launch: {
                environmentUses: [{ purpose: 'primary', environmentKey: 'ACME_TOKEN' }],
                environmentUnsetUses: [{ purpose: 'primary', environmentKey: 'ACME_TOKEN' }],
            },
            materializeAccount: async ({ account: targetAccount }) => ({
                kind: 'environment',
                env: { ACME_TOKEN: `token-${targetAccount.accountId}` },
            }),
        });

        const runtime = await createAuthoredAdmittedPluginRuntimeFixture({
            plugins: [
                ...account.plugins,
                {
                    manifest: vaultPlugin.manifest,
                    files: { 'daemon.mjs': 'export function activate() {}' },
                    instantiateCommittedModule: () => ({ activate: vaultPlugin.activate }),
                },
            ],
            happyHomeDir,
            controller: pluginReloadController,
            runtimeOptions: { connectedAccounts: account.owner },
            resolveContributes: async home => createResolvedContributionRegistry(projectLoadedPluginContributes({
                loadResult: await loadInstalledPlugins({ happyHomeDir: home }),
                provenance: 'external',
            })),
        });

        const ref = formatSharedSavedSecretRefV1('profile-vault');
        const resource = {
            resourceId: 'profile-vault',
            encryptionMode: 'plain' as const,
            recipientEnvelope: null,
            entry: {
                ref,
                source: 'shared_resource',
                relationship: 'owner',
                name: 'Vault',
                kind: 'apiKey',
                ownerAccountId: 'owner',
                revision: 1,
                materialStatus: 'ready',
                capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true },
            },
            storedContent: sealSavedSecretResourceStoredContentV1({
                resourceId: 'profile-vault',
                mode: 'plain',
                content: {
                    v: 2,
                    name: 'Vault',
                    kind: 'apiKey',
                    source: {
                        kind: 'external',
                        contribution: { pluginId: 'acme.vault', localId: 'main' },
                        account: 'account',
                        reference: 'op://vault/item/field',
                    },
                },
            }),
        };
        const profileRecord = ProfileRecordV1Schema.parse({
            v: 1,
            id: 'work',
            enabled: true,
            promptStack: [],
            secretBindings: { PROFILE_KEY: ref },
            definition: {
                kind: 'inline',
                profile: {
                    v: 3,
                    id: 'work',
                    name: 'Work',
                    createdAt: 1,
                    updatedAt: 1,
                    extraEnvironmentVariables: [{ name: 'PROFILE_MODE', value: 'profile-mode' }],
                    envVarRequirements: [{ name: 'PROFILE_KEY', kind: 'secret', required: true }],
                },
            },
        });
        const transferRecord = { v: 1 as const, phase: 'active' as const, sourceSettingsVersion: 1, migratedLogicalRevision: 1, inventory: [] };
        const transferControl = { status: 'present' as const, revision: 1, content: { t: 'plain' as const, v: transferRecord } };
        const credentials = { token: 'requester-profile-secret', encryption: null };
        const accountSettings = {
            profiles: [{
                id: 'work',
                name: 'Work',
                environmentVariables: [{ name: 'PROFILE_MODE', value: 'profile-mode' }],
                envVarRequirements: [{ name: 'PROFILE_KEY', kind: 'secret', required: true }],
                compatibilityByTargetKey: {},
                defaultEnabled: true,
                isBuiltIn: false,
            }],
        };
        setActiveAccountSettingsSnapshot({
            source: 'network',
            settings: accountSettingsParse(accountSettings),
            rawSettings: accountSettings,
            settingsVersion: 1,
            loadedAtMs: 1,
            scopeKey: resolveAccountSettingsScopeKey(credentials),
            settingsSecretsReadKeys: deriveSettingsSecretsReadKeysForCredentials(credentials),
            profileCatalog: {
                status: 'ready',
                source: 'destination',
                authority: 'active',
                control: { revision: 1, record: transferRecord },
                controlRevision: 1,
                referenceGuardRevision: 1,
                records: [{ revision: 1, record: profileRecord }],
                diagnostics: [],
            },
        });

        vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
        vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify(FeaturesResponseSchema.parse({
            features: { sharing: { enabled: true, savedSecrets: { enabled: true } }, encryption: { plaintextStorage: { enabled: true } } },
        })), { status: 200, headers: { 'content-type': 'application/json' } }));

        const axiosSpy = vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
            const path = new URL(String(url), PREFLIGHT_SERVER_URL).pathname;
            if (path.endsWith('/qualified/accounts')) {
                return {
                    status: 200,
                    data: {
                        service: EXTERNAL_SERVICE,
                        accounts: [{
                            ref: { service: EXTERNAL_SERVICE, accountId: 'account-a' },
                            status: 'connected',
                            authenticationModeId: 'fixture',
                            revisionSemantics: 'revisioned',
                            credentialRevision: 'csr_accounta00000000000001',
                            configurationRevision: null,
                            configurationReady: true,
                            displayName: 'Account A',
                            scopes: [],
                        }],
                    },
                };
            }
            if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
            if (path === '/v1/account/entity-rows/profiles/reference-guard') return { status: 200, data: { status: 'ready', revision: 1 } };
            if (path === '/v1/account/entity-rows/profiles/transfer') return { status: 200, data: transferControl };
            if (path === '/v1/account/entity-rows/profiles') return { status: 200, data: { status: 'listed', rows: [{ id: 'work', revision: 1, content: { t: 'plain', v: profileRecord } }], nextCursor: null, complete: true, diagnostics: [], referenceGuardRevision: 1, transferControl } };
            if (path === '/v1/account/saved-secrets/resources/materials') return { status: 200, data: { resources: [resource] } };
            if (path === '/v1/artifacts') return { status: 200, data: artifactListResponse(String(url), []) };
            if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
            if (path === '/v1/account/authoring-memory/lastUsedProfile') return { status: 200, data: { status: 'absent' } };
            if (path === '/v2/account/settings') return { status: 200, data: { content: null, version: 1 } };
            throw new Error(`Unexpected profile secret probe HTTP path: ${path}`);
        });

        try {
            const { agentId } = account.requestFor(runtime.registry);
            const baseEntry = runtime.registry.contributes.agentDefinitionsById.get(agentId)?.catalogEntry;
            if (!baseEntry) throw new Error('Missing admitted preflight Agent');
            const catalogEntry: AgentCatalogEntry = {
                ...baseEntry,
                getPreflightSessionControlsProbeAdapter: async () => ({
                    probeModelsRaw: async ({ env, signal }) => {
                        signal?.throwIfAborted();
                        return {
                            source: 'dynamic' as const,
                            availableModels: [{ id: `model-${env?.PROFILE_KEY ?? 'missing'}-${env?.ACME_TOKEN ?? 'missing'}`, name: 'Profile Secret Model' }],
                        };
                    },
                }),
            };

            const invokeWithProfileSecret = (input: Readonly<{ signal?: AbortSignal; currentOnly?: boolean; cleanupScope?: ReturnType<typeof createPreflightCatalogCleanupScope> }>) =>
                runWithServerHttpBaseUrl(PREFLIGHT_SERVER_URL, () => invokeCliPreflightMethod(
                    agentId,
                    'probeModels',
                    {
                        cwd: root,
                        profileId: 'work',
                        secretReferenceOverlay: { v: 1 as const, bindings: { PROFILE_KEY: { ref, revision: 1 } } },
                        ...(input.currentOnly !== undefined ? { currentOnly: input.currentOnly } : {}),
                        connectedServices: {
                            v: 2,
                            bindingsByServiceId: {
                                [`${EXTERNAL_SERVICE.pluginId}/${EXTERNAL_SERVICE.localId}`]: {
                                    source: 'connected',
                                    selection: 'profile',
                                    profileId: 'account-a',
                                },
                            },
                        },
                    },
                    {
                        agentCatalogEntry: catalogEntry,
                        agentRegistrySnapshot: runtime.registry.contributes,
                        accountContext: { credentials, accountSettings },
                        secretSources: runtime.registry.secretSources,
                        createApiClient: async () => ({} as ApiClient),
                        connectedAccountsOwner: account.owner,
                        activatePurposeBindings: account.owner.activatePurposeBindings,
                        isAgentRegistryCurrent: () => true,
                        createAgentInvocationServices: runtime.registry.createAgentInvocationServices,
                        agentRuntimeCacheKey: runtime.registry.readPluginOccurrenceId?.('acme.foreground') ?? undefined,
                    },
                    {
                        // The computer's own person: anybody else needs a vault sign-in of their own.
                        machineAdmission: { actorAccountId: 'requester', custodianAccountId: 'requester', role: 'manage' },
                        ...(input.signal ? { signal: input.signal } : {}),
                        ...(input.cleanupScope ? { cleanupScope: input.cleanupScope } : {}),
                    },
                ));

            // Case 1: Caller 1 cancels while profile secret read is in flight; Caller 2 stays alive.
            const c1 = new AbortController();
            const c2 = new AbortController();
            const p1 = invokeWithProfileSecret({ signal: c1.signal });
            // A caller registers its cleanup as soon as it has joined the shared read.
            const caller2Joined = Promise.withResolvers<void>();
            const ownCleanup = createPreflightCatalogCleanupScope();
            const caller2Cleanup = { ...ownCleanup,
                retain: (cleanup: () => Promise<void>) => { caller2Joined.resolve(); return ownCleanup.retain(cleanup); } };
            const p2 = invokeWithProfileSecret({ signal: c2.signal, cleanupScope: caller2Cleanup });
            const survivingReadSignal = await Promise.race([
                secretReadStarted.promise,
                p1.then(result => { throw new Error(`p1 settled before secret read started: ${JSON.stringify(result)}`); }),
            ]);

            await caller2Joined.promise;
            c1.abort(new Error('profile-caller-1-cancelled'));
            await expect(p1).rejects.toThrow('profile-caller-1-cancelled');
            // Shared profile secret read MUST NOT be aborted by Caller 1 leaving while Caller 2 is still alive.
            expect(survivingReadSignal.aborted).toBe(false);

            secretReadRelease.resolve();
            const r2 = await p2;
            expect(r2, JSON.stringify(r2)).toMatchObject({
                ok: true,
                result: {
                    source: 'dynamic',
                    availableModels: expect.arrayContaining([
                        expect.objectContaining({ id: 'model-vault-secret-token-token-account-a' }),
                    ]),
                },
            });
            expect(secretAcquisitions).toBe(1);

            // Case 2: ALL observers leave while profile secret read is in flight.
            resetAgentModelsProbeCacheForTests();
            secretAcquisitions = 0;
            secretReadStarted = Promise.withResolvers<AbortSignal>();
            secretReadRelease = Promise.withResolvers<void>();

            const c3 = new AbortController();
            const c4 = new AbortController();
            const p3 = invokeWithProfileSecret({ signal: c3.signal });
            const p4 = invokeWithProfileSecret({ signal: c4.signal });
            const abandonedReadSignal = await Promise.race([
                secretReadStarted.promise,
                p3.then(result => { throw new Error(`p3 settled before secret read started: ${JSON.stringify(result)}`); }),
            ]);

            c3.abort(new Error('profile-caller-3-cancelled'));
            c4.abort(new Error('profile-caller-4-cancelled'));
            await expect(p3).rejects.toThrow('profile-caller-3-cancelled');
            await expect(p4).rejects.toThrow('profile-caller-4-cancelled');
            expect(abandonedReadSignal.aborted).toBe(true);
            expect(secretAcquisitions).toBe(1);

            const afterAllLeft = await invokeWithProfileSecret({ currentOnly: true });
            expect(afterAllLeft, JSON.stringify(afterAllLeft)).toMatchObject({
                ok: true,
                result: { source: 'unavailable', availableModels: [] },
            });
        } finally {
            await runtime.dispose();
            axiosSpy.mockRestore();
            await rm(root, { recursive: true, force: true });
        }
    }, 30_000);

    it('stops the prepared launch BEFORE releasing the credential home and settles shared cleanup before the last observer rejects', async () => {
        let probeStarted = Promise.withResolvers<void>();
        let probeRelease = Promise.withResolvers<void>();
        let observedSharedAborted = false;
        const lifecycleEvents: string[] = [];

        const fixture = await createExternalProbeFixture({
            preparedHookMode: 'toggle_unverified',
            onLaunchDispose: async () => {
                lifecycleEvents.push('launch:dispose:start');
                await new Promise(resolve => setTimeout(resolve, 15));
                lifecycleEvents.push('launch:dispose:done');
            },
            onPurposeLeaseDispose: () => {
                lifecycleEvents.push('home:release');
            },
            onProbeRaw: async ({ signal }) => {
                probeStarted.resolve();
                await new Promise<void>((resolve, reject) => {
                    const onAbort = () => {
                        observedSharedAborted = true;
                        reject(signal?.reason ?? new Error('aborted'));
                    };
                    if (signal?.aborted) {
                        onAbort();
                        return;
                    }
                    signal?.addEventListener('abort', onAbort, { once: true });
                    void probeRelease.promise.then(() => {
                        signal?.removeEventListener('abort', onAbort);
                        resolve();
                    });
                });
            },
        });

        try {
            // Case 1: One observer cancels while a sibling observer stays alive.
            const c1 = new AbortController();
            const c2 = new AbortController();
            const p1 = fixture.invoke({ profileId: 'account-a', modelId: 'chosen-model', signal: c1.signal });
            const p2 = fixture.invoke({ profileId: 'account-a', modelId: 'chosen-model', signal: c2.signal });
            await probeStarted.promise;

            c1.abort(new Error('observer-1-cancelled'));
            await expect(p1).rejects.toThrow('observer-1-cancelled');
            expect(observedSharedAborted).toBe(false);
            expect(lifecycleEvents).toEqual([]);

            probeRelease.resolve();
            const r2 = await p2;
            expect(r2, JSON.stringify(r2)).toMatchObject({
                ok: true,
                result: {
                    source: 'dynamic',
                    availableModels: expect.arrayContaining([
                        expect.objectContaining({ id: 'model-token-account-a-v1' }),
                    ]),
                },
            });
            expect(lifecycleEvents).toEqual(['launch:dispose:start', 'launch:dispose:done', 'home:release']);
            expect(fixture.metrics().materializationInvocations).toBe(1);
            expect(fixture.metrics().probeRawCalls).toBe(1);

            // Case 2: ALL observers leave -> shared signal aborts, launch stops BEFORE credential home release,
            // and cleanup settles BEFORE the last observer rejects (never outlives the last caller).
            resetAgentModelsProbeCacheForTests();
            fixture.resetCounters();
            lifecycleEvents.length = 0;
            observedSharedAborted = false;
            probeStarted = Promise.withResolvers<void>();
            probeRelease = Promise.withResolvers<void>();

            const c3 = new AbortController();
            const c4 = new AbortController();
            const p3 = fixture.invoke({ profileId: 'account-b', modelId: 'chosen-model', signal: c3.signal });
            const p4 = fixture.invoke({ profileId: 'account-b', modelId: 'chosen-model', signal: c4.signal });
            await probeStarted.promise;

            c3.abort(new Error('observer-3-cancelled'));
            await expect(p3).rejects.toThrow('observer-3-cancelled');
            expect(observedSharedAborted).toBe(false);
            expect(lifecycleEvents).toEqual([]);

            c4.abort(new Error('observer-4-cancelled'));
            await expect(p4).rejects.toThrow('observer-4-cancelled');
            expect(observedSharedAborted).toBe(true);
            // Both launch disposal AND credential home release must already have settled in strict LIFO order!
            expect(lifecycleEvents).toEqual(['launch:dispose:start', 'launch:dispose:done', 'home:release']);
            const materializedDir = join(fixture.happyHomeDir, 'daemon', 'connected-services', 'materialized');
            if (existsSync(materializedDir)) {
                expect(existsSync(join(materializedDir, 'acme.foreground'))).toBe(false);
            }

            // Cache must remain empty after all-observers cancellation.
            fixture.resetCounters();
            const currentOnlyAfterAbort = await fixture.invoke({ profileId: 'account-b', modelId: 'chosen-model', currentOnly: true });
            expect(currentOnlyAfterAbort, JSON.stringify(currentOnlyAfterAbort)).toMatchObject({
                ok: true,
                result: { source: 'unavailable', availableModels: [] },
            });
            expect(fixture.metrics().materializationInvocations).toBe(0);
        } finally {
            await fixture.dispose();
        }
    }, 30_000);

    it('reports cleanup failure beside a typed result and beside a typed refusal without replacing or downgrading either', async () => {
        const lifecycleEvents: string[] = [];
        const warnSpy = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => undefined);

        const fixture = await createExternalProbeFixture({
            preparedHookMode: 'toggle_unverified',
            onLaunchDispose: async () => {
                lifecycleEvents.push('launch:dispose:throw');
                throw new Error('launch-dispose-boom');
            },
            onPurposeLeaseDispose: () => {
                lifecycleEvents.push('home:release');
            },
        });

        try {
            // Case 1: Typed success result MUST survive launch cleanup failure, credential home MUST still be released,
            // and the cleanup failure MUST be logged beside the result.
            const okResponse = await fixture.invoke({
                profileId: 'account-a',
                modelId: 'chosen-model',
            });
            expect(okResponse, JSON.stringify(okResponse)).toMatchObject({
                ok: true,
                result: {
                    source: 'dynamic',
                    availableModels: expect.arrayContaining([
                        expect.objectContaining({ id: 'model-token-account-a-v1' }),
                    ]),
                },
            });
            expect(lifecycleEvents).toEqual(['launch:dispose:throw', 'home:release']);
            const okLoggedErrors = warnSpy.mock.calls
                .filter(([message]) => String(message).includes('Shared model probe cleanup failed'))
                .map(([, details]) => (details as { error?: unknown } | undefined)?.error);
            expect(okLoggedErrors).toHaveLength(1);
            expect(okLoggedErrors[0]).toBeInstanceOf(AggregateError);
            expect((okLoggedErrors[0] as AggregateError).errors.map(err => (err as Error).message)).toContain('launch-dispose-boom');

            // Case 2: Typed refusal (account_unverified) MUST ALSO survive launch cleanup failure without being replaced.
            lifecycleEvents.length = 0;
            warnSpy.mockClear();
            fixture.setToggleRefusalMode('account_unverified');
            const unverifiedResponse = await fixture.invoke({
                profileId: 'account-a',
                modelId: 'chosen-model',
                bypassCache: true,
            });
            expect(unverifiedResponse, JSON.stringify(unverifiedResponse)).toMatchObject({
                ok: true,
                result: {
                    availableModels: [],
                    source: 'unavailable',
                    refreshError: true,
                    cacheable: false,
                    refreshErrorMessage: expect.stringContaining('account_unverified'),
                },
            });
            expect(lifecycleEvents).toEqual(['launch:dispose:throw', 'home:release']);
            const refusalLoggedErrors = warnSpy.mock.calls
                .filter(([message]) => String(message).includes('Shared model probe cleanup failed'))
                .map(([, details]) => (details as { error?: unknown } | undefined)?.error);
            expect(refusalLoggedErrors).toHaveLength(1);
            expect(refusalLoggedErrors[0]).toBeInstanceOf(AggregateError);
            expect((refusalLoggedErrors[0] as AggregateError).errors.map(err => (err as Error).message)).toContain('launch-dispose-boom');
        } finally {
            await fixture.dispose();
        }
    }, 30_000);

    it('through real invokeCliProbeOrInstallMethod + withAgentPreflightCatalog: returns last-good models with refreshError at probe deadline and caches failure', async () => {
        const root = await realpath(await mkdtemp(join(tmpdir(), 'happier-preflight-rpc-deadline-lastgood-')));
        const happyHomeDir = join(root, 'home');
        await mkdir(happyHomeDir, { recursive: true });
        vi.stubEnv('HAPPIER_HOME_DIR', happyHomeDir);
        vi.stubEnv('HAPPIER_SERVER_URL', PREFLIGHT_SERVER_URL);
        reloadConfiguration();

        let probeMode: 'fast' | 'hang' = 'fast';
        let probeCalls = 0;
        const runtime = await createAuthoredAdmittedPluginRuntimeFixture({
            happyHomeDir,
            controller: pluginReloadController,
            plugins: [{
                manifest: createPluginManifestV2Fixture({
                    id: 'acme.deadline-lastgood',
                    contributes: {
                        agents: [{
                            id: 'agent',
                            title: 'Deadline Last-Good Fixture',
                            runtime: { kind: 'custom' },
                            primary: 'sessions',
                            capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
                        }],
                    },
                }),
                files: {
                    'runner.mjs': `export async function createRuntime() { throw new Error('No Session'); }`,
                    'daemon.mjs': `export function activate() {}`,
                },
                instantiateCommittedModule: () => ({
                    activate(api: { agents: { register: (...args: unknown[]) => void } }) {
                        api.agents.register('agent', async () => { throw new Error('No Session'); }, {
                            sessionRunnerFactory: { module: './runner.mjs', export: 'createRuntime', runtimeApiVersion: 1 },
                            preflightSessionControls: {
                                probeModels: async ({ signal }: { signal: AbortSignal }) => {
                                    probeCalls += 1;
                                    if (probeMode === 'fast') {
                                        return [{ id: 'model-last-good', name: 'Last Good Model' }];
                                    }
                                    await new Promise<void>((_resolve, reject) => {
                                        const onAbort = () => reject(signal.reason ?? new Error('aborted'));
                                        if (signal.aborted) { onAbort(); return; }
                                        signal.addEventListener('abort', onAbort, { once: true });
                                    });
                                    return null;
                                },
                            },
                        });
                    },
                }),
            }],
        });

        try {
            const agent = runtime.registry.contributes.agents.find(entry => entry.pluginId === 'acme.deadline-lastgood');
            if (!agent) throw new Error('Missing admitted deadline-lastgood Agent');

            // 1. Warm cache through real invokeCliProbeOrInstallMethod (no isAgentRegistryCurrent stub).
            const warm = await invokeCliProbeOrInstallMethod(agent.id, 'probeModels', { cwd: root, timeoutMs: 5_000 });
            expect(warm, JSON.stringify(warm)).toMatchObject({
                ok: true,
                result: {
                    source: 'dynamic',
                    availableModels: expect.arrayContaining([expect.objectContaining({ id: 'model-last-good' })]),
                },
            });
            expect(probeCalls).toBe(1);

            // 2. Refresh hits deadline: MUST resolve with last-good models + refreshError: true (NOT reject!).
            probeMode = 'hang';
            const timedOut = await invokeCliProbeOrInstallMethod(agent.id, 'probeModels', {
                cwd: root,
                bypassCache: true,
                timeoutMs: 120,
            });
            expect(timedOut, JSON.stringify(timedOut)).toMatchObject({
                ok: true,
                result: {
                    source: 'dynamic',
                    refreshError: true,
                    cacheable: false,
                    availableModels: expect.arrayContaining([expect.objectContaining({ id: 'model-last-good' })]),
                },
            });
            expect(probeCalls).toBe(2);

            // 3. Failure result MUST be cached for 60s (follow-up returns cached refreshError without re-probing).
            const cachedFailure = await invokeCliProbeOrInstallMethod(agent.id, 'probeModels', { cwd: root, timeoutMs: 5_000 });
            expect(cachedFailure, JSON.stringify(cachedFailure)).toMatchObject({
                ok: true,
                result: {
                    source: 'dynamic',
                    refreshError: true,
                    cacheable: false,
                    availableModels: expect.arrayContaining([expect.objectContaining({ id: 'model-last-good' })]),
                },
            });
            expect(probeCalls).toBe(2);
        } finally {
            await runtime.dispose();
            await rm(root, { recursive: true, force: true });
        }
    }, 30_000);

    it('through real invokeCliProbeOrInstallMethod + withAgentPreflightCatalog: keeps partly listed ACP models learned before probe deadline', async () => {
        const root = await realpath(await mkdtemp(join(tmpdir(), 'happier-preflight-rpc-deadline-acp-')));
        const happyHomeDir = join(root, 'home');
        await mkdir(happyHomeDir, { recursive: true });
        vi.stubEnv('HAPPIER_HOME_DIR', happyHomeDir);
        vi.stubEnv('HAPPIER_SERVER_URL', PREFLIGHT_SERVER_URL);
        reloadConfiguration();

        // Real ACP agent that lists 3 models, answers option discovery for model-a & model-b, and hangs on model-c.
        const script = writeAcpTestAgentScript({
            dir: root,
            fileName: 'select-each-model.mjs',
            source: `
                const models = (current) => ({ id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: current,
                  options: [{ value: 'model-a', name: 'A' }, { value: 'model-b', name: 'B' }, { value: 'model-c', name: 'C' }] });
                const effort = (value) => ({ id: 'effort', name: 'Effort', category: 'thought_level', type: 'select', currentValue: value,
                  options: [{ value, name: value }] });
                let buffer = '';
                process.stdin.on('data', chunk => {
                  buffer += chunk;
                  const lines = buffer.split('\\n'); buffer = lines.pop() || '';
                  for (const line of lines) {
                    if (!line.trim()) continue;
                    const request = JSON.parse(line);
                    if (!('id' in request)) continue;
                    let result = null;
                    if (request.method === 'initialize') result = { protocolVersion: 1 };
                    else if (request.method === 'session/new') result = { sessionId: 'probe', configOptions: [models('model-a'), effort('high')] };
                    else if (request.method === 'session/set_config_option') {
                      if (request.params.value === 'model-c') continue;
                      result = { configOptions: [models(request.params.value), effort(request.params.value === 'model-b' ? 'low' : 'high')] };
                    }
                    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\\n');
                  }
                });
            `,
        });
        const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
        const executable = writeExecutableShimSync({
            dir: root,
            fileName: process.platform === 'win32' ? 'select-agent.cmd' : 'select-agent',
            contents: process.platform === 'win32'
                ? `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`
                : `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(script)} "$@"\n`,
        });

        const runtime = await createAuthoredAdmittedPluginRuntimeFixture({
            happyHomeDir,
            controller: pluginReloadController,
            plugins: [{
                manifest: createPluginManifestV2Fixture({
                    id: 'acme.deadline-acp-partial',
                    contributes: {
                        agents: [{
                            id: 'agent',
                            title: 'Deadline ACP Partial Fixture',
                            runtime: { kind: 'custom' },
                            primary: 'sessions',
                            capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
                        }],
                        systemTools: [{ id: 'select-agent', title: 'Select fixture', executableNames: [executable] }],
                    },
                }),
                files: {
                    'runner.mjs': `export async function createRuntime() { throw new Error('No Session'); }`,
                    'daemon.mjs': `import { createRuntime } from './runner.mjs';
                    export function activate(api) {
                        const command = { toolId: 'select-agent', args: [] };
                        api.agents.register('agent', createRuntime, {
                            sessionRunnerFactory: { module: './runner.mjs', export: 'createRuntime', runtimeApiVersion: 1 },
                            preflightSessionControls: {
                                jsonRpcCommands: [command],
                                catalogs: { kind: 'acp', command, modelConfigOptionId: 'model', modelScopedOptionsDiscovery: 'select_each_model' },
                            },
                        });
                    }`,
                },
            }],
        });

        try {
            const agent = runtime.registry.contributes.agents.find(entry => entry.pluginId === 'acme.deadline-acp-partial');
            if (!agent) throw new Error('Missing admitted deadline-acp-partial Agent');

            const response = await invokeCliProbeOrInstallMethod(agent.id, 'probeModels', {
                cwd: root,
                timeoutMs: 2_500,
            });
            expect(response, JSON.stringify(response)).toMatchObject({
                ok: true,
                result: { source: 'dynamic' },
            });
            if (!response || !response.ok) throw new Error('Expected ok response with partial ACP models');
            const models = (response.result as { availableModels: Array<{ id: string; modelOptions?: Array<{ currentValue?: string }> }> }).availableModels;
            const effortByModel = Object.fromEntries(models.map(model => [model.id, model.modelOptions?.[0]?.currentValue ?? null]));
            expect(effortByModel).toMatchObject({
                'model-a': 'high',
                'model-b': 'low',
                'model-c': null,
            });
        } finally {
            await runtime.dispose();
            await rm(root, { recursive: true, force: true });
        }
    }, 30_000);

    it.each([
        'first caller cancels',
        'later caller has a shorter deadline',
        'last caller cancels during preparation',
        'a replacement starts before cancelled preparation settles',
    ] as const)('owns the admitted RPC probe lifetime when %s', async (scenario) => {
        const root = await realpath(await mkdtemp(join(tmpdir(), 'happier-preflight-rpc-caller1-cancel-prep-')));
        const happyHomeDir = join(root, 'home');
        await mkdir(happyHomeDir, { recursive: true });
        vi.stubEnv('HAPPIER_HOME_DIR', happyHomeDir);
        vi.stubEnv('HAPPIER_SERVER_URL', PREFLIGHT_SERVER_URL);
        reloadConfiguration();

        let accountListCalls = 0;
        const bothAdmitted = Promise.withResolvers<void>();
        const axiosSpy = vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
            const pathname = new URL(url).pathname;
            if (pathname.endsWith('/qualified/accounts')) {
                accountListCalls += 1;
                if (accountListCalls >= 2) bothAdmitted.resolve();
                return {
                    status: 200,
                    data: {
                        service: EXTERNAL_SERVICE,
                        accounts: [{
                            ref: { service: EXTERNAL_SERVICE, accountId: 'account-a' },
                            status: 'connected',
                            authenticationModeId: 'fixture',
                            revisionSemantics: 'revisioned',
                            credentialRevision: 'csr_accounta00000000000001',
                            configurationRevision: null,
                            configurationReady: true,
                            displayName: 'Account A',
                            scopes: [],
                        }],
                    },
                };
            }
            throw new Error(`Unexpected preflight HTTP GET ${pathname}`);
        });

        const materializedAccounts: string[] = [];
        const account = createExternalConnectedAccountForegroundFixture({
            service: EXTERNAL_SERVICE,
            materializationKinds: ['httpHeaders'],
            materializeAccount: async ({ account: targetAccount }) => {
                materializedAccounts.push(targetAccount.accountId);
                return { kind: 'httpHeaders', headers: { authorization: `Bearer token-${targetAccount.accountId}` } };
            },
        });

        const prepEntered = Promise.withResolvers<void>();
        const releasePrep = Promise.withResolvers<void>();
        const replacementPrepEntered = Promise.withResolvers<void>();
        let prepCalls = 0;
        let probeCalls = 0;
        let launchDisposals = 0;
        const hasShortJoiner = scenario === 'later caller has a shorter deadline';
        const isReplacementScenario = scenario === 'a replacement starts before cancelled preparation settles';
        const primesLastGood = hasShortJoiner || isReplacementScenario;
        const lastGoodModelId = 'previous-good-model';
        let holdPreparation = !primesLastGood;
        const registryDisposed = Promise.withResolvers<void>();
        const lifecycle: string[] = [];

        const plugins = account.plugins.map(plugin => PluginManifestV2Schema.parse(plugin.manifest).id !== 'acme.foreground' ? plugin : {
            ...plugin,
            instantiateCommittedModule: () => ({
                activate(api: { agents: { register: (...args: unknown[]) => void } }) {
                    api.agents.register('fixture-agent', async () => { throw new Error('No Session'); }, {
                        sessionRunnerFactory: { module: './agent-runtime.mjs', export: 'createRuntime', runtimeApiVersion: 1 },
                        preflightSessionControls: {
                            prepareLaunchEnvironment: async ({ environment, connectedAccounts, signal }: {
                                environment: Record<string, string>;
                                connectedAccounts: {
                                    getBinding: (purpose: string, opts: { signal: AbortSignal }) => Promise<{ account: unknown }>;
                                    materialize: (purpose: string, req: unknown, opts: { signal: AbortSignal; expectedAccount: unknown }) => Promise<{ headers: Record<string, string> }>;
                                };
                                signal: AbortSignal;
                            }) => {
                                prepCalls += 1;
                                if (isReplacementScenario && holdPreparation && prepCalls === 2) {
                                    replacementPrepEntered.resolve();
                                    // The new native request settles at the shared deadline.
                                    await new Promise<void>((_resolve, reject) => {
                                        const abort = () => reject(signal.reason);
                                        if (signal.aborted) abort();
                                        else signal.addEventListener('abort', abort, { once: true });
                                    });
                                }
                                if (holdPreparation) prepEntered.resolve();
                                // Pause BEFORE calling connectedAccounts so Caller 1 cancels and releases its
                                // outer withAgentPreflightCatalog lease while preparation is in flight.
                                if (holdPreparation) await releasePrep.promise;
                                if ((scenario === 'last caller cancels during preparation' || isReplacementScenario) && signal.aborted) {
                                    return {
                                        environment,
                                        dispose() { lifecycle.push('late launch disposed'); },
                                    };
                                }
                                const binding = await connectedAccounts.getBinding('primary', { signal });
                                const materialized = await connectedAccounts.materialize('primary', {
                                    kind: 'httpHeaders',
                                    origin: PREFLIGHT_SERVER_URL,
                                    headerNames: ['authorization'],
                                }, { signal, expectedAccount: binding.account });
                                return {
                                    environment: { ...environment, ACME_TOKEN: materialized.headers.authorization.slice(7) },
                                    dispose() { launchDisposals += 1; },
                                };
                            },
                            probeModels: async ({ matchesEnvironment, signal }: {
                                matchesEnvironment?: (key: string, expected: string) => boolean;
                                signal: AbortSignal;
                            }) => {
                                probeCalls += 1;
                                signal.throwIfAborted();
                                const selectedModelId = holdPreparation ? 'model-token-account-a' : lastGoodModelId;
                                const id = matchesEnvironment?.('ACME_TOKEN', 'token-account-a')
                                    ? selectedModelId
                                    : 'model-missing';
                                return [{ id, name: 'Shared Prepared Model' }];
                            },
                        },
                    });
                    return () => {
                        lifecycle.push('registry disposed');
                        registryDisposed.resolve();
                    };
                },
            }),
        });

        const runtime = await createAuthoredAdmittedPluginRuntimeFixture({
            plugins,
            happyHomeDir,
            controller: pluginReloadController,
            runtimeOptions: { connectedAccounts: account.owner },
            resolveContributes: async home => createResolvedContributionRegistry(await resolvePluginContributes({ happyHomeDir: home })),
        });

        try {
            const { agentId } = account.requestFor(runtime.registry);
            const invokeReal = (input: Readonly<{ signal?: AbortSignal; currentOnly?: boolean; timeoutMs?: number; bypassCache?: boolean }>) =>
                runWithServerHttpBaseUrl(PREFLIGHT_SERVER_URL, () => invokeCliProbeOrInstallMethod(
                    agentId,
                    'probeModels',
                    {
                        cwd: root,
                        timeoutMs: input.timeoutMs ?? 10_000,
                        ...(input.bypassCache ? { bypassCache: true } : {}),
                        ...(input.currentOnly !== undefined ? { currentOnly: input.currentOnly } : {}),
                        connectedServices: {
                            v: 2,
                            bindingsByServiceId: {
                                [`${EXTERNAL_SERVICE.pluginId}/${EXTERNAL_SERVICE.localId}`]: {
                                    source: 'connected',
                                    selection: 'profile',
                                    profileId: 'account-a',
                                },
                            },
                        },
                    },
                    {
                        // Real invokeCliProbeOrInstallMethod + withAgentPreflightCatalog:
                        // intentionally NO isAgentRegistryCurrent stub!
                        accountContext: {
                            credentials: { token: 'requester-token-rpc', encryption: null },
                            accountSettings: null,
                        },
                        createApiClient: async () => ({} as ApiClient),
                        connectedAccountsOwner: account.owner,
                        activatePurposeBindings: account.owner.activatePurposeBindings,
                    },
                    { ...(input.signal ? { signal: input.signal } : {}) },
                ));

            const lastGood = { ok: true, result: { availableModels: expect.arrayContaining([
                expect.objectContaining({ id: lastGoodModelId }),
            ]) } };
            if (primesLastGood) {
                expect(await invokeReal({})).toMatchObject(lastGood);
                holdPreparation = true;
                prepCalls = 0;
                probeCalls = 0;
                launchDisposals = 0;
                materializedAccounts.length = 0;
            }

            const c1 = new AbortController();
            const p1 = invokeReal({ signal: c1.signal, bypassCache: primesLastGood });
            await Promise.race([
                prepEntered.promise,
                p1.then(result => { throw new Error(`First RPC settled before preparation: ${JSON.stringify(result)}`); }),
            ]);

            if (isReplacementScenario) {
                c1.abort(new Error('cancelled-before-replacement'));
                await expect(p1).rejects.toThrow('cancelled-before-replacement');
                const deadlineResult = {
                    ...lastGood, result: { ...lastGood.result, refreshError: true, cacheable: false },
                };
                // Give the outer RPC and the shared probe the same clock. The
                // RPC registers its timer first, so it reaches the deadline
                // before the replacement's shared callback handles that deadline.
                vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
                try {
                    const replacement = invokeReal({ timeoutMs: 250, bypassCache: true });
                    await Promise.race([
                        replacementPrepEntered.promise,
                        replacement.then(() => { throw new Error('Replacement settled before native preparation'); }),
                    ]);
                    await vi.advanceTimersByTimeAsync(250);
                    expect(await replacement).toMatchObject(deadlineResult);
                } finally {
                    vi.useRealTimers();
                }
                expect(prepCalls).toBe(2);
                // The cancelled launch is still suspended. The replacement is
                // the starter and its refresh failure must reach shared cache.
                expect(lifecycle).toEqual([]);
                expect(await invokeReal({ currentOnly: true })).toMatchObject(deadlineResult);
                return;
            }

            if (scenario === 'last caller cancels during preparation') {
                c1.abort(new Error('last-caller-cancelled'));
                await expect(p1).rejects.toThrow('last-caller-cancelled');
                await runtime.lease.release();
                await retireAdmittedPluginRuntimeRegistry({
                    controller: runtime.controller, registry: runtime.registry, happyHomeDir,
                    generationAuthority: runtime.committed,
                });
                expect(runtime.controller.isRuntimeRegistryCurrent(runtime.registry)).toBe(false);
                // The old registry needs no fixture or caller leases to stay alive.
                // Allow its pending disposal callbacks to run while launch preparation waits.
                await new Promise<void>(resolve => setImmediate(resolve));
                expect(lifecycle).toEqual([]);
                releasePrep.resolve();
                await registryDisposed.promise;
                expect(lifecycle).toEqual(['late launch disposed', 'registry disposed']);
                expect(probeCalls).toBe(0);
                return;
            }

            const p2 = invokeReal(hasShortJoiner ? { timeoutMs: 250, bypassCache: true } : {});
            let successfulProbe = p2;
            if (hasShortJoiner) {
                // Keep the initiating RPC paused. The shorter RPC must settle
                // with last-good evidence without publishing a shared failure.
                let shortResult: Awaited<typeof p2> | undefined;
                let shortError: unknown;
                const observeShort = p2.then(
                    result => { shortResult = result; },
                    error => { shortError = error; },
                );
                try {
                    await vi.waitFor(() => {
                        expect(shortError).toBeUndefined();
                        expect(shortResult, 'Short RPC still waits on the longer probe').toMatchObject({
                            ...lastGood, result: { ...lastGood.result, refreshError: true, cacheable: false },
                        });
                    }, { timeout: 1_500 });
                    const stillWarm = await invokeReal({ currentOnly: true });
                    expect(stillWarm).toMatchObject(lastGood);
                    expect(stillWarm).not.toMatchObject({ result: { refreshError: true } });
                    expect(probeCalls).toBe(0);
                } finally {
                    releasePrep.resolve();
                    await Promise.allSettled([p1, observeShort]);
                }
                successfulProbe = p1;
            } else {
                await Promise.race([
                    bothAdmitted.promise,
                    p2.then(result => { throw new Error(`Joining RPC settled before admission: ${JSON.stringify(result)}`); }),
                ]);
                // Let the admitted second caller attach before the first caller leaves.
                await new Promise(resolve => setTimeout(resolve, 25));
                c1.abort(new Error('caller-1-cancelled-during-prep'));
                await expect(p1).rejects.toThrow('caller-1-cancelled-during-prep');
                releasePrep.resolve();
            }

            const r2 = await successfulProbe;
            expect(r2, JSON.stringify(r2)).toMatchObject({
                ok: true,
                result: {
                    source: 'dynamic',
                    availableModels: expect.arrayContaining([expect.objectContaining({ id: 'model-token-account-a' })]),
                },
            });
            expect(r2).not.toMatchObject({ result: { refreshError: true } });
            expect(prepCalls).toBe(1);
            expect(probeCalls).toBe(1);
            expect(materializedAccounts).toEqual(['account-a']);
            expect(launchDisposals).toBe(1);

            // The successful shared refresh publishes its result for subsequent callers.
            const warmRead = await invokeReal({ currentOnly: true });
            expect(warmRead, JSON.stringify(warmRead)).toMatchObject({
                ok: true,
                result: {
                    source: 'dynamic',
                    availableModels: expect.arrayContaining([expect.objectContaining({ id: 'model-token-account-a' })]),
                },
            });
            expect(prepCalls).toBe(1);
            expect(probeCalls).toBe(1);
        } finally {
            releasePrep.resolve();
            await runtime.dispose();
            axiosSpy.mockRestore();
            await rm(root, { recursive: true, force: true });
        }
    }, 30_000);
});
