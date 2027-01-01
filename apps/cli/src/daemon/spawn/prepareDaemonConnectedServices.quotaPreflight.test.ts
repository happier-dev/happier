import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    buildProviderAccountUsageRecordId, isOwnedQualifiedConnectedAccountGroupMemberV4,
    QualifiedConnectedAccountGroupRuntimeStatePatchV4Schema, QualifiedConnectedAccountGroupV4Schema, QualifiedConnectedAccountListResponseV4Schema,
} from '@happier-dev/protocol';
import { createRuntimeAuthRecoverySchedulerForDaemon } from '../connectedServices/runtimeAuth/createRuntimeAuthRecoverySchedulerForDaemon';
import { buildRuntimeAuthUsageLimitRecoveryProjection } from '../connectedServices/runtimeAuth/projection/connectedServiceRuntimeAuthRecoveryUsageLimitMetadata';
import type { ConnectedServiceRuntimeFailureClassification } from '../connectedServices/runtimeAuth/types';
import type { ApiClient } from '@/api/api';
import { fetchAccountEncryptionCurrentness } from '@/api/client/connectedServiceCredentialApi';
import { reportPendingSessionActivationFailure } from '@/api/session/pendingActivationTransport';
import { readPendingQueueV2ActivationCandidateFromServer, readPendingQueueV2ActivationEligibilityFromServer } from '@/api/session/pendingQueueV2Transport';
import type { SpawnSessionOptions } from '@/session/shared/spawnSessionContract';
import { fetchSessionByIdCompat } from '@/session/transport/http/sessionsHttp';
import { activatePendingInactiveSession } from '../sessions/activatePendingInactiveSession';
import { classifyPrimarySessionRuntimeIssue } from '@/agent/runtime/session/errors/classifyPrimarySessionRuntimeIssue';
import { classifyCodexConnectedServiceAuthFailure } from '../../../../../packages/plugins/codex/src/agent/auth/services/runtime/auth/failure';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createRequesterSessionControlRuntimeFixture } from '../testkit/requesterSessionControlRuntimeFixture';
import { readConnectedServiceChildSelectionsFromEnv } from '../connectedServices/connectedServiceChildEnvironment';
import { ConnectedServiceRuntimeRegistry } from '../connectedServices/runtimeRegistry/registry';
import { createProviderAccountUsageStore } from '../connectedServices/accountUsage/store';
import { ConnectedServiceQuotasCoordinator } from '../connectedServices/quotas/ConnectedServiceQuotasCoordinator';
import { createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator } from '../connectedServices/runtimeAuth/createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator';
import { resolveConnectedServiceAuthForLaunch, type ConnectedServiceLaunchAuthGroupCoordinatorFactory } from '../connectedServices/resolveConnectedServiceAuthForLaunch';
import { resolveQualifiedPurposeBindingSnapshotForAgentSpawn } from '../connectedServices/requestAuth/prepareConnectedAccountRequestAuthForSpawn';
import { admitDaemonConnectedServices, prepareDaemonConnectedServices } from './prepareDaemonConnectedServices';
import { ConnectedServiceBindingsV2IngressSchema } from '@happier-dev/protocol/connect/connected-service-bindings';
import { projectCurrentAgentSessionView } from '@happier-dev/agents';
import { attemptNativeForkOpen } from '@/session/actions/lifecycle/fork/attemptNativeForkOpen';
import { resolveForkInheritedOverridesFromMetadata } from '@/session/fork/resolveForkInheritedOverridesFromMetadata';
import { projectSessionSpawnFailure } from '@/session/creation/projectSessionSpawnFailure';
import { SpawnSessionControlErrorResponseSchema, projectSpawnSessionControlErrorResponse } from '@/session/shared/spawnSessionContract';
import { SessionSpawnNewResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { withRealForegroundAdmissionFixture } from '../agentRuntime/foregroundAdmission.testkit';
import { createForegroundPurposeOwnerFixture } from '../agentRuntime/prepareForegroundAdmission.connectedServices.testkit';
import { createAgentIsolationMemberPreparationBoundary } from '../agentIsolation/agentIsolationEffects.testkit';

vi.mock('@/api/client/connectedServiceCredentialApi', async importOriginal => ({
    ...await importOriginal<typeof import('@/api/client/connectedServiceCredentialApi')>(),
    fetchAccountEncryptionCurrentness: vi.fn(),
}));
vi.mock('@/api/session/pendingActivationTransport', () => ({
    reportPendingSessionActivationFailure: vi.fn(async () => ({ didFail: true })),
}));
vi.mock('@/api/session/pendingQueueV2Transport', () => ({
    readPendingQueueV2ActivationCandidateFromServer: vi.fn(),
    readPendingQueueV2ActivationEligibilityFromServer: vi.fn(),
    updatePendingQueueV2RequestedAction: vi.fn(),
}));
vi.mock('@/session/transport/http/sessionsHttp', async importOriginal => ({
    ...await importOriginal<typeof import('@/session/transport/http/sessionsHttp')>(),
    fetchSessionByIdCompat: vi.fn(),
}));

const nativeHomes = vi.hoisted(() => new Map<string, Readonly<{ backingDirectory: string; uid: number; gid: number }>>());
// Only native filesystem ownership is substituted; member setup/admission and launch selection remain real.
vi.mock('node:fs/promises', async importOriginal => {
    const actual = await importOriginal<typeof import('node:fs/promises')>();
    return { ...actual,
        lstat: async (path: Parameters<typeof actual.lstat>[0]) => {
            const home = nativeHomes.get(String(path));
            return home ? Object.assign(await actual.lstat(home.backingDirectory), { uid: home.uid, gid: home.gid, mode: 0o40700 }) : actual.lstat(path);
        },
        realpath: async (path: Parameters<typeof actual.realpath>[0]) => nativeHomes.has(String(path)) ? String(path) : actual.realpath(path),
    };
});
afterEach(() => nativeHomes.clear());

describe('connected-service quota spawn preflight', () => {
    it.each([false, true])('applies the foreground requested-model entitlement before materialization (member %s)', async memberLaunch => {
        await withRealForegroundAdmissionFixture({}, async fixture => {
            const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
            const group = QualifiedConnectedAccountGroupV4Schema.parse({ v: 1, ref: { service, groupId: 'pool' },
                incarnation: 'pool-row', displayName: 'Pool', policy: { autoSwitch: true },
                activeConnectedAccountId: 'primary', generation: 7, runtimeStateRevision: 0, state: {}, createdAt: 1, updatedAt: 1,
                members: [{ v: 1, connectedAccountId: 'primary', priority: 1, enabled: true,
                    state: { modelUnavailableUntilMsByModelId: { 'requested-model': Date.now() + 60_000 } }, createdAt: 1, updatedAt: 1 }] });
            const accounts = QualifiedConnectedAccountListResponseV4Schema.parse({ service, accounts: [{
                ref: { service, accountId: 'primary' }, status: 'connected', authenticationModeId: 'oauth',
                revisionSemantics: 'revisioned', credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
                configurationReady: true, configurationRevision: null, scopes: [],
            }] });
            const readCredential = vi.fn(async (): Promise<never> => { throw new Error('unexpected-credential-http'); });
            const api = { getAccountEncryptionMode: async () => 'plain', getConnectedServiceCredentialPlain: readCredential } as unknown as ApiClient;
            const { owner } = createForegroundPurposeOwnerFixture({ service, consumer: { pluginId: 'happier.agent.codex', localId: 'codex' },
                materializeAccount: readCredential });
            const member = memberLaunch ? createAgentIsolationMemberPreparationBoundary({
                activeServerDir: fixture.home, requesterIdentity: { kind: 'isolated', separationRequired: true,
                    homeServerIdentityId: 'canonical-home', requester: { serverId: 'home', accountId: 'member',
                        machineId: 'machine-1', installationId: 'installation' } },
                custodianAccountId: 'owner', encryptionMode: 'plain', uid: 2401,
            }) : null;
            if (member) {
                nativeHomes.set(member.filesystemHome.path, member.filesystemHome);
                expect(await member.prepare()).toMatchObject({ kind: 'ready' });
            }
            let refusalCode: unknown;
            let connectedOwnerReached = false;
            const prepared = await fixture.prepare({ ...(member ? { runtimeDescriptorV1: { v: 1 as const, agentId: 'codex', agent: {} } } : {}),
                selection: { v: 1, ref: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'requested-model' }, updatedAt: Date.now() },
                connectedServices: { v: 2, bindingsByServiceId: { 'happier.agent.codex/openai-codex': {
                    source: 'connected', selection: 'group', groupId: 'pool' } } } }, {
                activateSessionPurposeBindings: owner.activateSessionPurposeBindings,
                ...(member ? { connectedServicesMaterializationBaseDir: join(fixture.directory, 'materialized'),
                    prepareAgentIsolationMember: async () => {
                        const preparation = await member.prepare();
                        if (preparation.kind !== 'ready') throw new Error('Canonical member preparation refused');
                        return { kind: 'member', snapshot: undefined, requesterIdentity: { kind: 'isolated', separationRequired: true, homeServerIdentityId: 'canonical-home', requester: { serverId: 'home', accountId: 'member', machineId: 'machine-1', installationId: 'installation' } }, identity: preparation.identity };
                    } } : {}),
                resolveConnectedServiceAuthForSpawn: async input => {
                    connectedOwnerReached = true;
                    try { return await resolveConnectedServiceAuthForLaunch({ ...input, credentials: { token: 'synthetic-foreground', encryption: null },
                        api, qualifiedConnectedAccountApi: { readGroup: async () => group, listAccounts: async () => accounts },
                        activeServerDir: fixture.home, baseDir: join(fixture.directory, 'materialized') }, async () => null);
                    } catch (error) { refusalCode = error && typeof error === 'object' && 'code' in error ? error.code : null; throw error; }
                },
                resolveDaemonSpawnHooks: async agentId => await (await fixture.runtime.registry.acquireAgentCatalogEntry?.(agentId))?.getDaemonSpawnHooks?.() ?? null,
            });
            expect(prepared.ok).toBe(false);
            expect(connectedOwnerReached, prepared.ok ? 'admitted without group owner' : prepared.error.code).toBe(true);
            expect(refusalCode).toBe('connected_service_run_model_unavailable');
            expect(readCredential).not.toHaveBeenCalled();
            // A native model is a valid foreground selection, not a Provider refusal.
            const native = await fixture.prepare({ sessionId: 'native-model-session', attemptId: 'native-model-attempt',
                selection: { v: 1, ref: { agentTargetKey: 'agent:happier.agent.codex/codex',
                    providerConnectionId: null, modelId: 'requested-model' }, updatedAt: Date.now() } });
            expect(native.ok).toBe(true);
        });
    });
    it.each([
        { meterModel: null, blockedModel: null, code: 'no_eligible_member', refusal: 'no_eligible_member', factoryAvailable: true },
        { meterModel: null, blockedModel: null, code: 'no_eligible_member', refusal: 'usage_limit', factoryAvailable: true },
        { meterModel: 'requested-model', blockedModel: null, code: 'no_eligible_member', refusal: 'usage_limit', factoryAvailable: true },
        { meterModel: 'other-model', blockedModel: 'requested-model', code: 'connected_service_run_model_unavailable', refusal: 'connected_service_run_model_unavailable', factoryAvailable: true },
        { meterModel: null, blockedModel: null, code: 'resolution_unavailable', refusal: 'connected_service_auth_group_authority_resolution_unavailable', factoryAvailable: false },
    ])('checks quota and entitlement for a short-lived inactive Session control ($refusal, meter $meterModel, entitlement $blockedModel, factory $factoryAvailable)', async ({ meterModel, blockedModel, code, refusal, factoryAvailable }) => {
        const directory = await mkdtemp(join(tmpdir(), 'daemon-launch-quota-'));
        const runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
            runtimeOptions: { pluginIds: ['happier.agent.codex'] } });
        const credentials = { token: 'synthetic-launch-account', encryption: null };
        const control = await createRequesterSessionControlRuntimeFixture({ happyHomeDir: directory,
            activeServerDir: directory, serverId: 'home', serverHttpBaseUrl: 'http://127.0.0.1:1',
            machineId: 'machine', custodianAccountId: 'owner', credentials,
            connectedServicesMaterializationBaseDir: join(directory, 'materialized'),
            registry: new ConnectedServiceRuntimeRegistry(), trackedSessions: new Map(), getRequester: () => null,
            resolveQualifiedConnectedAccountV4Support: () => 'advertised' });
        try {
            const now = Date.now();
            const emptyPool = refusal === 'no_eligible_member';
            const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
            const group = QualifiedConnectedAccountGroupV4Schema.parse({ v: 1, ref: { service, groupId: 'pool' },
                incarnation: 'pool-row', displayName: 'Pool', policy: { autoSwitch: true, preTurnProbeMode: 'never' },
                activeConnectedAccountId: emptyPool ? null : 'primary', generation: 7, runtimeStateRevision: 0, state: {}, createdAt: 1, updatedAt: 1,
                members: emptyPool ? [] : [{ v: 1, connectedAccountId: 'primary', priority: 1, enabled: true,
                    state: blockedModel ? { modelUnavailableUntilMsByModelId: { [blockedModel]: now + 60_000 } } : {},
                    createdAt: 1, updatedAt: 1 }] });
            const accounts = QualifiedConnectedAccountListResponseV4Schema.parse({ service, accounts: [{
                ref: { service, accountId: 'primary' }, status: 'connected', authenticationModeId: 'oauth',
                revisionSemantics: 'revisioned', credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
                configurationReady: true, configurationRevision: null, scopes: [],
            }] });
            const store = createProviderAccountUsageStore();
            const recordKey = { providerId: 'openai', accountSubjectId: 'primary', subjectKind: 'account' as const, quotaScope: 'account' as const };
            store.recordSnapshot({ v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey,
                providerId: 'openai', accountSubject: { kind: 'providerSubject', id: 'primary' },
                observedAtMs: now, fetchedAtMs: now, staleAfterMs: 60_000, source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data',
                meters: [{ meterId: 'allowance', label: 'Allowance', used: 100, limit: 100, unit: 'unknown', remainingPct: 0,
                    utilizationPct: 100, resetsAt: now + 60_000, status: 'ok', modelId: meterModel,
                    limitScope: meterModel ? 'model' : 'account', details: {} }] },
            { sources: [{ serviceId: 'happier.agent.codex/openai-codex', profileId: 'primary', bindingKind: 'group_member', groupId: 'pool', groupGeneration: 7 }] });
            // Only Home HTTP is substituted. An admitted launch must refuse before secret acquisition or pool writes.
            const readCredential = vi.fn(async () => { throw new Error('unexpected-credential-http'); });
            const api = { getAccountEncryptionMode: async () => 'plain', getConnectedServiceCredentialPlain: readCredential } as unknown as ApiClient;
            const forbiddenMutation = vi.fn(async (): Promise<never> => { throw new Error('unexpected-pool-http-write'); });
            const qualifiedApi = { readGroup: async () => group, listAccounts: async () => accounts,
                setActiveAccount: forbiddenMutation, updateRuntimeState: forbiddenMutation };
            const createCoordinator: ConnectedServiceLaunchAuthGroupCoordinatorFactory = async selection =>
                createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator({ token: credentials.token,
                    api: qualifiedApi, nowMs: () => now, accountUsageStore: store, applyGeneration: selection.applyGeneration });
            expect(await control.runtime.connectedServiceAuthGroupPreTurnSwitchCoordinator.switchBeforeTurn({
                sessionId: 'committed-untracked-session', serviceId: 'happier.agent.codex/openai-codex',
                groupId: 'pool', reason: 'usage_limit',
            })).toEqual({ status: 'session_not_found' });
            const connectedServices = { v: 2 as const, bindingsByServiceId: {
                'happier.agent.codex/openai-codex': { source: 'connected' as const, selection: 'group' as const, groupId: 'pool' },
            } };
            await expect(resolveConnectedServiceAuthForLaunch({ agentId: 'codex', connectedServicesBindingsRaw: connectedServices,
                materializationKey: 'detached', activeServerDir: directory, baseDir: join(directory, 'materialized'),
                credentials, api, qualifiedConnectedAccountApi: qualifiedApi, accountUsageStore: store, nowMs: () => now,
                modelId: 'requested-model', resolveQualifiedPurposeBindingSnapshot: bindings =>
                    resolveQualifiedPurposeBindingSnapshotForAgentSpawn({ agentId: 'codex', bindings, contributions: runtime.registry.contributes }),
            }, createCoordinator)).rejects.toMatchObject({ code: factoryAvailable ? code : 'no_eligible_member' });
            const request = { options: { directory, connectedServices,
                connectedServiceMaterializationIdentityV1: { v: 1 as const, id: 'committed-session-material', createdAt: now },
                modelSelection: { v: 1 as const, ref: { agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'requested-model', providerConnectionId: null }, updatedAt: now } },
                normalizedExistingSessionId: 'committed-untracked-session', requestedSessionId: 'committed-untracked-session', effectiveResume: '',
                catalogAgentId: 'codex' as const, credentials, api, activeServerDir: directory,
                connectedServicesMaterializationBaseDir: join(directory, 'materialized'), connectedServiceRefreshCoordinator: null,
                processEnv: {}, pluginRuntimeRegistry: runtime.registry, qualifiedConnectedAccountApi: qualifiedApi,
                providerAccountUsageStore: store,
                createConnectedServiceLaunchAuthGroupCoordinator: factoryAvailable ? createCoordinator : undefined };
            const prepared = await prepareDaemonConnectedServices({ ...request, inactiveSessionControl: true });
            expect(prepared).toMatchObject({ ok: false, result: { errorCode: 'SPAWN_VALIDATION_FAILED', errorDetail: { code: refusal } } });
            if (refusal === 'usage_limit') {
                if (prepared.ok) throw new Error('Expected pool refusal');
                const response = SpawnSessionControlErrorResponseSchema.parse(projectSpawnSessionControlErrorResponse(prepared.result));
                const result = SessionSpawnNewResultV1Schema.parse(projectSessionSpawnFailure({
                    errorCode: response.errorCode!, errorMessage: response.error, errorDetail: response.errorDetail,
                }));
                expect(result).toMatchObject({ type: 'error', code: 'spawn_failed', retryable: true,
                    launchError: { code: 'usage_limit', failureCause: { code: 'usage_limit', phase: 'client_start',
                        failureReason: 'usage_limit', resetAtMs: now + 60_000 }, connectedAccountPool: {
                        serviceId: 'happier.agent.codex/openai-codex',
                        excluded: [{ profileId: 'primary', reason: 'quota_exhausted' }],
                    } } });
            }
            if (emptyPool || (refusal === 'usage_limit' && !meterModel)) {
                const expected = { code: refusal, message: emptyPool
                    ? 'This pool has no account that can be used. Add or reconnect an account in it, then try again.'
                    : 'The selected pool has reached its usage limits.' };
                const { options, ...dependencies } = request;
                const spawnSession = async (launchOptions: SpawnSessionOptions) => {
                    // This is the managed Provider launch path, which requires usable quota.
                    const launch = await prepareDaemonConnectedServices({ ...dependencies, options: launchOptions,
                        normalizedExistingSessionId: '', requestedSessionId: '',
                        managedPurpose: { agentConnectedServices: ConnectedServiceBindingsV2IngressSchema.parse(launchOptions.connectedServices) },
                    });
                    if (launch.ok) throw new Error('Pool refusal must precede process launch');
                    return launch.result;
                };
                expect(await spawnSession(options)).toMatchObject({ type: 'error', errorDetail: expected });
                const descriptor = { v: 1 as const, agentId: 'codex', agent: { providerSessionId: 'provider-parent' } };
                const metadata = projectCurrentAgentSessionView({ runtimeDescriptorV1: descriptor, connectedServices }, {
                    agentId: 'codex', runtimeDescriptor: descriptor,
                    nativeResumeIdentity: { v: 1, vendorResumeId: 'provider-parent' },
                });
                const backendTargetV2 = { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' } as const;
                expect(await attemptNativeForkOpen({ credentials, parentSessionId: 'parent', parentMetadata: metadata,
                    directory, forkPoint: { type: 'latest' }, effectiveCutoffSeqInclusive: 9, spawnNonce: 'native-fork',
                    forkBackendResolution: { ok: true, catalogAgentId: 'codex', agentHintAgentId: 'codex',
                        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                        backendTargetV2, backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
                        replayFlavor: 'codex', metadataOverlay: {} },
                    inheritedForkOverrides: resolveForkInheritedOverridesFromMetadata(metadata, backendTargetV2),
                    spawnSession, stopSession: vi.fn(),
                })).toMatchObject({ ok: false, errorDetail: expected });
            }
            expect(readCredential).not.toHaveBeenCalled();
            expect(forbiddenMutation).not.toHaveBeenCalled();
        } finally { await control.dispose(); await runtime.dispose(); await rm(directory, { recursive: true, force: true }); }
    });
    it.each([
        ...(['new Session', 'Session resume', 'Run', 'terminal'] as const).flatMap(start =>
            (['unreadable', 'empty'] as const).map(usage => ({ start, usage }))),
        { start: 'new Session', usage: 'mixed' } as const,
        { start: 'guest birth', usage: 'empty' } as const,
        { start: 'queued message after restart', usage: 'empty' } as const,
    ])('only Session launches use the current account of a known-empty pool ($start, usage $usage)', async ({ start, usage }) => {
        await withRealForegroundAdmissionFixture({}, async fixture => {
            const now = Date.now();
            const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
            const serviceId = 'happier.agent.codex/openai-codex';
            const accountIds = ['primary', 'backup'];
            let group = QualifiedConnectedAccountGroupV4Schema.parse({ v: 1, ref: { service, groupId: 'pool' },
                incarnation: 'pool-row', displayName: 'Pool', policy: { autoSwitch: true, preTurnProbeMode: 'when_stale' },
                activeConnectedAccountId: 'primary', generation: 7, runtimeStateRevision: 0, state: {}, createdAt: 1, updatedAt: 1,
                members: accountIds.map((connectedAccountId, priority) => ({ v: 1, connectedAccountId, priority, enabled: true,
                    state: {}, createdAt: 1, updatedAt: 1 })) });
            const accounts = QualifiedConnectedAccountListResponseV4Schema.parse({ service, accounts: accountIds.map(accountId => ({
                ref: { service, accountId },
                status: usage === 'mixed' && accountId === 'backup' ? 'needs_reauth' : 'connected',
                authenticationModeId: 'oauth',
                revisionSemantics: 'revisioned', credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
                configurationReady: true, configurationRevision: null, scopes: [],
            })) });
            const store = createProviderAccountUsageStore();
            const resetAtMs = now + 60_000;
            const recordAllowance = (accountId: string, observedAtMs: number, remainingPct: number, resetsAt: number) => {
                const recordKey = { providerId: 'openai', accountSubjectId: accountId, subjectKind: 'account' as const, quotaScope: 'account' as const };
                store.recordSnapshot({ v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey,
                    providerId: 'openai', accountSubject: { kind: 'providerSubject', id: accountId },
                    observedAtMs, fetchedAtMs: observedAtMs, staleAfterMs: 60_000, source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data',
                    meters: [{ meterId: 'allowance', label: 'Allowance', used: 100 - remainingPct, limit: 100, unit: 'unknown', remainingPct,
                        utilizationPct: 100 - remainingPct, resetsAt, status: 'ok', modelId: null, limitScope: 'account', details: {} }] },
                { sources: [{ serviceId, profileId: accountId, bindingKind: 'group_member', groupId: 'pool', groupGeneration: 7 }] });
            };
            if (usage !== 'unreadable') for (const accountId of accountIds) recordAllowance(accountId, now, 0, resetAtMs);
            // Only the Home is substituted. Opening an account's sign-in shows which account the launch goes on with.
            const signInsOpened: string[] = [];
            const { owner } = createForegroundPurposeOwnerFixture({ service, consumer: { pluginId: 'happier.agent.codex', localId: 'codex' },
                resolveTarget: async target => target.kind === 'group' ? { displayName: 'Pool',
                    account: { service, accountId: group.activeConnectedAccountId! },
                    group: { groupId: 'pool', generation: group.generation } }
                    : target.kind === 'account' ? { displayName: target.account.accountId, account: target.account } : null,
                materializeAccount: async ({ account, request }) => {
                    signInsOpened.push(account.accountId);
                    if (request.kind !== 'files') throw new Error('Expected native Codex sign-in files');
                    return { kind: 'files', files: { 'auth.json': Buffer.from(JSON.stringify({ tokens: {
                        access_token: 'fixture-access-' + account.accountId, refresh_token: 'fixture-refresh',
                        id_token: 'fixture-id', account_id: account.accountId,
                    } })) } };
                } });
            const readCredential = async (): Promise<never> => { throw new Error('unexpected-credential-http'); };
            const api = { getAccountEncryptionMode: async () => 'plain', getConnectedServiceCredentialPlain: readCredential } as unknown as ApiClient;
            const unexpectedWrite = async (): Promise<never> => { throw new Error('unexpected-pool-http-write'); };
            const qualifiedApi = { readGroup: async () => group, listAccounts: async () => accounts,
                setActiveAccount: unexpectedWrite, updateRuntimeState: unexpectedWrite };
            const credentials = { token: start === 'guest birth' ? 'synthetic-guest-account' : 'synthetic-computer-owner', encryption: null };
            // Without a usage runtime the real reader can't obtain a reading.
            const quotas = new ConnectedServiceQuotasCoordinator({ api, credentials, accountUsageStore: store,
                now: () => now, randomBytes: length => new Uint8Array(length) });
            onTestFinished(() => quotas.disposeInBandQuotaPersistence());
            const createCoordinator: ConnectedServiceLaunchAuthGroupCoordinatorFactory = async selection =>
                createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator({ token: credentials.token,
                    api: qualifiedApi, nowMs: () => now, accountUsageStore: store, applyGeneration: selection.applyGeneration,
                    probeQuotaSnapshotsForGroup: request => quotas.probeGroupQuotaSnapshots({ ...request, serviceId }) });
            const connectedServices = { v: 2 as const, bindingsByServiceId: {
                [serviceId]: { source: 'connected' as const, selection: 'group' as const, groupId: 'pool' } } };
            const baseDir = join(fixture.directory, 'materialized');
            const launchFacts = { credentials, api, qualifiedConnectedAccountApi: qualifiedApi, accountUsageStore: store,
                connectedAccountsOwner: owner, activeServerDir: fixture.home, baseDir, nowMs: () => now };
            let refusal: unknown;
            if (start === 'Run') {
                await resolveConnectedServiceAuthForLaunch({ ...launchFacts, agentId: 'codex', connectedServicesBindingsRaw: connectedServices,
                    materializationKey: 'detached', resolveQualifiedPurposeBindingSnapshot: bindings =>
                        resolveQualifiedPurposeBindingSnapshotForAgentSpawn({ agentId: 'codex', bindings,
                            contributions: fixture.runtime.registry.contributes }),
                    activateQualifiedPurposeBindings: snapshot => owner.activatePurposeBindings({
                        subject: { kind: 'execution_run', runId: 'pool-run', runnerPid: process.pid, agentId: 'codex', isCurrent: () => true },
                        purposes: snapshot.purposes, bindings: snapshot.bindings }),
                }, createCoordinator).catch((error: unknown) => { refusal = error; });
            } else if (start === 'terminal') {
                await fixture.prepare({ connectedServices }, {
                    activatePurposeBindings: owner.activatePurposeBindings,
                    activateSessionPurposeBindings: owner.activateSessionPurposeBindings,
                    resolveConnectedServiceAuthForSpawn: async input => {
                        try { return await resolveConnectedServiceAuthForLaunch({ ...input, ...launchFacts }, createCoordinator); }
                        catch (error) { refusal = error; throw error; }
                    },
                    resolveDaemonSpawnHooks: async agentId => await (await fixture.runtime.registry.acquireAgentCatalogEntry?.(agentId))?.getDaemonSpawnHooks?.() ?? null,
                });
            } else {
                const materializationIdentity = { v: 1 as const, id: 'pool-session-material', createdAt: now };
                const launch = async (options: SpawnSessionOptions) => {
                    const admission = start === 'guest birth' ? await admitDaemonConnectedServices({
                        options, ownMachine: false, catalogAgentId: 'codex', credentials, api, connectedServiceRefreshCoordinator: null,
                        pluginRuntimeRegistry: fixture.runtime.registry, qualifiedConnectedAccountApi: qualifiedApi,
                        providerAccountUsageStore: store, createConnectedServiceLaunchAuthGroupCoordinator: createCoordinator,
                    }) : null;
                    if (admission?.ok === false) return admission;
                    return await prepareDaemonConnectedServices({
                        options: admission?.options ?? options,
                        birthAccountAdmission: admission?.admission,
                        ownMachine: start === 'guest birth' ? false : undefined,
                        normalizedExistingSessionId: options.existingSessionId ?? '',
                        requestedSessionId: 'pool-session', effectiveResume: options.resume ?? '',
                        catalogAgentId: 'codex', credentials, api, activeServerDir: fixture.home,
                        connectedServicesMaterializationBaseDir: baseDir, connectedServiceRefreshCoordinator: null,
                        processEnv: {}, pluginRuntimeRegistry: fixture.runtime.registry, qualifiedConnectedAccountApi: qualifiedApi,
                        providerAccountUsageStore: store, createConnectedServiceLaunchAuthGroupCoordinator: createCoordinator,
                        connectedAccountsOwner: owner, activatePurposeBindings: owner.activatePurposeBindings,
                    });
                };
                let prepared: Awaited<ReturnType<typeof launch>>;
                if (start === 'queued message after restart') {
                    // A fresh daemon sees only the Home's sleeping Session and its one waiting message.
                    const requestId = 'waiting-input';
                    vi.mocked(fetchAccountEncryptionCurrentness).mockResolvedValue({
                        mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
                    });
                    vi.mocked(fetchSessionByIdCompat).mockResolvedValue({
                        id: 'pool-session', seq: 12, createdAt: 1, updatedAt: 1, active: false, activeAt: 1,
                        encryptionMode: 'plain', metadata: JSON.stringify({
                            machineId: 'machine-1', path: fixture.directory, flavor: 'codex', codexSessionId: 'native-session',
                            backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
                            connectedServices, connectedServiceMaterializationIdentityV1: materializationIdentity,
                        }),
                        metadataVersion: 1, agentState: null, agentStateVersion: 0, pendingCount: 1, pendingVersion: 9,
                        pendingActivationAuthorization: { requestId, requestedAt: now, status: 'waiting' },
                        dataEncryptionKey: null, machineId: 'machine-1', path: fixture.directory,
                    });
                    vi.mocked(readPendingQueueV2ActivationEligibilityFromServer).mockResolvedValue('eligible');
                    vi.mocked(readPendingQueueV2ActivationCandidateFromServer).mockResolvedValue({
                        status: 'eligible', authorAccountId: null, content: null,
                        requestedAction: { v: 1, kind: 'send_now' }, startAskedByOwner: false, sentWithLimitedAccess: false,
                    });
                    const starts: Awaited<ReturnType<typeof launch>>[] = [];
                    const activation = await activatePendingInactiveSession({
                        credentials, machineId: 'machine-1', sessionId: 'pool-session', requestId, pendingVersion: 9,
                        spawnSessionForInternalResume: async (options, demand) => {
                            expect(demand?.requestId).toBe(requestId);
                            expect(options.connectedServices).toEqual(connectedServices);
                            const result = await launch(options);
                            starts.push(result);
                            return result.ok ? { type: 'success', sessionId: 'pool-session' } : result.result;
                        },
                    });
                    expect(activation).toEqual({ status: 'activated' });
                    expect(reportPendingSessionActivationFailure).not.toHaveBeenCalled();
                    expect(starts).toHaveLength(1);
                    prepared = starts[0]!;
                } else {
                    prepared = await launch({
                        directory: fixture.directory, connectedServices, connectedServiceMaterializationIdentityV1: materializationIdentity,
                        ...(start === 'Session resume' ? { existingSessionId: 'pool-session' } : {}),
                    });
                }
                if (usage === 'mixed') {
                    expect(prepared).toMatchObject({ ok: false, result: { errorCode: 'SPAWN_VALIDATION_FAILED' } });
                    expect(signInsOpened).toEqual([]);
                    return;
                }
                if (!prepared?.ok) throw new Error('Expected the Session to start: ' + JSON.stringify(prepared ?? refusal));
                const auth = prepared.auth;
                onTestFinished(async () => {
                    await auth?.materializationPurposeLease?.dispose();
                    await auth?.cleanupOnExit?.();
                });
                const selection = auth && readConnectedServiceChildSelectionsFromEnv(auth.env)?.get(serviceId);
                expect(selection).toMatchObject({ kind: 'group', groupId: 'pool', activeProfileId: 'primary' });
                if (usage === 'empty' && start !== 'guest birth') {
                    // The newly started runner uses the admitted account. This is the provider's first reply.
                    const wireFailure = { error: { code: 'usage_limit_reached', resetsAtMs: resetAtMs } };
                    if (selection?.kind !== 'group') {
                        throw new Error('Expected the runner to use the admitted pool');
                    }
                    const failure = classifyCodexConnectedServiceAuthFailure({ error: wireFailure, providerErrorPath: true,
                        serviceId, profileId: selection.activeProfileId ?? null, groupId: selection.groupId, nowMs: now });
                    const runtimeIssue = classifyPrimarySessionRuntimeIssue({ provider: 'codex', cause: 'status_error',
                        occurredAt: now, error: Object.assign(new Error('Usage limit reached'), { runtimeAuthClassification: failure }) });
                    // These are the ordinary limit card's issue reason and reset, from the vendor reply.
                    expect(runtimeIssue).toMatchObject({ source: 'usage_limit', usageLimit: {
                        limitCategory: 'usage_limit', resetAtMs, connectedService: { serviceId, groupId: 'pool', profileId: 'primary' },
                    } });
                    if (!failure || failure.kind !== 'usage_limit' || !failure.profileId) throw new Error('Expected the pool refusal');
                    const sessionId = 'pool-session';
                    const inputLocalId = 'waiting-input';
                    const delivered: Array<{ profileId: string; inputLocalId: string }> = [];
                    const runtimeApi: NonNullable<Parameters<typeof createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator>[0]['api']> = {
                        ...qualifiedApi,
                        updateRuntimeState: async ({ patch }) => {
                            const { memberStates } = QualifiedConnectedAccountGroupRuntimeStatePatchV4Schema.parse(patch).runtimeState;
                            group = { ...group, runtimeStateRevision: group.runtimeStateRevision + 1,
                                members: group.members.map(member => {
                                    if (!isOwnedQualifiedConnectedAccountGroupMemberV4(member)) return member;
                                    const change = memberStates.find(change =>
                                        'connectedAccountId' in change && change.connectedAccountId === member.connectedAccountId);
                                    return change ? { ...member, state: change.state } : member;
                                }) };
                            return group;
                        },
                    };
                    vi.useFakeTimers({ now, toFake: ['Date', 'setTimeout', 'clearTimeout'] });
                    const recoveryCoordinator = createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator({
                        token: credentials.token, api: runtimeApi, nowMs: Date.now, accountUsageStore: store,
                        applyGeneration: async () => ({ ok: true, mode: 'hot_apply' }),
                    });
                    const switchAfterRefusal = (classification: ConnectedServiceRuntimeFailureClassification, retry: boolean) => recoveryCoordinator.switchAfterClassifiedFailure({
                        serviceId: service, groupId: 'pool', sessionId, reason: classification.kind,
                        observedProfileId: classification.profileId, resetsAtMs: classification.resetsAtMs,
                        quotaScope: classification.quotaScope, limitCategory: classification.limitCategory,
                        providerLimitId: classification.providerLimitId, allowCurrentProfileRetry: retry,
                        usageLimitRecoveryStartedAtMs: classification.usageLimitRecoveryStartedAtMs,
                        replayedFailureObservedAtMs: classification.replayedFailureObservedAtMs,
                    });
                    const makeScheduler = () => createRuntimeAuthRecoverySchedulerForDaemon({
                        activeServerDir: fixture.directory, nowMs: Date.now,
                        recover: async ({ classification }) => {
                            const result = await switchAfterRefusal(classification, true);
                            if ((result.status === 'switched' || result.status === 'observed_generation') && result.activeProfileId) {
                                // The runner sends the interrupted input on the adopted account at the model transport boundary.
                                delivered.push({ profileId: result.activeProfileId, inputLocalId });
                            }
                            return { status: 'switch_attempted', result };
                        },
                    });
                    let scheduler = makeScheduler();
                    try {
                        const intake = await scheduler.beginClassifiedFailure({
                            reportId: 'runtime-auth-report:waiting-input', sessionId, classification: failure, inputLocalId,
                        });
                        if (intake.status !== 'scheduled') throw new Error('Expected recovery to own the refused input');
                        const result = await switchAfterRefusal(failure, false);
                        expect(result).toMatchObject({ status: 'no_eligible_member', groupExhausted: true });
                        const wait = await scheduler.settleResultByKey({ sessionId, serviceId, profileId: failure.profileId,
                            groupId: 'pool', expectedAttemptId: intake.attemptId, classificationFailureKind: 'usage_limit',
                            classificationResetsAtMs: resetAtMs, result: { status: 'switch_attempted', result },
                        });
                        expect(wait && buildRuntimeAuthUsageLimitRecoveryProjection(wait)).toMatchObject({
                            status: 'waiting', resetAtMs, nextCheckAtMs: resetAtMs,
                        });
                        if (start === 'queued message after restart') {
                            scheduler.dispose();
                            scheduler = makeScheduler();
                            scheduler.hydrate();
                        }
                        vi.setSystemTime(resetAtMs - 1);
                        await scheduler.wake({ sessionId, reason: 'timer' });
                        expect(delivered).toEqual([]);
                        vi.setSystemTime(resetAtMs);
                        recordAllowance('primary', resetAtMs, 100, resetAtMs + 60_000);
                        const wake = await scheduler.wake({ sessionId, reason: 'timer' });
                        expect(delivered, JSON.stringify(wake)).toEqual([{ profileId: 'primary', inputLocalId }]);
                        vi.setSystemTime(resetAtMs + 120_000);
                        await scheduler.wake({ sessionId, reason: 'timer' });
                        expect(delivered).toHaveLength(1);
                    } finally {
                        scheduler.dispose();
                        vi.useRealTimers();
                    }
                }
            }
            if (usage === 'empty' && (start === 'Run' || start === 'terminal')) {
                expect(signInsOpened).toEqual([]);
                expect(refusal).toMatchObject({ code: 'no_eligible_member', retryAtMs: now + 60_000 });
            } else {
                expect(signInsOpened, refusal instanceof Error ? refusal.message : JSON.stringify(refusal)).toEqual(['primary']);
            }
        });
    });
});
