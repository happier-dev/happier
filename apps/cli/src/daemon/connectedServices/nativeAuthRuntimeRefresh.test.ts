import { describe, expect, it, vi } from 'vitest';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ConnectedServiceBindingsV2IngressSchema } from '@happier-dev/protocol/connect/connected-service-bindings';
import { QualifiedConnectedAccountCredentialHealthPatchV4Schema, QualifiedConnectedAccountRefreshLeaseV4Schema } from '@happier-dev/protocol';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { SessionSpawnNewResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { PluginError } from '@happier-dev/plugin-sdk';
import { buildConnectedServiceCredentialRefreshSpawnErrorResult } from './diagnostics/buildConnectedServiceDiagnosticSpawnErrorResult';
import { projectSessionSpawnFailure } from '@/session/creation/projectSessionSpawnFailure';
import { SpawnSessionControlErrorResponseSchema, projectSpawnSessionControlErrorResponse } from '@/session/shared/spawnSessionContract';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resolveConnectedServiceAuthForSpawn } from './resolveConnectedServiceAuthForSpawn';
import { resolveQualifiedPurposeBindingSnapshotForAgentSpawn } from './requestAuth/prepareConnectedAccountRequestAuthForSpawn';
import { createBuiltInQualifiedNativeRefreshHarness } from './refresh/ConnectedServiceRefreshCoordinator.qualifiedRefresh.testkit';
import { ConnectedServiceQuotasCoordinator } from './quotas/ConnectedServiceQuotasCoordinator';
import { createProviderAccountUsageStore } from './accountUsage/store';
import { ConnectedServiceRuntimeRegistry } from './runtimeRegistry/registry';
import { createConnectedServiceSessionAuthSwitchCore } from './runtimeAuth/connectedServiceSessionAuthSwitchCore';
import { createSessionConnectedServiceRuntimeAuthRefreshHandler } from './sessionRuntimeAuthRefresh';
import { resolveSharedStateRequiredSwitchContinuity } from './sessionAuthSwitch/sharedStateContinuity';
import { applyConnectedServiceRefreshToSessions } from '../startup/connectedServiceRefreshSessionNotifications';
import { computeConnectedServiceAccessTokenFingerprint } from './refresh/credentialFreshness/tokenFingerprint';
import { settleQualifiedConnectedAccountRenewals } from './refresh/refreshQualifiedConnectedAccount';
import { stubUndiciFetch } from '@/testkit/http/stubUndiciFetch';

function oauthResponse(accessToken: string) {
    return new Response(JSON.stringify({ access_token: accessToken, refresh_token: 'refresh-private',
        id_token: 'id-new', expires_in: 3600 }), { status: 200, headers: { 'content-type': 'application/json' } });
}

describe('registered Session native auth refresh through the canonical coordinator', () => {
    it.each(['peer Session', 'child Run'] as const)('makes the refreshed sign-in available to a %s during the initiating Session switch', async consumer => {
        const sessionId = 'codex-session-switching';
        const peerSessionId = 'codex-session-peer';
        const registry = new ConnectedServiceRuntimeRegistry();
        const switchCore = createConnectedServiceSessionAuthSwitchCore();
        const applied: Array<{ sessionId: string; switchSettled: boolean }> = [];
        let switchSettled = false;
        let application: ReturnType<typeof applyConnectedServiceRefreshToSessions> | undefined;
        let childRefresh: ReturnType<Awaited<ReturnType<typeof createBuiltInQualifiedNativeRefreshHarness>>['coordinator']['refreshConnectedServiceCredentialForQuota']> | undefined;
        const h = await createBuiltInQualifiedNativeRefreshHarness({
            controller: pluginReloadController,
            runtimeRegistry: registry,
            registerSessionTranscriptSecrets: async () => {},
            onAuthUpdated(event) {
                application = applyConnectedServiceRefreshToSessions({
                    affectedTargets: event.affectedTargets, registry, trackedSessions: new Map(),
                    apply: id => switchCore.run({
                        sessionId: id, reason: 'automatic_runtime_failure',
                        execute: async () => { applied.push({ sessionId: id, switchSettled }); },
                    }),
                });
                return application;
            },
        });
        const providerFetch = stubUndiciFetch(async () => oauthResponse('access-new'));
        try {
            await h.mutateCredential({ token: h.credentials.token, mutation: {
                ref: h.account, authenticationModeId: 'oauth', expectedCredentialRevision: h.firstRevision,
                expectedConfigurationRevision: null, metadata: (await h.readCredential()).metadata,
                content: sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'plain',
                    payload: { v: 1, values: { accessToken: 'expired-test-access', refreshToken: 'test-refresh',
                        idToken: 'test-id', providerAccountId: 'work', expiresAtMs: String(h.now - 1) } },
                    randomBytes: length => new Uint8Array(length) }),
            } });
            const expectedCredentialRevision = (await h.readCredential()).credentialRevision;
            for (const [index, id] of [sessionId, peerSessionId].entries()) {
                h.coordinator.registerSpawnTarget({
                    pid: 322 + index, sessionId: id, agentId: 'codex', materializationKey: id,
                    connectedServicesBindingsRaw: { v: 2, bindingsByServiceId: {
                        'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: h.account.accountId },
                    } },
                });
            }
            await switchCore.run({ sessionId, reason: 'manual', execute: async () => {
                await expect(h.coordinator.prepareConnectedServiceAuthGroupCandidateForSwitch({
                    serviceId: 'openai-codex', profileId: h.account.accountId, reason: 'usage_limit',
                })).resolves.toMatchObject({ status: 'ready' });
                if (consumer === 'child Run') {
                    const pending = childRefresh = h.coordinator.refreshConnectedServiceCredentialForQuota({
                        serviceId: 'openai-codex', profileId: h.account.accountId, force: true, expectedCredentialRevision,
                    });
                    let childReady = false;
                    void pending.then(() => { childReady = true; }, () => {});
                    await vi.waitFor(() => expect(childReady).toBe(true));
                    await expect(pending).resolves.toMatchObject({ oauth: { accessToken: 'access-new' } });
                }
                await vi.waitFor(() => expect(applied).toEqual([{ sessionId: peerSessionId, switchSettled: false }]));
                switchSettled = true;
            } });
            await vi.waitFor(() => expect(applied).toEqual([
                { sessionId: peerSessionId, switchSettled: false }, { sessionId, switchSettled: true },
            ]));
        } finally {
            await childRefresh?.catch(() => undefined);
            await application?.catch(() => undefined);
            providerFetch.mockRestore();
            await h.dispose();
        }
    });

    it('writes the renewed pool sign-in before waiting on a directly bound Session', async () => {
        const serviceId = 'happier.agent.codex/openai-codex';
        const registry = new ConnectedServiceRuntimeRegistry();
        const direct = Promise.withResolvers<string>();
        const releaseDirect = Promise.withResolvers<void>();
        const launches: Array<NonNullable<Awaited<ReturnType<typeof resolveConnectedServiceAuthForSpawn>>>> = [];
        const leases: Array<ReturnType<(Awaited<ReturnType<typeof createBuiltInQualifiedNativeRefreshHarness>>)['purposeRuntime']['activateSessionPurposeBindings']>> = [];
        let poolHome: string | undefined;
        let refresh: ReturnType<(Awaited<ReturnType<typeof createBuiltInQualifiedNativeRefreshHarness>>)['coordinator']['refreshConnectedServiceCredentialForSpawnPreflight']> | undefined;
        const h = await createBuiltInQualifiedNativeRefreshHarness({
            controller: pluginReloadController, runtimeRegistry: registry, groupBinding: true,
            registerSessionTranscriptSecrets: async ({ sessionId }) => {
                if (sessionId !== 'direct') return;
                if (!poolHome) throw new Error('Pool native home unavailable');
                const auth = JSON.parse(await readFile(join(poolHome, 'auth.json'), 'utf8'));
                direct.resolve(auth.tokens.access_token);
                await releaseDirect.promise;
            },
        });
        const provider = stubUndiciFetch(async () => oauthResponse('access-new'));
        try {
            for (const [index, sessionId] of ['direct', 'pool'].entries()) {
                const bindings = ConnectedServiceBindingsV2IngressSchema.parse({ v: 2, bindingsByServiceId: {
                    [serviceId]: sessionId === 'direct'
                        ? { source: 'connected', selection: 'profile', profileId: 'work' }
                        : { source: 'connected', selection: 'group', groupId: 'pool' },
                } });
                const resolveSnapshot = (currentBindings: typeof bindings) =>
                    resolveQualifiedPurposeBindingSnapshotForAgentSpawn({
                        agentId: 'codex', bindings: currentBindings, contributions: h.registry.contributes,
                    });
                const snapshot = resolveSnapshot(bindings);
                if (!snapshot) throw new Error('Current declared purpose unavailable');
                const lease = h.purposeRuntime.activateSessionPurposeBindings({
                    sessionId, purposes: snapshot.purposes, bindings: snapshot.bindings,
                });
                leases.push(lease);
                const materialized = await resolveConnectedServiceAuthForSpawn({
                    agentId: 'codex', materializationKey: sessionId, connectedServicesBindingsRaw: bindings,
                    credentials: h.credentials, api: h.api, qualifiedConnectedAccountApi: h.qualifiedApi,
                    baseDir: join(h.happyHomeDir, 'materialized'), activeServerDir: join(h.happyHomeDir, 'active'),
                    resolveQualifiedPurposeBindingSnapshot: resolveSnapshot,
                    activateQualifiedPurposeBindings: purposeSnapshot => h.purposeRuntime.activatePurposeBindings({
                        subject: { kind: 'operation', operationId: `launch-${sessionId}`,
                            consumer: { pluginId: 'happier.agent.codex', localId: 'codex' },
                            isCurrent: () => h.controller.isRuntimeRegistryCurrent(h.registry) },
                        purposes: purposeSnapshot.purposes, bindings: purposeSnapshot.bindings,
                    }),
                    nowMs: () => h.now, processEnv: {},
                });
                if (!materialized?.env.CODEX_HOME) throw new Error('Session native home unavailable');
                launches.push(materialized);
                if (sessionId === 'pool') poolHome = materialized.env.CODEX_HOME;
                registry.registerTarget({ sessionId, pid: 9701 + index, agentId: 'codex', materializationKey: sessionId,
                    connectedServicesBindingsRaw: bindings, connectedServiceSelectionsEnv: materialized.env,
                    exactPurposeBindingSubjectId: lease.subjectId });
            }
            refresh = h.coordinator.refreshConnectedServiceCredentialForSpawnPreflight({
                serviceId: 'openai-codex', profileId: 'work', force: true,
            });
            await expect(Promise.race([
                direct.promise,
                refresh.then(result => { throw new Error(`Refresh settled before direct hand-out: ${result.status}/${result.diagnostic.providerErrorCode ?? ''}`); }),
            ])).resolves.toBe('access-new');
            expect((await h.readCredential()).credentialRevision).toBe(h.secondRevision);
            expect(provider).toHaveBeenCalledOnce();
            releaseDirect.resolve();
            await expect(refresh).resolves.toMatchObject({ status: 'refreshed' });
        } finally {
            releaseDirect.resolve();
            await refresh?.catch(() => undefined);
            for (const lease of leases) lease.dispose();
            for (const materialized of launches) {
                materialized.materializationPurposeLease?.dispose();
                await materialized.cleanupOnExit?.();
            }
            provider.mockRestore();
            await h.dispose();
        }
    });

    it.each([1, 40])('writes the Claude pool sign-in before separate delivery with %i pool targets', async count => {
        const serviceId = 'happier.agent.claude/claude-subscription';
        const registry = new ConnectedServiceRuntimeRegistry();
        const releases: Array<() => void> = [];
        let poolHome: string | undefined;
        let providerAnswered = false;
        const beforePoolWrite: string[] = [];
        async function poolAccessToken() {
            if (!poolHome) throw new Error('Pool native home unavailable');
            const auth = JSON.parse(await readFile(join(poolHome, '.credentials.json'), 'utf8'));
            return auth.claudeAiOauth.accessToken;
        }
        async function observeHome(name: string) {
            if (providerAnswered && await poolAccessToken() === 'access-old') beforePoolWrite.push(name);
        }
        const poolTokensAtDirectHandOut: string[] = [];
        const h = await createBuiltInQualifiedNativeRefreshHarness({
            serviceId: 'claude-subscription', controller: pluginReloadController, runtimeRegistry: registry, groupBinding: true,
            observeGroupRead: () => observeHome('pool'),
            registerSessionTranscriptSecrets: async ({ sessionId }) => {
                if (sessionId === 'direct' && providerAnswered) poolTokensAtDirectHandOut.push(await poolAccessToken());
            },
        });
        const provider = stubUndiciFetch(async (request) => {
            const url = request instanceof Request ? request.url : String(request);
            if (!url.includes('/oauth/token')) return new Response(null, { status: 503 });
            providerAnswered = true;
            return Response.json({ access_token: 'access-new', refresh_token: 'test-refresh', expires_in: 3600,
                scope: 'user:inference user:profile user:sessions:claude_code' });
        });
        try {
            const mutate = h.mutateCredential.getMockImplementation()!;
            h.mutateCredential.mockImplementation(async request => {
                await observeHome('store');
                return await mutate(request);
            });
            const readCredential = h.readCredential.getMockImplementation()!;
            h.readCredential.mockImplementation(async request => {
                await observeHome('credential');
                return await readCredential(request);
            });
            for (const [index, kind] of ['direct', 'pool'].entries()) {
                const bindings = ConnectedServiceBindingsV2IngressSchema.parse({ v: 2, bindingsByServiceId: {
                    [serviceId]: kind === 'direct'
                        ? { source: 'connected', selection: 'profile', profileId: 'work' }
                        : { source: 'connected', selection: 'group', groupId: 'pool' },
                } });
                const resolveSnapshot = (currentBindings: typeof bindings) => resolveQualifiedPurposeBindingSnapshotForAgentSpawn({
                    agentId: 'claude', bindings: currentBindings, contributions: h.registry.contributes,
                });
                const snapshot = resolveSnapshot(bindings);
                if (!snapshot) throw new Error('Current declared purpose unavailable');
                const launch = await resolveConnectedServiceAuthForSpawn({
                    agentId: 'claude', materializationKey: kind, connectedServicesBindingsRaw: bindings,
                    credentials: h.credentials, api: h.api, qualifiedConnectedAccountApi: h.qualifiedApi,
                    baseDir: join(h.happyHomeDir, 'materialized'), activeServerDir: join(h.happyHomeDir, 'active'),
                    resolveQualifiedPurposeBindingSnapshot: resolveSnapshot,
                    activateQualifiedPurposeBindings: purposeSnapshot => h.purposeRuntime.activatePurposeBindings({
                        subject: { kind: 'operation', operationId: `launch-${kind}`,
                            consumer: { pluginId: 'happier.agent.claude', localId: 'claude' },
                            isCurrent: () => h.controller.isRuntimeRegistryCurrent(h.registry) },
                        purposes: purposeSnapshot.purposes, bindings: purposeSnapshot.bindings,
                    }),
                    nowMs: () => h.now, processEnv: {},
                });
                if (!launch?.env.CLAUDE_CONFIG_DIR) throw new Error('Session native home unavailable');
                releases.push(() => launch.materializationPurposeLease?.dispose());
                if (kind === 'pool') poolHome = launch.env.CLAUDE_CONFIG_DIR;
                for (let target = 0; target < (kind === 'pool' ? count : 1); target++) {
                    const sessionId = kind === 'direct' ? kind : `pool-${target}`;
                    const lease = h.purposeRuntime.activateSessionPurposeBindings({
                        sessionId, purposes: snapshot.purposes, bindings: snapshot.bindings,
                    });
                    releases.push(() => lease.dispose());
                    registry.registerTarget({ sessionId, pid: 9701 + 100 * index + target, agentId: 'claude', materializationKey: sessionId,
                        connectedServicesBindingsRaw: bindings, connectedServiceSelectionsEnv: launch.env,
                        exactPurposeBindingSubjectId: lease.subjectId });
                }
            }
            await expect(h.coordinator.refreshConnectedServiceCredentialForSpawnPreflight({
                serviceId: 'claude-subscription', profileId: 'work', force: true,
            })).resolves.toMatchObject({ status: 'refreshed', credentialRevision: h.secondRevision });
            expect(poolTokensAtDirectHandOut.length).toBeGreaterThan(0);
            expect([...new Set(poolTokensAtDirectHandOut)]).toEqual(['access-new']);
            expect(await poolAccessToken()).toBe('access-new');
            // The first Home read after saving is the pool's current selection for delivery.
            expect(beforePoolWrite.slice(0, 2)).toEqual(['store', 'pool']);
        } finally {
            for (const release of releases) release();
            provider.mockRestore();
            await h.dispose();
        }
    });

    it('updates the running pool during retained delivery before writing credential health', async () => {
        const registry = new ConnectedServiceRuntimeRegistry();
        const applied = Promise.withResolvers<void>();
        void applied.promise.catch(() => {});
        const publishToRunningPool: NonNullable<NonNullable<Parameters<typeof createBuiltInQualifiedNativeRefreshHarness>[0]>['onQualifiedConnectedAccountCredentialUpdated']> =
            async (account, options) => {
                if (!options?.renewal) throw new Error('Committed renewal unavailable');
                await h.coordinator.handleExternalCredentialUpdate({
                    serviceId: 'happier.agent.codex/openai-codex', profileId: account.accountId,
                    credentialPresence: { status: 'present', credentialRevision: options.renewal.credentialRevision },
                    executionAuthority: 'runtime_recovery',
                }).then(() => applied.resolve(), error => applied.reject(error));
            };
        const h = await createBuiltInQualifiedNativeRefreshHarness({
            controller: pluginReloadController, runtimeRegistry: registry, groupBinding: true, refreshLeaseMs: 250,
            registerSessionTranscriptSecrets: async () => {},
            onQualifiedConnectedAccountCredentialUpdated: publishToRunningPool,
        });
        const renewals = vi.fn(async () => oauthResponse('access-new'));
        const usage = vi.fn(async (_authorization: string | null) => new Response(null, { status: 403 }));
        const provider = stubUndiciFetch(async (url: string, init?: RequestInit) =>
            String(url).endsWith('/backend-api/wham/usage')
                ? usage(new Headers(init?.headers).get('authorization'))
                : renewals(),
        );
        const pendingHealth = Promise.withResolvers<void>();
        const healthStarted = Promise.withResolvers<void>();
        const bindings = ConnectedServiceBindingsV2IngressSchema.parse({ v: 2, bindingsByServiceId: {
            'happier.agent.codex/openai-codex': { source: 'connected', selection: 'group', groupId: 'pool' },
        } });
        const resolveSnapshot = (currentBindings: typeof bindings) => resolveQualifiedPurposeBindingSnapshotForAgentSpawn({
            agentId: 'codex', bindings: currentBindings, contributions: h.registry.contributes,
        });
        const snapshot = resolveSnapshot(bindings);
        if (!snapshot) throw new Error('Current declared purpose unavailable');
        const sessionId = 'running-pool-retained-renewal';
        const lease = h.purposeRuntime.activateSessionPurposeBindings({
            sessionId, purposes: snapshot.purposes, bindings: snapshot.bindings,
        });
        let materialized: Awaited<ReturnType<typeof resolveConnectedServiceAuthForSpawn>> = null;
        let delivery: ReturnType<typeof h.coordinator.tickOnce> | undefined;
        try {
            materialized = await resolveConnectedServiceAuthForSpawn({
                agentId: 'codex', materializationKey: sessionId, connectedServicesBindingsRaw: bindings,
                credentials: h.credentials, api: h.api, qualifiedConnectedAccountApi: h.qualifiedApi,
                baseDir: join(h.happyHomeDir, 'materialized'), activeServerDir: join(h.happyHomeDir, 'active'),
                resolveQualifiedPurposeBindingSnapshot: resolveSnapshot,
                activateQualifiedPurposeBindings: purposeSnapshot => h.purposeRuntime.activatePurposeBindings({
                    subject: { kind: 'operation', operationId: sessionId,
                        consumer: { pluginId: 'happier.agent.codex', localId: 'codex' },
                        isCurrent: () => h.controller.isRuntimeRegistryCurrent(h.registry) },
                    purposes: purposeSnapshot.purposes, bindings: purposeSnapshot.bindings,
                }),
                nowMs: () => h.now, processEnv: {},
            });
            if (!materialized?.env.CODEX_HOME) throw new Error('Pool native home unavailable');
            const home = materialized.env.CODEX_HOME;
            registry.registerTarget({ sessionId, pid: 9708, agentId: 'codex', materializationKey: sessionId,
                connectedServicesBindingsRaw: bindings, connectedServiceSelectionsEnv: materialized.env,
                exactPurposeBindingSubjectId: lease.subjectId });
            const readPoolSignIn = async () => JSON.parse(await readFile(join(home, 'auth.json'), 'utf8')).tokens.access_token;
            expect(await readPoolSignIn()).toBe('access-old');
            const save = h.mutateCredential.getMockImplementation()!;
            h.mutateCredential.mockRejectedValue(Object.assign(new Error('Home unavailable'), { status: 503 }));
            await expect(h.coordinator.refreshQualifiedConnectedAccountCredentialForRequestAuth({
                account: h.account, expectedCredentialRevision: h.firstRevision,
            })).resolves.toBe(false);
            expect((await h.readCredential()).credentialRevision).toBe(h.firstRevision);
            expect(await readPoolSignIn()).toBe('access-old');
            // The grant was rotated, but Home can still read only the refused revision.
            const quotas = new ConnectedServiceQuotasCoordinator({
                api: h.api, credentials: h.credentials, now: () => h.now, randomBytes: length => new Uint8Array(length),
                accountUsageStore: createProviderAccountUsageStore(), qualifiedHealth: h.coordinator,
                qualifiedConnectedAccountRuntime: {
                    resolvePeerClass: () => 'advertised_v4', establishedRuntimeOwner: h.establishedRuntimeOwner,
                    listScheduledAccounts: async () => (await h.qualifiedApi.listAccounts()).accounts,
                    listGroupQuotaTargets: async input => (await h.qualifiedApi.listAccounts()).accounts
                        .filter(profile => input.accountIds?.includes(profile.ref.accountId))
                        .map(profile => ({ profile, groupGeneration: 7 })),
                    readQuota: async () => null, writeProviderAccountUsage: async () => ({ success: true }),
                },
            });
            try {
                const earlier = provider.mock.calls.length;
                const proofRequest = { serviceId: 'happier.agent.codex/openai-codex', groupId: 'pool', profileIds: ['work'],
                    verifyCredentialRevision: h.firstRevision };
                await expect(quotas.probeGroupQuotaSnapshots(proofRequest)).resolves.toMatchObject({
                    status: 'incomplete', reason: 'probe_unavailable', completedProfileCount: 0,
                });
                expect(provider).toHaveBeenCalledTimes(earlier);

                const readHome = h.readCredential.getMockImplementation()!;
                h.readCredential.mockImplementation(async input => {
                    const credential = await readHome(input);
                    if (credential.ref.accountId !== 'work') return credential;
                    return { ...credential, credentialRevision: h.thirdRevision,
                        content: sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'plain',
                            payload: { v: 1, values: { accessToken: 'access-elsewhere', refreshToken: 'refresh-elsewhere',
                                idToken: 'id-elsewhere', providerAccountId: 'work' } }, randomBytes: length => new Uint8Array(length) }) };
                });
                try {
                    await expect(quotas.probeGroupQuotaSnapshots({ ...proofRequest, verifyCredentialRevision: h.thirdRevision }))
                        .resolves.toMatchObject({ status: 'complete', completedProfileCount: 1, credentialProof: { kind: 'rejected' } });
                    expect(usage).toHaveBeenCalledExactlyOnceWith('Bearer access-elsewhere');
                } finally {
                    h.readCredential.mockImplementation(readHome);
                }
            } finally {
                quotas.disposeInBandQuotaPersistence();
            }

            h.mutateCredential.mockImplementation(save);

            const settleHealth = h.mutateCredentialHealth.getMockImplementation()!;
            h.mutateCredentialHealth.mockImplementation(async (input) => {
                if (QualifiedConnectedAccountCredentialHealthPatchV4Schema.parse(input.patch).expectedCredentialRevision === h.secondRevision) {
                    healthStarted.resolve();
                    await pendingHealth.promise;
                }
                return await settleHealth(input);
            });
            delivery = h.coordinator.tickOnce({ skipQualified: true });
            await Promise.race([
                healthStarted.promise,
                delivery.then(() => { throw new Error('Retained delivery did not begin settling its health'); }),
            ]);
            expect((await h.readCredential()).credentialRevision).toBe(h.secondRevision);
            await vi.waitFor(async () => {
                await applied.promise;
                expect(await readPoolSignIn()).toBe('access-new');
            }, { timeout: 3000 });
            expect(renewals).toHaveBeenCalledOnce();
        } finally {
            pendingHealth.resolve();
            try {
                await delivery;
            } finally {
                await settleQualifiedConnectedAccountRenewals(h.credentials.token);
                lease.dispose();
                materialized?.materializationPurposeLease?.dispose();
                await materialized?.cleanupOnExit?.();
                provider.mockRestore();
                await h.dispose();
            }
        }
    });

    it('reports a transient Home status failure without requiring a new sign-in', async () => {
        const h = await createBuiltInQualifiedNativeRefreshHarness({ controller: pluginReloadController });
        try {
            const previousHealth = (await h.readCredential()).health;
            h.getAccountEncryptionMode.mockRejectedValueOnce(new PluginError({
                code: 'project_requester_home_unavailable', retryable: true, message: 'Temporary Home outage',
            }));
            await expect(h.coordinator.refreshConnectedServiceCredentialForSpawnPreflight({
                serviceId: 'openai-codex', profileId: h.account.accountId,
            })).resolves.toMatchObject({ status: 'refresh_failed', diagnostic: { statusProbeFailure: 'project_requester_home_unavailable' } });
            expect((await h.readCredential()).health).toEqual(previousHealth);
            expect(h.mutateCredentialHealth).not.toHaveBeenCalled();
        } finally {
            await h.dispose();
        }
    });

    it.each([
        ['provider', 200, null, 'profile'],
        ['resume', 200, null, 'profile'],
        ['resume', 400, null, 'profile'],
        ['provider', 400, null, 'profile'],
        ['busy', 400, 'connected_account_refresh_lease_not_acquired', 'profile'],
        ['owner', 400, 'connected_account_refresh_lease_owner_mismatch', 'profile'],
        ['revision', 400, 'connected_account_refresh_lease_revision_mismatch', 'profile'],
        ['home', 200, 'project_requester_home_unavailable', 'profile'],
        ['provider', 200, null, 'group'],
    ] as const)('prepares retryable auth through %s / HTTP %i / cause %s / selection %s', async (wiring, providerStatus, reason, selection) => {
        const applicationFailures: string[] = [];
        const h = await createBuiltInQualifiedNativeRefreshHarness({ controller: pluginReloadController, groupBinding: selection === 'group',
            ...(wiring === 'resume' ? { onQualifiedConnectedAccountCredentialUpdated: async () => {
                // Real continuity owner, real absent native state. Bootstrap propagates
                // this existing Session's refusal from its credential-update callback.
                const continuity = await resolveSharedStateRequiredSwitchContinuity({
                    agentId: 'codex', accountSettings: { connectedServicesProviderStateSharingSettingsV1: {
                        v: 1, defaults: { configMode: 'linked', stateMode: 'shared' }, byAgentId: {},
                    } },
                    serviceId: 'happier.agent.codex/openai-codex',
                });
                if (continuity.mode === 'unsupported') {
                    applicationFailures.push(continuity.errorCode);
                    throw new Error(continuity.errorCode);
                }
            } } : {}),
        });
        let materialized: Awaited<ReturnType<typeof resolveConnectedServiceAuthForSpawn>> = null;
        const bindings = ConnectedServiceBindingsV2IngressSchema.parse({ v: 2, bindingsByServiceId: {
            'happier.agent.codex/openai-codex': selection === 'group'
                ? { source: 'connected', selection: 'group', groupId: 'pool' }
                : { source: 'connected', selection: 'profile', profileId: 'work' },
        } });
        try {
            // Persistent storage is the boundary: seed an expired synthetic grant, retaining
            // the real plugin, refresh coordinator, purpose owner and file materializer.
            await h.mutateCredential({ token: h.credentials.token, mutation: {
                ref: h.account, authenticationModeId: 'oauth', expectedCredentialRevision: h.firstRevision,
                expectedConfigurationRevision: null, metadata: (await h.readCredential()).metadata,
                content: sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'plain',
                    payload: { v: 1, values: { accessToken: 'expired-test-access', refreshToken: 'test-refresh',
                        idToken: 'test-id', providerAccountId: 'work', expiresAtMs: String(h.now - 1) } },
                    randomBytes: length => new Uint8Array(length) }),
            } });
            const providerFetch = stubUndiciFetch(async () => providerStatus === 200 ? oauthResponse('access-new')
                : new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 }));
            if (wiring === 'home') {
                // The established runtime reads Account mode through the requester-bound
                // Home API. Its unavailable response must not become a provider failure.
                h.getAccountEncryptionMode.mockRejectedValue(new PluginError({
                    code: 'project_requester_home_unavailable', retryable: true,
                    message: 'Home response token=must-not-leak',
                }));
            } else if (wiring !== 'provider' && wiring !== 'resume') {
                // Lease transport/storage is a genuine boundary. A mis-bound owner or
                // revision must refuse before the real plugin's provider exchange.
                h.acquireRefreshLease.mockImplementation(async ({ lease: raw }) => {
                    const lease = QualifiedConnectedAccountRefreshLeaseV4Schema.parse(raw);
                    return { acquired: wiring !== 'busy', leaseUntil: h.now + 60_000,
                        ownerId: wiring === 'owner' ? 'other-machine:runtime' : lease.ownerId,
                        credentialRevision: wiring === 'revision' ? h.thirdRevision : lease.expectedCredentialRevision };
                });
            }
            let failure: unknown;
            const listAccounts = vi.fn(async () => {
                const current = await h.qualifiedApi.listAccounts();
                return { ...current, accounts: current.accounts.map(profile => ({ ...profile, status: 'refresh_failed_retryable' as const })) };
            });
            try {
                materialized = await resolveConnectedServiceAuthForSpawn({ agentId: 'codex', materializationKey: 'retryable-spawn',
                    connectedServicesBindingsRaw: bindings, credentials: h.credentials, api: h.api,
                    baseDir: join(h.happyHomeDir, 'materialized'), activeServerDir: join(h.happyHomeDir, 'active'),
                    qualifiedConnectedAccountApi: { ...h.qualifiedApi, listAccounts },
                    credentialRefreshService: h.coordinator,
                    resolveQualifiedPurposeBindingSnapshot: currentBindings => resolveQualifiedPurposeBindingSnapshotForAgentSpawn({
                        agentId: 'codex', bindings: currentBindings, contributions: h.registry.contributes,
                    }),
                    activateQualifiedPurposeBindings: snapshot => h.purposeRuntime.activatePurposeBindings({
                        subject: { kind: 'operation', operationId: 'retryable-spawn', consumer: { pluginId: 'happier.agent.codex', localId: 'codex' },
                            isCurrent: () => h.controller.isRuntimeRegistryCurrent(h.registry) },
                        purposes: snapshot.purposes, bindings: snapshot.bindings,
                    }), nowMs: () => h.now, processEnv: {},
                });
            } catch (error) { failure = error; }
            if ((wiring === 'provider' || wiring === 'resume') && providerStatus === 200) {
                expect(failure).toBeUndefined();
                expect(materialized?.connectedServicesBindings).toMatchObject(bindings);
                expect(listAccounts).toHaveBeenCalledOnce();
                expect((await h.readCredential()).credentialRevision).toBe(h.thirdRevision);
                if (wiring === 'resume') {
                    expect(applicationFailures).toEqual(['provider_session_state_unavailable_for_resume']);
                    const nativeHome = materialized?.env.CODEX_HOME;
                    if (!nativeHome) throw new Error('Refreshed native home unavailable');
                    expect(JSON.parse(await readFile(join(nativeHome, 'auth.json'), 'utf8')))
                        .toMatchObject({ tokens: { access_token: 'access-new', refresh_token: '' } });
                }
            } else {
                expect(materialized).toBeNull();
                const daemonFailure = buildConnectedServiceCredentialRefreshSpawnErrorResult({ agentId: 'codex', error: failure });
                if (!daemonFailure) throw failure;
                const response = SpawnSessionControlErrorResponseSchema.parse(projectSpawnSessionControlErrorResponse(daemonFailure));
                const action = SessionSpawnNewResultV1Schema.parse(projectSessionSpawnFailure({
                    errorCode: response.errorCode!, errorMessage: response.error, errorDetail: response.errorDetail,
                }));
                if (wiring === 'resume') expect(applicationFailures).toEqual([]);
                if (wiring === 'home') {
                    expect(action).toMatchObject({ type: 'error', retryable: true, launchError: {
                        code: 'project_requester_home_unavailable',
                    } });
                    expect(daemonFailure.errorDetail).toMatchObject({ kind: 'launch_error',
                        code: 'project_requester_home_unavailable' });
                    expect(JSON.stringify(action)).not.toContain('must-not-leak');
                    expect(JSON.stringify(action)).not.toContain('connected_service_credential_refresh_unavailable');
                    expect(h.acquireRefreshLease).not.toHaveBeenCalled();
                    expect(h.mutateCredentialHealth).not.toHaveBeenCalled();
                    expect(providerFetch).not.toHaveBeenCalled();
                    return;
                }
                expect(action).toMatchObject({ type: 'error', retryable: reason !== null, launchError: {
                    code: reason ? 'connected_service_credential_refresh_unavailable' : 'connected_service_credential_reconnect_required',
                } });
                if (action.type !== 'error') throw new Error('Expected rejected grant');
                if (reason) {
                    expect(daemonFailure.errorDetail).toMatchObject({ uxDiagnostic: { diagnostics: { reason } } });
                    if (!('launchError' in action)) throw new Error('Missing launch diagnostic');
                    expect(action.launchError?.message).toContain(reason);
                    expect(providerFetch).not.toHaveBeenCalled();
                } else {
                    expect(daemonFailure.errorDetail).toMatchObject({ uxDiagnostic: {
                        suggestedActions: expect.arrayContaining(['reconnect_profile']),
                    } });
                }
            }
        } finally {
            await materialized?.materializationPurposeLease?.dispose();
            await materialized?.cleanupOnExit?.();
            await h.dispose();
        }
    });
    it('starts again on the renewed sign-in, not on the one its folder still holds, while other Sessions take it over', async () => {
        let finishHandOut!: () => void;
        const handOut = vi.fn(() => new Promise<void>(resolve => { finishHandOut = resolve; }));
        const h = await createBuiltInQualifiedNativeRefreshHarness({ controller: pluginReloadController,
            onQualifiedConnectedAccountCredentialUpdated: handOut });
        const bindings = ConnectedServiceBindingsV2IngressSchema.parse({ v: 2, bindingsByServiceId: {
            'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: 'work' },
        } });
        const expiredAccounts = async () => {
            const current = await h.qualifiedApi.listAccounts();
            return { ...current, accounts: current.accounts.map(profile => ({ ...profile, status: 'refresh_failed_retryable' as const })) };
        };
        const started: Array<NonNullable<Awaited<ReturnType<typeof resolveConnectedServiceAuthForSpawn>>>> = [];
        const start = async (listAccounts: typeof h.qualifiedApi.listAccounts) => {
            const materialized = await resolveConnectedServiceAuthForSpawn({ agentId: 'codex', materializationKey: 'same-session',
                connectedServicesBindingsRaw: bindings, credentials: h.credentials, api: h.api,
                baseDir: join(h.happyHomeDir, 'materialized'), activeServerDir: join(h.happyHomeDir, 'active'),
                qualifiedConnectedAccountApi: { ...h.qualifiedApi, listAccounts }, credentialRefreshService: h.coordinator,
                resolveQualifiedPurposeBindingSnapshot: currentBindings => resolveQualifiedPurposeBindingSnapshotForAgentSpawn({
                    agentId: 'codex', bindings: currentBindings, contributions: h.registry.contributes,
                }),
                activateQualifiedPurposeBindings: snapshot => h.purposeRuntime.activatePurposeBindings({
                    subject: { kind: 'operation', operationId: `start-${started.length}`, consumer: { pluginId: 'happier.agent.codex', localId: 'codex' },
                        isCurrent: () => h.controller.isRuntimeRegistryCurrent(h.registry) },
                    purposes: snapshot.purposes, bindings: snapshot.bindings,
                }), nowMs: () => h.now, processEnv: {},
            });
            if (!materialized?.env.CODEX_HOME) throw new Error('Native home unavailable');
            started.push(materialized);
            const home = materialized.env.CODEX_HOME;
            return { home, accessToken: JSON.parse(await readFile(join(home, 'auth.json'), 'utf8')).tokens.access_token };
        };
        try {
            const first = await start(h.qualifiedApi.listAccounts);
            expect(first.accessToken).toBe('access-old');
            await h.mutateCredential({ token: h.credentials.token, mutation: {
                ref: h.account, authenticationModeId: 'oauth', expectedCredentialRevision: h.firstRevision,
                expectedConfigurationRevision: null, metadata: (await h.readCredential()).metadata,
                content: sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'plain',
                    payload: { v: 1, values: { accessToken: 'access-old', refreshToken: 'refresh-old',
                        idToken: 'id-old', providerAccountId: 'work', expiresAtMs: String(h.now - 1) } },
                    randomBytes: length => new Uint8Array(length) }),
            } });
            stubUndiciFetch(async () => oauthResponse('access-new'));
            const again = vi.fn();
            const starting = start(expiredAccounts).then(again);
            await vi.waitFor(() => expect(again).toHaveBeenCalledExactlyOnceWith({ home: first.home, accessToken: 'access-new' }))
                .finally(() => finishHandOut());
            await starting;
            expect(handOut).toHaveBeenCalledOnce();
        } finally {
            for (const materialized of started) {
                await materialized.materializationPurposeLease?.dispose();
                await materialized.cleanupOnExit?.();
            }
            await h.dispose();
        }
    });
    it('settles two refreshes and retained replay after replacing the exact native home, without disclosing refresh tokens', async () => {
        const registry = new ConnectedServiceRuntimeRegistry();
        const registerSessionTranscriptSecrets = vi.fn(async () => {});
        let accountRuntimeCurrent = true;
        const h = await createBuiltInQualifiedNativeRefreshHarness({
            controller: pluginReloadController, runtimeRegistry: registry, registerSessionTranscriptSecrets,
            isAccountRuntimeCurrent: async () => accountRuntimeCurrent,
        });
        const serviceId = 'happier.agent.codex/openai-codex';
        const bindings = ConnectedServiceBindingsV2IngressSchema.parse({ v: 2, bindingsByServiceId: {
            [serviceId]: { source: 'connected', selection: 'profile', profileId: 'work' },
        } });
        const selection = { kind: 'profile', serviceId, profileId: 'work' } as const;
        const authority = {};
        const snapshot = resolveQualifiedPurposeBindingSnapshotForAgentSpawn({ agentId: 'codex', bindings,
            contributions: h.registry.contributes });
        if (!snapshot) throw new Error('Current declared purpose unavailable');
        const lease = h.purposeRuntime.activateSessionPurposeBindings({ sessionId: 'session', purposes: snapshot.purposes, bindings: snapshot.bindings });
        let materialized: Awaited<ReturnType<typeof resolveConnectedServiceAuthForSpawn>> | null = null;
        try {
            materialized = await resolveConnectedServiceAuthForSpawn({ agentId: 'codex', materializationKey: 'session',
                connectedServicesBindingsRaw: bindings,
                resolveQualifiedPurposeBindingSnapshot: currentBindings => resolveQualifiedPurposeBindingSnapshotForAgentSpawn({
                    agentId: 'codex', bindings: currentBindings, contributions: h.registry.contributes,
                }),
                credentials: h.credentials, api: h.api,
                baseDir: join(h.happyHomeDir, 'materialized'), activeServerDir: join(h.happyHomeDir, 'active'),
                qualifiedConnectedAccountApi: h.qualifiedApi, credentialRefreshService: h.coordinator,
                activateQualifiedPurposeBindings: (purposeSnapshot) => h.purposeRuntime.activatePurposeBindings({
                    subject: { kind: 'operation', operationId: 'session-launch', consumer: { pluginId: 'happier.agent.codex', localId: 'codex' },
                        isCurrent: () => h.controller.isRuntimeRegistryCurrent(h.registry) },
                    purposes: purposeSnapshot.purposes, bindings: purposeSnapshot.bindings,
                }), nowMs: () => h.now, processEnv: {} });
            if (!materialized) throw new Error('Session native launch materialization unavailable');
            await materialized.materializationPurposeLease?.dispose();
            registry.registerTarget({ sessionId: 'session', pid: 4242, agentId: 'codex', materializationKey: 'session',
                connectedServicesBindingsRaw: bindings, connectedServiceSelectionsEnv: materialized.env,
                exactPurposeBindingSubjectId: lease.subjectId });
            const refresh = createSessionConnectedServiceRuntimeAuthRefreshHandler({ registry,
                captureSessionAuthority: () => ({ identity: authority, isCurrent: lease.isCurrent }),
                resolveDaemonAuthBridge: async (requestedService) => ({ serviceId: requestedService,
                    async refresh(request, context) {
                        if (!context || !request.refreshAttemptId || !request.expectedCredentialRevision) {
                            return { status: 'unavailable', reason: 'missing_authority' };
                        }
                        if (renewals.mock.calls.length === 1 && request.refreshAttemptId === 'attempt-1') {
                            retryAtCoordinator.resolve();
                        }
                        return await h.coordinator.refreshConnectedServiceCredentialForRuntimeAuthBridge({
                            target: context.target, authority: context.authority, isCurrent: context.isCurrent,
                            acceptSettledCredentialRevision: context.acceptSettledCredentialRevision,
                            serviceId: requestedService, profileId: 'work',
                            expectedCredentialRevision: request.expectedCredentialRevision, refreshAttemptId: request.refreshAttemptId,
                            ...(request.refusedCredential ? { refusedCredential: request.refusedCredential } : {}),
                        });
                    },
                }) });
            const request = { sessionId: 'session', selection, refreshAttemptId: 'attempt-1', expectedCredentialRevision: h.firstRevision };
            const providerEntered = Promise.withResolvers<void>();
            const providerResponse = Promise.withResolvers<Response>();
            const retryAtCoordinator = Promise.withResolvers<void>();
            const renewals = vi.fn()
                .mockImplementationOnce(() => {
                    providerEntered.resolve();
                    return providerResponse.promise;
                })
                .mockResolvedValueOnce(oauthResponse('access-next'));
            stubUndiciFetch(renewals);
            const firstSettlement = { ok: true, result: { status: 'refreshed', result: {
                credentialRevision: h.secondRevision, accessToken: 'access-new', providerAccountId: 'work',
            } } };
            const first = refresh(request);
            await providerEntered.promise;
            const retry = refresh(request);
            await retryAtCoordinator.promise;
            providerResponse.resolve(oauthResponse('access-new'));
            await expect(Promise.all([first, retry])).resolves.toEqual([firstSettlement, firstSettlement]);
            await expect(refresh(request)).resolves.toEqual(firstSettlement);
            const root = materialized.env.CODEX_HOME;
            if (!root) throw new Error('Native home unavailable');
            expect(JSON.parse(await readFile(join(root, 'auth.json'), 'utf8'))).toMatchObject({ tokens: { access_token: 'access-new', refresh_token: '' } });
            // Another Session on this account renewed it meanwhile: a refusal of the replaced sign-in
            // gets the current one instead of a second renewal.
            await expect(refresh({ ...request, refreshAttemptId: 'attempt-replaced' })).resolves.toEqual(firstSettlement);
            expect(renewals).toHaveBeenCalledTimes(1);
            // Session callbacks may retain the launch revision (Claude SDK does), so the refused
            // token decides whether the current sign-in itself was refused.
            const readCredential = h.readCredential.getMockImplementation()!;
            h.readCredential.mockImplementation(async (input) => {
                if (input?.requestPurpose === 'connected-accounts:purpose-binding') {
                    const { tokens } = JSON.parse(await readFile(join(root, 'auth.json'), 'utf8'));
                    if (tokens.access_token === 'access-next') throw new Error('Home credential read unavailable');
                }
                return await readCredential(input);
            });
            await expect(refresh({ ...request, refreshAttemptId: 'attempt-2',
                failingAccessTokenFingerprint: computeConnectedServiceAccessTokenFingerprint('access-new') }))
                .resolves.toEqual({ ok: true, result: { status: 'refreshed', result: {
                    credentialRevision: h.thirdRevision, accessToken: 'access-next', providerAccountId: 'work',
                } } });
            h.readCredential.mockImplementation(readCredential);
            const auth = await readFile(join(root, 'auth.json'), 'utf8');
            expect(JSON.parse(auth)).toMatchObject({ tokens: { access_token: 'access-next', refresh_token: '' } });
            expect(auth).not.toContain('refresh-private');
            expect(registerSessionTranscriptSecrets).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'session' }));
            // The account was renewed on another computer and this Session hasn't heard of it yet.
            const { metadata } = await h.readCredential();
            const elsewhere = await h.mutateCredential({ token: h.credentials.token, mutation: { ref: h.account, authenticationModeId: 'oauth',
                expectedCredentialRevision: h.thirdRevision, expectedConfigurationRevision: null, metadata,
                content: sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'plain',
                    payload: { v: 1, values: { accessToken: 'access-elsewhere', refreshToken: 'refresh-elsewhere',
                        idToken: 'test-id', providerAccountId: 'work', expiresAtMs: String(h.now + 3_600_000) } },
                    randomBytes: length => new Uint8Array(length) }) } });
            await expect(refresh({ ...request, refreshAttemptId: 'attempt-3',
                failingAccessTokenFingerprint: computeConnectedServiceAccessTokenFingerprint('access-next') }))
                .resolves.toEqual({ ok: true, result: { status: 'refreshed', result: {
                    credentialRevision: elsewhere.credentialRevision, accessToken: 'access-elsewhere', providerAccountId: 'work',
                } } });
            expect(renewals).toHaveBeenCalledTimes(2);

            // The Session still has its handler and attempt, but the Account runtime has switched.
            accountRuntimeCurrent = false;
            await expect(refresh({ ...request, refreshAttemptId: 'attempt-3',
                failingAccessTokenFingerprint: computeConnectedServiceAccessTokenFingerprint('access-next') }))
                .rejects.toThrow('connected_account_runtime_not_current');
            expect(renewals).toHaveBeenCalledTimes(2);
        } finally {
            lease.dispose();
            await materialized?.cleanupOnExit?.();
            await h.dispose();
        }
    });
});
