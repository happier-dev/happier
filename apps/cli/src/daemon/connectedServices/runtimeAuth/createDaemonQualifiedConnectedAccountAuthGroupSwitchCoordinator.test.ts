import '@/testkit/async/mockNodeTimers';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildConnectedServiceCredentialRecord } from '@happier-dev/protocol/connect/build-connected-service-credential-record';
import { AgentRuntimeJsonValueSchema } from '@happier-dev/plugin-sdk/agents/runtime';
import type { ProtocolJsonValue } from '@happier-dev/plugin-sdk/protocol';
import { createAcpSessionRuntimeContextFixture } from '@/agent/acp/testkit/runtimeContextFixture';
import { createPublicAcpRuntimeProtocols } from '@/agent/acp/runtime/publicSession/createPublicAcpRuntimeProtocols';
import { readAgentCatalogSnapshot } from '@/agent/catalog/snapshot';
import { createNativeAgentSessionOperations } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession';
import { runSessionLoopLifecycle } from '@/agent/runtime/session/loop/lifecycle';
import { createLifecycleParams } from '@/agent/runtime/session/loop/lifecycle.testkit';
import * as daemonControl from '@/daemon/controlClient';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { installEmptyProjectAccountRowsHttpBoundary } from '@/testkit/http/projectAccountRows';
import { createCodexAppServerRuntime } from '../../../../../../packages/plugins/codex/src/agent/runtime/appServer/runtime';
import { createCodexNativeAppServerSessionRuntime } from '../../../../../../packages/plugins/codex/src/agent/runtime/appServer/native';
import { sanitizeConnectedServiceRuntimeFailureClassification } from './sanitizeConnectedServiceRuntimeFailureClassification';
import {
    QualifiedConnectedAccountGroupV4Schema,
    QualifiedConnectedAccountGroupRefSchema,
    SPAWN_SESSION_ERROR_CODES,
    QualifiedConnectedAccountGroupActiveAccountV4Schema,
    QualifiedConnectedAccountGroupMemberMutationV4Schema,
    QualifiedConnectedAccountGroupMemberV4Schema,
    QualifiedConnectedAccountGroupRuntimeStatePatchV4Schema,
    buildProviderAccountUsageRecordId,
    buildQualifiedPluginContributionKey,
    QualifiedConnectedAccountListResponseV4Schema,
    type QualifiedConnectedAccountGroupV4,
    type QualifiedConnectedAccountServiceRef,
} from '@happier-dev/protocol';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { ConnectedServicePoolSelectionGetRequestV1Schema, ConnectedServicePoolSelectionGetResponseV1Schema } from '@happier-dev/protocol/connect/connectedServicePoolSelection';

import { isOwnedQualifiedConnectedAccountGroupMemberV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { parseQualifiedConnectedAccountV4StructuredQueryValue } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4QueryCodec';
import { QualifiedConnectedAccountGroupConflictError, readQualifiedConnectedAccountGroupV4 } from '@/api/client/qualifiedConnectedAccountApi';
import axios from '@/api/client/credentialAxios';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { applyConnectedAccountRequestAuthRecovery } from '../requestAuth/ConnectedAccountRequestAuthRecovery';
import { DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2 } from '../accountGroups/selection/selectConnectedServiceAuthGroupCandidate';
import { createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator, recordQualifiedPoolAccountUsageSuccess } from './createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator';
import { resolveContinuationResumePromptMode } from '../continuation/switchRecovery';
import { createProviderAccountUsageStore } from '../accountUsage/store';
import { normalizeAcquiredProviderAccountUsageSnapshot } from '../accountUsage/acquiredSnapshot';
import { recordProviderAccountUsageSnapshotForSession } from '../accountUsage/recordProviderAccountUsageSnapshotForSession';
import { canonicalizeAgentAccountUsageSnapshot } from '@/agent/runtime/registry/engineRegistry/nativeAgentAccountUsage';
import { recordClaudeRuntimeProviderAccountUsageSnapshot } from '../../../../../../packages/plugins/claude/src/agent/runtime/accountUsage';
import { parseClaudeSubscriptionUsageMeters } from '../../../../../../packages/plugins/claude/src/agent/auth/services/quota/subscriptionFetcher';
import { readQuotaRecoveryTrigger } from '../usageLimitRecovery/readQuotaRecoveryTrigger';
import { subscribeRuntimeAuthQuota, wakePoolWaitersAfterAccountUsageSuccess } from '../usageLimitRecovery/subscribeRuntimeAuthQuota';
import { readRuntimeAuthUsageLimitFailureAtMs, RuntimeAuthRecoveryScheduler } from './RuntimeAuthRecoveryScheduler';
import { createDaemonControlApp } from '@/daemon/controlServer';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { recoverConnectedServiceRuntimeFailure } from './handleConnectedServiceRuntimeAuthFailure';
import { ConnectedServiceTemporaryThrottleRetryScheduler } from './temporaryThrottleRetryScheduler';
import {
    authorizeConnectedServiceRuntimeAuthFailureSource,
    handleConnectedServiceRuntimeAuthFailureForSession,
} from './handleConnectedServiceRuntimeAuthFailureForSession';
import { checkRuntimeAuthUsageLimitRecovery } from './checkRuntimeAuthUsageLimitRecovery';
import { buildRuntimeAuthRecoveryAttemptTransitionLocalId, readRuntimeAuthRecoveryTranscriptLine } from './projection/connectedServiceRuntimeAuthRecoveryProjection';
import type { ConnectedServiceRuntimeFailureClassification } from './types';
import { acknowledgeConnectedServiceLaunchGeneration } from '../resolveConnectedServiceAuthForLaunch';
import { InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry } from '../accountGroups/switching/ConnectedServiceAuthGroupSwitchCoordinator';

const service = {
    pluginId: 'example.connected-accounts',
    localId: 'service/with/path',
} as const;
const primaryCredentialRevision = 'csr_aaaaaaaaaaaaaaaaaaaaaa';
const backupCredentialRevision = 'csr_bbbbbbbbbbbbbbbbbbbbbb';
const replacementCredentialRevision = 'csr_cccccccccccccccccccccc';

function group(input: Readonly<{
    activeConnectedAccountId: string;
    generation: number;
    runtimeStateRevision: number;
    includePrimary?: boolean;
}>): QualifiedConnectedAccountGroupV4 {
    return QualifiedConnectedAccountGroupV4Schema.parse({
        v: 1,
        ref: { service, groupId: 'fallbacks' },
        incarnation: 'qualified-group-row-fallbacks',
        displayName: 'Fallbacks',
        policy: {
            ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2,
            autoSwitch: true,
        },
        activeConnectedAccountId: input.activeConnectedAccountId,
        generation: input.generation,
        runtimeStateRevision: input.runtimeStateRevision,
        state: {},
        createdAt: 1,
        updatedAt: 1,
        members: [
            ...(input.includePrimary === false ? [] : [{
                v: 1,
                connectedAccountId: 'primary',
                priority: 10,
                enabled: true,
                state: {},
                createdAt: 1,
                updatedAt: 1,
            }]),
            {
                v: 1,
                connectedAccountId: 'backup',
                priority: 20,
                enabled: true,
                state: {},
                createdAt: 2,
                updatedAt: 2,
            },
        ],
    });
}

function accounts(
    input: Readonly<{
        accountService?: QualifiedConnectedAccountServiceRef;
        primaryRevision?: string;
        primaryConfigurationRevision?: string | null;
        includePrimary?: boolean;
    }> = {},
) {
    return QualifiedConnectedAccountListResponseV4Schema.parse({
        service,
        accounts: [
            ...(input.includePrimary === false ? [] : [{
                ref: {
                    service: input.accountService ?? service,
                    accountId: 'primary',
                },
                status: 'connected',
                authenticationModeId: 'oauth',
                revisionSemantics: 'revisioned',
                credentialRevision:
                    input.primaryRevision
                    ?? primaryCredentialRevision,
                configurationReady: true,
                configurationRevision:
                    input.primaryConfigurationRevision === undefined
                        ? 'configuration-primary'
                        : input.primaryConfigurationRevision,
                scopes: [],
            }]),
            {
                ref: {
                    service: input.accountService ?? service,
                    accountId: 'backup',
                },
                status: 'connected',
                authenticationModeId: 'oauth',
                revisionSemantics: 'revisioned',
                credentialRevision: backupCredentialRevision,
                configurationReady: true,
                configurationRevision: null,
                scopes: [],
            },
        ],
    });
}

function resolved() {
    return {
        account: { service, accountId: 'primary' },
        group: { groupId: 'fallbacks', generation: 7 },
        credentialRevision: primaryCredentialRevision,
    } as const;
}

function accountScopedUsageFailure() {
    return {
        class: 'quota',
        evidence: {
            limitCategory: 'usage_limit',
            quotaScope: 'account',
            evidenceSource: { kind: 'structured' },
        },
    } as const;
}

function createPoolWakeCoordinator({
    poolService, groupId, accountUsageStore, readGroup, writeGroup, probeQuotaSnapshotsForGroup, readHomeGroup, onListAccounts, onApply, listedAccounts,
}: Readonly<{
    poolService: QualifiedConnectedAccountServiceRef;
    groupId: string;
    accountUsageStore: ReturnType<typeof createProviderAccountUsageStore>;
    readGroup: () => QualifiedConnectedAccountGroupV4;
    writeGroup: (group: QualifiedConnectedAccountGroupV4) => void;
    readHomeGroup?: () => Promise<QualifiedConnectedAccountGroupV4>;
    onListAccounts?: () => void;
    onApply?: (sessionId: string | undefined, profileId: string | null, generation: number) => void | Promise<void>;
    listedAccounts?: ReturnType<typeof accounts>;
    probeQuotaSnapshotsForGroup?: Parameters<typeof createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator>[0]['probeQuotaSnapshotsForGroup'];
}>) {
    const serviceId = buildQualifiedPluginContributionKey(poolService);
    return createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator({
        token: 'server-token', nowMs: Date.now, accountUsageStore, probeQuotaSnapshotsForGroup,
        api: {
            readGroup: readHomeGroup ?? (async () => readGroup()),
            listAccounts: async () => {
                onListAccounts?.();
                return { ...(listedAccounts ?? accounts({ accountService: poolService })), service: poolService };
            },
            setActiveAccount: async ({ mutation }) => {
                if (!('connectedAccountId' in mutation)) throw new Error('Expected an owned account');
                const currentGroup = readGroup();
                const switched = { ...currentGroup, activeConnectedAccountId: mutation.connectedAccountId, generation: currentGroup.generation + 1 };
                writeGroup(switched);
                return switched;
            },
            updateRuntimeState: async ({ patch }) => {
                const { memberStates } = QualifiedConnectedAccountGroupRuntimeStatePatchV4Schema.parse(patch).runtimeState;
                const currentGroup = readGroup();
                const members = currentGroup.members.map(member => {
                    if (!isOwnedQualifiedConnectedAccountGroupMemberV4(member)) return member;
                    const change = memberStates.find(change =>
                        'connectedAccountId' in change && change.connectedAccountId === member.connectedAccountId);
                    return change ? { ...member, state: change.state } : member;
                });
                const updated = { ...currentGroup, members, runtimeStateRevision: currentGroup.runtimeStateRevision + 1 };
                writeGroup(updated);
                return updated;
            },
        },
        applyGeneration: async ({ sessionId, activeProfileId, generation }) => {
            await onApply?.(sessionId, activeProfileId, generation);
            return {
                ok: true, mode: 'hot_apply',
                materializedTargetByServiceId: activeProfileId ? {
                    [serviceId]: {
                        serviceId,
                        groupId,
                        profileId: activeProfileId,
                        generation,
                        credentialRevision: activeProfileId === 'primary' ? primaryCredentialRevision : backupCredentialRevision,
                    },
                } : {},
            };
        },
    });
}

describe('createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator', () => {
    it('retries a revisionless account refusal through the pool after a transient Home failure', async () => {
        const poolService = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
        const serviceId = buildQualifiedPluginContributionKey(poolService);
        const sessionId = 'revisionless-requeue';
        const groupId = 'fallbacks';
        const children = [{ trackingKey: legacyPidSessionTrackingKey(114), pid: 114,
            startedBy: 'daemon', happySessionId: sessionId }];
        const source = {
            getChildren: () => children,
            resolveRegisteredRuntimeAuthFailureSource: async () => ({
                serviceId, groupId, profileId: 'primary', generation: 7, credentialRevision: primaryCredentialRevision,
            }),
            // This runner has the registered binding but no independent provider identity proof.
            resolveCurrentRuntimeAuthFailureSource: async () => null,
        };
        let pool = { ...group({ activeConnectedAccountId: 'primary', generation: 7, runtimeStateRevision: 3 }),
            ref: { service: poolService, groupId } };
        let homeUnavailable = true;
        const moves: Array<string | null> = [];
        const coordinator = createPoolWakeCoordinator({
            poolService, groupId, accountUsageStore: createProviderAccountUsageStore(),
            readGroup: () => pool,
            readHomeGroup: async () => {
                if (homeUnavailable) throw Object.assign(new Error('Home unavailable'), { response: { status: 503 } });
                return pool;
            },
            writeGroup: next => {
                if (next.generation !== pool.generation) moves.push(next.activeConnectedAccountId);
                pool = next;
            },
        });
        const recover = (input: Pick<Parameters<typeof handleConnectedServiceRuntimeAuthFailureForSession>[0],
            'classification' | 'sourceAuthorization' | 'recoveryInvocationSource'>) =>
            handleConnectedServiceRuntimeAuthFailureForSession({
                ...input, ...source, sessionId,
                switchCoordinator: {
                    switchAfterClassifiedFailure: request => coordinator.switchAfterClassifiedFailure({ ...request, serviceId: poolService }),
                },
            });
        const scheduler = new RuntimeAuthRecoveryScheduler({
            nowMs: Date.now, baseBackoffMs: 200, maxBackoffMs: 400, recover,
        });
        const controlToken = 'fixture-control-token';
        const app = createDaemonControlApp({
            ...source, machineId: 'fixture-machine', controlToken,
            stopSession: async () => ({ status: 'not_found' }),
            spawnSession: async () => ({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED, errorMessage: 'unused' }),
            requestShutdown: () => {}, onHappySessionWebhook: () => {}, runtimeAuthRecoveryScheduler: scheduler,
            authorizeConnectedServiceRuntimeAuthFailure: input => authorizeConnectedServiceRuntimeAuthFailureSource({ ...input, ...source }),
            handleConnectedServiceRuntimeAuthFailure: recover,
        });
        try {
            const response = await app.inject({
                method: 'POST', url: '/connected-service-runtime-auth/failure',
                headers: { 'x-happier-daemon-token': controlToken },
                payload: { sessionId, classification: {
                    kind: 'usage_limit', limitCategory: 'quota', serviceId, groupId, profileId: 'primary',
                    resetsAtMs: null, retryAfterMs: 30_000, quotaScope: 'account', providerLimitId: 'weekly',
                    action: null, planType: null, rateLimits: null, source: 'structured_provider_error',
                } },
            });
            expect(response.statusCode).toBe(200);
            expect(response.json()).toMatchObject({ ok: true, result: { status: 'recovery_retry_scheduled' } });
            const waiting = scheduler.read(sessionId);
            expect(waiting).toMatchObject({
                status: 'waiting', failureReason: 'handler_transient_failure', lastErrorClassification: { statusCode: 503 },
            });
            expect(moves).toEqual([]);

            homeUnavailable = false;
            await vi.waitFor(() => {
                expect({ moves, recovery: scheduler.read(sessionId) }).toMatchObject({
                    moves: ['backup'], recovery: { status: 'resumed_awaiting_proof' },
                });
            }, { timeout: 2_000 });
            expect(scheduler.read(sessionId)).toMatchObject({
                status: 'resumed_awaiting_proof', pendingTargetProfileId: 'backup', nextRetryAtMs: null,
            });
        } finally {
            scheduler.dispose();
            await app.close();
        }
    });

    it.each(['vendor reset', 'retry after', 'no timing'] as const)(
      'doubles one account’s early-retry wait across Sessions with %s',
      async timing => {
        vi.useFakeTimers();
        onTestFinished(() => { vi.useRealTimers(); });
        vi.setSystemTime(1_000);
        const account = currentAccountRecovery.Codex;
        const serviceId = buildQualifiedPluginContributionKey(account.service);
        const groupId = 'fallbacks';
        let pool = group({ activeConnectedAccountId: 'primary', generation: 7, runtimeStateRevision: 3 });
        pool = { ...pool, ref: { service: account.service, groupId }, members: pool.members.slice(0, 1) };
        const store = createProviderAccountUsageStore();
        const coordinator = createPoolWakeCoordinator({ poolService: account.service, groupId, accountUsageStore: store,
            readGroup: () => pool, writeGroup: next => { pool = next; } });
        const key = { providerId: account.providerId, accountSubjectId: 'vendor-primary', subjectKind: 'account' as const,
            quotaScope: 'account' as const };
        const report = async (sessionId: string) => await handleConnectedServiceRuntimeAuthFailureForSession({
            getChildren: () => [{ trackingKey: legacyPidSessionTrackingKey(112), pid: 112, startedBy: 'daemon' as const,
                happySessionId: sessionId, spawnOptions: { directory: '/repo' } }],
            sessionId,
            classification: {
                kind: 'usage_limit', limitCategory: 'usage_limit', serviceId, groupId, profileId: 'primary',
                groupGeneration: pool.generation, expectedCredentialRevision: primaryCredentialRevision,
                sourceProviderAccountId: key.accountSubjectId, resetsAtMs: timing === 'vendor reset' ? 100_000_000 : null,
                retryAfterMs: timing === 'retry after' ? 30_000 : null, quotaScope: 'account', providerLimitId: account.meterId,
                action: null, planType: null, rateLimits: null, source: 'structured_provider_error',
                runtimeIssueFingerprint: `usage-limit:example:${sessionId}:${Date.now()}:no-reset`,
            },
            recoveryInvocationSource: 'daemon_report',
            resolveRegisteredRuntimeAuthFailureSource: async () => ({ serviceId, groupId, profileId: 'primary',
                generation: pool.generation, credentialRevision: primaryCredentialRevision }),
            switchCoordinator: { switchAfterClassifiedFailure: input => coordinator.switchAfterClassifiedFailure({ ...input, serviceId: account.service }) },
        });
        const observeHeadroom = (observedAtMs: number) => store.recordSnapshot({
            v: 1, recordId: buildProviderAccountUsageRecordId(key), recordKey: key,
            providerId: account.providerId, accountSubject: { kind: 'providerSubject', id: key.accountSubjectId },
            observedAtMs, fetchedAtMs: observedAtMs, staleAfterMs: 120_000,
            source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data',
            meters: [{ meterId: account.meterId, label: account.meterId, used: 5, limit: 100, unit: 'unknown',
                utilizationPct: 5, remainingPct: 95, resetsAt: null, status: 'ok',
                details: { limitCategory: 'usage_limit', providerLimitId: account.meterId } }],
        }, { sources: [{ serviceId, profileId: 'primary', bindingKind: 'group_member', groupId, groupGeneration: pool.generation }], live: true });
        const delays = [30_000, 60_000, 120_000, 240_000, 480_000];
        for (const [index, delay] of delays.entries()) {
            const result = await report(`cohort-session-${index % 3}`);
            expect(result).toMatchObject({ status: 'switch_attempted', result: { status: 'no_eligible_member' } });
            expect(pool.members[0]?.state).toMatchObject({ usageLimitEarlyRetryBackoffMs: delay });
            const readSelection = async () => (await coordinator.readSelection({
                serviceId: account.service, groupId, providerLimitId: account.meterId,
            })).selection.selected?.profileId;
            await vi.advanceTimersByTimeAsync(delay - 1);
            observeHeadroom(Date.now());
            expect(await readSelection()).toBeUndefined();
            await vi.advanceTimersByTimeAsync(1);
            observeHeadroom(Date.now());
            expect(await readSelection()).toBe('primary');
            await vi.advanceTimersByTimeAsync(1);
        }
      },
    );

    it('ends a pool account wait only after a newer answer from that account', async () => {
        const observedAtMs = 10_000;
        let pool = group({ activeConnectedAccountId: 'primary', generation: 7, runtimeStateRevision: 3 });
        pool = { ...pool, members: pool.members.map(member => isOwnedQualifiedConnectedAccountGroupMemberV4(member)
            && member.connectedAccountId === 'primary' ? { ...member, state: {
                lastFailureCode: 'usage_limit_cleared_by_reading', lastObservedAtMs: observedAtMs,
                providerResetsAtMs: 200_000, usageLimitEarlyRetryBackoffMs: 60_000, rateLimitedUntilMs: 250_000,
            } } : member) };
        const target = { token: 'fixture', service, groupId: pool.ref.groupId, profileId: 'primary',
            groupGeneration: pool.generation, assertCurrent: async () => {},
            api: {
                readGroup: async () => pool,
                updateRuntimeState: async ({ patch }: Parameters<typeof import('@/api/client/qualifiedConnectedAccountApi').updateQualifiedConnectedAccountGroupRuntimeStateV4>[0]) => {
                    const update = QualifiedConnectedAccountGroupRuntimeStatePatchV4Schema.parse(patch);
                    expect(update.expectedRuntimeStateRevision).toBe(pool.runtimeStateRevision);
                    pool = { ...pool, runtimeStateRevision: pool.runtimeStateRevision + 1,
                        members: pool.members.map(member => isOwnedQualifiedConnectedAccountGroupMemberV4(member)
                            && member.connectedAccountId === 'primary' ? { ...member, state: update.runtimeState.memberStates![0]!.state } : member) };
                    return pool;
                },
            } };
        await recordQualifiedPoolAccountUsageSuccess({ ...target, profileId: 'backup', observedAtMs: observedAtMs + 1 });
        await recordQualifiedPoolAccountUsageSuccess({ ...target, observedAtMs: observedAtMs - 1 });
        expect(pool.runtimeStateRevision).toBe(3);
        await recordQualifiedPoolAccountUsageSuccess({ ...target, observedAtMs: observedAtMs + 1 });
        expect(pool.runtimeStateRevision).toBe(4);
        expect(pool.members.find(member => isOwnedQualifiedConnectedAccountGroupMemberV4(member)
            && member.connectedAccountId === 'primary')?.state).toEqual({ rateLimitedUntilMs: 250_000 });
    });

    it('shares prompt policy reads only within the same Home Account and qualified pool while pending', async () => {
        const firstResponse = Promise.withResolvers<void>();
        const failedResponse = Promise.withResolvers<void>();
        const home = 'https://fixture-home.invalid';
        const token = 'fixture-account-token';
        const pool = group({ activeConnectedAccountId: 'primary', generation: 1, runtimeStateRevision: 0 });
        const otherService = { pluginId: 'example.other-accounts', localId: service.localId };
        let currentMode: 'off' | 'standard' = 'off';
        const read = vi.spyOn(axios, 'get').mockImplementation(async (url: string, options) => {
            const target = new URL(url);
            const ref = parseQualifiedConnectedAccountV4StructuredQueryValue(
                QualifiedConnectedAccountGroupRefSchema, target.searchParams.get('group'),
            );
            const samePool = target.origin === home && options?.headers?.Authorization === `Bearer ${token}`
                && ref.service.pluginId === service.pluginId;
            if (samePool) await firstResponse.promise;
            return { status: 200, data: { group: {
                ...pool, ref, policy: { ...pool.policy, resumePromptMode: samePool ? currentMode : 'custom' },
            } } };
        });
        const mode = (options?: Readonly<{ url?: string; bearer?: string; service?: QualifiedConnectedAccountServiceRef }>) =>
            resolveContinuationResumePromptMode({
                readAccountSettings: () => null,
                loadGroupPolicy: async () => (await runWithServerHttpBaseUrl(options?.url ?? home, () =>
                    readQualifiedConnectedAccountGroupV4({
                        token: options?.bearer ?? token,
                        group: { ...pool.ref, service: options?.service ?? service },
                        shareInFlight: true,
                    })))?.policy ?? null,
            });
        try {
            const first = mode();
            const joined = mode();
            await expect(mode({ bearer: 'other-fixture-account-token' })).resolves.toBe('custom');
            await expect(mode({ service: otherService })).resolves.toBe('custom');
            await expect(mode({ url: 'https://other-fixture-home.invalid' })).resolves.toBe('custom');
            expect(read).toHaveBeenCalledTimes(4);
            firstResponse.resolve();
            await expect(Promise.all([first, joined])).resolves.toEqual(['off', 'off']);

            read.mockImplementationOnce(async () => {
                await failedResponse.promise;
                throw new Error('fixture Home unavailable');
            });
            const unsuccessful = Promise.allSettled([mode(), mode()]);
            failedResponse.resolve();
            expect((await unsuccessful).map(outcome => outcome.status)).toEqual(['rejected', 'rejected']);
            currentMode = 'standard';
            await expect(mode()).resolves.toBe('standard');
            expect(read).toHaveBeenCalledTimes(6);
        } finally {
            firstResponse.resolve();
            failedResponse.resolve();
            read.mockRestore();
        }
    });
    it('holds a limited Run on its qualified pool account until the known reset', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(1_000);
        const resetAtMs = 121_000;
        const serviceId = buildQualifiedPluginContributionKey(service);
        const groupId = 'fallbacks';
        const profileId = 'primary';
        let currentGroup = group({ activeConnectedAccountId: profileId, generation: 7, runtimeStateRevision: 3 });
        const coordinator = createPoolWakeCoordinator({
            poolService: service, groupId, accountUsageStore: createProviderAccountUsageStore(),
            readGroup: () => currentGroup, writeGroup: next => { currentGroup = next; },
        });
        const intents = new Map<string, unknown>();
        const scheduler = new ConnectedServiceTemporaryThrottleRetryScheduler({
            nowMs: Date.now, jitterMs: () => 0,
            store: { read: key => intents.get(key) ?? null, write: (key, intent) => { intents.set(key, intent); } },
            resume: async () => { throw new Error('The Run owns delivery of its continuation'); },
        });
        const cut = new AbortController();
        const waiting = Promise.withResolvers<Readonly<{ status: string; nextCheckAtMs: number | null }>>();
        const pending = recoverConnectedServiceRuntimeFailure({
            scope: { kind: 'run', runId: 'limited-run' },
            selection: { kind: 'group', serviceId, groupId, activeProfileId: profileId },
            classification: { kind: 'usage_limit', usageLimitRecoveryPreference: 'wait', limitCategory: 'usage_limit',
                serviceId, groupId, profileId, groupGeneration: 7, expectedCredentialRevision: primaryCredentialRevision,
                resetsAtMs: resetAtMs, retryAfterMs: null, quotaScope: 'account',
                action: null, planType: null, rateLimits: null, source: 'structured_provider_error' },
            switchCoordinator: {
                observeCurrentGenerationForRecovery: input => coordinator.observeCurrentGenerationForRecovery({ ...input, serviceId: service }),
                switchAfterClassifiedFailure: input => coordinator.switchAfterClassifiedFailure({ ...input, serviceId: service }),
            },
            temporaryThrottleScheduler: scheduler,
            continuation: { interruptedOriginId: 'interrupted-turn', resumePromptMode: 'standard', customResumePrompt: null,
                recoveryKind: 'usage_limit' },
            signal: cut.signal, isCurrent: () => !cut.signal.aborted, nowMs: Date.now,
            onRecoveryWaiting: waiting.resolve,
        });
        try {
            await expect(Promise.race([pending, waiting.promise])).resolves.toMatchObject({
                status: 'waiting', nextCheckAtMs: resetAtMs,
            });
            expect(currentGroup).toMatchObject({ activeConnectedAccountId: profileId, generation: 7 });
            expect(currentGroup.members.find(member => isOwnedQualifiedConnectedAccountGroupMemberV4(member)
                && member.connectedAccountId === profileId)).toMatchObject({ state: { quotaExhaustedUntilMs: resetAtMs } });
        } finally {
            cut.abort();
            await pending.catch(() => undefined);
            scheduler.dispose();
            vi.useRealTimers();
        }
    });

    it.each(['pool evidence', 'Resume', 'Check now', 'new message'] as const)(
        'keeps the Ask Session on its own account for %s',
        async action => {
            vi.useFakeTimers();
            vi.setSystemTime(1_000);
            const resetAtMs = Date.now() + 60 * 60_000;
            const groupId = 'fallbacks';
            const sessionId = 'ask-session';
            const serviceId = buildQualifiedPluginContributionKey(service);
            const profileId = 'primary';
            let currentGroup = group({ activeConnectedAccountId: profileId, generation: 7, runtimeStateRevision: 3 });
            const coordinator = createPoolWakeCoordinator({
                poolService: service, groupId, accountUsageStore: createProviderAccountUsageStore(),
                readGroup: () => currentGroup, writeGroup: next => { currentGroup = next; },
            });
            const tracked = {
                trackingKey: legacyPidSessionTrackingKey(112), pid: 112, startedBy: 'daemon', happySessionId: sessionId,
                spawnOptions: { directory: '/repo' },
            };
            const classification: ConnectedServiceRuntimeFailureClassification = {
                kind: 'usage_limit', usageLimitRecoveryPreference: 'ask', limitCategory: 'usage_limit',
                serviceId, groupId, profileId, groupGeneration: 7, expectedCredentialRevision: primaryCredentialRevision,
                resetsAtMs: resetAtMs, retryAfterMs: null, quotaScope: 'account',
                action: null, planType: null, rateLimits: null, source: 'structured_provider_error',
                runtimeIssueFingerprint: 'usage-limit:example:turn-1:1000:no-reset',
            };
            const requests: string[] = [];
            const send = (accountId: string) => {
                requests.push(accountId);
                return Date.now() < resetAtMs && accountId === profileId ? classification : null;
            };
            const recover = (failure: ConnectedServiceRuntimeFailureClassification, retry = false) =>
                handleConnectedServiceRuntimeAuthFailureForSession({
                    getChildren: () => [tracked], sessionId, classification: failure,
                    resolveRegisteredRuntimeAuthFailureSource: async () => ({
                        serviceId, groupId, profileId, generation: 7, credentialRevision: primaryCredentialRevision,
                    }),
                    recoveryInvocationSource: retry ? 'scheduler_retry' : 'daemon_report',
                    switchCoordinator: {
                        switchAfterClassifiedFailure: input => coordinator.switchAfterClassifiedFailure({ ...input, serviceId: service }),
                        observeCurrentGenerationForRecovery: input =>
                            coordinator.observeCurrentGenerationForRecovery({ ...input, serviceId: service }),
                    },
                    continueAfterRuntimeAuthSwitch: ({ activeProfileId }) => { send(activeProfileId); },
                });
            const scheduler = new RuntimeAuthRecoveryScheduler({
                nowMs: Date.now, recover: ({ classification: failure }) => recover(failure, true),
            });
            try {
                const failure = send(profileId);
                if (!failure) throw new Error('Expected the account to refuse the first request');
                const intake = await scheduler.beginClassifiedFailure({
                    reportId: 'runtime-auth-report:ask-limit', sessionId, classification: failure, resumePromptMode: 'standard',
                });
                const { attemptId } = intake;
                if (intake.status !== 'scheduled' || !attemptId) throw new Error('Expected Ask to hold the refused turn');
                const result = await recover(failure);
                expect(result).toMatchObject({ status: 'awaiting_limit_reset', followPoolOnly: true });
                await scheduler.settleResultByKey({ sessionId, serviceId, groupId, profileId, expectedAttemptId: attemptId,
                    result, classificationFailureKind: failure.kind, classificationResetsAtMs: resetAtMs });
                expect(scheduler.read(sessionId)).toMatchObject({ status: 'waiting', nextRetryAtMs: null });

                if (action === 'pool evidence') {
                    const { selection } = await coordinator.readSelection({ serviceId: service, groupId });
                    expect(selection.selected?.profileId).toBe('backup');
                } else {
                    const press = () => checkRuntimeAuthUsageLimitRecovery({
                        scheduler, sessionId, attemptId,
                        ...(action === 'Resume' ? { reportResumeWhenInputAdmitted: true } : {}),
                    });
                    if (action === 'Resume') {
                        vi.setSystemTime(resetAtMs - 1);
                        expect(await press()).toMatchObject({ ok: true, status: 'waiting' });
                        expect(requests).toEqual([profileId]);
                        expect(scheduler.read(sessionId)).toMatchObject({ status: 'waiting', nextRetryAtMs: null });
                    }
                    vi.setSystemTime(resetAtMs);
                    if (action === 'new message') {
                        const { selection } = await coordinator.readSelection({ serviceId: service, groupId });
                        const nextProfile = selection.selected?.profileId;
                        if (!nextProfile) throw new Error('Expected an account for the new message');
                        expect(send(nextProfile)).toBeNull();
                    } else {
                        await press();
                    }
                    expect(requests).toEqual([profileId, profileId]);
                }
                expect(currentGroup).toMatchObject({ activeConnectedAccountId: profileId, generation: 7 });
            } finally {
                scheduler.dispose();
                vi.useRealTimers();
            }
        },
    );

    it.each([
        { name: 'confirmed active account despite headroom', scope: 'account', meter: 'included', remaining: 70, reports: 1, move: true, exact: true },
        { name: 'account recovered after uncertain attribution', scope: 'account', meter: 'included', remaining: 70, reports: 1, move: false },
        { name: 'recovered account with a saved mark', scope: 'account', meter: 'included', remaining: 70, reports: 1, move: false, marked: true },
        { name: 'old unnamed sign-in refusal', scope: 'account', meter: 'included', remaining: null, reports: 1, move: false, authStale: true },
        { name: 'recovered unknown scope', scope: 'unknown', meter: null, remaining: 70, reports: 1, move: false },
        { name: '40 refusals for the recovered account', scope: 'account', meter: 'included', remaining: 70, reports: 40, move: false },
        { name: '90 refusals for the confirmed active account', scope: 'account', meter: 'included', remaining: 0, reports: 90, move: true, burst: true, exact: true },
        { name: 'the named allowance is absent', scope: 'account', meter: 'unread', remaining: 70, reports: 1, move: true },
        { name: 'the account reader is disabled', scope: 'account', meter: 'included', remaining: null, reports: 1, move: true },
        { name: 'a transient account reading fails', scope: 'account', meter: 'included', remaining: null, reports: 1, move: true, transient: true },
        { name: 'organization limit without an allowance id', scope: 'organization', meter: null, remaining: 70, reports: 1, move: true },
        { name: 'workspace limit without an allowance id', scope: 'workspace', meter: null, remaining: 70, reports: 1, move: true },
        { name: 'old refusal from the former account', scope: 'account', meter: 'included', remaining: 70, reports: 1, move: false, former: true },
    ] as const)('checks attribution before using a quota reading with $name', async test => {
        const exact = 'exact' in test;
        const poolService = test.scope === 'organization' || test.scope === 'workspace'
            ? { pluginId: 'happier.agent.codex', localId: 'openai-codex' }
            : { pluginId: 'happier.agent.claude', localId: 'claude-subscription' };
        const serviceId = buildQualifiedPluginContributionKey(poolService);
        const groupId = 'fallbacks';
        const former = 'former' in test;
        const initial = group({ activeConnectedAccountId: former ? 'backup' : 'primary', generation: former ? 8 : 7, runtimeStateRevision: 3 });
        let pool = { ...initial, ref: { ...initial.ref, service: poolService } };
        const observedProfiles: string[][] = [];
        const accountUsageStore = createProviderAccountUsageStore();
        const now = Date.now();
        const refusalAt = now - 1_000;
        const staleAuth = 'authStale' in test;
        if (staleAuth) pool = { ...pool, state: { ...pool.state, activeSince: { accountId: 'primary', atMs: now - 500 } } };
        if ('marked' in test) pool = { ...pool, members: pool.members.map(member =>
            isOwnedQualifiedConnectedAccountGroupMemberV4(member) && member.connectedAccountId === 'primary' ? {
                ...member, state: { ...member.state, lastFailureKind: 'usage_limit' as const,
                    lastFailureProviderLimitId: 'included', lastObservedAtMs: refusalAt - 5, quotaExhaustedUntilMs: now + 60_000 },
            } : member),
        };
        const observe = (profileId: string, remaining: number, observedAtMs: number) => {
            const recordKey = { providerId: 'vendor', accountSubjectId: profileId, subjectKind: 'account' as const, quotaScope: 'account' as const };
            accountUsageStore.recordSnapshot({
                v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey, providerId: 'vendor',
                accountSubject: { kind: 'providerSubject', id: profileId },
                observedAtMs, fetchedAtMs: observedAtMs, staleAfterMs: 120_000,
                source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data',
                meters: [{ meterId: 'included', label: 'Included allowance', used: 100 - remaining, limit: 100, unit: 'unknown',
                    utilizationPct: 100 - remaining, remainingPct: remaining, resetsAt: now + 60_000, status: 'ok',
                    details: { limitCategory: 'usage_limit', providerLimitId: 'included' } }],
            }, { sources: [{ serviceId, profileId, bindingKind: 'group_member', groupId, groupGeneration: pool.generation }], live: true });
        };
        // Previously cached room cannot disprove a newer refusal.
        observe('primary', 80, refusalAt - 1);
        observe('backup', 90, refusalAt - 1);
        const burst = 'burst' in test;
        const readStarted = Promise.withResolvers<void>();
        const releasePolicy = Promise.withResolvers<void>();
        const policyStarted = Promise.withResolvers<void>();
        const allReportsInPolicy = Promise.withResolvers<void>();
        let inPolicy = 0;
        let decisionPoolReads = 0;
        let accountListReads = 0;
        const readPolicy = burst ? vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
            expect(url).toContain('https://fixture-home.invalid/v4/connect/qualified/group?');
            policyStarted.resolve();
            await releasePolicy.promise;
            return { status: 200, data: { group: { ...pool, policy: { ...pool.policy, resumePromptMode: 'off' } } } };
        }) : undefined;
        const releaseHome = Promise.withResolvers<void>();
        const allReportsInSelection = Promise.withResolvers<void>();
        const applied = new Set<string>();
        let reportsInSelection = 0;
        let moves = 0;
        let reconciliations = 0;
        const coordinator = createPoolWakeCoordinator({
            poolService, groupId, accountUsageStore,
            readGroup: () => pool,
            writeGroup: next => {
                if (next.generation !== pool.generation) moves += 1;
                pool = next;
            },
            onListAccounts: () => { accountListReads += 1; },
            readHomeGroup: async () => {
                decisionPoolReads += 1;
                if (burst) {
                    readStarted.resolve();
                    await releaseHome.promise;
                }
                if (pool.generation > initial.generation) reconciliations += 1;
                return pool;
            },
            onApply: sessionId => { if (sessionId) applied.add(sessionId); },
            probeQuotaSnapshotsForGroup: async ({ profileIds }) => {
                observedProfiles.push([...profileIds]);
                if ('transient' in test) return { status: 'incomplete', reason: 'probe_unavailable',
                    requestedProfileCount: profileIds.length, completedProfileCount: 0 };
                if (staleAuth) return { status: 'complete', requestedProfileCount: 1, completedProfileCount: 1,
                    credentialProof: { kind: 'rejected' } };
                if (test.remaining === null) return { status: 'complete',
                    requestedProfileCount: profileIds.length, completedProfileCount: profileIds.length };
                for (const profileId of profileIds) observe(profileId, test.remaining, now);
                return { status: 'complete', requestedProfileCount: profileIds.length,
                    completedProfileCount: profileIds.length, readProfileCount: profileIds.length };
            },
        });
        const children = Array.from({ length: test.reports }, (_, index) => {
            const pid = 255 + index;
            return { trackingKey: legacyPidSessionTrackingKey(pid), pid, startedBy: 'daemon', happySessionId: `session-${index}` };
        });
        const recover = (sessionId: string, classification: ConnectedServiceRuntimeFailureClassification, retry: boolean) =>
            handleConnectedServiceRuntimeAuthFailureForSession({
                getChildren: () => children,
                sessionId,
                recoveryInvocationSource: retry ? 'scheduler_retry' : 'daemon_report',
                classification,
                resolveRegisteredRuntimeAuthFailureSource: async () => ({ serviceId, groupId,
                    profileId: former ? 'backup' : 'primary', generation: former ? 8 : 7,
                    credentialRevision: former ? backupCredentialRevision : primaryCredentialRevision }),
                resolveCurrentRuntimeAuthFailureSource: async () => ({ serviceId, groupId,
                    profileId: pool.activeConnectedAccountId!, generation: pool.generation,
                    credentialRevision: pool.activeConnectedAccountId === 'primary' ? primaryCredentialRevision : backupCredentialRevision }),
                switchCoordinator: {
                    switchAfterClassifiedFailure: input => {
                        if (++reportsInSelection === test.reports) allReportsInSelection.resolve();
                        return coordinator.switchAfterClassifiedFailure({ ...input, serviceId: poolService });
                    },
                    confirmMemberQuotaExhausted: input => coordinator.confirmMemberQuotaExhausted({ ...input, serviceId: poolService }),
                },
            });
        const scheduler = new RuntimeAuthRecoveryScheduler({
            nowMs: () => now, recover: ({ sessionId, classification }) => recover(sessionId, classification, true),
        });
        const controlToken = 'fixture-control-token';
        const app = createDaemonControlApp({
            getChildren: () => children, machineId: 'fixture-machine', controlToken,
            stopSession: async () => ({ status: 'not_found' }),
            spawnSession: async () => ({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED, errorMessage: 'unused' }),
            requestShutdown: () => {}, onHappySessionWebhook: () => {}, runtimeAuthRecoveryScheduler: scheduler,
            ...(burst ? {
                resolveConnectedServiceRuntimeAuthResumePromptMode: ({ classification, explicit }: Readonly<{
                    classification: ConnectedServiceRuntimeFailureClassification; explicit?: unknown;
                }>) => {
                    const mode = resolveContinuationResumePromptMode({
                        serviceId, groupId: classification.groupId, explicit, readAccountSettings: () => null,
                        loadGroupPolicy: async () => classification.groupId
                            ? (await runWithServerHttpBaseUrl('https://fixture-home.invalid', () =>
                                readQualifiedConnectedAccountGroupV4({
                                    token: 'fixture-home-token', group: { service: poolService, groupId: classification.groupId! },
                                    shareInFlight: true,
                                })))?.policy ?? null
                            : null,
                    });
                    if (++inPolicy === test.reports) allReportsInPolicy.resolve();
                    return mode;
                },
            } : {}),
            handleConnectedServiceRuntimeAuthFailure: ({ sessionId, classification }) => recover(sessionId, classification, false),
        });
        const post = async (sessionId: string) => {
            const response = await app.inject({
                method: 'POST', url: '/connected-service-runtime-auth/failure',
                headers: { 'x-happier-daemon-token': controlToken },
                payload: { sessionId, reportId: `test-report-${sessionId}`,
                    classification: { kind: staleAuth ? 'auth_expired' : 'usage_limit', limitCategory: staleAuth ? null : 'usage_limit', serviceId, groupId,
                    profileId: staleAuth ? null : 'primary', groupGeneration: staleAuth ? undefined : 7,
                    expectedCredentialRevision: exact || former ? primaryCredentialRevision : undefined,
                    resetsAtMs: staleAuth || 'transient' in test ? null : now + 60_000, retryAfterMs: null, quotaScope: test.scope,
                    providerLimitId: test.meter, action: null, planType: null, rateLimits: null, source: test.scope === 'unknown' ? 'stable_provider_message' : 'structured_provider_error',
                    ...(test.scope === 'unknown' ? { pendingQuotaScope: 'account' } : {}),
                    runtimeIssueFingerprint: `usage-limit:vendor:input-${sessionId}:${refusalAt}:no-reset` },
                },
            });
            expect(response.statusCode).toBe(200);
            const body = response.json();
            if (burst) expect(body).toMatchObject({ ok: true, resumePromptMode: 'off', result: { status: 'switch_attempted' } });
            return body.result;
        };
        const posting = Promise.all(children.map(({ happySessionId }) => post(happySessionId)));
        const results = await (async () => {
            try {
                if (burst) {
                    await Promise.all([policyStarted.promise, allReportsInPolicy.promise]);
                    releasePolicy.resolve();
                    await Promise.all([readStarted.promise, allReportsInSelection.promise]);
                    releaseHome.resolve();
                }
                const outcomes = await posting;
                if (readPolicy) {
                    expect({
                        promptPolicyReads: readPolicy.mock.calls.length, decisionPoolReads, accountListReads,
                        providerUsageReads: observedProfiles.length, memberStateWrites: pool.runtimeStateRevision - initial.runtimeStateRevision,
                        generationCAS: moves,
                    }).toEqual({
                        promptPolicyReads: 1, decisionPoolReads: 5, accountListReads: 5,
                        providerUsageReads: 0, memberStateWrites: 1, generationCAS: 1,
                    });
                    expect(applied).toEqual(new Set(children.map(child => child.happySessionId)));
                    expect(reconciliations).toBe(1);
                }
                return outcomes;
            } finally {
                releasePolicy.resolve();
                releaseHome.resolve();
                readPolicy?.mockRestore();
                await app.close();
            }
        })();
        if ('transient' in test) {
            expect(results).toMatchObject([{ status: 'switch_attempted', result: { status: 'switched', activeProfileId: 'backup' } }]);
        }
        scheduler.dispose();
        const memberState = (profileId: string) => pool.members.find(member =>
            isOwnedQualifiedConnectedAccountGroupMemberV4(member) && member.connectedAccountId === profileId)?.state;
        expect({
            active: pool.activeConnectedAccountId,
            generation: pool.generation,
            runtimeStateRevision: pool.runtimeStateRevision,
            primaryMarked: memberState('primary')?.lastObservedAtMs !== undefined,
            backupMarked: memberState('backup')?.lastObservedAtMs !== undefined,
            probes: observedProfiles,
        }).toEqual({
            active: test.move || former ? 'backup' : 'primary',
            generation: test.move || former ? 8 : 7,
            runtimeStateRevision: test.move || 'marked' in test ? 4 : 3,
            primaryMarked: test.move,
            backupMarked: false,
            probes: exact || former || staleAuth || test.scope === 'organization' || test.scope === 'workspace' ? []
                : [['primary']],
        });
        if (!test.move && !former && !staleAuth && test.scope !== 'unknown') {
            expect(results).toHaveLength(test.reports);
            for (const result of results) expect(result).toMatchObject({
                status: 'switch_attempted', result: { status: 'observed_generation', quotaRecovery: { quotaSnapshot: { capturedAtMs: now } } },
            });
        }
    });

    it('re-reads the pool for a late refusal recipient after the new account refuses', async () => {
        const firstRead = Promise.withResolvers<void>();
        const releaseFirstRead = Promise.withResolvers<void>();
        const lateApplication = Promise.withResolvers<void>();
        const releaseLateApplication = Promise.withResolvers<void>();
        const poolService = { pluginId: 'happier.agent.claude', localId: 'claude-subscription' };
        const serviceId = buildQualifiedPluginContributionKey(poolService);
        const groupId = 'fallbacks';
        const initial = group({ activeConnectedAccountId: 'primary', generation: 7, runtimeStateRevision: 3 });
        const backup = initial.members.find(member =>
            isOwnedQualifiedConnectedAccountGroupMemberV4(member) && member.connectedAccountId === 'backup')!;
        let pool = QualifiedConnectedAccountGroupV4Schema.parse({
            ...initial, ref: { service: poolService, groupId },
            members: [...initial.members, { ...backup, connectedAccountId: 'third', priority: 30 }],
        });
        const listed = accounts({ accountService: poolService });
        const listedAccounts = QualifiedConnectedAccountListResponseV4Schema.parse({
            service: poolService,
            accounts: [...listed.accounts, { ...listed.accounts[1]!, ref: { service: poolService, accountId: 'third' } }],
        });
        const accountUsageStore = createProviderAccountUsageStore();
        const now = Date.now();
        const observe = (profileId: string, remainingPct: number, observedAtMs: number) => {
            const recordKey = { providerId: 'vendor', accountSubjectId: profileId, subjectKind: 'account' as const, quotaScope: 'account' as const };
            accountUsageStore.recordSnapshot({
                v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey, providerId: 'vendor',
                accountSubject: { kind: 'providerSubject', id: profileId },
                observedAtMs, fetchedAtMs: observedAtMs, staleAfterMs: 120_000,
                source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data',
                meters: [{ meterId: 'included', label: 'Included allowance', used: 100 - remainingPct, limit: 100, unit: 'unknown',
                    utilizationPct: 100 - remainingPct, remainingPct, resetsAt: now + 60_000, status: 'ok',
                    details: { limitCategory: 'usage_limit', providerLimitId: 'included' } }],
            }, { sources: [{ serviceId, profileId, bindingKind: 'group_member', groupId, groupGeneration: pool.generation }], live: true });
        };
        observe('backup', 90, now - 2_000);
        observe('third', 80, now - 2_000);
        const moves: Array<string | null> = [];
        const observedProfiles: string[][] = [];
        const readHomeGroup = vi.fn(async () => {
            firstRead.resolve();
            await releaseFirstRead.promise;
            return pool;
        });
        const coordinator = createPoolWakeCoordinator({
            poolService, groupId, accountUsageStore, listedAccounts, readHomeGroup,
            readGroup: () => pool,
            writeGroup: next => {
                if (next.generation !== pool.generation) moves.push(next.activeConnectedAccountId);
                pool = next;
            },
            onApply: async sessionId => {
                if (sessionId === 'late-first-recipient') {
                    expect(pool.activeConnectedAccountId).toBe('backup');
                    lateApplication.resolve();
                    await releaseLateApplication.promise;
                }
            },
            probeQuotaSnapshotsForGroup: async ({ profileIds }) => {
                observedProfiles.push([...profileIds]);
                for (const profileId of profileIds) observe(profileId, 0, now);
                return { status: 'complete', requestedProfileCount: profileIds.length,
                    completedProfileCount: profileIds.length, readProfileCount: profileIds.length };
            },
        });
        const refuse = (sessionId: string, observedProfileId: string, observedGroupGeneration: number) =>
            coordinator.switchAfterClassifiedFailure({
                sessionId, serviceId: poolService, groupId, reason: 'usage_limit',
                observedProfileId, observedGroupGeneration, refusalObservedAtMs: now - 1_000,
                limitCategory: 'usage_limit', quotaScope: 'account', providerLimitId: 'included', resetsAtMs: now + 60_000,
            });
        const first = refuse('first-owner', 'primary', 7);
        await firstRead.promise;
        const late = refuse('late-first-recipient', 'primary', 7);
        try {
            releaseFirstRead.resolve();
            await lateApplication.promise;
            await expect(first).resolves.toMatchObject({ status: 'switched', activeProfileId: 'backup', generation: 8 });
            await expect(refuse('second-owner', 'backup', 8)).resolves.toMatchObject({
                status: 'switched', activeProfileId: 'third', generation: 9,
            });
            expect(observedProfiles).toEqual([['primary'], ['backup']]);
            expect(moves).toEqual(['backup', 'third']);
            expect(pool.runtimeStateRevision).toBe(initial.runtimeStateRevision + 2);
            const readsBeforeLateApply = readHomeGroup.mock.calls.length;
            releaseLateApplication.resolve();
            await expect(late).resolves.toMatchObject({
                status: 'superseded_after_apply', activeProfileId: 'third', generation: 9,
                adoptedProfileId: 'backup', adoptedGeneration: 8,
            });
            expect(readHomeGroup).toHaveBeenCalledTimes(readsBeforeLateApply + 1);
        } finally {
            releaseFirstRead.resolve();
            releaseLateApplication.resolve();
            await Promise.allSettled([first, late]);
        }
    });

    it.each([
        { requestedModel: 'model-b', exhaustedModel: 'model-a', blockedModel: null, selected: 'primary', includeRequestedMeter: true },
        { requestedModel: 'model-a', exhaustedModel: 'model-a', blockedModel: null, selected: null, includeRequestedMeter: true },
        { requestedModel: 'model-b', exhaustedModel: null, blockedModel: null, selected: null, includeRequestedMeter: true },
        { requestedModel: 'model-b', exhaustedModel: 'model-a', blockedModel: 'model-b', selected: null, includeRequestedMeter: true },
        { requestedModel: 'model-b', exhaustedModel: 'model-a', blockedModel: null, selected: 'primary', includeRequestedMeter: false },
    ])('limits quota exhaustion to its model ($exhaustedModel → $requestedModel; entitlement $blockedModel; requested meter $includeRequestedMeter)', async ({ requestedModel, exhaustedModel, blockedModel, selected, includeRequestedMeter }) => {
        const currentGroup = group({ activeConnectedAccountId: 'primary', generation: 7, runtimeStateRevision: 0 });
        if (blockedModel) currentGroup.members[0]!.state.modelUnavailableUntilMsByModelId = { [blockedModel]: 100_000 };
        const listed = accounts();
        listed.accounts[1]!.status = 'needs_reauth';
        const store = createProviderAccountUsageStore();
        const recordKey = { providerId: 'example', accountSubjectId: 'primary', subjectKind: 'account' as const, quotaScope: 'account' as const };
        store.recordSnapshot({
            v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey,
            providerId: 'example', accountSubject: { kind: 'providerSubject', id: 'primary' },
            observedAtMs: 900, fetchedAtMs: 900, staleAfterMs: 60_000,
            source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data',
            meters: [
                { meterId: 'limited', label: 'Limited allowance', used: 100, limit: 100, unit: 'unknown',
                    remainingPct: 0, utilizationPct: 100, resetsAt: 100_000, status: 'ok',
                    modelId: exhaustedModel, limitScope: exhaustedModel ? 'model' : 'account', details: {} },
                ...(includeRequestedMeter ? [{ meterId: 'model-b', label: 'Other allowance', used: 20, limit: 100, unit: 'unknown',
                    remainingPct: 80, utilizationPct: 20, resetsAt: 100_000, status: 'ok',
                    modelId: 'model-b', limitScope: 'model', details: {} } as const] : []),
            ],
        }, { sources: [{ serviceId: buildQualifiedPluginContributionKey(service), profileId: 'primary',
            bindingKind: 'group_member', groupId: 'fallbacks', groupGeneration: 7 }] });
        const forbiddenEffect = async (): Promise<never> => { throw new Error('Selection read must not change the pool'); };
        // Only Home HTTP responses are substituted. Store, quota projection,
        // account health, coordinator and candidate selection are real owners.
        const coordinator = createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator({
            token: 'fixture', nowMs: () => 1_000, accountUsageStore: store,
            api: { readGroup: async () => currentGroup, listAccounts: async () => listed,
                setActiveAccount: forbiddenEffect, updateRuntimeState: forbiddenEffect },
            applyGeneration: acknowledgeConnectedServiceLaunchGeneration,
        });
        const request = ConnectedServicePoolSelectionGetRequestV1Schema.parse({
            machineId: 'machine', group: { service, groupId: 'fallbacks' }, modelId: requestedModel,
        });
        const result = await coordinator.readSelection({ serviceId: request.group.service, groupId: request.group.groupId, modelId: request.modelId });
        expect(result.selection.selected?.profileId ?? null).toBe(selected);
        expect(result.selection.excluded).toContainEqual({ profileId: 'backup', reason: 'auth_invalid' });
        if (selected === null) expect(result.selection.excluded).toContainEqual(expect.objectContaining({ profileId: 'primary', reason: blockedModel ? 'plan_unavailable' : 'quota_exhausted' }));
        if (!includeRequestedMeter) {
            // Pre-turn switching has no model context; the selection read above
            // owns model-specific quota filtering.
            await expect(coordinator.switchBeforeTurn({ serviceId: service, groupId: 'fallbacks',
                observedProfileId: 'primary', reason: 'soft_threshold' }))
                .resolves.toMatchObject({ status: 'no_eligible_member' });
        }
    });

    it('never persists a limiter for an unknown failed member', async () => {
        const updates: unknown[] = [];
        const coordinator = createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator({
            token: 'unknown-member', nowMs: () => 1_000,
            api: { readGroup: async () => group({ activeConnectedAccountId: 'primary', generation: 7, runtimeStateRevision: 3 }),
                listAccounts: async () => accounts(),
                setActiveAccount: async () => group({ activeConnectedAccountId: 'backup', generation: 8, runtimeStateRevision: 3 }),
                updateRuntimeState: async input => {
                    updates.push(input);
                    return group({ activeConnectedAccountId: 'primary', generation: 7, runtimeStateRevision: 4 });
                },
            },
            applyGeneration: async () => ({ ok: true, mode: 'hot_apply' }),
        });
        await coordinator.switchAfterClassifiedFailure({ serviceId: service, groupId: 'fallbacks',
            reason: 'usage_limit', observedProfileId: null, quotaScope: 'account' });
        expect(updates).toEqual([]);
    });
    it('cancels pre-commit lease waiting without releasing its transaction owner', async () => {
        const leases = new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry();
        const owner = leases.acquire({ serviceId: 'quota-service', groupId: 'fallbacks' });
        const waiter = leases.acquire({ serviceId: 'quota-service', groupId: 'fallbacks' });
        if (owner.kind !== 'owner' || waiter.kind !== 'loser') throw new Error('expected one transaction owner and one waiter');
        const controller = new AbortController();
        const cancelled = new Error('quota loop stopped');
        let settled = false;
        const waiting = waiter.waitForOwner({ ...{ signal: controller.signal } }).catch(error => error)
            .then(result => { settled = true; return result; });
        controller.abort(cancelled);
        try {
            await vi.waitFor(() => expect(settled).toBe(true));
            expect(await waiting).toBe(cancelled);
            expect(leases.acquire({ serviceId: 'quota-service', groupId: 'fallbacks' }).kind).toBe('loser');
        } finally {
            owner.completeResult({ status: 'auto_switch_disabled', generation: 7 });
            owner.finish();
            await waiting;
        }
        const nextOwner = leases.acquire({ serviceId: 'quota-service', groupId: 'fallbacks' });
        expect(nextOwner.kind).toBe('owner');
        if (nextOwner.kind === 'owner') nextOwner.finish();
    });

    it.each(['group', 'accounts'] as const)('cancels pre-commit %s HTTP for a stopped quota tick', async phase => {
        const controller = new AbortController();
        const cancelled = new Error('quota loop stopped');
        let requestSignal: AbortSignal | undefined;
        let requestStarted = false;
        let release: () => void = () => {};
        let settled = false;
        const block = async (signal?: AbortSignal) => {
            requestSignal = signal;
            requestStarted = true;
            await new Promise<void>((resolve, reject) => {
                release = resolve;
                signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
            });
        };
        const forbiddenEffect = async (): Promise<never> => { throw new Error('cancelled read must not switch'); };
        const coordinator = createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator({
            token: 'cancellation-account', nowMs: () => 1_000,
            api: {
                // Qualified Home HTTP is the boundary; state loading and selection stay real.
                readGroup: async input => {
                    if (phase === 'group') await block(input.signal);
                    return group({ activeConnectedAccountId: 'primary', generation: 7, runtimeStateRevision: 3 });
                },
                listAccounts: async input => { if (phase === 'accounts') await block(input.signal); return accounts(); },
                setActiveAccount: forbiddenEffect, updateRuntimeState: forbiddenEffect,
            },
            applyGeneration: forbiddenEffect,
        });
        const switching = coordinator.switchBeforeTurn({ serviceId: service, groupId: 'fallbacks',
            reason: 'soft_threshold', ...{ signal: controller.signal } }).catch(error => error)
            .then(error => { settled = true; return error; });
        await vi.waitFor(() => expect(requestStarted).toBe(true));
        controller.abort(cancelled);
        try {
            await vi.waitFor(() => {
                expect(requestSignal?.aborted).toBe(true);
                expect(settled).toBe(true);
            });
            expect(await switching).toBe(cancelled);
        } finally {
            release();
            await switching;
        }
    });

    it.each(['usage_limit', 'manual'])('selects recovered priority quota from the persisted %s selection provenance', async lastSwitchReason => {
        const base = group({ activeConnectedAccountId: 'backup', generation: 7, runtimeStateRevision: 3 });
        const currentGroup = QualifiedConnectedAccountGroupV4Schema.parse({
            ...base,
            members: [...base.members, { ...base.members[0]!, connectedAccountId: 'exhausted', priority: 5 }],
            policy: { ...base.policy, strategy: 'priority', autoRestorePrimaryWhenReset: true, softSwitchRemainingPercent: 0 },
            state: { lastSwitchReason, lastSwitchAt: 400, activeSince: { accountId: 'backup', atMs: 400 } },
        });
        const accountUsageStore = createProviderAccountUsageStore();
        for (const [profileId, remainingPct] of [['exhausted', 0], ['primary', 37], ['backup', 9]] as const) {
            const recordKey = { providerId: 'example', accountSubjectId: profileId, subjectKind: 'subscription' as const, quotaScope: 'account' as const };
            accountUsageStore.recordSnapshot({
                v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey, providerId: 'example',
                accountSubject: { kind: 'providerSubject', id: profileId },
                observedAtMs: 900, fetchedAtMs: 900, staleAfterMs: 60_000, source: 'runtimeSignal',
                confidence: 'confirmed', state: 'loaded_data',
                meters: [{ meterId: 'weekly', label: 'Weekly', used: 100 - remainingPct, limit: 100,
                    unit: 'credits', utilizationPct: 100 - remainingPct, remainingPct, resetsAt: null,
                    status: 'ok', details: { limitCategory: 'usage_limit' } }],
            }, { sources: [{ serviceId: buildQualifiedPluginContributionKey(service), profileId,
                bindingKind: 'group_member', groupId: 'fallbacks', groupGeneration: 7 }] });
        }
        const listed = accounts();
        listed.accounts.push({ ...listed.accounts[0]!, ref: { service, accountId: 'exhausted' } });
        const forbiddenEffect = async () => { throw new Error('selection read must not mutate'); };
        const coordinator = createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator({
            token: 'read-token', nowMs: () => 1_000, accountUsageStore,
            api: { readGroup: async () => currentGroup, listAccounts: async () => listed,
                setActiveAccount: forbiddenEffect, updateRuntimeState: forbiddenEffect },
            applyGeneration: forbiddenEffect,
        });
        const result = await coordinator.readSelection({ serviceId: service, groupId: 'fallbacks' });
        expect(result.selection.selected?.profileId).toBe(lastSwitchReason === 'usage_limit' ? 'primary' : 'backup');
    });

    it('reads selection from the live group and stored quota without preparing or switching', async () => {
        const activeSince = { accountId: 'primary', atMs: 100 };
        const currentGroup = QualifiedConnectedAccountGroupV4Schema.parse({
            ...group({ activeConnectedAccountId: 'primary', generation: 7, runtimeStateRevision: 3 }),
            state: { activeSince, lastSwitchAt: activeSince.atMs },
        });
        const accountUsageStore = createProviderAccountUsageStore();
        const recordKey = { providerId: 'example', accountSubjectId: 'backup', subjectKind: 'subscription' as const, quotaScope: 'account' as const };
        accountUsageStore.recordSnapshot({
            v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey,
            providerId: 'example', accountSubject: { kind: 'providerSubject', id: 'backup' },
            observedAtMs: 900, fetchedAtMs: 900, staleAfterMs: 60_000,
            source: 'runtimeSignal', confidence: 'confirmed', state: 'loaded_data',
            meters: [{ meterId: 'weekly', label: 'Weekly', used: 70, limit: 100, unit: 'credits', utilizationPct: 70, remainingPct: 30, resetsAt: 100_000, status: 'ok', details: { limitCategory: 'usage_limit' } }],
        }, { sources: [{
            serviceId: buildQualifiedPluginContributionKey(service), profileId: 'backup',
            bindingKind: 'group_member', groupId: 'fallbacks', groupGeneration: 7,
        }] });
        const forbiddenEffect = async () => { throw new Error('read must not mutate or refresh'); };
        const coordinator = createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator({
            token: 'read-token', nowMs: () => 1_000,
            accountUsageStore,
            api: { readGroup: async () => currentGroup, listAccounts: async () => accounts(),
                setActiveAccount: forbiddenEffect, updateRuntimeState: forbiddenEffect },
            applyGeneration: forbiddenEffect, prepareCandidateForSwitch: forbiddenEffect,
            probeQuotaSnapshotsForGroup: forbiddenEffect,
        });
        const result = await coordinator.readSelection({ serviceId: service, groupId: 'fallbacks' });
        expect(result).toMatchObject({
            activeAccountRef: { service, accountId: 'primary' },
            activeSince,
        });
        expect(ConnectedServicePoolSelectionGetResponseV1Schema.parse({ group: currentGroup.ref, ...result })).toEqual({ group: currentGroup.ref, ...result });
        expect(result.observedAtMs).toBe(1_000);
        expect(result.selection.selected?.profileId).toBe('primary');
        expect(result.selection.decisionTrace.orderedEligibleCandidates.map((candidate) => candidate.profileId)).toEqual(['backup', 'primary']);
        expect(result.selection.decisionTrace.orderedEligibleCandidates[0]?.leastLimitedScore).toBe(30);
        expect(result.selection.decisionTrace.sticky).toBe(true);
        expect(currentGroup.activeConnectedAccountId).toBe('primary');
        expect(currentGroup.generation).toBe(7);
        const priority = await coordinator.readSelection({ serviceId: service, groupId: 'fallbacks',
            hypothetical: { strategy: 'priority' } });
        expect(priority.selection.decisionTrace.orderedEligibleCandidates.map(candidate => candidate.profileId)).toEqual(['primary', 'backup']);
        expect(priority.hypothetical).toEqual({ strategy: 'priority', atMs: 1_000 });
        const future = await coordinator.readSelection({ serviceId: service, groupId: 'fallbacks',
            hypothetical: { atMs: 100_001 } });
        expect(future.observedAtMs).toBe(1_000);
        expect(future.hypothetical).toEqual({ strategy: currentGroup.policy.strategy, atMs: 100_001 });
        expect(future.selection.decisionTrace.candidates.every(candidate => candidate.quotaEvidence.status === 'stale_or_missing')).toBe(true);
        expect(future.selection.decisionTrace.orderedEligibleCandidates.every(candidate => candidate.leastLimitedScore === null)).toBe(true);
        expect(await coordinator.readSelection({ serviceId: service, groupId: 'fallbacks' })).toEqual(result);
        expect(currentGroup.generation).toBe(7);
    });

    it.each(['missing-clock', 'mismatched-clock', 'manual-selection'] as const)(
        'reads the persisted active account with truthful selection time for %s',
        async scenario => {
            const activeSince = { accountId: scenario === 'mismatched-clock' ? 'backup' : 'primary', atMs: 100 };
            const base = group({ activeConnectedAccountId: 'primary', generation: 7, runtimeStateRevision: 3 });
            const currentGroup = QualifiedConnectedAccountGroupV4Schema.parse({
                ...base,
                policy: { ...base.policy, ...(scenario === 'manual-selection' ? { strategy: 'manual' } : {}) },
                // A legacy lastSwitchAt is not an identity-bound current selection time.
                state: { lastSwitchAt: 50, ...(scenario === 'missing-clock' ? {} : { activeSince }) },
            });
            const forbiddenEffect = async () => { throw new Error('read must not mutate or refresh'); };
            const coordinator = createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator({
                token: 'read-token', nowMs: () => 1_000,
                api: { readGroup: async () => currentGroup, listAccounts: async () => accounts(),
                    setActiveAccount: forbiddenEffect, updateRuntimeState: forbiddenEffect },
                applyGeneration: forbiddenEffect, prepareCandidateForSwitch: forbiddenEffect,
                probeQuotaSnapshotsForGroup: forbiddenEffect,
            });
            const result = await coordinator.readSelection({ serviceId: service, groupId: 'fallbacks' });
            expect(result).toMatchObject({
                activeAccountRef: { service, accountId: 'primary' },
                activeSince: scenario === 'manual-selection' ? activeSince : null,
            });
            expect(ConnectedServicePoolSelectionGetResponseV1Schema.parse({ group: currentGroup.ref, ...result })).toEqual({ group: currentGroup.ref, ...result });
            if (scenario === 'manual-selection') {
                expect(result.selection.selected).toBeNull();
                expect(result.selection.reason).toBe('manual_strategy');
            }
        },
    );

    it('refuses a selection read when captured requester authority retires during hydration', async () => {
        let current = true;
        const currentGroup = group({ activeConnectedAccountId: 'primary', generation: 7, runtimeStateRevision: 3 });
        const forbiddenEffect = async () => { throw new Error('read must not mutate'); };
        const coordinator = createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator({
            token: 'read-token', nowMs: () => 1_000, isCurrent: async () => current,
            api: { readGroup: async () => currentGroup, listAccounts: async () => { current = false; return accounts(); },
                setActiveAccount: forbiddenEffect, updateRuntimeState: forbiddenEffect },
            applyGeneration: forbiddenEffect,
        });
        await expect(coordinator.readSelection({ serviceId: service, groupId: 'fallbacks' })).rejects.toThrow('requester_session_not_current');
    });
    it('does not commit an Account group after requester admission is lost during its read', async () => {
        let current = true;
        let currentGroup = group({ activeConnectedAccountId: 'primary', generation: 7, runtimeStateRevision: 3 });
        const setActiveAccount = vi.fn(async () => {
            currentGroup = group({ activeConnectedAccountId: 'backup', generation: 8, runtimeStateRevision: 3 });
            return currentGroup;
        });
        const coordinator = createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator({
            token: 'bob-token', nowMs: () => 1_000,
            isCurrent: async () => current,
            api: {
                readGroup: async () => currentGroup,
                listAccounts: async () => { current = false; return accounts(); },
                setActiveAccount,
                updateRuntimeState: async () => currentGroup,
            },
            applyGeneration: async () => ({ ok: true as const, mode: 'spawn_next_turn' as const }),
        });
        await coordinator.switchBeforeTurn({ sessionId: 'bob-session', serviceId: service,
            groupId: 'fallbacks', reason: 'auth_expired', observedProfileId: 'primary' }).catch(() => undefined);
        expect(currentGroup.activeConnectedAccountId).toBe('primary');
        expect(setActiveAccount).not.toHaveBeenCalled();
    });

    it('keeps the active lent member until a failed turn can move the pool to an owned account', async () => {
        const baseGroup = group({ activeConnectedAccountId: 'primary', generation: 7, runtimeStateRevision: 3 });
        const borrowedMember = {
            v: 1, memberKey: 'borrowed-share',
            teamCredential: { teamId: 'upstream-team', resourceId: 'upstream-share' },
            priority: 1, enabled: true, state: {}, createdAt: 3, updatedAt: 3,
        } as const;
        let currentGroup = QualifiedConnectedAccountGroupV4Schema.parse({
            ...baseGroup, members: [...baseGroup.members, borrowedMember],
            activeConnectedAccountId: null, activeTeamCredentialMemberKey: borrowedMember.memberKey,
        });
        const coordinator = createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator({
            token: 'server-token', nowMs: () => 1_000,
            api: {
                readGroup: async () => currentGroup,
                listAccounts: async () => accounts(),
                setActiveAccount: async ({ mutation }) => {
                    expect(QualifiedConnectedAccountGroupActiveAccountV4Schema.parse(mutation)).toMatchObject({
                        connectedAccountId: 'primary', expectedGeneration: 7,
                        expectedIncarnation: baseGroup.incarnation, expectedRuntimeStateRevision: 3,
                    });
                    expect(mutation).not.toHaveProperty('expectedSource');
                    return currentGroup = { ...currentGroup, activeConnectedAccountId: 'primary',
                        activeTeamCredentialMemberKey: undefined, generation: 8 };
                },
                updateRuntimeState: async () => { throw new Error('The lent account does not belong to this Account'); },
            },
            applyGeneration: async () => ({ ok: true, mode: 'spawn_next_turn' }),
        });
        const pool = { serviceId: service, groupId: 'fallbacks' };
        const selection = await coordinator.readSelection(pool);
        expect(selection.activeAccountRef).toBeNull();
        const activeProfileId = selection.selection.decisionTrace.activeProfileId;
        expect(activeProfileId).toBeTruthy();
        expect(await coordinator.switchBeforeTurn({ ...pool, reason: 'soft_threshold', allowCurrentProfileRetry: true }))
            .toMatchObject({ generation: 7 });
        expect(currentGroup.activeTeamCredentialMemberKey).toBe(borrowedMember.memberKey);

        expect(await coordinator.switchAfterClassifiedFailure({ ...pool, reason: 'usage_limit',
            observedProfileId: activeProfileId, limitCategory: 'usage_limit', quotaScope: 'account',
        })).toMatchObject({ status: 'switched', activeProfileId: 'primary', generation: 8 });
        expect(currentGroup.activeConnectedAccountId).toBe('primary');
    });

    it.each([
        { recoveryMode: 'wait_until_reset', wake: 'timer' },
        { recoveryMode: 'switch_or_wait', wake: 'check' },
    ] as const)('retries only the refused Team loan at its evidenced reset ($wake)', async ({ recoveryMode, wake }) => {
        vi.useFakeTimers();
        vi.setSystemTime(1_000);
        const resetAtMs = 61_000;
        const sessionId = 'borrowed-pool-session';
        const groupId = 'fallbacks';
        const serviceId = buildQualifiedPluginContributionKey(service);
        const loan = {
            v: 1, memberKey: 'chosen-loan',
            teamCredential: { teamId: 'upstream-team', resourceId: 'chosen-share' },
            priority: 2, enabled: true, state: {}, createdAt: 3, updatedAt: 3,
        } as const;
        const baseGroup = group({ activeConnectedAccountId: 'primary', generation: 7, runtimeStateRevision: 3 });
        const currentGroup = QualifiedConnectedAccountGroupV4Schema.parse({
            ...baseGroup, activeConnectedAccountId: null, activeTeamCredentialMemberKey: loan.memberKey,
            policy: { ...baseGroup.policy, recoveryMode },
            members: [
                ...baseGroup.members.map(member => ({ ...member, enabled: false })),
                loan,
                { ...loan, memberKey: 'another-loan', teamCredential: { ...loan.teamCredential, resourceId: 'another-share' }, priority: 1 },
            ],
        });
        const setActiveAccount = vi.fn(async () => { throw new Error('Recovery must keep the chosen Team loan'); });
        const applyGeneration = vi.fn(async () => { throw new Error('The loan is already installed in the Session'); });
        const coordinator = createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator({
            token: 'server-token', nowMs: Date.now,
            api: {
                readGroup: async () => currentGroup,
                listAccounts: async () => accounts(),
                setActiveAccount,
                updateRuntimeState: async () => { throw new Error('The lent account does not belong to this Account'); },
            },
            applyGeneration,
        });
        const continueAfterRuntimeAuthSwitch = vi.fn();
        const tracked = { trackingKey: legacyPidSessionTrackingKey(112), pid: 112, startedBy: 'daemon', happySessionId: sessionId,
            spawnOptions: { directory: '/repo' } };
        const selection = await coordinator.readSelection({ serviceId: service, groupId });
        const profileId = selection.selection.decisionTrace.activeProfileId;
        if (!profileId) throw new Error('The qualified group must identify its chosen loan');
        const classification: ConnectedServiceRuntimeFailureClassification = {
            kind: 'usage_limit', limitCategory: 'usage_limit', serviceId, groupId, profileId, groupGeneration: 7,
            resetsAtMs: resetAtMs, retryAfterMs: null, quotaScope: 'account',
            action: null, planType: null, rateLimits: null, source: 'structured_provider_error',
            runtimeIssueFingerprint: 'usage-limit:example:turn-1:1000:no-reset',
        };
        const recover = (failure: ConnectedServiceRuntimeFailureClassification, retry = false) =>
            handleConnectedServiceRuntimeAuthFailureForSession({
                getChildren: () => [tracked], sessionId, classification: failure,
                sourceAuthorization: { status: 'authorized', tracked, inactive: null,
                    sourceBinding: { serviceId, groupId, profileId, generation: 7, credentialRevision: null } },
                recoveryInvocationSource: retry ? 'scheduler_retry' : 'daemon_report',
                switchCoordinator: {
                    switchAfterClassifiedFailure: input => coordinator.switchAfterClassifiedFailure({ ...input, serviceId: service }),
                },
                continueAfterRuntimeAuthSwitch,
            });
        const scheduler = new RuntimeAuthRecoveryScheduler({
            nowMs: Date.now, recover: ({ classification: failure }) => recover(failure, true),
        });
        try {
            const intake = await scheduler.beginClassifiedFailure({
                reportId: 'runtime-auth-report:team-loan-refusal', sessionId, classification, resumePromptMode: 'standard',
            });
            if (intake.status !== 'scheduled' || !intake.attemptId) throw new Error('Expected the Team loan refusal to enter recovery');
            const result = await recover(classification);
            expect(result).toMatchObject({ status: 'switch_attempted', result: { status: 'no_eligible_member' } });
            await scheduler.settleResultByKey({ sessionId, serviceId, groupId, profileId,
                expectedAttemptId: intake.attemptId, result, classificationFailureKind: classification.kind,
                classificationResetsAtMs: resetAtMs });
            expect(scheduler.read(sessionId)).toMatchObject({ status: 'waiting', nextRetryAtMs: resetAtMs });

            if (wake === 'check') {
                vi.setSystemTime(resetAtMs - 1);
                await checkRuntimeAuthUsageLimitRecovery({ scheduler, sessionId, attemptId: intake.attemptId });
                expect(continueAfterRuntimeAuthSwitch).not.toHaveBeenCalled();
                vi.setSystemTime(resetAtMs);
                await checkRuntimeAuthUsageLimitRecovery({ scheduler, sessionId, attemptId: intake.attemptId });
            } else {
                await vi.advanceTimersByTimeAsync(resetAtMs - Date.now() - 1);
                expect(continueAfterRuntimeAuthSwitch).not.toHaveBeenCalled();
                await vi.advanceTimersByTimeAsync(1);
            }

            expect(continueAfterRuntimeAuthSwitch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
                activeProfileId: profileId, action: 'hot_applied',
            }));
            expect(scheduler.read(sessionId)).toMatchObject({ status: 'resumed_awaiting_proof' });
            expect(setActiveAccount).not.toHaveBeenCalled();
            expect(applyGeneration).not.toHaveBeenCalled();
        } finally {
            scheduler.dispose();
            vi.useRealTimers();
        }
    });

    it.each([true, false])('PORT-PS-AB selects before disabling the active model-ineligible member (replacement %s)', async usable => {
        const baseGroup = group({ activeConnectedAccountId: 'primary', generation: 7, runtimeStateRevision: 3 });
        const borrowedMember = {
            v: 1,
            memberKey: 'borrowed-share',
            teamCredential: { teamId: 'upstream-team', resourceId: 'upstream-share' },
            priority: 30,
            enabled: true,
            state: { autoDisabledReason: 'model_not_entitled' },
            createdAt: 3,
            updatedAt: 3,
        } satisfies QualifiedConnectedAccountGroupV4['members'][number];
        let currentGroup = QualifiedConnectedAccountGroupV4Schema.parse({
            ...baseGroup,
            members: [...baseGroup.members, borrowedMember],
            policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2, autoSwitch: true, autoDisablePlanInvalidAccounts: true },
        });
        const borrowedBefore = currentGroup.members.at(-1);
        if (!usable) currentGroup = { ...currentGroup, members: currentGroup.members.map(member =>
            isOwnedQualifiedConnectedAccountGroupMemberV4(member) && member.connectedAccountId === 'backup'
            ? { ...member, state: { authInvalidUntilMs: 100_000 } } : member) };
        const effects: string[] = [];
        const coordinator = createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator({
            token: 'server-token', nowMs: () => 1_000,
            api: {
                readGroup: async () => currentGroup, listAccounts: async () => accounts(),
                setActiveAccount: async ({ mutation }) => {
                    const selection = QualifiedConnectedAccountGroupActiveAccountV4Schema.parse(mutation);
                    if (!('connectedAccountId' in selection)) throw new Error('Expected to select an owned member');
                    effects.push('select:' + selection.connectedAccountId);
                    return currentGroup = { ...currentGroup, activeConnectedAccountId: selection.connectedAccountId, generation: currentGroup.generation + 1 };
                },
                updateRuntimeState: async ({ patch }) => {
                    const { memberStates } = QualifiedConnectedAccountGroupRuntimeStatePatchV4Schema.parse(patch).runtimeState;
                    currentGroup = { ...currentGroup, runtimeStateRevision: currentGroup.runtimeStateRevision + 1,
                        members: currentGroup.members.map(member => {
                            if (!isOwnedQualifiedConnectedAccountGroupMemberV4(member)) return member;
                            const change = memberStates.find(change =>
                                'connectedAccountId' in change && change.connectedAccountId === member.connectedAccountId);
                            return change ? { ...member, state: change.state } : member;
                        }) };
                    return currentGroup;
                },
                updateMember: async ({ mutation }) => {
                    const change = QualifiedConnectedAccountGroupMemberMutationV4Schema.parse(mutation);
                    if (!('connectedAccountId' in change)) throw new Error('Expected to disable an owned member');
                    const { connectedAccountId, state } = change;
                    effects.push('disable:' + connectedAccountId);
                    // Simulate the real server fallback: disabling the active member chooses priority, so doing this first is wrong.
                    if (currentGroup.activeConnectedAccountId === connectedAccountId) effects.push('server-fallback');
                    return currentGroup = { ...currentGroup, generation: currentGroup.generation + 1,
                        members: currentGroup.members.map(member =>
                            isOwnedQualifiedConnectedAccountGroupMemberV4(member) && member.connectedAccountId === connectedAccountId
                                ? QualifiedConnectedAccountGroupMemberV4Schema.parse({ ...member, enabled: false, state: state ?? member.state }) : member) };
                },
            },
            applyGeneration: async () => ({ ok: true, mode: 'spawn_next_turn' }),
        });
        await coordinator.switchAfterClassifiedFailure({ serviceId: service, groupId: 'fallbacks', reason: 'plan',
            limitCategory: 'plan_invalid', quotaScope: 'model', providerLimitId: 'gpt-5.6-sol', observedProfileId: 'primary', planType: 'free' });
        expect(effects).toEqual(usable ? ['select:backup', 'disable:primary'] : []);
        expect(currentGroup.activeConnectedAccountId).toBe(usable ? 'backup' : 'primary');
        expect(currentGroup.members.find(member => isOwnedQualifiedConnectedAccountGroupMemberV4(member) && member.connectedAccountId === 'primary')).toMatchObject({
            enabled: !usable, state: { autoDisabledReason: 'model_not_entitled',
                modelUnavailableUntilMsByModelId: { 'gpt-5.6-sol': 1_000 + currentGroup.policy.cooldownMs } },
        });
        expect(currentGroup.members).toContainEqual(borrowedBefore);
    });

    it('PORT-PS-AB still disables an already inactive failed member without invoking server fallback', async () => {
        let currentGroup = group({ activeConnectedAccountId: 'backup', generation: 8, runtimeStateRevision: 3 });
        currentGroup = { ...currentGroup, policy: { ...currentGroup.policy, autoDisablePlanInvalidAccounts: true } };
        const disabled: string[] = [];
        const coordinator = createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator({ token: 'server-token', nowMs: () => 1_000,
            api: { readGroup: async () => currentGroup, listAccounts: async () => accounts(),
                setActiveAccount: async () => { throw new Error('The replacement is already selected'); },
                updateRuntimeState: async () => currentGroup,
                updateMember: async ({ mutation }) => {
                    const change = QualifiedConnectedAccountGroupMemberMutationV4Schema.parse(mutation);
                    if (!('connectedAccountId' in change)) throw new Error('Expected to disable an owned member');
                    const { connectedAccountId, state } = change;
                    expect(connectedAccountId).not.toBe(currentGroup.activeConnectedAccountId);
                    disabled.push(connectedAccountId);
                    return currentGroup = { ...currentGroup, generation: currentGroup.generation + 1,
                        members: currentGroup.members.map(member => isOwnedQualifiedConnectedAccountGroupMemberV4(member) && member.connectedAccountId === connectedAccountId
                            ? QualifiedConnectedAccountGroupMemberV4Schema.parse({ ...member, enabled: false, state: state ?? member.state }) : member) };
                },
            }, applyGeneration: async () => ({ ok: true }),
        });
        await coordinator.switchAfterClassifiedFailure({ serviceId: service, groupId: 'fallbacks', observedProfileId: 'primary',
            reason: 'plan', limitCategory: 'plan_invalid', quotaScope: 'model', providerLimitId: 'restricted-model' });
        expect(disabled).toEqual(['primary']);
        expect(currentGroup.activeConnectedAccountId).toBe('backup');
    });

    it.each(['classified-model', 'live-model'])('PORT-PS-AB observes model eligibility and persists superseded plan evidence (%s)', async model => {
        let currentGroup = group({ activeConnectedAccountId: 'backup', generation: 8, runtimeStateRevision: 3 });
        currentGroup = { ...currentGroup, policy: { ...currentGroup.policy, autoDisablePlanInvalidAccounts: true },
            members: currentGroup.members.map(member => isOwnedQualifiedConnectedAccountGroupMemberV4(member) && member.connectedAccountId === 'backup'
                ? QualifiedConnectedAccountGroupMemberV4Schema.parse({ ...member, state: { modelUnavailableUntilMsByModelId: { [model]: 100_000 } } }) : member) };
        const coordinator = createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator({ token: 'server-token', nowMs: () => 1_000,
            resolveRequiredModelIds: () => model === 'live-model' ? [model] : [],
            api: { readGroup: async () => currentGroup, listAccounts: async () => accounts(),
                setActiveAccount: async () => { throw new Error('Observation must not select'); },
                updateRuntimeState: async () => { throw new Error('Inactive plan failure must use the existing member owner'); },
                updateMember: async ({ mutation }) => {
                    const change = QualifiedConnectedAccountGroupMemberMutationV4Schema.parse(mutation);
                    if (!('connectedAccountId' in change)) throw new Error('Expected to disable an owned member');
                    const { connectedAccountId, state } = change;
                    expect(connectedAccountId).toBe('primary');
                    return currentGroup = { ...currentGroup, generation: currentGroup.generation + 1,
                        members: currentGroup.members.map(member => isOwnedQualifiedConnectedAccountGroupMemberV4(member) && member.connectedAccountId === connectedAccountId
                            ? QualifiedConnectedAccountGroupMemberV4Schema.parse({ ...member, enabled: false, state: state ?? member.state }) : member) };
                },
            }, applyGeneration: async () => ({ ok: true }),
        });
        await expect(coordinator.observeCurrentGenerationForRecovery({ serviceId: service, groupId: 'fallbacks', observedProfileId: 'primary',
            modelId: model === 'classified-model' ? model : undefined,
            failure: { reason: 'plan', limitCategory: 'plan_invalid', quotaScope: 'model', providerLimitId: 'classified-model', planType: 'free' },
        })).resolves.toMatchObject({ status: 'no_eligible_member', activeProfileId: 'backup',
            excluded: expect.arrayContaining([expect.objectContaining({ profileId: 'backup', reason: 'plan_unavailable' })]) });
        expect(currentGroup.members.find(member => isOwnedQualifiedConnectedAccountGroupMemberV4(member) && member.connectedAccountId === 'primary')).toMatchObject({ enabled: false,
            state: { autoDisabledReason: 'model_not_entitled', modelUnavailableUntilMsByModelId: { 'classified-model': 1_000 + currentGroup.policy.cooldownMs } } });
    });

    it('PORT-PS-AB consumes live-session model requirements at the qualified owner', async () => {
        let currentGroup = group({ activeConnectedAccountId: 'primary', generation: 7, runtimeStateRevision: 3 });
        currentGroup = { ...currentGroup, members: currentGroup.members.map(member => isOwnedQualifiedConnectedAccountGroupMemberV4(member) && member.connectedAccountId === 'backup'
            ? { ...member, state: { modelUnavailableUntilMsByModelId: { 'live-model': 100_000 } } } : member) };
        const effects: string[] = [];
        const options = { token: 'server-token', nowMs: () => 1_000, resolveRequiredModelIds: () => ['live-model'],
            api: { readGroup: async () => currentGroup, listAccounts: async () => accounts(),
                setActiveAccount: async () => { effects.push('commit'); return currentGroup; }, updateRuntimeState: async () => currentGroup },
            applyGeneration: async () => ({ ok: true as const }),
        };
        const coordinator = createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator(options);
        await expect(coordinator.switchAfterClassifiedFailure({ serviceId: service, groupId: 'fallbacks', observedProfileId: 'primary', reason: 'auth_expired' }))
            .resolves.toMatchObject({ status: 'no_eligible_member' });
        expect(effects).toEqual([]);
    });

    it.each(['quota reset', 'plan refusal'] as const)('settles a plan refusal with a backup %s', async backup => {
        vi.useFakeTimers();
        vi.setSystemTime(1_000);
        const resetAtMs = 180_000;
        const modelId = 'restricted-model';
        const groupId = 'fallbacks';
        const serviceId = buildQualifiedPluginContributionKey(service);
        const sessionId = 'plan-recovery-session';
        let currentGroup = group({ activeConnectedAccountId: 'primary', generation: 7, runtimeStateRevision: 3 });
        currentGroup = { ...currentGroup, members: currentGroup.members.map(member =>
            isOwnedQualifiedConnectedAccountGroupMemberV4(member) && member.connectedAccountId === 'backup'
                ? QualifiedConnectedAccountGroupMemberV4Schema.parse({ ...member, state: backup === 'quota reset'
                    ? { lastFailureKind: 'usage_limit', quotaExhaustedUntilMs: resetAtMs, providerResetsAtMs: resetAtMs }
                    : { modelUnavailableUntilMsByModelId: { [modelId]: resetAtMs } } })
                : member) };
        const coordinator = createPoolWakeCoordinator({ poolService: service, groupId,
            accountUsageStore: createProviderAccountUsageStore(), readGroup: () => currentGroup,
            writeGroup: next => { currentGroup = next; } });
        const classification: ConnectedServiceRuntimeFailureClassification = {
            kind: 'plan', limitCategory: 'plan_invalid', serviceId, groupId, profileId: 'primary',
            resetsAtMs: null, retryAfterMs: null, quotaScope: 'model', providerLimitId: modelId,
            action: null, planType: null, rateLimits: null, source: 'structured_provider_error',
            runtimeIssueFingerprint: 'plan:restricted-model',
        };
        const recover = async () => ({ status: 'switch_attempted' as const, result: await coordinator.switchAfterClassifiedFailure({
            serviceId: service, groupId, sessionId, reason: classification.kind, observedProfileId: classification.profileId,
            limitCategory: classification.limitCategory, quotaScope: classification.quotaScope, providerLimitId: modelId,
        }) });
        const wakeAtMs: number[] = [];
        const scheduler = new RuntimeAuthRecoveryScheduler({ nowMs: Date.now, recover: async () => {
            wakeAtMs.push(Date.now());
            return await recover();
        } });
        try {
            const intake = await scheduler.beginClassifiedFailure({ sessionId, classification, resumePromptMode: 'standard' });
            if (intake.status !== 'scheduled') throw new Error('Expected the Session to enter recovery');
            const result = await recover();
            expect(result.result).toMatchObject({ status: 'no_eligible_member', groupExhausted: true,
                excluded: expect.arrayContaining([expect.objectContaining({ profileId: 'backup', retryAtMs: resetAtMs,
                    reason: backup === 'quota reset' ? 'quota_exhausted' : 'plan_unavailable' })]) });
            const settled = await scheduler.settleResultByKey({ sessionId, serviceId, groupId, profileId: classification.profileId,
                expectedAttemptId: intake.attemptId, result, classificationFailureKind: classification.kind, classificationResetsAtMs: null });
            if (backup === 'quota reset') {
                expect(settled).toMatchObject({ status: 'waiting', nextRetryAtMs: resetAtMs });
            } else {
                expect(settled).toMatchObject({ status: 'cancelled', terminalReason: 'no_eligible_member', nextRetryAtMs: null });
            }
            await vi.advanceTimersByTimeAsync(resetAtMs - Date.now() - 1);
            expect(wakeAtMs).toEqual([]);
            await vi.advanceTimersByTimeAsync(1);
            expect(wakeAtMs).toEqual(backup === 'quota reset' ? [resetAtMs] : []);
        } finally {
            scheduler.dispose();
            vi.useRealTimers();
        }
    });

    const currentAccountRecovery = {
        Codex: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, providerId: 'openai-codex',
            meterId: 'five_hour', organization: null },
        Claude: { service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' }, providerId: 'claude',
            meterId: 'five_hour', organization: 'stand-in-organization' },
    } as const;

    const poolWakeCases = [
        { member: 'current', provider: 'Codex', change: 'dated refusal despite headroom' },
        { member: 'current', provider: 'Claude', change: 'dated refusal despite headroom' },
        { member: 'current', provider: 'Codex', change: 'single account, dated refusal despite headroom' },
        { member: 'current', provider: 'Claude', change: 'single account, dated refusal despite headroom' },
        { member: 'current', provider: 'Codex', change: 'parked Run alone' },
        { member: 'current', provider: 'Codex', change: 'parked Run beside a Session' },
        { member: 'current', provider: 'Codex', change: 'stopped probe leaves room for the next Session' },
        { member: 'current', provider: 'Codex', change: 'failed Session leaves room for the next reading' },
        { member: 'current', provider: 'Codex', change: 'failed Run leaves room for the next reading' },
        { member: 'current', provider: 'Codex', change: 'duplicate reading admits one waiter' },
        { member: 'current', provider: 'Codex', change: 'allowance' },
        { member: 'other', provider: 'Codex', change: 'allowance' },
        { member: 'current', provider: 'Claude', change: 'unnamed vendor account' },
        { member: 'other', provider: 'Claude', change: 'unnamed vendor account' },
        { member: 'current', provider: 'Codex', change: 'new generation' },
        { member: 'other', provider: 'Codex', change: 'new generation' },
        { member: 'current', provider: 'Codex', change: 'credit' },
        { member: 'other', provider: 'Codex', change: 'credit' },
        { member: 'current', provider: 'Claude', change: 'credit after stored headroom' },
        { member: 'current', provider: 'Claude', change: 'credit during refusal cooldown' },
        { member: 'current', provider: 'Claude', change: 'credit after refusal recording' },
        { member: 'other', provider: 'Claude', change: 'credit after refusal recording' },
        { member: 'current', provider: 'Claude', change: 'credit already present at refusal' },
        { member: 'other', provider: 'Claude', change: 'credit after only vendor readings' },
        { member: 'current', provider: 'Claude', change: 'credit after Stop' },
        { member: 'other', provider: 'Codex', change: 'unrelated window' },
        { member: 'other', provider: 'Codex', change: 'unrelated model allowance' },
    ] as const;

    it.each([
        ...(['stop', 'credit', 'resume', 'new message', 'later turn', 'earliest dated reset', 'dated reset', 'dated reset with readable usage'] as const)
            .map(wake => ({ name: wake, wake, poolWake: null })),
        ...poolWakeCases.map(poolWake => ({ name: `${poolWake.member} ${poolWake.provider}: ${poolWake.change}`, wake: null, poolWake })),
    ])('keeps vendor requests bounded while recovering pool usage limits ($name)', async ({ wake, poolWake }) => {
        const change = poolWake?.change;
        const runAlone = change === 'parked Run alone';
        const runBesideSession = change === 'parked Run beside a Session';
        const stopProbe = change === 'stopped probe leaves room for the next Session';
        const failedSession = change === 'failed Session leaves room for the next reading';
        const failedRun = change === 'failed Run leaves room for the next reading';
        const duplicateReading = change === 'duplicate reading admits one waiter';
        const checkNextReading = stopProbe || failedSession || failedRun || duplicateReading;
        const singleAccount = change === 'single account, dated refusal despite headroom' || runAlone || runBesideSession || checkNextReading;
        const datedRefusalWithHeadroom = singleAccount || change === 'dated refusal despite headroom';
        const creditDuringCooldown = change === 'credit during refusal cooldown';
        const hadStoredHeadroom = change === 'credit after stored headroom' || creditDuringCooldown;
        const hadCreditAtRefusal = change === 'credit already present at refusal';
        const vendorReadingsOnly = change === 'credit after only vendor readings';
        const stopBeforeCredit = change === 'credit after Stop';
        const recordClaudeUsage = change === 'credit after refusal recording' || hadCreditAtRefusal || vendorReadingsOnly || stopBeforeCredit;
        const useQualifiedRequest = recordClaudeUsage || datedRefusalWithHeadroom;
        const creditOnly = change === 'credit' || hadStoredHeadroom || recordClaudeUsage;
        const unrelatedAllowance = change === 'unrelated window' || change === 'unrelated model allowance';
        const recoveredProfileId = poolWake?.member === 'other' ? 'primary' : 'backup';
        const currentAccount = poolWake ? currentAccountRecovery[poolWake.provider] : null;
        const poolService = currentAccount?.service ?? service;
        vi.useFakeTimers();
        vi.setSystemTime(1_000);
        const accountUsageStore = createProviderAccountUsageStore();
        const serviceId = buildQualifiedPluginContributionKey(poolService);
        const groupId = 'fallbacks';
        const sessionId = 'pool-session';
        let currentGroup = group({ activeConnectedAccountId: 'primary', generation: 7, runtimeStateRevision: 3 });
        currentGroup = { ...currentGroup, ref: { ...currentGroup.ref, service: poolService } };
        if (singleAccount) currentGroup = { ...currentGroup, members: currentGroup.members.filter(member =>
            isOwnedQualifiedConnectedAccountGroupMemberV4(member) && member.connectedAccountId === 'primary') };
        const coordinator = createPoolWakeCoordinator({ poolService, groupId, accountUsageStore,
            readGroup: () => currentGroup, writeGroup: next => { currentGroup = next; } });
        const attempts: string[] = [];
        const interruptedMessage = 'Explain the change in this file';
        const vendorRequests: Array<{ profileId: string; message: string }> = [];
        const notices: string[] = [];
        const continuations: string[] = [];
        const tracked = { trackingKey: legacyPidSessionTrackingKey(112), pid: 112, startedBy: 'daemon' as const, happySessionId: sessionId,
            spawnOptions: { directory: '/repo' } };
        const peerSessionIds = stopProbe || failedSession || duplicateReading ? ['pool-peer-1']
            : datedRefusalWithHeadroom && !runAlone && !runBesideSession && !failedRun ? ['pool-peer-1', 'pool-peer-2'] : [];
        const runController = new AbortController();
        const runId = 'pool-execution-run';
        const unrelatedFailures: string[] = [];
        const runScheduler = new ConnectedServiceTemporaryThrottleRetryScheduler({
            nowMs: Date.now, resume: async () => ({ status: 'continued' }),
            store: { read: () => null, readAll: () => [], write: () => {}, remove: () => {} },
        });
        let runResult: string | undefined;
        let sessionChecks: Promise<void> = Promise.resolve();
        let runChecks: Promise<void> = Promise.resolve();
        const parkedSessionIds = [sessionId, ...peerSessionIds];
        const resumedSessions: string[] = [];
        const heldAskSession = 'pool-peer-ask';
        const credentialRevision = (profileId: string) => profileId === 'primary' ? primaryCredentialRevision : backupCredentialRevision;
        const vendorResetAtMs = Date.now() + (datedRefusalWithHeadroom ? 5 * 24 * 60 * 60_000 : 60_000);
        let creditRestored = false;
        const earliestDatedReset = wake === 'earliest dated reset';
        const datedReset = earliestDatedReset || wake === 'dated reset' || wake === 'dated reset with readable usage';
        let backupHasCredit = wake === 'later turn';
        let answers = 0;
        let providerProof: ReturnType<RuntimeAuthRecoveryScheduler['markProviderOutcomeProofByIdentity']> | undefined;
        const request = (profileId: string, message: string): ConnectedServiceRuntimeFailureClassification | null => {
            attempts.push(profileId);
            vendorRequests.push({ profileId, message });
            if (profileId === 'primary' ? creditRestored : backupHasCredit) {
                answers += 1;
                return null;
            }
            return {
                kind: 'usage_limit', limitCategory: 'usage_limit', serviceId, groupId, profileId,
                ...(currentAccount ? { groupGeneration: currentGroup.generation } : {}),
                ...(useQualifiedRequest ? { expectedCredentialRevision: credentialRevision(profileId) } : {}),
                ...(currentAccount && change !== 'unnamed vendor account' ? {
                    sourceProviderAccountId: `vendor-${profileId}`,
                    sourceProviderOrganizationId: currentAccount.organization,
                } : {}),
                resetsAtMs: datedRefusalWithHeadroom ? vendorResetAtMs
                    : currentAccount ? Date.now() + (profileId === 'primary' ? 3 : 2) * 60 * 60_000
                    : datedReset && profileId === 'primary' ? vendorResetAtMs
                    : earliestDatedReset ? vendorResetAtMs + 27 * 60_000
                    : null,
                retryAfterMs: null, quotaScope: currentAccount?.organization && !datedRefusalWithHeadroom ? 'organization' : 'account',
                providerLimitId: currentAccount?.meterId ?? 'weekly',
                action: null, planType: null, rateLimits: null, source: 'structured_provider_error',
                runtimeIssueFingerprint: `usage-limit:example:turn-${attempts.length}:${Date.now()}:no-reset`,
            };
        };
        const recoveryTrace: { status: string; quotaRecovery: boolean }[] = [];
        const continueRequest = (profileId: string, requesterSessionId = sessionId) => {
            continuations.push(profileId);
            if (stopProbe && requesterSessionId === sessionId) return;
            // The continuation request crosses the vendor boundary after the daemon adopts the target.
            setTimeout(async () => {
                if ((failedSession || duplicateReading) && requesterSessionId === sessionId) {
                    vendorRequests.push({ profileId, message: interruptedMessage });
                    if (failedSession) unrelatedFailures.push(requesterSessionId);
                    return;
                }
                const refusal = request(profileId, interruptedMessage);
                if (refusal) {
                    await recoverAfterRequest(refusal, true, requesterSessionId);
                } else {
                    providerProof = scheduler.markProviderOutcomeProofByIdentity({
                        sessionId: requesterSessionId, serviceId, groupId, profileId, groupGeneration: currentGroup.generation,
                        credentialRevision: credentialRevision(profileId), proofKind: 'provider_activity', observedAtMs: Date.now(),
                    });
                    await providerProof;
                    resumedSessions.push(requesterSessionId);
                    if (singleAccount) {
                        await recordQualifiedPoolAccountUsageSuccess({
                            token: 'fixture', service: poolService, groupId, profileId, groupGeneration: currentGroup.generation,
                            observedAtMs: Date.now(), assertCurrent: async () => {},
                            api: {
                                readGroup: async () => currentGroup,
                                updateRuntimeState: async ({ patch }) => {
                                    currentGroup = { ...currentGroup, runtimeStateRevision: currentGroup.runtimeStateRevision + 1,
                                        members: currentGroup.members.map(member => isOwnedQualifiedConnectedAccountGroupMemberV4(member)
                                            && member.connectedAccountId === profileId
                                            ? { ...member, state: patch.runtimeState.memberStates![0]!.state! } : member) };
                                    return currentGroup;
                                },
                            },
                            onCleared: () => wakePoolWaitersAfterAccountUsageSuccess({
                                store: accountUsageStore, sessions: scheduler, runs: runScheduler,
                                serviceId, groupId, observedAtMs: Date.now(), owns: async id => parkedSessionIds.includes(id),
                            }),
                        });
                    }
                }
            }, 1);
        };
        const recover = async (failure: ConnectedServiceRuntimeFailureClassification, retry = false, requesterSessionId = sessionId) => {
            const settled = useQualifiedRequest
                ? await handleConnectedServiceRuntimeAuthFailureForSession({
                    getChildren: () => [{ ...tracked, happySessionId: requesterSessionId }],
                    sessionId: requesterSessionId, classification: failure,
                    recoveryInvocationSource: retry ? 'scheduler_retry' : 'daemon_report',
                    resolveRegisteredRuntimeAuthFailureSource: async () => {
                        const profileId = currentGroup.activeConnectedAccountId;
                        return profileId ? { serviceId, groupId, profileId, generation: currentGroup.generation,
                            credentialRevision: credentialRevision(profileId) } : null;
                    },
                    switchCoordinator: {
                        switchAfterClassifiedFailure: input => coordinator.switchAfterClassifiedFailure({ ...input, serviceId: poolService }),
                    },
                    continueAfterRuntimeAuthSwitch: ({ activeProfileId }) => {
                        if (!activeProfileId) throw new Error('Expected the pool to adopt an account');
                        continueRequest(activeProfileId, requesterSessionId);
                    },
                })
                : { status: 'switch_attempted' as const, result: await coordinator.switchAfterClassifiedFailure({
                    serviceId: poolService, groupId, sessionId, reason: failure.kind, observedProfileId: failure.profileId,
                    providerLimitId: failure.providerLimitId, quotaScope: failure.quotaScope, resetsAtMs: failure.resetsAtMs,
                    replayedFailureObservedAtMs: failure.replayedFailureObservedAtMs, allowCurrentProfileRetry: retry,
                    usageLimitRecoveryStartedAtMs: failure.usageLimitRecoveryStartedAtMs,
                    allowUnprovenUsageLimitRetry: failure.allowUnprovenUsageLimitRetry,
                }) };
            if (settled.status !== 'switch_attempted') throw new Error(`Unexpected recovery result: ${settled.status}`);
            const { result } = settled;
            recoveryTrace.push({ status: result.status, quotaRecovery: 'quotaRecovery' in result && result.quotaRecovery !== undefined });
            if (!useQualifiedRequest && (result.status === 'switched' || result.status === 'observed_generation')) {
                if (!result.activeProfileId) throw new Error('Expected the pool to adopt an account');
                continueRequest(result.activeProfileId);
            }
            return settled;
        };
        const recoverAfterRequest = async (failure: ConnectedServiceRuntimeFailureClassification, usageLimitContinuation = false,
            requesterSessionId = sessionId) => {
            if (recordClaudeUsage && !(vendorReadingsOnly && failure.profileId === recoveredProfileId)) {
                await recordRefusalUsage(failure);
            }
            const intake = await scheduler.beginClassifiedFailure({
                reportId: `pool-report-${attempts.length}`, sessionId: requesterSessionId, classification: failure, resumePromptMode: 'standard',
                usageLimitContinuation,
            });
            if (intake.status !== 'scheduled') throw new Error('Expected intake to admit a new failure');
            const result = await recover({
                ...failure, usageLimitRecoveryStartedAtMs: intake.armedAtMs,
                replayedFailureObservedAtMs: readRuntimeAuthUsageLimitFailureAtMs(failure.runtimeIssueFingerprint),
            }, false, requesterSessionId);
            const settlement = { sessionId: requesterSessionId, serviceId, groupId, profileId: failure.profileId,
                expectedAttemptId: intake.attemptId, result, classificationFailureKind: failure.kind, classificationResetsAtMs: failure.resetsAtMs };
            await scheduler.settleResultByKey(settlement);
            if (result.result.status === 'switched' || result.result.status === 'observed_generation') {
                await scheduler.markAwaitingProviderOutcomeProofByKey(settlement);
            }
        };
        const scheduler = new RuntimeAuthRecoveryScheduler({
            nowMs: Date.now, recover: ({ classification, sessionId: requesterSessionId }) => recover(classification, true, requesterSessionId),
        });
        const recordRefusalUsage = async (failure: ConnectedServiceRuntimeFailureClassification) => {
            const profileId = failure.profileId;
            if (!profileId) throw new Error('Expected the refusing account in this journey');
            const source = { serviceId, profileId, bindingKind: 'group_member' as const, groupId, groupGeneration: currentGroup.generation };
            const records: Promise<unknown>[] = [];
            await recordClaudeRuntimeProviderAccountUsageSnapshot({
                ctx: {
                    agentRuntime: {
                        nativeHome: { async readFiles() { return {
                            '.claude.json': new TextEncoder().encode(JSON.stringify({ oauthAccount: {
                                accountUuid: `vendor-${profileId}`, organizationUuid: currentAccount?.organization,
                            } })),
                        }; } },
                        accountUsage: {
                            async resolveSourceContext() { return { ...source, serviceId: 'claude-subscription' }; },
                            async recordSnapshot({ snapshot }) {
                                const canonical = canonicalizeAgentAccountUsageSnapshot(snapshot);
                                if (!canonical) throw new Error('Expected Claude to report a usable snapshot shape');
                                const recording = recordProviderAccountUsageSnapshotForSession({
                                    getChildren: () => [{ happySessionId: sessionId }], store: accountUsageStore,
                                    persistence: null, observation: { sources: [source] }, sessionId,
                                    snapshot: normalizeAcquiredProviderAccountUsageSnapshot(canonical, { kind: 'acquired', acquiredAtMs: Date.now() }),
                                    resolveAuthoritativeSource: async () => source,
                                });
                                records.push(recording);
                                await recording;
                                return { status: 'recorded' };
                            },
                        },
                    },
                    logger: { debug() {}, warn() {} },
                },
                sessionId, policyDisposition: 'evidence_only',
                evidence: { type: 'rate_limit_event', rate_limit_info: {
                    status: 'rejected', rateLimitType: 'five_hour', utilization: 1, resetsAt: (failure.resetsAtMs ?? 0) / 1000,
                } },
            });
            expect(await Promise.all(records)).toEqual([expect.objectContaining({ status: 'snapshot_advanced' })]);
        };
        const observeUsage = (profileId: string, remainingPct: number, resetsAt: number, creditRemaining = 0, observedAtMs = Date.now()) => {
            if (!currentAccount) throw new Error('Expected an account for the usage observation');
            const unrelated = unrelatedAllowance && remainingPct > 0;
            const meterId = unrelated ? (change === 'unrelated window' ? 'weekly' : 'model_allowance') : currentAccount.meterId;
            const recordKey = {
                providerId: currentAccount.providerId, accountSubjectId: `vendor-${profileId}`,
                subjectKind: 'account' as const,
                ...(currentAccount.organization ? { quotaScope: 'organization' as const, quotaScopeId: currentAccount.organization }
                    : { quotaScope: 'account' as const }),
            };
            accountUsageStore.recordSnapshot({
                v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey,
                providerId: currentAccount.providerId, accountSubject: { kind: 'providerSubject', id: recordKey.accountSubjectId },
                observedAtMs, fetchedAtMs: Date.now(), staleAfterMs: 120_000,
                source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data',
                meters: recordClaudeUsage || (datedRefusalWithHeadroom && poolWake?.provider === 'Claude') ? parseClaudeSubscriptionUsageMeters({
                    five_hour: { utilization: 100 - remainingPct, resets_at: new Date(resetsAt).toISOString() },
                    seven_day: { utilization: 40, resets_at: new Date(resetsAt + 60 * 60_000).toISOString() },
                    extra_usage: {
                        is_enabled: true,
                        utilization: vendorReadingsOnly && creditRemaining > 0 ? null : 100 - creditRemaining,
                        used_credits: 100 - creditRemaining,
                        monthly_limit: 100,
                    },
                }) : [{ meterId, label: meterId, used: 100 - remainingPct, limit: 100, unit: 'unknown',
                    utilizationPct: 100 - remainingPct, remainingPct, resetsAt, status: 'ok',
                    ...(unrelated && change === 'unrelated model allowance' ? { modelFamilies: ['unrelated-model'] } : {}),
                    details: { limitCategory: 'usage_limit', providerLimitId: meterId } },
                    ...(creditOnly ? [{ meterId: 'credits', label: 'Credits', used: null, limit: null,
                        unit: 'credits' as const, utilizationPct: null, remaining: creditRemaining, resetsAt: null, status: 'ok' as const, details: {} }] : [])],
            }, { sources: [
                { serviceId, profileId, bindingKind: 'profile' },
                { serviceId, profileId, bindingKind: 'group_member', groupId, groupGeneration: currentGroup.generation },
            ], live: true });
        };
        try {
            if (hadStoredHeadroom) observeUsage('backup', 95, Date.now() + 2 * 60 * 60_000);
            const firstReadingAtMs = Date.now();
            if (useQualifiedRequest) {
                observeUsage('primary', 95, Date.now() + 3 * 60 * 60_000, hadCreditAtRefusal ? 30 : 0);
                observeUsage('backup', 95, Date.now() + 2 * 60 * 60_000, hadCreditAtRefusal ? 30 : 0);
                await vi.advanceTimersByTimeAsync(1);
            }
            const initialRefusal = request('primary', interruptedMessage);
            if (!initialRefusal) throw new Error('Expected the initial request to be refused');
            await recoverAfterRequest(initialRefusal);
            if (datedReset) {
                await vi.advanceTimersByTimeAsync(59_999);
                expect(attempts).toEqual(['primary', 'backup']);
                if (earliestDatedReset) {
                    expect(scheduler.read(sessionId)).toMatchObject({ status: 'waiting', nextRetryAtMs: vendorResetAtMs });
                    creditRestored = true;
                }
                await vi.advanceTimersByTimeAsync(2);
                expect(attempts).toEqual(['primary', 'backup', 'primary']);
                await vi.advanceTimersByTimeAsync(180_000);
                expect(attempts).toHaveLength(3);
                if (earliestDatedReset) {
                    expect(vendorRequests.slice(2)).toEqual([{ profileId: 'primary', message: interruptedMessage }]);
                    expect(answers).toBe(1);
                    expect(scheduler.read(sessionId)?.status).toBe('recovered');
                    return;
                }
                expect(scheduler.read(sessionId)).toMatchObject({ status: 'waiting', nextRetryAtMs: null });
                if (wake === 'dated reset') return;
            } else {
                await vi.advanceTimersByTimeAsync(1);
            }
            if (currentAccount) {
                const parkedProfile = singleAccount ? 'primary' : 'backup';
                const parkedAttempts = singleAccount ? ['primary'] : ['primary', 'backup'];
                expect(currentGroup.activeConnectedAccountId).toBe(parkedProfile);
                expect(attempts).toEqual(parkedAttempts);
                expect(scheduler.read(sessionId)?.status).toBe('waiting');
                const quotaChecks: Promise<void>[] = [];
                const matches: boolean[] = [];
                const unsubscribe = subscribeRuntimeAuthQuota({
                    store: accountUsageStore, now: Date.now, isQuiescing: () => false,
                    readGroup: async () => currentGroup,
                    wakeMatchingQuotaRecoveries: input => {
                        const check = (async () => {
                            if (failedRun) {
                                // Let the Run receive its admission before the Session on the first reading.
                                await Promise.resolve();
                                await runChecks;
                            }
                            await scheduler.wakeMatchingQuotaRecoveries({ ...input, matches: async intent => {
                                const matched = await input.matches(intent);
                                matches.push(Boolean(matched));
                                return matched;
                            } });
                        })();
                        sessionChecks = check;
                        quotaChecks.push(check);
                        return check;
                    },
                    wakeMatchingRunQuotaRecoveries: input => {
                        const check = (async () => {
                            // Make the Session reach admission first when both are eligible.
                            if (runBesideSession) await sessionChecks;
                            await runScheduler.wakeMatchingQuotaRecoveries(input);
                        })();
                        runChecks = check;
                        quotaChecks.push(check);
                        return check;
                    },
                    owns: async id => parkedSessionIds.includes(id),
                });
                try {
                    const primaryReset = Date.now() + 3 * 60 * 60_000;
                    const backupReset = Date.now() + 2 * 60 * 60_000;
                    if (datedRefusalWithHeadroom) {
                        const parkedRevision = credentialRevision(parkedProfile);
                        const otherWait = 'pool-peer-switch-limit';
                        const other = await scheduler.beginClassifiedFailure({
                            sessionId: otherWait, reportId: otherWait, resumePromptMode: 'standard',
                            classification: { ...initialRefusal, profileId: parkedProfile, resetsAtMs: vendorResetAtMs,
                                groupGeneration: currentGroup.generation, expectedCredentialRevision: parkedRevision },
                        });
                        if (other.status !== 'scheduled') throw new Error('Expected to admit the unrelated recovery');
                        await scheduler.settleResultByKey({ sessionId: otherWait, serviceId, groupId, profileId: parkedProfile,
                            expectedAttemptId: other.attemptId, classificationFailureKind: 'usage_limit', classificationResetsAtMs: vendorResetAtMs,
                            result: { status: 'switch_attempted', result: { status: 'quota_proof_unavailable',
                                activeProfileId: parkedProfile, retryAtMs: vendorResetAtMs } },
                        });
                        parkedSessionIds.push(otherWait);
                        const otherWaitAttemptCount = scheduler.read(otherWait)?.attemptCount;
                        if (singleAccount) parkedSessionIds.push(heldAskSession);
                        for (const peerSessionId of singleAccount ? [...peerSessionIds, heldAskSession] : peerSessionIds) {
                            const peerIntake = await scheduler.beginClassifiedFailure({
                                sessionId: peerSessionId, reportId: peerSessionId, resumePromptMode: 'standard',
                                classification: { ...initialRefusal, profileId: parkedProfile, resetsAtMs: vendorResetAtMs,
                                    ...(peerSessionId === heldAskSession ? { usageLimitRecoveryPreference: 'ask' as const } : {}),
                                    groupGeneration: currentGroup.generation, expectedCredentialRevision: parkedRevision },
                            });
                            if (peerIntake.status !== 'scheduled') throw new Error('Expected peer to park on exhausted pool');
                            await scheduler.settleResultByKey({
                                sessionId: peerSessionId, serviceId, groupId, profileId: parkedProfile, expectedAttemptId: peerIntake.attemptId,
                                classificationFailureKind: 'usage_limit', classificationResetsAtMs: vendorResetAtMs,
                                result: { status: 'switch_attempted', result: { status: 'no_eligible_member', groupExhausted: true,
                                    activeProfileId: parkedProfile, resetsAtMs: vendorResetAtMs } },
                            });
                        }
                        if (runAlone || runBesideSession || failedRun) {
                            const waiting = Promise.withResolvers<void>();
                            void runScheduler.waitForRecovery({
                                scope: { kind: 'run', runId }, serviceId, groupId, profileId: parkedProfile,
                                issueFingerprint: 'run-usage-limit', resetAtMs: vendorResetAtMs,
                                continuation: { interruptedOriginId: 'run-input', resumePromptMode: 'standard',
                                    customResumePrompt: null, recoveryKind: 'usage_limit' },
                                quotaWake: { store: accountUsageStore, isCurrent: () => !runController.signal.aborted,
                                    readGroup: async () => currentGroup },
                            }, runController.signal, () => waiting.resolve()).then(result => {
                                runResult = result.status;
                                if (failedRun && result.status === 'resumed') {
                                    // The resumed vendor turn fails for a reason unrelated to this recovery.
                                    setTimeout(() => { unrelatedFailures.push(runId); }, 1);
                                }
                            });
                            await waiting.promise;
                            if (runAlone) await scheduler.cancel({ sessionId });
                        }
                        if (runAlone || runBesideSession || checkNextReading) {
                            creditRestored = true;
                            await vi.advanceTimersByTimeAsync(currentGroup.policy.cooldownMs + 1);
                            const observedAtMs = Date.now();
                            observeUsage(parkedProfile, 95, vendorResetAtMs);
                            if (duplicateReading) observeUsage(parkedProfile, 95, vendorResetAtMs);
                            await Promise.all(quotaChecks);
                            if (runAlone) {
                                expect(runResult).toBe('resumed');
                                expect(continuations).toEqual([]);
                                return;
                            }
                            expect(continuations).toEqual(failedRun ? [] : [parkedProfile]);
                            expect(runResult).toBe(failedRun ? 'resumed' : undefined);
                            if (checkNextReading) {
                                await vi.advanceTimersByTimeAsync(1);
                                expect(unrelatedFailures).toEqual(failedSession ? [sessionId] : failedRun ? [runId] : []);
                                if (duplicateReading) {
                                    // Delivery can repeat after the account's first waiter has resumed.
                                    observeUsage(parkedProfile, 95, vendorResetAtMs, 0, observedAtMs);
                                    await Promise.all(quotaChecks);
                                    expect(continuations).toEqual([parkedProfile]);
                                    await vi.advanceTimersByTimeAsync(1);
                                }
                                if (stopProbe) await scheduler.cancel({ sessionId });
                                observeUsage(parkedProfile, 95, vendorResetAtMs);
                                await Promise.all(quotaChecks);
                                expect(continuations).toEqual(failedRun ? [parkedProfile] : [parkedProfile, parkedProfile]);
                            }
                            await vi.advanceTimersByTimeAsync(1);
                            if (checkNextReading) expect(resumedSessions).toEqual(failedRun ? [sessionId] : peerSessionIds);
                            else {
                                expect(resumedSessions).toEqual([sessionId]);
                                expect(runResult).toBe('resumed');
                            }
                            return;
                        }
                        expect(scheduler.read(sessionId)?.nextRetryAtMs).toBeGreaterThan(Date.now() + currentGroup.policy.cooldownMs);
                        await vi.advanceTimersByTimeAsync(currentGroup.policy.cooldownMs + 1);
                        observeUsage(parkedProfile, 95, vendorResetAtMs, 0, firstReadingAtMs);
                        await Promise.all(quotaChecks);
                        await vi.advanceTimersByTimeAsync(1);
                        expect(attempts).toEqual(parkedAttempts);
                        expect(scheduler.read(sessionId)?.status).toBe('waiting');
                        const capturedAtMs = Date.now();
                        observeUsage(parkedProfile, 95, vendorResetAtMs);
                        await Promise.all(quotaChecks);
                        await vi.advanceTimersByTimeAsync(1);
                        expect(attempts).toEqual([...parkedAttempts, parkedProfile]);
                        expect(scheduler.read(sessionId)?.status).toBe('waiting');
                        observeUsage(parkedProfile, 95, vendorResetAtMs, 0, capturedAtMs);
                        await Promise.all(quotaChecks);
                        await vi.advanceTimersByTimeAsync(1);
                        expect(attempts).toEqual([...parkedAttempts, parkedProfile]);
                        await vi.advanceTimersByTimeAsync(currentGroup.policy.cooldownMs);
                        observeUsage(parkedProfile, 95, vendorResetAtMs);
                        await Promise.all(quotaChecks);
                        await vi.advanceTimersByTimeAsync(1);
                        expect(attempts).toEqual([...parkedAttempts, parkedProfile]);
                        expect(scheduler.read(otherWait)?.attemptCount).toBe(otherWaitAttemptCount);
                        creditRestored = singleAccount;
                        backupHasCredit = !singleAccount;
                        await vi.advanceTimersByTimeAsync(currentGroup.policy.cooldownMs);
                        observeUsage(parkedProfile, 95, vendorResetAtMs);
                        await Promise.all(quotaChecks);
                        await vi.advanceTimersByTimeAsync(1);
                        expect(attempts).toEqual([...parkedAttempts, parkedProfile, parkedProfile]);
                        if (singleAccount) {
                            await vi.advanceTimersByTimeAsync(3);
                            expect(resumedSessions).toEqual([sessionId, ...peerSessionIds]);
                            expect(vendorRequests.slice(-3)).toEqual(peerSessionIds.concat(sessionId)
                                .map(() => ({ profileId: parkedProfile, message: interruptedMessage })));
                            expect(scheduler.read(heldAskSession)?.status).toBe('waiting');
                            expect(scheduler.read(otherWait)?.attemptCount).toBe(otherWaitAttemptCount);
                        }
                        expect(answers).toBe(singleAccount ? 3 : 1);
                        return;
                    }
                    if (!recordClaudeUsage) {
                        observeUsage('primary', 0, primaryReset);
                        if (!hadStoredHeadroom) observeUsage('backup', 0, backupReset);
                    }
                    if (creditDuringCooldown) await vi.advanceTimersByTimeAsync(1);
                    else await vi.advanceTimersByTimeAsync(60_000);
                    expect(attempts).toEqual(['primary', 'backup']);
                    if (change === 'new generation') {
                        currentGroup = { ...currentGroup, generation: currentGroup.generation + 1 };
                    }
                    creditRestored = !unrelatedAllowance && !hadCreditAtRefusal && recoveredProfileId === 'primary';
                    backupHasCredit = !unrelatedAllowance && !hadCreditAtRefusal && recoveredProfileId === 'backup';
                    if (recordClaudeUsage) {
                        const previous = accountUsageStore.resolveBySource({ serviceId, profileId: recoveredProfileId, bindingKind: 'profile' });
                        expect(previous).toMatchObject({
                            source: vendorReadingsOnly ? 'providerHttp' : 'runtimeSignal', state: 'loaded_data',
                            meters: expect.arrayContaining([
                                expect.objectContaining({ meterId: 'five_hour', utilizationPct: vendorReadingsOnly ? 5 : 100 }),
                                expect.objectContaining({ meterId: 'extra_usage', utilizationPct: hadCreditAtRefusal ? 70 : 100 }),
                            ]),
                        });
                    }
                    const reset = recoveredProfileId === 'primary' ? primaryReset : backupReset;
                    const remainingPct = creditDuringCooldown ? 95 : creditOnly ? 0 : 50;
                    const publishRecoveredUsage = () => observeUsage(recoveredProfileId, remainingPct, reset, creditOnly ? 30 : 0);
                    const traceStart = recoveryTrace.length;
                    const firstContinuation = continuations.length;
                    if (stopBeforeCredit) await scheduler.cancel({ sessionId });
                    publishRecoveredUsage();
                    await Promise.all(quotaChecks);
                    if (creditDuringCooldown) {
                        await vi.advanceTimersByTimeAsync(1);
                        expect({ matches, switches: recoveryTrace.slice(traceStart) }).toEqual({
                            matches: [true], switches: [{ status: 'no_eligible_member', quotaRecovery: false }],
                        });
                        expect(scheduler.read(sessionId)?.status).toBe('waiting');
                        expect(vendorRequests.slice(2)).toEqual([]);
                        return;
                    }
                    await vi.advanceTimersByTimeAsync(60_000);
                    if (stopBeforeCredit || hadCreditAtRefusal) {
                        publishRecoveredUsage();
                        await Promise.all(quotaChecks);
                        await vi.advanceTimersByTimeAsync(1);
                        expect(scheduler.read(sessionId)?.status).toBe(stopBeforeCredit ? 'cancelled' : 'waiting');
                        expect(continuations.slice(firstContinuation)).toEqual([]);
                        expect(vendorRequests.slice(2)).toEqual([]);
                        return;
                    }
                    if (unrelatedAllowance) {
                        expect({ matches, switches: recoveryTrace.slice(traceStart) }).toEqual({ matches: [false], switches: [] });
                        expect(scheduler.read(sessionId)?.status).toBe('waiting');
                        expect(attempts).toEqual(['primary', 'backup']);
                        return;
                    }
                    const switched = recoveredProfileId !== 'backup';
                    expect({ matches, switches: recoveryTrace.slice(traceStart) }).toEqual({
                        matches: [true],
                        switches: [{ status: switched ? 'switched' : 'observed_generation', quotaRecovery: !switched }],
                    });
                    publishRecoveredUsage();
                    await Promise.all(quotaChecks);
                    await vi.advanceTimersByTimeAsync(1);
                    expect(attempts).toEqual(['primary', 'backup', recoveredProfileId]);
                    expect(continuations.slice(firstContinuation)).toEqual([recoveredProfileId]);
                    expect(vendorRequests.slice(2)).toEqual([{ profileId: recoveredProfileId, message: interruptedMessage }]);
                    expect(scheduler.read(sessionId)?.status).toBe('recovered');
                } finally {
                    unsubscribe();
                }
                return;
            }
            if (wake === 'later turn') {
                expect(attempts).toEqual(['primary', 'backup']);
                expect(answers).toBe(1);
                await providerProof;
                expect(scheduler.read(sessionId)).toMatchObject({ status: 'recovered' });
                await vi.advanceTimersByTimeAsync(3 * 24 * 60 * 60_000);
                backupHasCredit = false;
                const refusal = request(currentGroup.activeConnectedAccountId ?? 'no account', 'Later turn');
                if (!refusal) throw new Error('Expected the active account to refuse the later turn');
                await recoverAfterRequest(refusal);
                await vi.advanceTimersByTimeAsync(180_000);
                expect(attempts).toEqual(['primary', 'backup', 'backup', 'primary']);
                return;
            }
            await scheduler.drainPendingVisibleEvents(async event => { notices.push(event.transition); });
            await vi.advanceTimersByTimeAsync(180_000);
            await scheduler.drainPendingVisibleEvents(async event => { notices.push(event.transition); });
            expect(attempts).toEqual(datedReset ? ['primary', 'backup', 'primary'] : ['primary', 'backup']);
            if (!datedReset) expect(notices).toEqual(['scheduled']);
            expect(scheduler.read(sessionId)).toMatchObject({ status: 'waiting', nextRetryAtMs: null });

            if (wake === 'resume' || wake === 'new message') {
                const waiting = scheduler.read(sessionId);
                if (!waiting?.attemptId) throw new Error('Expected the interrupted message to be waiting');
                if (wake === 'resume') {
                    await checkRuntimeAuthUsageLimitRecovery({ scheduler, sessionId, attemptId: waiting.attemptId });
                } else {
                    const refusal = request(currentGroup.activeConnectedAccountId ?? 'no account', 'New message');
                    if (!refusal) throw new Error('Expected the new message to be refused');
                    await recoverAfterRequest(refusal);
                }
                await vi.advanceTimersByTimeAsync(180_000);
                expect(attempts.slice(2).sort()).toEqual(['backup', 'primary']);
                return;
            }

            if (wake === 'stop') await scheduler.cancel({ sessionId });
            creditRestored = true;
            const source = { serviceId, profileId: 'primary', bindingKind: 'group_member' as const, groupId, groupGeneration: currentGroup.generation };
            const quotaChecks: Promise<void>[] = [];
            const unsubscribe = accountUsageStore.subscribeToAdvancedSnapshots((previous, snapshot) => {
                const matchesAllowance = readQuotaRecoveryTrigger(previous, snapshot, Date.now())?.matchesAllowance;
                if (matchesAllowance && accountUsageStore.resolveBySource(source)?.recordId === snapshot.recordId) {
                    quotaChecks.push(scheduler.wakeMatchingQuotaRecoveries({
                        fetchedAtMs: snapshot.fetchedAtMs,
                        matches: intent => matchesAllowance(intent.classification.providerLimitId ?? null),
                        owns: async id => id === sessionId,
                    }));
                }
            });
            const recordKey = { providerId: 'example', accountSubjectId: 'primary', subjectKind: 'subscription' as const, quotaScope: 'account' as const };
            accountUsageStore.recordSnapshot({
                v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey,
                providerId: 'example', accountSubject: { kind: 'providerSubject', id: 'primary' },
                observedAtMs: Date.now(), fetchedAtMs: Date.now(), staleAfterMs: 60_000,
                source: 'runtimeSignal', confidence: 'confirmed', state: 'loaded_data',
                meters: [{ meterId: 'weekly', label: 'Weekly', used: 50, limit: 100, unit: 'credits', utilizationPct: 50,
                    remainingPct: 50, resetsAt: null, status: 'ok', details: { limitCategory: 'usage_limit', providerLimitId: 'weekly' } }],
            }, { sources: [source], live: true });
            unsubscribe();
            expect(quotaChecks).toHaveLength(1);
            await Promise.all(quotaChecks);
            await vi.advanceTimersByTimeAsync(180_000);
            expect(attempts).toEqual(wake === 'stop' ? ['primary', 'backup']
                : datedReset ? ['primary', 'backup', 'primary', 'primary'] : ['primary', 'backup', 'primary']);
            expect(answers).toBe(wake === 'stop' ? 0 : 1);
        } finally {
            runController.abort();
            runScheduler.dispose();
            scheduler.dispose();
            vi.useRealTimers();
        }
    });

    it('wakes Sessions on a shared allowance and only continues the model with quota', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(1_000);
        const { service, providerId, meterId, organization } = currentAccountRecovery.Claude;
        const serviceId = buildQualifiedPluginContributionKey(service);
        const groupId = 'fallbacks';
        const profileId = 'backup';
        const initial = group({ activeConnectedAccountId: profileId, generation: 7, runtimeStateRevision: 3, includePrimary: false });
        let pool: QualifiedConnectedAccountGroupV4 = { ...initial, ref: { ...initial.ref, service } };
        const accountUsageStore = createProviderAccountUsageStore();
        const harness = createPoolWakeCoordinator({ poolService: service, accountUsageStore, groupId,
            readGroup: () => pool, writeGroup: next => { pool = next; } });
        const models = ['claude-sonnet', 'claude-fable'];
        const children = models.map((modelId, index) => {
            const pid = 112 + index;
            return {
                trackingKey: legacyPidSessionTrackingKey(pid), pid, startedBy: 'daemon', happySessionId: modelId,
                spawnOptions: { directory: '/repo', modelSelection: {
                    v: 1 as const, updatedAt: Date.now(),
                    ref: { agentTargetKey: 'agent:happier.agent.claude/claude', providerConnectionId: null, modelId },
                } },
            };
        });
        const requests: string[] = [];
        const checks: Promise<void>[] = [];
        const results: Array<{ sessionId: string; modelId: string | null | undefined; status: string }> = [];
        const notices = new Map<string, string>();
        const resetsAt = Date.now() + 2 * 60 * 60_000;
        let sharedQuota = 0;
        const recordKey = { providerId, accountSubjectId: 'vendor-backup',
            subjectKind: 'account' as const, quotaScope: 'organization' as const, quotaScopeId: organization };
        const observeUsage = () => {
            accountUsageStore.recordSnapshot({
                v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey, providerId,
                accountSubject: { kind: 'providerSubject', id: recordKey.accountSubjectId },
                observedAtMs: Date.now(), fetchedAtMs: Date.now(), staleAfterMs: 120_000,
                source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data',
                meters: [
                    { meterId, label: 'Five hours', used: 100 - sharedQuota, limit: 100, unit: 'unknown',
                        utilizationPct: 100 - sharedQuota, remainingPct: sharedQuota, resetsAt, status: 'ok',
                        details: { limitCategory: 'usage_limit', providerLimitId: meterId } },
                    { meterId: 'seven_day_fable', label: 'Weekly (Fable)', used: 100, limit: 100, unit: 'unknown',
                        utilizationPct: 100, remainingPct: 0, resetsAt: resetsAt + 86_400_000, status: 'ok', modelFamilies: ['fable'],
                        details: { limitCategory: 'usage_limit', providerLimitId: 'seven_day_fable' } },
                ],
            }, { sources: [
                { serviceId, profileId, bindingKind: 'profile' },
                { serviceId, profileId, groupId, groupGeneration: pool.generation, bindingKind: 'group_member' },
            ], live: true });
        };
        const request = (sessionId: string): ConnectedServiceRuntimeFailureClassification | null => {
            requests.push(sessionId);
            if (sharedQuota > 0 && sessionId === 'claude-sonnet') return null;
            return { kind: 'usage_limit', limitCategory: 'usage_limit', serviceId, groupId, profileId, groupGeneration: pool.generation,
                expectedCredentialRevision: backupCredentialRevision, sourceProviderAccountId: recordKey.accountSubjectId,
                sourceProviderOrganizationId: organization, resetsAtMs: resetsAt, retryAfterMs: null, quotaScope: 'organization',
                providerLimitId: meterId, action: null, planType: null, rateLimits: null, source: 'structured_provider_error',
                runtimeIssueFingerprint: `usage-limit:example:turn-${requests.length}:${Date.now()}:no-reset` };
        };
        const recover = async (sessionId: string, classification: ConnectedServiceRuntimeFailureClassification, retry = false) => {
            let modelId: string | null | undefined;
            const result = await handleConnectedServiceRuntimeAuthFailureForSession({
                getChildren: () => children, sessionId, classification, recoveryInvocationSource: retry ? 'scheduler_retry' : 'daemon_report',
                resolveRegisteredRuntimeAuthFailureSource: async () => ({ serviceId, groupId, profileId, generation: pool.generation,
                    credentialRevision: backupCredentialRevision }),
                switchCoordinator: {
                    switchAfterClassifiedFailure: input => {
                        modelId = input.modelId;
                        return harness.switchAfterClassifiedFailure({ ...input, serviceId: service });
                    },
                },
                continueAfterRuntimeAuthSwitch: () => {
                    // The request runs after the daemon has settled the continuation target.
                    setTimeout(async () => {
                        if (request(sessionId)) throw new Error('The model still has no vendor quota');
                        await scheduler.markProviderOutcomeProofByIdentity({
                            sessionId, serviceId, groupId, profileId, groupGeneration: pool.generation,
                            credentialRevision: backupCredentialRevision, proofKind: 'provider_activity', observedAtMs: Date.now(),
                        });
                    }, 1);
                },
            });
            if (result.status !== 'switch_attempted') throw new Error(`Unexpected recovery result: ${result.status}`);
            if (retry && result.result.status === 'no_eligible_member') {
                expect(result.result, `${sessionId} selector refusal`).toMatchObject({
                    excluded: [{ profileId, reason: 'quota_exhausted' }],
                });
            }
            results.push({ sessionId, modelId, status: result.result.status });
            return result;
        };
        const scheduler = new RuntimeAuthRecoveryScheduler({
            nowMs: Date.now, recover: ({ sessionId, classification }) => recover(sessionId, classification, true),
        });
        const unsubscribe = subscribeRuntimeAuthQuota({
            store: accountUsageStore, now: Date.now, isQuiescing: () => false, readGroup: async () => pool,
            owns: async id => models.includes(id),
            wakeMatchingQuotaRecoveries: input => {
                const check = scheduler.wakeMatchingQuotaRecoveries(input);
                checks.push(check);
                return check;
            },
        });
        const drainNotices = () => scheduler.drainPendingVisibleEvents(async event => {
            if (event.sessionId === 'claude-fable' && readRuntimeAuthRecoveryTranscriptLine(event)) {
                // The Session receiver stores one transcript event for each local ID.
                notices.set(buildRuntimeAuthRecoveryAttemptTransitionLocalId(event), event.transition);
            }
        });
        try {
            observeUsage();
            for (const sessionId of models) {
                const classification = request(sessionId);
                if (!classification) throw new Error('Expected the vendor to refuse the initial request');
                const intake = await scheduler.beginClassifiedFailure({
                    reportId: sessionId, sessionId, classification, resumePromptMode: 'standard',
                });
                if (intake.status !== 'scheduled') throw new Error('Expected the Session to enter recovery');
                const result = await recover(sessionId, {
                    ...classification, usageLimitRecoveryStartedAtMs: intake.armedAtMs,
                    replayedFailureObservedAtMs: readRuntimeAuthUsageLimitFailureAtMs(classification.runtimeIssueFingerprint),
                });
                await scheduler.settleResultByKey({ sessionId, serviceId, groupId, profileId,
                    expectedAttemptId: intake.attemptId, result, classificationFailureKind: classification.kind,
                    classificationResetsAtMs: classification.resetsAtMs });
                expect(scheduler.read(sessionId)?.status).toBe('waiting');
            }
            await drainNotices();
            expect([...notices.values()]).toEqual(['scheduled']);
            const firstWake = results.length;
            await vi.advanceTimersByTimeAsync(pool.policy.cooldownMs + 1);
            sharedQuota = 50;
            observeUsage();
            await Promise.all(checks);
            await vi.advanceTimersByTimeAsync(1);
            expect(results.slice(firstWake).sort((a, b) => a.sessionId.localeCompare(b.sessionId))).toEqual([
                { sessionId: 'claude-fable', modelId: 'claude-fable', status: 'no_eligible_member' },
                { sessionId: 'claude-sonnet', modelId: 'claude-sonnet', status: 'observed_generation' },
            ]);
            expect(requests).toEqual(['claude-sonnet', 'claude-fable', 'claude-sonnet']);
            expect(scheduler.read('claude-sonnet')?.status).toBe('recovered');
            expect(scheduler.read('claude-fable')?.status).toBe('waiting');
            await drainNotices();
            expect([...notices.values()]).toEqual(['scheduled']);
        } finally {
            unsubscribe();
            scheduler.dispose();
            vi.useRealTimers();
        }
    });

    it('uses canonical qualified account-usage evidence before choosing a group fallback', async () => {
        const accountUsageStore = createProviderAccountUsageStore();
        const recordKey = { providerId: 'example', accountSubjectId: 'backup', subjectKind: 'subscription' as const, quotaScope: 'account' as const };
        accountUsageStore.recordSnapshot({
            v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey,
            providerId: 'example', accountSubject: { kind: 'providerSubject', id: 'backup' },
            observedAtMs: 900, fetchedAtMs: 900, staleAfterMs: 60_000,
            source: 'runtimeSignal', confidence: 'confirmed', state: 'loaded_data',
            meters: [{ meterId: 'weekly', label: 'Weekly', used: 100, limit: 100, unit: 'credits', utilizationPct: 100, remainingPct: 0, resetsAt: 100_000, status: 'ok', details: { limitCategory: 'usage_limit' } }],
        }, { sources: [{
            serviceId: buildQualifiedPluginContributionKey(service), profileId: 'backup',
            bindingKind: 'group_member', groupId: 'fallbacks', groupGeneration: 7,
        }] });
        const currentGroup = group({ activeConnectedAccountId: 'primary', generation: 7, runtimeStateRevision: 3 });
        const coordinator = createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator({
            token: 'server-token', nowMs: () => 1_000,
            accountUsageStore,
            api: {
                readGroup: async () => currentGroup,
                listAccounts: async () => accounts(),
                setActiveAccount: async () => { throw new Error('exhausted account must not be activated'); },
                updateRuntimeState: async () => currentGroup,
            },
            applyGeneration: async () => { throw new Error('exhausted account must not be applied'); },
        });
        await expect(coordinator.switchAfterClassifiedFailure({
            serviceId: service, groupId: 'fallbacks', reason: 'usage_limit', observedProfileId: 'primary',
        })).resolves.toMatchObject({
            status: 'no_eligible_member',
            excluded: expect.arrayContaining([expect.objectContaining({ profileId: 'backup', reason: 'quota_exhausted' })]),
        });
    });

    it.each([
        { generation: 7, failure: accountScopedUsageFailure() },
        { generation: 8, failure: accountScopedUsageFailure() },
        { generation: 7, failure: {
            class: 'quota',
            evidence: {
                limitCategory: 'usage_limit', quotaScope: 'workspace',
                providerCode: 'usage_limit_reached', resetAtMs: 1_798_033_200_000,
                evidenceSource: { kind: 'structured' },
            },
        } as const },
    ])('switches an unchanged $failure.evidence.quotaScope request-auth source at group generation $generation', async ({ generation, failure }) => {
        let currentGroup = group({
            activeConnectedAccountId: 'primary',
            generation,
            runtimeStateRevision: 3,
        });
        const updateRuntimeState = vi.fn(async () => {
            currentGroup = group({ activeConnectedAccountId: 'primary', generation, runtimeStateRevision: 4 });
            return currentGroup;
        });
        const setActiveAccount = vi.fn(async () => {
            currentGroup = group({
                activeConnectedAccountId: 'backup',
                generation: generation + 1,
                runtimeStateRevision: 5,
            });
            return currentGroup;
        });
        const applyGeneration = vi.fn(async () => ({
            ok: true as const,
            mode: 'spawn_next_turn' as const,
        }));
        const coordinator =
            createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator({
                token: 'server-token',
                nowMs: () => 1_000,
                api: {
                    readGroup: vi.fn(async () => currentGroup),
                    listAccounts: vi.fn(async () => accounts()),
                    setActiveAccount,
                    updateRuntimeState,
                },
                applyGeneration,
            });

        await expect(applyConnectedAccountRequestAuthRecovery({
            resolved: resolved(),
            failure,
            refreshCredential: vi.fn(async () => false),
            switchAfterClassifiedFailure:
                coordinator.switchAfterClassifiedFailure.bind(coordinator),
            recordTemporaryRetry: vi.fn(async () => ({
                status: 'recorded' as const,
            })),
        })).resolves.toMatchObject({
            effect: 'switch_account',
            decision: {
                action: 'switch_account',
                serviceId: service,
            },
        });

        // The refused Account is remembered, so its pool doesn't come straight back to it.
        const resetAtMs = 'resetAtMs' in failure.evidence ? failure.evidence.resetAtMs : undefined;
        expect(updateRuntimeState).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            patch: expect.objectContaining({ runtimeState: { memberStates: [{
                connectedAccountId: 'primary', state: expect.objectContaining({
                    lastFailureKind: 'usage_limit',
                    ...(resetAtMs === undefined ? {} : { quotaExhaustedUntilMs: resetAtMs, providerResetsAtMs: resetAtMs }),
                }),
            }] } }),
        }));
        expect(setActiveAccount).toHaveBeenCalledWith({
            token: 'server-token',
            mutation: {
                group: { service, groupId: 'fallbacks' },
                connectedAccountId: 'backup',
                expectedIncarnation: 'qualified-group-row-fallbacks',
                expectedGeneration: generation,
                expectedRuntimeStateRevision: 4,
                expectedSource: {
                    connectedAccountId: 'primary',
                    credentialRevision: primaryCredentialRevision,
                    configurationRevision: 'configuration-primary',
                },
                overrideRuntimeCooldown: true,
                switchReason: 'usage_limit',
            },
        });
        expect(applyGeneration).toHaveBeenCalledWith({
            serviceId: service,
            groupId: 'fallbacks',
            activeProfileId: 'backup',
            generation: generation + 1,
            credentialRevision: backupCredentialRevision,
            reason: 'usage_limit',
        });
        expect(setActiveAccount).toHaveBeenCalledOnce();
        expect(applyGeneration).toHaveBeenCalledOnce();
    });

    it.each([
        [
            'replacement credential',
            group({
                activeConnectedAccountId: 'primary',
                generation: 7,
                runtimeStateRevision: 3,
            }),
            accounts({
                primaryRevision: replacementCredentialRevision,
            }),
        ],
        [
            'different current group member',
            group({
                activeConnectedAccountId: 'backup',
                generation: 8,
                runtimeStateRevision: 3,
            }),
            accounts(),
        ],
        [
            'removed failed account',
            group({
                activeConnectedAccountId: 'backup',
                generation: 8,
                runtimeStateRevision: 3,
                includePrimary: false,
            }),
            accounts({ includePrimary: false }),
        ],
    ] as const)(
        'ignores request-auth evidence after a %s before any qualified group effect',
        async (_label, currentGroup, currentAccounts) => {
            const updateRuntimeState = vi.fn();
            const setActiveAccount = vi.fn();
            const applyGeneration = vi.fn();
            const coordinator =
                createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator({
                    token: 'server-token',
                    nowMs: () => 1_000,
                    api: {
                        readGroup: vi.fn(async () => currentGroup),
                        listAccounts: vi.fn(async () => currentAccounts),
                        setActiveAccount,
                        updateRuntimeState,
                    },
                    applyGeneration,
                });

            await expect(applyConnectedAccountRequestAuthRecovery({
                resolved: resolved(),
                failure: accountScopedUsageFailure(),
                refreshCredential: vi.fn(async () => false),
                switchAfterClassifiedFailure:
                    coordinator.switchAfterClassifiedFailure.bind(
                        coordinator,
                    ),
                recordTemporaryRetry: vi.fn(async () => ({
                    status: 'recorded' as const,
                })),
            })).resolves.toMatchObject({
                effect: 'stale_context',
                decision: {
                    action: 'switch_account',
                },
            });
            expect(updateRuntimeState).not.toHaveBeenCalled();
            expect(setActiveAccount).not.toHaveBeenCalled();
            expect(applyGeneration).not.toHaveBeenCalled();
        },
    );

    it('revalidates replacement credentials returned after an awaited account read before any effect', async () => {
        const currentGroup = group({
            activeConnectedAccountId: 'primary',
            generation: 7,
            runtimeStateRevision: 3,
        });
        let releaseAccounts!: (
            value: ReturnType<typeof accounts>,
        ) => void;
        const pendingAccounts = new Promise<
            ReturnType<typeof accounts>
        >((resolve) => {
            releaseAccounts = resolve;
        });
        const listAccounts = vi.fn(async () => await pendingAccounts);
        const updateRuntimeState = vi.fn();
        const setActiveAccount = vi.fn();
        const applyGeneration = vi.fn();
        const coordinator =
            createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator({
                token: 'server-token',
                nowMs: () => 1_000,
                api: {
                    readGroup: vi.fn(async () => currentGroup),
                    listAccounts,
                    setActiveAccount,
                    updateRuntimeState,
                },
                applyGeneration,
            });

        const recovery =
            applyConnectedAccountRequestAuthRecovery({
                resolved: resolved(),
                failure: accountScopedUsageFailure(),
                refreshCredential: vi.fn(async () => false),
                switchAfterClassifiedFailure:
                    coordinator.switchAfterClassifiedFailure.bind(
                        coordinator,
                    ),
                recordTemporaryRetry: vi.fn(async () => ({
                    status: 'recorded' as const,
                })),
            });
        await vi.waitFor(() => {
            expect(listAccounts).toHaveBeenCalledOnce();
        });
        releaseAccounts(accounts({
            primaryRevision: replacementCredentialRevision,
        }));

        await expect(recovery).resolves.toMatchObject({
            effect: 'stale_context',
        });
        expect(updateRuntimeState).not.toHaveBeenCalled();
        expect(setActiveAccount).not.toHaveBeenCalled();
        expect(applyGeneration).not.toHaveBeenCalled();
    });

    it('does not write failure state when the failed credential is replaced after the initial qualified read', async () => {
        const currentGroup = group({
            activeConnectedAccountId: 'primary',
            generation: 7,
            runtimeStateRevision: 3,
        });
        let currentAccounts = accounts();
        let listCount = 0;
        const listAccounts = vi.fn(async () => {
            listCount += 1;
            const observed = currentAccounts;
            if (listCount === 1) {
                queueMicrotask(() => {
                    currentAccounts = accounts({
                        primaryRevision:
                            replacementCredentialRevision,
                    });
                });
            }
            return observed;
        });
        const updateRuntimeState = vi.fn(async () => currentGroup);
        const setActiveAccount = vi.fn();
        const applyGeneration = vi.fn();
        const coordinator =
            createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator({
                token: 'server-token',
                nowMs: () => 1_000,
                api: {
                    readGroup: vi.fn(async () => currentGroup),
                    listAccounts,
                    setActiveAccount,
                    updateRuntimeState,
                },
                applyGeneration,
            });

        await expect(applyConnectedAccountRequestAuthRecovery({
            resolved: resolved(),
            failure: accountScopedUsageFailure(),
            refreshCredential: vi.fn(async () => false),
            switchAfterClassifiedFailure:
                coordinator.switchAfterClassifiedFailure.bind(
                    coordinator,
                ),
            recordTemporaryRetry: vi.fn(async () => ({
                status: 'recorded' as const,
            })),
        })).resolves.toMatchObject({
            effect: 'stale_context',
        });
        expect(updateRuntimeState).not.toHaveBeenCalled();
        expect(setActiveAccount).not.toHaveBeenCalled();
        expect(applyGeneration).not.toHaveBeenCalled();
    });

    it.each([
        ['capacity', 'provider'],
        ['temporary_throttle', 'account'],
    ] as const)(
        'does not switch for %s with %s scope',
        async (limitCategory, quotaScope) => {
            const switchAfterClassifiedFailure = vi.fn();

            await expect(applyConnectedAccountRequestAuthRecovery({
                resolved: resolved(),
                failure: {
                    class: 'quota',
                    evidence: {
                        limitCategory,
                        quotaScope,
                        evidenceSource: { kind: 'structured' },
                    },
                },
                refreshCredential: vi.fn(async () => false),
                switchAfterClassifiedFailure,
                recordTemporaryRetry: vi.fn(async () => ({
                    status: 'recorded' as const,
                })),
            })).resolves.toMatchObject({
                effect: 'temporary_retry',
                decision: { action: 'temporary_retry' },
            });
            expect(switchAfterClassifiedFailure).not.toHaveBeenCalled();
        },
    );

    it('atomically rejects a cross-daemon configuration replacement with the same group generation', async () => {
        let currentGroup = group({
            activeConnectedAccountId: 'primary',
            generation: 7,
            runtimeStateRevision: 3,
        });
        let currentAccounts = accounts();
        const applyGeneration = vi.fn();
        const setActiveAccount = vi.fn(async (input) => {
            currentAccounts = accounts({
                primaryConfigurationRevision:
                    'configuration-replaced-remotely',
            });
            const currentPrimary = currentAccounts.accounts.find(
                (candidate) => candidate.ref.accountId === 'primary',
            );
            if (
                input.mutation.expectedSource.configurationRevision
                !== currentPrimary?.configurationRevision
            ) {
                throw new QualifiedConnectedAccountGroupConflictError({
                    code: 'connect_group_source_revision_conflict',
                });
            }
            throw new Error('stale source unexpectedly committed');
        });
        const coordinator =
            createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator({
                token: 'server-token',
                nowMs: () => 1_000,
                api: {
                    readGroup: vi.fn(async () => currentGroup),
                    listAccounts: vi.fn(async () => currentAccounts),
                    setActiveAccount,
                    updateRuntimeState: vi.fn(async () => {
                        currentGroup = QualifiedConnectedAccountGroupV4Schema.parse({
                            ...currentGroup,
                            runtimeStateRevision: 4,
                        });
                        return currentGroup;
                    }),
                },
                applyGeneration,
            });

        await expect(coordinator.switchAfterClassifiedFailure({
            serviceId: service,
            groupId: 'fallbacks',
            observedProfileId: 'primary',
            reason: 'usage_limit',
        })).rejects.toMatchObject({
            code: 'connect_group_source_revision_conflict',
        });
        expect(setActiveAccount).toHaveBeenCalledWith(expect.objectContaining({
            mutation: expect.objectContaining({
                expectedSource: {
                    connectedAccountId: 'primary',
                    credentialRevision: primaryCredentialRevision,
                    configurationRevision: 'configuration-primary',
                },
            }),
        }));
        expect(applyGeneration).not.toHaveBeenCalled();
    });

    it('fails closed on a cross-service account-list response before selecting a candidate', async () => {
        const setActiveAccount = vi.fn();
        const applyGeneration = vi.fn();
        const coordinator =
            createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator({
                token: 'server-token',
                nowMs: () => 1_000,
                api: {
                    readGroup: vi.fn(async () => group({
                        activeConnectedAccountId: 'primary',
                        generation: 7,
                        runtimeStateRevision: 3,
                    })),
                    listAccounts: vi.fn(async () => accounts({
                        accountService: {
                            pluginId: 'another.plugin',
                            localId: service.localId,
                        },
                    })),
                    setActiveAccount,
                    updateRuntimeState: vi.fn(),
                },
                applyGeneration,
            });

        await expect(coordinator.switchAfterClassifiedFailure({
            serviceId: service,
            groupId: 'fallbacks',
            observedProfileId: 'primary',
            reason: 'usage_limit',
        })).rejects.toThrow(
            'qualified_connected_account_list_service_mismatch',
        );
        expect(setActiveAccount).not.toHaveBeenCalled();
        expect(applyGeneration).not.toHaveBeenCalled();
    });
});

it.each([
    { name: 'the next request uses the newly applied account', refusedProfile: 'chat2', expectedProfile: 'chat3' },
    { name: 'a former account refusal arrives late', refusedProfile: 'chat1', expectedProfile: 'chat2' },
    { name: 'the active request is refused despite 95% quota remaining', refusedProfile: 'chat2', expectedProfile: 'chat3', exactRefusal: true },
    { name: 'all three accounts refuse while their readings show room', refusedProfile: 'chat2', expectedProfile: 'chat3', exactRefusal: true, allRefuse: true },
])('recovers a live Codex turn when $name', async ({ refusedProfile, expectedProfile, exactRefusal, allRefuse }) => {
    onTestFinished(installEmptyProjectAccountRowsHttpBoundary());
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-pool-refusal-'));
    onTestFinished(() => rm(codexHome, { recursive: true, force: true }));
    const poolService = { pluginId: 'happier.agent.codex', localId: 'openai-codex' } as const;
    const serviceId = buildQualifiedPluginContributionKey(poolService);
    const groupId = 'pool';
    const profiles = ['chat1', 'chat2', 'chat3'];
    const resetAt = Date.now() + (exactRefusal ? 5 * 24 * 60 * 60_000 : 60_000);
    const quotaReads: string[][] = [];
    const accountUsageStore = createProviderAccountUsageStore();
    const remaining = new Map(profiles.map(profileId => [profileId, exactRefusal ? 95 : 80]));
    const handlers = new Map<string, (params: unknown) => void | Promise<void>>();
    const emit = async (method: string, payload: unknown) => {
        const handler = handlers.get(method);
        if (!handler) throw new Error(`Missing Codex notification handler for ${method}`);
        await handler(payload);
    };
    const dispatchedAccounts: string[] = [];
    let interruptions = 0;
    let providerProfile = 'chat1';
    const core = createCodexAppServerRuntime({
        directory: codexHome, happierSessionId: 'session-1', processEnv: { CODEX_HOME: codexHome },
        host: { baseProcessEnv: {}, logger: { debug() {}, warn() {} },
            refreshRuntimeAuth: async () => { throw new Error('Unexpected refresh'); },
            createClient: async () => ({
            launchFeatures: { realtimeConversationAdvertised: false },
            request: async (method, params): Promise<ProtocolJsonValue> => {
                if (method === 'account/login/start') {
                    if (typeof params !== 'object' || params === null || !('chatgptAccountId' in params)
                        || typeof params.chatgptAccountId !== 'string') throw new Error('Expected native account identity');
                    providerProfile = params.chatgptAccountId;
                    return { type: 'chatgptAuthTokens' };
                }
                if (method === 'account/read') return { account: { id: providerProfile } };
                if (method === 'thread/start') return { thread: { id: 'thread-1' } };
                if (method === 'turn/interrupt') interruptions += 1;
                if (method === 'turn/start') {
                    dispatchedAccounts.push(providerProfile);
                    return { turn: { id: `native-turn-${dispatchedAccounts.length}` } };
                }
                return {};
            },
            notify: async () => {}, registerRequestHandler: () => () => {}, onNativeEvent: () => () => {},
            onExit: () => () => {}, dispose: async () => {},
            registerNotificationHandler: (method, handler) => {
                handlers.set(method, handler);
                return () => { handlers.delete(method); };
            },
        }) },
    });
    onTestFinished(() => core.dispose());
    const base = createLifecycleParams({ policyAgentId: 'codex' });
    Object.assign(base.session, { requiresDurableTurnCompletionMarker: true });
    const native = createCodexNativeAppServerSessionRuntime(core, 'session-1');
    const declaration = readAgentCatalogSnapshot().agentDefinitionsById.get('codex');
    if (!declaration?.richDefinition || !declaration.pluginId) throw new Error('Missing Codex declaration');
    const scope = new AbortController();
    const services = createUnavailablePluginServices();
    const contextFixture = createAcpSessionRuntimeContextFixture({
        agent: declaration.richDefinition.definition, pluginId: declaration.pluginId, sessionId: 'session-1',
        directory: codexHome, signal: scope.signal, session: base.session, services,
        protocols: createPublicAcpRuntimeProtocols({ pluginId: declaration.pluginId, agentId: 'codex',
            signal: scope.signal, isCurrent: () => !scope.signal.aborted, services }),
    });
    onTestFinished(async () => { scope.abort(); await contextFixture.dispose(); });
    const runtime = createNativeAgentSessionOperations(native, 'session-1', undefined, undefined, undefined, undefined, undefined, {
        context: contextFixture.context, cwd: codexHome, connectedAccounts: [],
        capabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
        cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null },
    });
    let applied = { kind: 'group' as const, serviceId, groupId, activeProfileId: 'chat1', generation: 1,
        credentialRevision: replacementCredentialRevision };
    const apply = async (profileId: string, generation: number) => {
        const selection = { ...applied, activeProfileId: profileId, generation };
        const credential = buildConnectedServiceCredentialRecord({
            serviceId: poolService.localId, profileId, kind: 'oauth', now: Date.now(), expiresAt: resetAt,
            oauth: { accessToken: `${profileId}-access`, refreshToken: `${profileId}-refresh`, idToken: `${profileId}-id`,
                scope: null, tokenType: null, providerAccountId: profileId, providerEmail: `${profileId}@example.test` },
        });
        if (!core.runtimeAuth) throw new Error('Missing Codex runtime auth control');
        await expect(core.runtimeAuth.apply({ serviceId: poolService.localId, reason: 'manual',
            authGeneration: {
                credential: AgentRuntimeJsonValueSchema.parse(credential),
                credentialRevision: replacementCredentialRevision,
                forcedWorkspaceId: profileId,
                selection: { ...selection, serviceId: poolService.localId },
            },
        })).resolves.toMatchObject({ ok: true, activeAccountId: profileId });
        applied = selection;
    };
    let pool = QualifiedConnectedAccountGroupV4Schema.parse({
        ...group({ activeConnectedAccountId: 'chat1', generation: 1, runtimeStateRevision: 0 }),
        ref: { service: poolService, groupId },
        members: profiles.map((connectedAccountId, index) => ({
            v: 1, connectedAccountId, priority: [30, 10, 20][index], enabled: true, state: {}, createdAt: 1, updatedAt: 1,
        })),
    });
    const publishQuotaReadings = (profileIds: readonly string[]) => {
        for (const profileId of profileIds) {
            const remainingPct = remaining.get(profileId);
            if (remainingPct === undefined) throw new Error(`Unknown provider profile ${profileId}`);
            const recordKey = { providerId: 'openai', accountSubjectId: profileId, subjectKind: 'account' as const, quotaScope: 'account' as const };
            const observedAtMs = Date.now();
            accountUsageStore.recordSnapshot({
                v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey, providerId: 'openai',
                accountSubject: { kind: 'providerSubject', id: profileId }, observedAtMs, fetchedAtMs: observedAtMs,
                staleAfterMs: 120_000, source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data',
                meters: [{ meterId: 'included', label: 'Included allowance', used: 100 - remainingPct, limit: 100, unit: 'unknown',
                    utilizationPct: 100 - remainingPct, remainingPct, resetsAt: resetAt, status: 'ok',
                    details: { limitCategory: 'usage_limit', providerLimitId: 'included' } }],
            }, { sources: [{ serviceId, profileId, bindingKind: 'group_member', groupId, groupGeneration: pool.generation }], live: true });
        }
    };
    const coordinator = createPoolWakeCoordinator({
        poolService, groupId, accountUsageStore, readGroup: () => pool, writeGroup: next => { pool = next; },
        listedAccounts: QualifiedConnectedAccountListResponseV4Schema.parse({
            service: poolService,
            accounts: profiles.map(accountId => ({
                ref: { service: poolService, accountId }, status: 'connected', authenticationModeId: 'oauth',
                revisionSemantics: 'revisioned', credentialRevision: replacementCredentialRevision,
                configurationReady: true, configurationRevision: null, scopes: [],
            })),
        }),
        onApply: async (_sessionId, profileId, generation) => {
            if (profileId) await apply(profileId, generation);
        },
        probeQuotaSnapshotsForGroup: async ({ profileIds }) => {
            quotaReads.push([...profileIds]);
            publishQuotaReadings(profileIds);
            return { status: 'complete', requestedProfileCount: profileIds.length,
                completedProfileCount: profileIds.length, readProfileCount: profileIds.length };
        },
    });
    const continuations: string[] = [];
    const reports: unknown[] = [];
    const source = async () => ({ serviceId, groupId, profileId: applied.activeProfileId, generation: applied.generation,
        credentialRevision: applied.credentialRevision });
    const tracked = { trackingKey: legacyPidSessionTrackingKey(255), pid: 255, startedBy: 'daemon' as const, happySessionId: 'session-1' };
    const notify = vi.spyOn(daemonControl, 'notifyDaemonConnectedServiceRuntimeAuthFailure').mockImplementation(async body => {
        const classification = sanitizeConnectedServiceRuntimeFailureClassification(body.classification);
        if (!classification) throw new Error('Expected a valid runtime auth failure');
        const result = await handleConnectedServiceRuntimeAuthFailureForSession({
            sessionId: body.sessionId,
            switchesThisTurn: body.switchesThisTurn,
            classification: {
                ...classification,
                replayedFailureObservedAtMs: readRuntimeAuthUsageLimitFailureAtMs(classification.runtimeIssueFingerprint),
            },
            recoveryInvocationSource: 'daemon_report',
            getChildren: () => [tracked],
            resolveRegisteredRuntimeAuthFailureSource: source, resolveCurrentRuntimeAuthFailureSource: source,
            switchCoordinator: {
                switchAfterClassifiedFailure: input => coordinator.switchAfterClassifiedFailure({ ...input, serviceId: poolService }),
                confirmMemberQuotaExhausted: input => coordinator.confirmMemberQuotaExhausted({ ...input, serviceId: poolService }),
            },
            continueAfterRuntimeAuthSwitch: ({ activeProfileId }) => { continuations.push(activeProfileId); },
        });
        reports.push(result);
        return { ok: true, result };
    });
    onTestFinished(() => notify.mockRestore());

    await runSessionLoopLifecycle({ ...base, runtime, hookRuntime: runtime, readAppliedConnectedAccount: () => applied,
        deps: { ...base.deps, runPermissionModePromptLoopFn: async () => {
            const firstAccount = exactRefusal ? 'chat2' : 'chat1';
            await apply(firstAccount, exactRefusal ? 2 : 1);
            if (exactRefusal) {
                pool = { ...pool, activeConnectedAccountId: 'chat2', generation: 2 };
                publishQuotaReadings(profiles);
            }
            runtime.beginTurnLifecycle();
            await runtime.sendTurnPrompt('Continue the answer', { localId: 'input', turnId: 'answer' });
            const completion = runtime.waitForTurnCompletion().then(() => null, (error: unknown) => error);
            const turn = { threadId: 'thread-1', turnId: 'native-turn-1' };
            const command = { type: 'commandExecution', id: 'command-1', command: 'pwd' };
            const formerRequestAccount = providerProfile;
            await emit('item/started', { ...turn, item: { ...command, status: 'inProgress' } });
            if (!exactRefusal) {
                await apply('chat2', 2);
                pool = { ...pool, activeConnectedAccountId: 'chat2', generation: 2 };
            }
            expect(dispatchedAccounts).toEqual([firstAccount]);
            expect(interruptions).toBe(0);
            await emit('item/completed', { ...turn, item: { ...command, status: 'completed', exitCode: 0, output: codexHome } });
            const refusingAccount = refusedProfile === 'chat1' ? formerRequestAccount : providerProfile;
            expect(refusingAccount).toBe(refusedProfile);
            remaining.set(refusingAccount, exactRefusal ? 95 : 0);
            await emit('turn/completed', { ...turn, status: 'failed', turn: { id: turn.turnId, status: 'failed',
                error: { message: "You've hit your usage limit.", codex_error_info: 'usage_limit_reached',
                    resets_at: resetAt, rate_limits: { primary: { used_percent: 100, resets_at: resetAt } } } } });
            expect(await completion).toBeInstanceOf(Error);
            await vi.waitFor(() => expect(reports, 'daemon decisions for the native refusal').toHaveLength(1));
            expect(notify.mock.calls[0]?.[0].classification).toMatchObject({ kind: 'usage_limit', profileId: 'chat2', groupId });
            if (exactRefusal) {
                expect(notify.mock.calls[0]?.[0].classification).toMatchObject({
                    expectedCredentialRevision: replacementCredentialRevision, quotaScope: 'account', resetsAtMs: resetAt,
                });
            } else {
                expect(quotaReads).toEqual([['chat2']]);
            }
            expect(pool.activeConnectedAccountId).toBe(expectedProfile);
            if (exactRefusal) expect(pool.members.filter(isOwnedQualifiedConnectedAccountGroupMemberV4)
                .find(member => member.connectedAccountId === 'chat2')?.state)
                .toMatchObject({ lastFailureKind: 'usage_limit', quotaExhaustedUntilMs: resetAt });
            expect(pool.members.flatMap(member => isOwnedQualifiedConnectedAccountGroupMemberV4(member)
                && member.state.lastFailureKind ? [member.connectedAccountId] : [])).toEqual(expectedProfile === 'chat3' ? ['chat2'] : []);
            if (expectedProfile === 'chat3') {
                // Deliver the daemon's continuation through the same Session runtime.
                expect(continuations).toEqual(['chat3']);
                if (allRefuse) {
                    for (const [index, account] of ['chat3', 'chat1'].entries()) {
                        runtime.beginTurnLifecycle();
                        await runtime.sendTurnPrompt('Continue the answer', { localId: `continuation-${index}`, turnId: `resumed-${index}` });
                        const rejected = runtime.waitForTurnCompletion().then(() => null, (error: unknown) => error);
                        const turnId = `native-turn-${index + 2}`;
                        expect(dispatchedAccounts.at(-1)).toBe(account);
                        publishQuotaReadings(profiles);
                        await emit('turn/completed', { threadId: 'thread-1', turn: { id: turnId, status: 'failed',
                            error: { message: "You've hit your usage limit.", codex_error_info: 'usage_limit_reached',
                                resets_at: resetAt, rate_limits: { primary: { used_percent: 100, resets_at: resetAt } } } } });
                        expect(await rejected).toBeInstanceOf(Error);
                        await vi.waitFor(() => expect(reports).toHaveLength(index + 2));
                    }
                    expect(dispatchedAccounts).toEqual(['chat2', 'chat3', 'chat1']);
                    expect(continuations).toEqual(['chat3', 'chat1']);
                    expect(pool.members.filter(isOwnedQualifiedConnectedAccountGroupMemberV4)
                        .map(member => member.state.quotaExhaustedUntilMs)).toEqual([resetAt, resetAt, resetAt]);
                    const lastRefusal = pool.members.filter(isOwnedQualifiedConnectedAccountGroupMemberV4)
                        .find(member => member.connectedAccountId === 'chat1')?.state.lastObservedAtMs;
                    if (lastRefusal === undefined || lastRefusal === null) throw new Error('Missing final refusal time');
                    await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(lastRefusal));
                    publishQuotaReadings(profiles);
                    await expect(coordinator.switchAfterClassifiedFailure({
                        serviceId: poolService, groupId, reason: 'usage_limit', quotaScope: 'account',
                        observedProfileId: 'chat1', observedGroupGeneration: pool.generation,
                        observedCredentialRevision: replacementCredentialRevision,
                        refusalObservedAtMs: lastRefusal, replayedFailureObservedAtMs: lastRefusal,
                        resetsAtMs: resetAt, allowCurrentProfileRetry: true,
                    })).resolves.toMatchObject({ status: 'no_eligible_member' });
                    expect(dispatchedAccounts).toEqual(['chat2', 'chat3', 'chat1']);
                    return;
                }
                runtime.beginTurnLifecycle();
                await runtime.sendTurnPrompt('Continue the answer', { localId: 'continuation', turnId: 'resumed-answer' });
                const resumed = runtime.waitForTurnCompletion();
                await emit('turn/completed', { threadId: 'thread-1', turn: { id: 'native-turn-2', status: 'completed' } });
                await expect(resumed).resolves.toBeUndefined();
                expect(dispatchedAccounts).toEqual([firstAccount, 'chat3']);
            }
        } },
    });
});
