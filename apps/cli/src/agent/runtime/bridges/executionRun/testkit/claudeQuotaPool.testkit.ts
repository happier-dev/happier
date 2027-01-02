import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buildProviderAccountUsageRecordId, ProviderAccountUsageSnapshotV1Schema, QualifiedConnectedAccountGroupV4Schema, QualifiedConnectedAccountListResponseV4Schema, SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol';
import type { createSdkExecFixture } from '../../../../../../../../packages/plugins/claude/src/agent/runtime/engine.testkit';
import { buildClaudeCodeNativeAuthProvenance, CLAUDE_CODE_NATIVE_AUTH_PROVENANCE_FILE_NAME } from '../../../../../../../../packages/plugins/claude/src/agent/auth/services/native/provenance';
import type { CreateCliExecutionRunBackendParams } from '@/agent/runtime/registry/engineRegistryTypes';
import { createProviderAccountUsageStore } from '@/daemon/connectedServices/accountUsage/store';
import { DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2 } from '@/daemon/connectedServices/accountGroups/selection/selectConnectedServiceAuthGroupCandidate';
import { ConnectedServiceAuthGroupSwitchCoordinator, InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry, type ConnectedServiceAuthGroupSwitchState } from '@/daemon/connectedServices/accountGroups/switching/ConnectedServiceAuthGroupSwitchCoordinator';
import { connectedServiceRecoveryScopeKey } from '@/daemon/connectedServices/runtimeRegistry/target';
import { ConnectedServiceRuntimeRegistry } from '@/daemon/connectedServices/runtimeRegistry/registry';
import { classifyConnectedServiceRuntimeFailureForTarget } from '@/daemon/connectedServices/catalogHooks';
import { HAPPIER_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_ENV_KEY, HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY, serializeConnectedServiceChildSelectionValues, serializeConnectedServiceMaterializedEnvKeys } from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { ConnectedServiceTemporaryThrottleRetryScheduler, type ConnectedServiceTemporaryThrottleRetryIntent } from '@/daemon/connectedServices/runtimeAuth/temporaryThrottleRetryScheduler';
import { recoverConnectedServiceRuntimeFailure } from '@/daemon/connectedServices/runtimeAuth/handleConnectedServiceRuntimeAuthFailure';
import { ApiClient } from '@/api/api';
import { admitConnectedServiceAuthForSpawn, serializeAdmittedConnectedServiceSelections } from '@/daemon/connectedServices/resolveConnectedServiceAuthForSpawn';
import type { ConnectedServiceQualifiedAuthGroupApi } from '@/daemon/connectedServices/spawnBindingAccountApi';
import { configuration } from '@/configuration';
import { createExecutionRunRequesterHomePreparer } from '@/daemon/connectedServices/runs/requesterHome';
import { createExecutionRunConnectedServicesBridge } from '@/daemon/connectedServices/runs/executionRunMaterialization';
import { isExecutionRunConnectedServiceGenerationCurrent } from '@/daemon/connectedServices/runs/executionRunGenerationAdmission';
import { createAttachedRunWaitRestorer, createExecutionRunConnectedServicesRunnerIdentityCapture } from '@/daemon/connectedServices/runs/runnerIdentity';
import { isValidConnectedServiceRunMaterializeToken } from '@/daemon/connectedServices/runs/capabilityToken';
import { createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { createConnectedAccountRequestAuthSubjectRegistry } from '@/daemon/connectedServices/requestAuth/ConnectedAccountRequestAuthSubjectRegistry';
import { createDaemonControlApp } from '@/daemon/controlServer';
import { clearExecutionRunConnectedServicesCleanupReceipt, listExecutionRunMarkersForRehydration } from '@/daemon/executionRunRegistry';
import { readProcessIdentityByPid } from '@/daemon/processIdentity';
import { mintSessionTrackingKey, type TrackedSessionMap } from '@/daemon/sessions/sessionTrackingKey';
import { createProviderRedactionLease } from '@/providers/spawn/redaction';
import { getResolvedContributionRegistry } from '@/plugins/projection/registry/builtIn/snapshot';
import { resolveQualifiedConnectedAccountServiceForIngressServiceId } from '@/plugins/projection/registry/connectedAccountPurposeCompatibility';
import { writeDaemonState } from '@/persistence';
import type { ExecutionRunHostBridge } from '../ExecutionRunHostBridge';

/** Recorded Claude SDK allowance wording recognized by the real provider diagnostic. */
export async function emitRecordedClaudeSessionLimit(process: ReturnType<typeof createSdkExecFixture>['processes'][number], providerSessionId: string): Promise<void> {
    await process.emit({ type: 'assistant', uuid: 'quota-error', session_id: providerSessionId,
        isApiErrorMessage: true, error: 'rate_limit',
        message: { role: 'assistant', stop_reason: 'stop_sequence', content: [{ type: 'text',
            text: "You've hit your session limit · resets 4pm (UTC)" }] } });
}

const serviceId = 'happier.agent.claude/claude-subscription';
const groupId = 'claude-model-pool';
const primary = 'primary';
const backup = 'backup';

/** One Account's pool of two Claude logins as its Home stores it, behind the real selector. */
type DelayedBackupQuota = Readonly<{ backupAvailableAtMs(): number }>;
type FixtureHomePools = Map<string, ConnectedServiceAuthGroupSwitchState>;

function createClaudeModelPool(directory: string, delayedQuota?: DelayedBackupQuota, durableClock?: () => number,
    homePools?: FixtureHomePools, wakeAttachedRunSession?: ConstructorParameters<typeof ConnectedServiceTemporaryThrottleRetryScheduler>[0]['wakeAttachedRunSession'],
    preferences?: Readonly<{ manualSelection?: boolean; reserveProfile?: string }>) {
    const credentialRevision = 'csr_abcdefghijklmnopqrstuv';
    let pool: ConnectedServiceAuthGroupSwitchState = homePools?.get(directory) ?? {
        serviceId, groupId, activeProfileId: primary, generation: 1,
        policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2, strategy: 'priority', autoSwitch: true,
            ...(preferences?.manualSelection ? { strategy: 'manual' as const, recoveryMode: 'switch_then_resume' as const } : {}),
            ...(delayedQuota ? { preTurnProbeMode: 'always_for_group' as const } : {}) },
        ...(delayedQuota ? { credentialRevision } : {}),
        members: [primary, backup, ...(preferences?.reserveProfile ? [preferences.reserveProfile] : [])].map((profileId, priority) => ({ profileId, priority, enabled: true, createdAtMs: 1 })),
        memberStatesByProfileId: new Map(),
    };
    const savePool = (state: ConnectedServiceAuthGroupSwitchState) => {
        homePools?.set(directory, state);
        return (pool = state);
    };
    const readSelection = () => {
        const { activeProfileId, generation, policy } = pool;
        if (!activeProfileId) throw new Error('The pool has no active login');
        return { kind: 'group', serviceId, groupId, activeProfileId, fallbackProfileId: backup, generation, credentialRevision, policy } as const;
    };
    const nowMs = durableClock ?? Date.now;
    const storedRepeats = new Map<string, ConnectedServiceTemporaryThrottleRetryIntent>();
    const temporaryThrottleScheduler = new ConnectedServiceTemporaryThrottleRetryScheduler({
        nowMs, wakeAttachedRunSession, ...(delayedQuota || durableClock ? { jitterMs: () => 0 } : {}),
        ...(durableClock ? {} : { store: { read: key => storedRepeats.get(key) ?? null, write: (key, value) => { storedRepeats.set(key, value); } } }),
        resume: async () => { throw new Error('An exhausted pool member should rotate immediately'); },
    });
    const commits: string[] = [];
    const accountUsageStore = createProviderAccountUsageStore();
    const readVendorQuota = (profileIds: readonly string[], capturedAtMs = nowMs()) => {
        if (!delayedQuota) return;
        const memberStates = new Map(pool.memberStatesByProfileId);
        for (const profileId of profileIds) {
            const state = memberStates.get(profileId);
            const exhausted = profileId === primary
                ? state?.lastFailureKind === 'usage_limit'
                : capturedAtMs < delayedQuota.backupAvailableAtMs();
            const remainingPct = exhausted ? 0 : 100;
            const resetAtMs = state?.providerResetsAtMs ?? null;
            memberStates.set(profileId, { ...state, quotaSnapshot: {
                capturedAtMs, staleAfterMs: 60_000, effectiveRemainingPercent: remainingPct,
                meters: [{ meterId: 'five_hour', providerLimitId: 'five_hour',
                    limitCategory: 'usage_limit', remainingPct, resetAtMs }],
            } });
            const recordKey = { providerId: 'claude-subscription', accountSubjectId: profileId,
                subjectKind: 'subscription', quotaScope: 'account' } as const;
            accountUsageStore.recordSnapshot(ProviderAccountUsageSnapshotV1Schema.parse({
                v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey, providerId: recordKey.providerId,
                accountSubject: { kind: 'providerSubject', id: profileId }, observedAtMs: capturedAtMs, fetchedAtMs: capturedAtMs,
                staleAfterMs: 60_000, source: 'runtimeSignal', confidence: 'confirmed', state: 'loaded_data',
                meters: [{ meterId: 'five_hour', label: 'Five-hour usage', remainingPct, utilizationPct: 100 - remainingPct,
                    used: 100 - remainingPct, limit: 100, remaining: remainingPct, usedPct: 100 - remainingPct,
                    resetsAt: resetAtMs, resetAtMs, unit: 'unknown', status: 'ok', limitScope: 'account',
                    confidence: 'exact', details: { limitCategory: 'usage_limit', providerLimitId: 'five_hour' } }],
            }), { sources: [{ serviceId, profileId, bindingKind: 'group_member', groupId, groupGeneration: pool.generation }] });
        }
        savePool({ ...pool, memberStatesByProfileId: memberStates });
    };
    const switchCoordinator = new ConnectedServiceAuthGroupSwitchCoordinator({
        leases: new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry(), nowMs,
        // Home persistence and vendor allowance are the external boundaries.
        loadState: async () => pool,
        commitSwitch: async ({ toProfileId }) => {
            commits.push(toProfileId);
            return savePool({ ...pool, activeProfileId: toProfileId, generation: pool.generation + 1 });
        },
        ...(delayedQuota || preferences?.reserveProfile ? { async recordObservedFailureState({ observedProfileId, resetsAtMs, reason, providerLimitId }) {
            if (!observedProfileId || reason !== 'usage_limit') return;
            savePool({ ...pool, memberStatesByProfileId: new Map(pool.memberStatesByProfileId).set(observedProfileId, {
                ...pool.memberStatesByProfileId.get(observedProfileId),
                lastFailureKind: reason, lastFailureProviderLimitId: providerLimitId,
                lastObservedAtMs: nowMs(), providerResetsAtMs: resetsAtMs, quotaExhaustedUntilMs: resetsAtMs,
            }) });
        } } : {}),
        probeQuotaSnapshotsForGroup: async ({ profileIds }) => {
            if (delayedQuota) readVendorQuota(profileIds);
            else pool = { ...pool, memberStatesByProfileId: new Map(pool.members.map(({ profileId }) => [
                profileId, { quotaSnapshot: { capturedAtMs: nowMs(), staleAfterMs: 60_000,
                    effectiveRemainingPercent: profileId === primary ? 0 : 100 } },
            ])) };
            return { status: 'complete', requestedProfileCount: profileIds.length, completedProfileCount: profileIds.length };
        },
        applyGeneration: async ({ activeProfileId }) => {
            if (activeProfileId !== backup && activeProfileId !== preferences?.reserveProfile && (!delayedQuota || activeProfileId !== pool.activeProfileId)) {
                throw new Error('Expected the admitted account');
            }
            return { ok: true, mode: 'restart_resume' };
        },
    });
    const accountEnvironment = (profileId: string) => ({ CLAUDE_CONFIG_DIR: join(directory, profileId) });
    const qualifiedConnectedAccountApi: ConnectedServiceQualifiedAuthGroupApi = {
        readGroup: async ({ service }) => {
            return QualifiedConnectedAccountGroupV4Schema.parse({
                v: 1, ref: { service, groupId }, incarnation: 'fixture-pool', displayName: 'Pool',
                policy: pool.policy, activeConnectedAccountId: pool.activeProfileId, generation: pool.generation,
                runtimeStateRevision: 0, state: {}, createdAt: 1, updatedAt: 1,
                members: pool.members.map(({ profileId, priority, enabled }) => ({
                    v: 1, connectedAccountId: profileId, priority, enabled,
                    state: pool.memberStatesByProfileId.get(profileId) ?? {}, createdAt: 1, updatedAt: 1,
                })),
            });
        },
        listAccounts: async ({ service }) => QualifiedConnectedAccountListResponseV4Schema.parse({
            service, accounts: pool.members.map(({ profileId }) => ({
                ref: { service, accountId: profileId }, status: 'connected', authenticationModeId: 'oauth',
                revisionSemantics: 'revisioned', credentialRevision, configurationReady: true,
                configurationRevision: null, scopes: [],
            })),
        }),
    };
    const readGroup = async (input: Readonly<{ serviceId: string; groupId: string }>) => {
        const service = resolveQualifiedConnectedAccountServiceForIngressServiceId(input.serviceId);
        return service && input.serviceId === pool.serviceId && input.groupId === pool.groupId
            ? await qualifiedConnectedAccountApi.readGroup({ service, groupId }) : null;
    };
    return { readSelection, commits, nowMs, switchCoordinator, temporaryThrottleScheduler, accountEnvironment, storedRepeats,
        qualifiedConnectedAccountApi, accountUsageStore, readGroup,
        quotaWake: (isCurrent: () => boolean) => ({ store: accountUsageStore, readGroup, isCurrent }),
        applyHomeSelection: (profileId: string) => savePool({ ...pool, activeProfileId: profileId, generation: pool.generation + 1 }),
        observeQuotaForAdmission: (atMs: number) => readVendorQuota(pool.members.map(member => member.profileId), atMs),
    };
}

/** Keep the real selector and recovery owner over simulated Home and vendor boundaries. */
export function createClaudeModelPoolRecoveryFixture({ runId, cwd }: Readonly<{ runId: string; cwd: string }>) {
    const { readSelection, commits, nowMs, switchCoordinator, temporaryThrottleScheduler, accountEnvironment } = createClaudeModelPool(cwd);
    const initialSelection = readSelection();
    const registry = new ConnectedServiceRuntimeRegistry();
    const target = registry.registerRunTarget({
        runKey: runId, pid: process.pid, agentId: 'claude',
        connectedServiceSelectionsEnvRaw: serializeConnectedServiceChildSelectionValues([initialSelection]),
    });
    const prepareRuntimeFailureRecovery: NonNullable<CreateCliExecutionRunBackendParams['prepareRuntimeFailureRecovery']> = async ({ diagnostic, interruptedOriginId, signal }) => {
        const classification = await classifyConnectedServiceRuntimeFailureForTarget({ target, diagnostic });
        if (!classification) throw new Error('Expected Claude to report quota against the admitted pool');
        const result = await recoverConnectedServiceRuntimeFailure({
            scope: { kind: 'run', runId }, selection: initialSelection, classification,
            switchCoordinator, temporaryThrottleScheduler, signal, nowMs, isCurrent: () => !signal.aborted,
            continuation: { interruptedOriginId, resumePromptMode: 'standard', customResumePrompt: null,
                recoveryKind: classification.kind },
        });
        if (result.status !== 'continue') return { status: 'failed' };
        return { status: 'continue', input: result.input, async prepareResume() {
            if (!result.rematerialize) throw new Error('Changing members requires new account material');
            return { values: accountEnvironment(readSelection().activeProfileId), unset: [] };
        } };
    };
    return {
        backup, commits, nowMs, prepareRuntimeFailureRecovery,
        primaryEnvironment: accountEnvironment(primary), backupEnvironment: accountEnvironment(backup),
        dispose: () => temporaryThrottleScheduler.dispose(),
    };
}

/** What a person picks at the start: the pool, not one login. */
export const claudeModelPoolBindings = { v: 2, bindingsByServiceId: { [serviceId]: { source: 'connected', selection: 'group', groupId } } } as const;
export const claudeSingleAccountBindings = { v: 2, bindingsByServiceId: { [serviceId]: { source: 'connected', selection: 'profile', profileId: primary } } } as const;

/**
 * The daemon's account side of a background Run, over its real HTTP routes: custody of the Run, materialization,
 * limit recovery and release. The caller has the Claude plugin loaded, as a daemon does. Simulated are only each Account's Home storage and writing a login to disk.
 */
export async function startClaudeModelPoolDaemon(input: Readonly<{
    directory: string; machineId: string; serverId: string;
    /** The computer's owner first, then everybody else who works there. */
    accountIds: readonly [string, ...string[]];
    sessionId?: string;
    useSetupTokens?: boolean;
    resumePromptMode?: 'off';
    manualSelection?: boolean;
    reserveProfile?: string;
    delayedQuota?: DelayedBackupQuota;
    singleAccount?: boolean;
    durableWaitClock?: () => number;
    homePools?: FixtureHomePools;
    singleAccountService?: string;
    wakeAttachedRunSession?: ConstructorParameters<typeof ConnectedServiceTemporaryThrottleRetryScheduler>[0]['wakeAttachedRunSession'];
    sessionInitiallyOpen?: boolean;
    durableWaitAccountId?: string;
    beforeReady?(httpPort: number): Promise<void>;
    readRunHost(): ExecutionRunHostBridge | null;
    beforeMaterialize?(materialize: () => ReturnType<ReturnType<typeof createExecutionRunConnectedServicesBridge>['materialize']>): void | Promise<void>;
    afterRecoveryMaterialize?(activationId: string): Promise<void>;
}>) {
    const [ownerAccountId] = input.accountIds;
    const pools = new Map(input.accountIds.map(accountId => [
        accountId, createClaudeModelPool(join(input.directory, accountId), input.delayedQuota,
          accountId === (input.durableWaitAccountId ?? ownerAccountId) ? input.durableWaitClock : undefined,
          input.homePools, input.wakeAttachedRunSession, input),
    ]));
    const credentials = { token: 'fixture-home-token', encryption: null };
    const api = input.delayedQuota ? await ApiClient.create(credentials) : null;
    const exhaustedAdmissionsAtMs: number[] = [];
    // A Run without a requester of its own is the owner's, as in the daemon.
    const readPool = (requester: Readonly<{ attribution: Readonly<{ accountId: string }> }> | undefined) => {
        const pool = pools.get(requester?.attribution.accountId ?? ownerAccountId);
        if (!pool) throw new Error('This Account has no pool');
        return pool;
    };
    const registry = new ConnectedServiceRuntimeRegistry();
    const trackedSessionsByKey: TrackedSessionMap = new Map();
    const publishSessionProcess = async () => {
        if (!input.sessionId) return;
        const identity = await readProcessIdentityByPid(process.pid);
        if (identity?.processStartTimeMs === undefined) throw new Error('Cannot observe the surviving Session process');
        const trackingKey = mintSessionTrackingKey();
        trackedSessionsByKey.set(trackingKey, { ...identity, trackingKey, startedBy: 'daemon', happySessionId: input.sessionId });
    };
    if (input.sessionInitiallyOpen !== false) await publishSessionProcess();
    const captureRunnerIdentity = createExecutionRunConnectedServicesRunnerIdentityCapture({
        machineId: input.machineId, serverId: input.serverId, externalActionAccountId: ownerAccountId, trackedSessionsByKey,
        // The Machine connection only hands these questions on to the Run host.
        getApiMachineForSessions: () => ({
            captureExecutionRunResumeMaterialization: (runId: string, occurrenceId: string) =>
                input.readRunHost()?.captureResumeMaterialization(runId, occurrenceId) ?? null,
            captureExecutionRunRequester: async (runId: string) => (await input.readRunHost()?.captureRequester(runId)) ?? null,
        }) as never,
        isCurrent: () => true,
    });
    const unexpectedAccountAccess = async (): Promise<never> => { throw new Error('The active login is already on disk'); };
    const purposeBindingOwner = createConnectedAccountPurposeBindingOwner({
        store: { read: async () => ({ v: 1, bindings: [] }), update: async mutate => mutate({ v: 1, bindings: [] }),
            subscribe: () => ({ dispose() {} }) },
        selectTarget: unexpectedAccountAccess, resolveTarget: unexpectedAccountAccess, materializeAccount: unexpectedAccountAccess,
        projectTargetAccounts: unexpectedAccountAccess, assertTargetAccountMaterializable: unexpectedAccountAccess,
    });
    const bridge = createExecutionRunConnectedServicesBridge({
        captureRunnerIdentity,
        liveRunReattestation: {
            markers: listExecutionRunMarkersForRehydration,
            proveRunnerLive: async marker => {
                const runner = await captureRunnerIdentity({
                    runnerPid: marker.pid, runId: marker.runId, expectedParentSessionId: marker.happySessionId ?? undefined,
                });
                return Boolean(runner && !('failureCause' in runner) && runner.isCurrent());
            },
        },
        acquireAgentPurposeContributions: async () => ({
            contributions: getResolvedContributionRegistry(), isCurrent: () => true, release: async () => {},
        }),
        resolveAuthForSpawn: async request => {
            const pool = readPool(request.requesterSessionBootstrap);
            const admissionAtMs = pool.nowMs();
            if (api) pool.observeQuotaForAdmission(admissionAtMs);
            const admitted = api ? await admitConnectedServiceAuthForSpawn({
                ...request, api, credentials, nowMs: () => admissionAtMs,
                qualifiedConnectedAccountApi: pool.qualifiedConnectedAccountApi,
                accountUsageStore: pool.accountUsageStore,
                authGroupSwitchCoordinator: { async switchBeforeTurn(selection) {
                    const result = await pool.switchCoordinator.switchBeforeTurn(selection);
                    if (result.status === 'no_eligible_member') exhaustedAdmissionsAtMs.push(pool.nowMs());
                    return result;
                } },
            }) : null;
            const selection = pool.readSelection();
            const group = api ? admitted?.groupSelections.get(serviceId) : selection;
            if (!group) throw new Error('Expected pool admission before writing the login');
            const { activeProfileId, generation } = group;
            const credentialRevision = api ? admitted?.credentialRevisionsByServiceId.get(serviceId) ?? null : selection.credentialRevision;
            const selectedService = input.singleAccountService ?? serviceId;
            const selectedAccount = input.singleAccount
                ? { kind: 'profile' as const, serviceId: selectedService, profileId: activeProfileId, credentialRevision: selection.credentialRevision }
                : selection;
            const login = pool.accountEnvironment(activeProfileId);
            const env = selectedService !== serviceId ? {}
                : input.useSetupTokens ? { ...login, ANTHROPIC_OAUTH_TOKEN: `setup-${activeProfileId}` } : login;
            await mkdir(login.CLAUDE_CONFIG_DIR, { recursive: true });
            if (!input.useSetupTokens && selectedService === serviceId) {
                const credentials = { claudeAiOauth: { accessToken: activeProfileId, refreshToken: activeProfileId, expiresAt: Date.now() + 3_600_000, scopes: [] } };
                await writeFile(join(login.CLAUDE_CONFIG_DIR, '.credentials.json'), JSON.stringify(credentials));
                await writeFile(join(login.CLAUDE_CONFIG_DIR, CLAUDE_CODE_NATIVE_AUTH_PROVENANCE_FILE_NAME), JSON.stringify(
                    buildClaudeCodeNativeAuthProvenance({ record: { profileId: activeProfileId, createdAt: 1 },
                        payload: credentials, ...(input.singleAccount ? {} : { groupId, generation }),
                        credentialRevision: credentialRevision ?? undefined })));
            }
            const envKeys = serializeConnectedServiceMaterializedEnvKeys(Object.keys(env));
            return { env: { ...env,
                ...(envKeys ? { [HAPPIER_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_ENV_KEY]: envKeys } : {}),
                [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: (admitted
                    ? serializeAdmittedConnectedServiceSelections(admitted)
                    : serializeConnectedServiceChildSelectionValues([selectedAccount]))! },
                producedConnectedAccountPurposes: [], connectedServicesBindings: input.singleAccount
                    ? { v: 2, bindingsByServiceId: { [selectedService]: { source: 'connected', selection: 'profile', profileId: activeProfileId } } }
                    : claudeModelPoolBindings,
                qualifiedPurposeBindingSnapshot: null, cleanupOnFailure: null, cleanupOnExit: null };
        },
        prepareRequesterHome: createExecutionRunRequesterHomePreparer({ activeServerDir: configuration.activeServerDir,
            readIsolation: () => undefined, resolveBaseDir: async (_sessionId, runId) => join(input.directory, 'homes', runId) }),
        classifyRuntimeFailure: classifyConnectedServiceRuntimeFailureForTarget,
        recoverRuntimeFailure: async ({ runId, requesterSessionBootstrap, interruptedOriginId, ...failure }) => {
            const { switchCoordinator, temporaryThrottleScheduler, nowMs, quotaWake } = readPool(requesterSessionBootstrap);
            return await recoverConnectedServiceRuntimeFailure({ ...failure, scope: { kind: 'run', runId },
                switchCoordinator, temporaryThrottleScheduler, nowMs,
                ...(failure.selection?.kind === 'group' ? { quotaWake: quotaWake(failure.isCurrent) } : {}),
                continuation: { interruptedOriginId, resumePromptMode: input.resumePromptMode ?? 'standard', customResumePrompt: null,
                    recoveryKind: failure.classification.kind } });
        },
        recordRuntimeTurnCompleted: async () => {},
        getRunRuntimeTarget: runKey => registry.getRunTargetByRunKey(runKey),
        isRunRecoveryTargetCurrent: (runKey, target, serviceId) => registry.isRunRecoveryTargetCurrent(runKey, target, serviceId),
        registerRunTargets: registration => { registry.registerRunTarget({ ...registration, pid: registration.runnerPid }); },
        unregisterRunTargets: runKey => { registry.unregisterRunKey(runKey); },
        resolveRunMaterializedRoot: () => null, createAdoptedRootCleanup: () => null,
        purposeBindingOwner: { activatePurposeBindings: async input => ({ lease: await purposeBindingOwner.activatePurposeBindings(input) }) },
        requestAuthRegistry: createConnectedAccountRequestAuthSubjectRegistry(), resolveRequestAuthHttpPort: () => 0,
        createRedactionLease: () => createProviderRedactionLease({ values: [] }),
        clearTerminalCleanupReceipt: clearExecutionRunConnectedServicesCleanupReceipt,
    });
    const controlToken = 'claude-model-pool-daemon';
    const recoveryRequestsAtMs: number[] = [];
    const daemonLifetime = new AbortController();
    const app = createDaemonControlApp({
        getChildren: () => [], machineId: input.machineId, controlToken, stopSession: async () => ({ status: 'not_found' }),
        spawnSession: async () => ({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED, errorMessage: 'unused' }),
        requestShutdown() {}, onHappySessionWebhook() {},
        verifyRunMaterializeToken: provided => isValidConnectedServiceRunMaterializeToken(provided, controlToken),
        materializeConnectedServicesForExecutionRun: async materialization => {
            const materialize = () => bridge.materialize(materialization);
            await input.beforeMaterialize?.(materialize);
            const result = await materialize();
            if (materialization.recovery && result.ok) await input.afterRecoveryMaterialize?.(materialization.activationId);
            return result;
        },
        recoverConnectedServiceRuntimeFailureForExecutionRun: (request, signal, onWaiting) => {
            recoveryRequestsAtMs.push(Date.now());
            return bridge.recoverRuntimeFailure(request, signal, onWaiting);
        },
        restoreConnectedServiceWaitForAttachedRun: createAttachedRunWaitRestorer({
            captureRunnerIdentity,
            wait: (runId, signal) => {
                const pool = readPool(undefined);
                return pool.temporaryThrottleScheduler.restoreRunWait({ runId, signal, quotaWake: pool.quotaWake(() => !signal.aborted) });
            },
            cancel: runId => readPool(undefined).temporaryThrottleScheduler.finishRun(runId),
        }),
        completeConnectedServiceRuntimeTurnForExecutionRun: bridge.completeRuntimeTurn,
        checkConnectedServicesGenerationForExecutionRun: async ({ runId, runnerPid, registration }) => {
            if (!registry.getRunTargetByRunKey(runId) && registration) {
                await bridge.reattestLiveMaterialization({ runId, runnerPid, registration });
            }
            const target = registry.getRunTargetByRunKey(runId);
            if (!target || target.pid !== runnerPid) return { ok: true, current: false };
            const runner = await captureRunnerIdentity({ runId, runnerPid });
            if (runner && 'failureCause' in runner) return { ok: false, failureCause: runner.failureCause };
            if (!runner?.isCurrent()) return { ok: true, current: false };
            const selection = readPool(runner.requesterSessionBootstrap).readSelection();
            return { ok: true, current: isExecutionRunConnectedServiceGenerationCurrent({
                runId, target, projection: {
                    groups: [selection],
                    resolveCredentialRevision: id => id === (input.singleAccountService ?? serviceId) ? selection.credentialRevision : null,
                },
            }) };
        },
        releaseConnectedServicesForExecutionRun: bridge.release,
    });
    await app.listen({ host: '127.0.0.1', port: 0 });
    const address = app.server.address();
    if (!address || typeof address === 'string') throw new Error('The daemon has no port');
    try { await input.beforeReady?.(address.port); }
    catch (error) { await app.close(); throw error; }
    writeDaemonState({ pid: process.pid, httpPort: address.port, startedAt: Date.now(), startedWithCliVersion: 'test', controlToken });
    return {
        recoveryRequestsAtMs, exhaustedAdmissionsAtMs,
        publishSessionProcess,
        scheduleAttachedRunWaits: (runIds: ReadonlySet<string>) => readPool(undefined).temporaryThrottleScheduler.scheduleAttachedRunWaits(runIds),
        restoreRetainedRunWaits: async (host: ExecutionRunHostBridge, isPidAlive: (pid: number) => boolean) => {
            const pool = readPool(undefined);
            const scheduler = pool.temporaryThrottleScheduler;
            await host.restoreRetainedRunWaits({
                signal: daemonLifetime.signal,
                wait: (record, signal) => scheduler.restoreRunWait({
                    runId: record.state.runId, signal, retainedDetachedInput: true, quotaWake: pool.quotaWake(() => !signal.aborted),
                }),
                cancel: runId => scheduler.finishRun(runId),
            }, isPidAlive);
        },
        switchHomePool: async (accountId: string, ownsAttachedRun?: (runId: string) => Promise<boolean>) => {
            const pool = pools.get(accountId)!;
            const moved = pool.applyHomeSelection(backup);
            await pool.temporaryThrottleScheduler.wakeMatchingPoolRecoveries({
                store: pool.accountUsageStore, serviceId: moved.serviceId, groupId: moved.groupId,
                ...(ownsAttachedRun ? { attached: { readGroup: pool.readGroup, ownsRun: ownsAttachedRun } } : {}),
            });
        },
        wakeRunWait: (runId: string) => readPool(undefined).temporaryThrottleScheduler.wake({
            sessionId: connectedServiceRecoveryScopeKey({ kind: 'run', runId }), reason: 'timer',
        }),
        finishRecoveryWaits: () => { for (const pool of pools.values()) pool.temporaryThrottleScheduler.dispose(); },
        /** The logins an Account's pool has changed to, in order. */
        readChanges: (accountId: string) => [...pools.get(accountId)!.commits],
        readRetry: (accountId: string, runId: string) => pools.get(accountId)!.storedRepeats.get(connectedServiceRecoveryScopeKey({ kind: 'run', runId })),
        loginDirectory: (accountId: string, login: 'primary' | 'backup') => pools.get(accountId)!.accountEnvironment(login).CLAUDE_CONFIG_DIR,
        async dispose() {
            daemonLifetime.abort();
            app.server.closeAllConnections();
            for (const pool of pools.values()) pool.temporaryThrottleScheduler.dispose();
            await app.close();
        },
    };
}
