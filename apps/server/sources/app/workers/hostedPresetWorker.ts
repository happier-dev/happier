import type { Prisma } from '@prisma/client';
import tweetnacl from 'tweetnacl';
import { openHostedProvider, openManagedMachineProviderEffectHost, runHostedGuestBootstrap, runManagedMachineProviderSandboxProvision } from './hostedMachineProviderEffectHost';
import { ManagedMachineNativeRefusal } from '@happier-dev/cli-common/machines/managed/controllerErrors';
import { isManagedMachineObservedAsleep } from '@/app/machines/managed/managedMachineProjection';
import { MANAGED_POWER_SET_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { ManagedMachinePresetStoredContentV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import {
    HOSTED_SANDBOX_ARCHIVE_AFTER_MS,
    HOSTED_SANDBOX_DELETE_AFTER_MS,
    isManagedOpaquePresetMachineV1,
    type ManagedHostedLifecycleV1,
    type ManagedMachineV1,
} from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { HOSTED_LAUNCH_REQUIRES_PLAIN_PRESET } from '@happier-dev/protocol/machines/managed/managedRefusalCodeV1';
import { digestManagedControllerPresetContentV1, projectManagedOpaquePresetAcquireResultV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { prepareManagedOpaquePresetReportV1 } from '@happier-dev/cli-common/machines/managed/presetAcquire';
import { randomBytes } from 'node:crypto';
import { reportManagedAcquire, submitManagedAcquire } from '@/app/machines/managed/managedMutations';
import { invalidateManagedMachineInTx, ManagedMachineError, projectManagedMachine, readManagedAdmissionState, readManagedOpaquePresetContent, readStoredOpaquePresetLaunch, storeOpaquePresetLaunch, type StoredManagedMachine } from '@/app/machines/managed/managedRows';
import { destroyHostedPresetMachine, HostedMachineGoneError, reconcileMayExistHostedPresetOrphan, settleGoneHostedMachine, settleActiveHostedSandboxLeaseForMachineInTx, type HostedArchiveDeleter } from '@/app/machines/managed/hostedMachineCleanup';
import { settleManagedHomeCreationInTx } from '@/app/machines/managed/managedCreationBirth';
import { readHomeStartWakeTargetsInTx } from '@/app/machines/managed/managedWake';
import { markPendingActivationFailed } from '@/app/session/pending/pendingMessageService';
import { emitPendingChanged } from '@/app/session/pending/publishPendingMutation';
import { readErasingAccounts } from '@/app/account/erasure/accountErasureIntent';
import { readAccountsPlanLapseStateInTx } from '@/app/plans/accountPlanEntitlement';
import {
    beginHostedSandboxLeaseInTx,
    extractHostedSandboxProviderResourceId,
    readPendingHostedSandboxReservation,
    recordHostedSandboxResourceInTx,
    reserveHostedSandboxLease,
    resolveSandboxResourceTier,
    SandboxCreditError,
    settleHostedSandboxLeaseInTx,
} from '@/app/sandboxes/sandboxLedger';
import { AcquireResultV1Schema, SharedSavedSecretRefV1Schema } from '@happier-dev/protocol/machines/managed/providerFactsV1';
import { HostedTermsOptInRequiredError } from '@/app/legal/termsAcceptance';
import { isTerminalAutomationRunState } from '@/app/automations/automationTypes';
import type { MachineAutomationRunSecretGrantV1 } from '@happier-dev/protocol/automations/automationApiV3';
import type { HappierJsonExecutor } from '@happier-dev/cli-common/systemTasks';
import { createHomeConnectionDescriptorContinuityStoreForServer } from '@/app/features/homeConnectionDescriptorContinuity';
import { readRequiredAuthenticatedHomeConnectionDescriptor } from '@/app/features/homeConnectionDescriptorPublication';
import { readServerGuestCliIdentity } from '@/app/runtime/serverRelease';
import { resolveDescriptorApplicationOrigin } from '@happier-dev/cli-common/homeEnrollment';
import { resolveHomeTargetFromDescriptor } from '@happier-dev/cli-common/homeTarget';
import {
    PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1,
    PRIVATE_PROVISION_BROKER_FUNDED_PROVIDER_V1,
    PrivateProvisionBrokerFundingTermsV1Schema,
    PrivateProvisionBrokerOperationCompletionAcceptedV1Schema,
    PrivateProvisionBrokerOperationReceiptV1Schema,
    type PrivateProvisionBrokerFundingRequestV1,
    type PrivateProvisionBrokerOperationCompletionV1,
    type PrivateProvisionBrokerOperationRequestV1,
} from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';
import { submitPrivateBrokerRequest } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import { createHostedMachineMaterializer } from './hostedMachineProvisionerTargets';
import { deriveHostedServerSshKeys } from './hostedServerSshKeys';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { isJsonObject, StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { portableQueryChunks, portableQueryMaxChunkSize } from '@/storage/portableQueryChunks';
import {
    admitHostedPresetSandbox,
    assertHomeCreationPendingInTx,
    assertHostedPlainGuestAccessInTx,
    assertHostedPresetRunStillQueuedInTx,
    bindHostedPresetSandboxToAutomationRunInTx,
    enrollHostedPresetSandboxInTx,
    findAndClaimStoppedHostedPresetMachineInTx,
    findReusableHostedPresetMachineCandidateInTx,
    issueHostedPresetControllerJobCapabilityInTx,
    openHostedPresetSandboxEscrowInTx,
    readHostedPresetAutomationRunJobsInTx,
    readHostedPresetReadyPlacementInTx,
    readPendingHomeCreationsInTx,
    type HostedPresetControllerJobCapability,
    type HostedReadyPlacementV1,
} from '@/app/machines/managed/hostedPresetController';
import { isMachineReachableV1 } from '@happier-dev/protocol/machines/machineReachabilityV1';
import { serializeMachinePresence } from '@/app/machines/machineSerialization';
export type { HostedReadyPlacementV1 };
type HostedReadyRunGrant = MachineAutomationRunSecretGrantV1 & { originProof?: unknown };
import { inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { db } from '@/storage/db';
import { jsonPathEquals } from '@/storage/jsonPathFilter';
import { RetentionV1Schema } from '@happier-dev/protocol/machines/managed/retentionV1';
import { DEFAULT_MACHINE_UNUSED_RETENTION_MS_V1, resolveMachineRetentionNativeIntentV1, resolveMachineWakeNativeIntentV1 } from '@happier-dev/protocol/machines/managed/resolveMachineRetentionPolicyV1';
import {
    MachineProvisionerObservationV1Schema,
    MachineProvisionerPowerResultV1Schema,
    MachineProvisionerRenewResultV1Schema,
} from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { resolvePresenceTimeoutConfig } from '@/app/presence/timeout';
import { MANAGED_SERVER_ENROLLMENT_IDENTITY_V1 } from '@happier-dev/protocol/machines/managed/enrollmentIdentityV1';
import { decideHostedMachineLifecycle } from './hostedMachineLifecycleDecision';
import { reportManagedStoppedObservationInTx, submitHomeManagedStopInTx, updateManagedHostedLifecycleInTx, withdrawHomeManagedStopInTx } from '@/app/machines/managed/managedMutations';
import { isHostedWakeKeyUnchangedSinceInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { warn } from '@/utils/logging/log';
import { failAutomationRunWithoutContentInTx } from '@/app/automations/automationRunSucceeded';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { submitPrivateProvisionLifecycle, throwPrivateProvisionRefusal } from '@/app/machines/managed/readPrivateProvisionBrokerReceipt';
import { subscribeHostedPresetWake, type HostedPresetWakeHint } from '@/app/automations/automationScheduleWake';

export type HostedPresetSandboxProvisioner = (input: Readonly<{
    job: HostedPresetControllerJobCapability;
    managed: Awaited<ReturnType<typeof admitHostedPresetSandbox>>['machine'];
    presetContent?: Extract<Awaited<ReturnType<typeof admitHostedPresetSandbox>>, { presetContent: unknown }>['presetContent'];
    signal: AbortSignal;
}>) => Promise<Omit<Parameters<typeof enrollHostedPresetSandboxInTx>[1], 'job' | 'managedId' | 'privateProvision'> & Readonly<{
    nativeExecutor?: HappierJsonExecutor;
    service?: boolean;
    close?(): Promise<void>;
}>>;

const hostedLifecyclePageSize = 32;
const DEFAULT_HOSTED_SANDBOX_MAX_LEASE_SECONDS = 3600;
const LASTING_HOSTED_STOP_REFUSAL_CODES = new Set(['resource_absent_under_current_key', 'credential_unavailable',
    'automation_resource_consent_required', 'automation_rearm_required']);
const DETERMINISTIC_HOSTED_PRESET_MANAGED_REFUSAL_CODES = new Set<ManagedMachineError['code']>([
    'invalid_request',
    'permission_denied',
    'team_seat_required',
    'account_mode_mismatch',
    'acquisition_disabled',
    'preset_not_found',
    'preset_archived',
    HOSTED_LAUNCH_REQUIRES_PLAIN_PRESET,
    'automation_rearm_required',
    'automation_resource_consent_required',
    'credential_unavailable',
    'terms_acceptance_required',
    'no_trusted_machine_online',
]);

function isHostedSandboxLeaseUsable(
    lease: Readonly<{ status: string; expiresAt: Date }>,
    nowMs: number,
): boolean {
    return (lease.status === 'reserved' || lease.status === 'running') && lease.expiresAt.getTime() > nowMs;
}

function resolveHostedSandboxProviderId(pluginId: string): string {
    return pluginId.startsWith('happier.machine.') ? pluginId.slice('happier.machine.'.length) : pluginId;
}

export type HostedSandboxPoolOptions = Readonly<{
    globalDailyLimitUsd?: number;
    providerRates?: Readonly<Record<string, number>>;
    maxLeaseSeconds?: number;
    now?: () => Date;
}>;

function resolveHostedSandboxPoolPolicy(
    options: HostedSandboxPoolOptions | undefined,
    env: NodeJS.ProcessEnv,
): Readonly<{ globalDailyLimitUsd: number; providerRates: Readonly<Record<string, number>>; maxLeaseSeconds: number }> {
    const envDailyLimit = env.HAPPIER_CLOUD_SANDBOX_DAILY_LIMIT_USD !== undefined
        ? Number(env.HAPPIER_CLOUD_SANDBOX_DAILY_LIMIT_USD) : 0;
    const globalDailyLimitUsd = options?.globalDailyLimitUsd ?? (Number.isFinite(envDailyLimit) ? envDailyLimit : 0);
    let providerRates: Readonly<Record<string, number>> = options?.providerRates ?? {};
    if (!options?.providerRates && env.HAPPIER_CLOUD_SANDBOX_PROVIDER_RATES_JSON) {
        try {
            const parsed = JSON.parse(env.HAPPIER_CLOUD_SANDBOX_PROVIDER_RATES_JSON);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                providerRates = parsed as Record<string, number>;
            }
        } catch {
            providerRates = {};
        }
    }
    const maxLeaseSeconds = options?.maxLeaseSeconds ?? DEFAULT_HOSTED_SANDBOX_MAX_LEASE_SECONDS;
    if (!Number.isSafeInteger(maxLeaseSeconds) || maxLeaseSeconds <= 0) {
        throw new SandboxCreditError('lease_unavailable');
    }
    return { globalDailyLimitUsd, providerRates, maxLeaseSeconds };
}

function isHappierCreditsHostedLaunch(launch: unknown): boolean {
    try {
        const stored = ManagedMachinePresetStoredContentV1Schema.safeParse(readStoredOpaquePresetLaunch(launch).content);
        return stored.success && stored.data.t === 'plain' && stored.data.v.funding?.kind === 'happierCredits';
    } catch {
        return false;
    }
}

function buildStoppedHostedLifecycle(stoppedAtMs: number, lapsedAtMs?: number): ManagedHostedLifecycleV1 {
    return {
        state: 'stopped',
        stoppedAt: stoppedAtMs,
        archiveAt: stoppedAtMs + HOSTED_SANDBOX_ARCHIVE_AFTER_MS,
        deleteAt: (lapsedAtMs ?? stoppedAtMs) + HOSTED_SANDBOX_DELETE_AFTER_MS,
        ...(lapsedAtMs !== undefined ? { lapsedAt: lapsedAtMs } : {}),
    };
}

async function readHostedLifecyclePage(homeId: string, after?: string, machineIds?: readonly string[]) {
    const queryForEnrolled = (enrolledMachineId: Prisma.ManagedMachineWhereInput['enrolledMachineId']) =>
        db.managedMachine.findMany({
            where: { homeId, presetId: { not: null }, controllerMachineId: null, controllerInstallationId: null,
                creationState: 'active', archivedAt: null, allocation: 'bound',
                OR: [
                    { desired: 'start' },
                    { desired: 'stop', retention: jsonPathEquals(['effect'], 'delete') },
                    { desired: 'stop', launch: jsonPathEquals(['content', 'v', 'funding', 'kind'], 'happierCredits') },
                    { desired: 'stop', admittedInput: jsonPathEquals(['privateProvisionBroker', 'arm', 'provider'], PRIVATE_PROVISION_BROKER_FUNDED_PROVIDER_V1) },
                    { desired: 'stop', desiredWhen: 'now', observation: jsonPathEquals(['power'], 'running') },
                    { desired: 'delete', desiredWhen: 'now' },
                ],
                enrolledMachineId,
                ...(after ? { id: { gt: after } } : {}) },
            orderBy: { id: 'asc' }, take: hostedLifecyclePageSize,
            select: { id: true, homeId: true, custodianAccountId: true, admittedActionRequestId: true,
                admittedInput: true, observation: true,
                presetId: true, launch: true, bootstrapCredentialRef: true, retention: true, createdAt: true,
                enrolledMachineId: true, desired: true, desiredWhen: true, intentRevision: true,
                enrolledMachine: { select: { active: true, lastActiveAt: true,
                    managedActivityKind: true, managedActivityIdleSince: true,
                    automationClaimedRuns: { where: { replyHandoffState: 'ready' },
                        select: { replyHandoffState: true } } } } },
        });
    if (!machineIds) return queryForEnrolled({ not: null });
    if (machineIds.length === 0) return [];
    if (machineIds.length === 1) return queryForEnrolled(machineIds[0]);
    if (machineIds.length <= portableQueryMaxChunkSize({ bindingsPerValue: 1, fixedBindings: 23 })) {
        return queryForEnrolled({ in: [...machineIds] });
    }
    const uniqueMachineIds = [...new Set(machineIds)];
    const collected: Awaited<ReturnType<typeof queryForEnrolled>> = [];
    for (const chunk of portableQueryChunks({ values: uniqueMachineIds, bindingsPerValue: 1, fixedBindings: 23 })) {
        collected.push(...await queryForEnrolled({ in: [...chunk] }));
    }
    collected.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return collected.slice(0, hostedLifecyclePageSize);
}
type HostedLifecycleRow = Awaited<ReturnType<typeof readHostedLifecyclePage>>[number];

async function runHostedLifecycleNativeReleaseArchivedVm(input: Readonly<{
    row: HostedLifecycleRow;
    signal: AbortSignal;
    fetch: typeof fetch;
}>): Promise<void> {
    const stored = ManagedMachinePresetStoredContentV1Schema.safeParse(readStoredOpaquePresetLaunch(input.row.launch).content);
    const content = stored.success && stored.data.t === 'plain' ? stored.data.v : undefined;
    const nativeResult = content?.nativeResult;
    const ref = input.row.bootstrapCredentialRef as { resourceId?: unknown; resourceRevision?: unknown } | null;
    if (!content || nativeResult?.kind !== 'bound' || typeof ref?.resourceId !== 'string'
        || typeof ref.resourceRevision !== 'number') {
        throw new ManagedMachineError('provider_unavailable');
    }
    const openedProvider = await openHostedProvider({
        managedId: input.row.id, requesterAccountId: input.row.custodianAccountId,
        requestId: input.row.admittedActionRequestId,
        pluginId: content.launch.provider.pluginId, localId: content.launch.provider.localId,
        resourceId: ref.resourceId, resourceRevision: ref.resourceRevision,
        ifSupported: provisioner => provisioner.actions?.destroy,
    });
    if (!openedProvider) throw new ManagedMachineError('provider_unavailable');
    const { target, provider, policy, credential, savedSecret } = openedProvider;
    const { provisioner, invoke } = openManagedMachineProviderEffectHost({
        plugin: provider.PLUGIN, pluginId: provider.PLUGIN.manifest.id, localId: target.localId,
        signal: input.signal, fetch: input.fetch, ...policy,
        bindMaterializer: context => createHostedMachineMaterializer(target, provider, credential, context, savedSecret),
    });
    const destroyAction = provisioner.actions?.destroy;
    if (!destroyAction) throw new ManagedMachineError('provider_unavailable');
    await invoke(destroyAction, { resource: nativeResult.resource.value });
}

function isFundedHostedMachine(row: Pick<StoredManagedMachine, 'admittedInput' | 'launch'>): boolean {
    return readManagedAdmissionState(row.admittedInput).privateProvisionBroker !== undefined || isHappierCreditsHostedLaunch(row.launch);
}
async function runHostedLifecycleNativeEffect(input: Readonly<{
    row: Pick<StoredManagedMachine, 'id' | 'homeId' | 'custodianAccountId' | 'admittedActionRequestId' | 'admittedInput' | 'launch' | 'bootstrapCredentialRef' | 'createdAt'>;
    effect: 'renew' | 'stop' | 'start'; signal: AbortSignal; fetch: typeof fetch;
    overrideResource?: unknown;
}>): Promise<number | 'stopped' | 'started' | undefined> {
    if (readManagedAdmissionState(input.row.admittedInput).privateProvisionBroker) {
        if (input.effect === 'renew') return undefined;
        const expected = input.effect === 'stop' ? 'stopped' : 'started';
        const result = await submitPrivateProvisionLifecycle(input.row, input.effect, input.signal);
        if (result.state !== expected) throw new ManagedMachineError('provider_unavailable');
        return expected;
    }
    const stored = ManagedMachinePresetStoredContentV1Schema.safeParse(readStoredOpaquePresetLaunch(input.row.launch).content);
    const content = stored.success && stored.data.t === 'plain' ? stored.data.v : undefined;
    const nativeResult = content?.nativeResult;
    const ref = input.row.bootstrapCredentialRef as { resourceId?: unknown; resourceRevision?: unknown } | null;
    if (!content || nativeResult?.kind !== 'bound' || typeof ref?.resourceId !== 'string'
        || typeof ref.resourceRevision !== 'number') {
        if (input.effect === 'renew') return undefined;
        throw new ManagedMachineNativeRefusal('provider_unavailable');
    }
    const openedProvider = await openHostedProvider({
        managedId: input.row.id, requesterAccountId: input.row.custodianAccountId,
        requestId: input.row.admittedActionRequestId,
        pluginId: content.launch.provider.pluginId, localId: content.launch.provider.localId,
        resourceId: ref.resourceId, resourceRevision: ref.resourceRevision,
        ifSupported: provisioner => input.effect === 'renew' ? provisioner.actions?.renew : provisioner.actions?.power,
    });
    if (!openedProvider) {
        if (input.effect === 'renew') return undefined;
        throw new ManagedMachineNativeRefusal('provider_unavailable');
    }
    const { target, provider, policy, credential, savedSecret } = openedProvider;
    const { provisioner, invoke } = openManagedMachineProviderEffectHost({
        plugin: provider.PLUGIN, pluginId: provider.PLUGIN.manifest.id, localId: target.localId,
        signal: input.signal, fetch: input.fetch, ...policy,
        bindMaterializer: context => createHostedMachineMaterializer(target, provider, credential, context, savedSecret),
    });
    const resource = input.overrideResource !== undefined ? input.overrideResource : nativeResult.resource.value;
    // Providers word this failure differently, so the answer comes from the one question they all have: does it still exist?
    const failed = async (error: unknown): Promise<never> => {
        const inspect = provisioner.actions?.inspect;
        if (inspect && !input.signal.aborted && readActionErrorCodeV1(error) !== 'credential_unavailable') {
            const seen = await invoke(inspect, { resource }).then(MachineProvisionerObservationV1Schema.parse).catch(() => undefined);
            if (seen?.availability === 'absent') {
                // To another team's key every computer is absent, and this one may still be running.
                const { id, createdAt } = input.row;
                if (await inReadSnapshot(tx => isHostedWakeKeyUnchangedSinceInTx(tx, { ...savedSecret, since: createdAt }))) throw new HostedMachineGoneError(id, error);
                throw new ManagedMachineNativeRefusal('resource_absent_under_current_key', undefined, undefined, undefined, error);
            }
        }
        throw error;
    };
    if (input.effect === 'renew') {
        const action = provisioner.actions?.renew;
        if (!action) return undefined;
        const result = MachineProvisionerRenewResultV1Schema.parse(await invoke(action, { resource }).catch(failed));
        if (result.kind === 'renewed') return result.renewAt ?? result.nativeExpiry;
        if (result.kind === 'unnecessary') return undefined;
        return await failed(new ManagedMachineError('provider_unavailable'));
    }
    const action = provisioner.actions?.power;
    if (!action) throw new ManagedMachineNativeRefusal('provider_unavailable');
    // A provider that only pauses its computers declares suspend and resume instead of stop and start.
    const supportedIntents = provisioner.retention?.supportedIntents ?? [];
    const stopIntent = resolveMachineRetentionNativeIntentV1('stop', supportedIntents);
    const asked = readManagedAdmissionState(input.row.admittedInput).currentAdmission;
    const asksSuspend = asked?.kind === 'control' && 'intent' in asked.request.input && asked.request.input.intent === 'suspend';
    const intent = input.effect === 'stop' ? asksSuspend && supportedIntents.includes('suspend') ? 'suspend' : stopIntent
        : resolveMachineWakeNativeIntentV1(stopIntent === 'suspend' ? 'suspended' : 'stopped', supportedIntents);
    if (!intent) throw new ManagedMachineNativeRefusal('provider_unavailable');
    const result = MachineProvisionerPowerResultV1Schema.parse(await invoke(action, { resource, intent }).catch((error: unknown) => {
        if ((error as { code?: unknown } | null)?.code === 'credential_unavailable')
            throw new ManagedMachineNativeRefusal('credential_unavailable', undefined, undefined, undefined, error);
        return failed(error);
    }));
    // Some providers answer a key they don't take as unknown, and some throw; nothing changed there either way.
    if (result.kind === 'refused') return await failed(new ManagedMachineNativeRefusal(result.code));
    if (result.kind === 'unknown' && result.code === 'credential_unavailable') throw new ManagedMachineNativeRefusal(result.code);
    if (result.kind !== 'confirmed') return await failed(new ManagedMachineError('provider_unavailable'));
    return input.effect === 'start' ? 'started' : 'stopped';
}

/** Why the Home cannot make this computer at all; nothing for a failure a later try can pass. */
function readHostedCreationRefusalCode(error: unknown): string | undefined {
    const brokerRefusal = readActionErrorCodeV1(error);
    return brokerRefusal === 'broker_operation_unavailable' ? brokerRefusal
        : error instanceof HostedTermsOptInRequiredError ? 'terms_acceptance_required'
        : error instanceof SandboxCreditError ? error.code
        : error instanceof ManagedMachineNativeRefusal
            || (error instanceof ManagedMachineError
                && DETERMINISTIC_HOSTED_PRESET_MANAGED_REFUSAL_CODES.has(error.code)) ? error.code : undefined;
}

/** Reap a bound or unresolved allocation whose admission has ended without enrolling a guest. */
async function reapHostedPresetOrphans(input: Readonly<{
    homeId: string; managedId?: string; signal: AbortSignal; fetch: typeof fetch;
    destroyHostedMachine?: (row: StoredManagedMachine, io: Readonly<{ signal: AbortSignal; fetch: typeof fetch }>) => Promise<boolean>;
    now?: () => Date;
}>, onError: (error: unknown) => void): Promise<boolean> {
    let retry = false;
    let after: string | undefined;
    const destroyMachine = input.destroyHostedMachine ?? destroyHostedPresetMachine;
    const endedAt = () => (input.now ?? (() => new Date()))();
    do {
        const rows: StoredManagedMachine[] = await db.managedMachine.findMany({
            where: { homeId: input.homeId, controllerMachineId: null, controllerInstallationId: null,
                presetId: { not: null }, archivedAt: null, allocation: { in: ['bound', 'may-exist', 'unsubmitted'] }, enrolledMachineId: null,
                ...(input.managedId ? { id: input.managedId } : after ? { id: { gt: after } } : {}) },
            orderBy: { id: 'asc' }, take: hostedLifecyclePageSize,
        });
        if (rows.length === 0) return retry;
        const erasing = await readErasingAccounts(db, rows.map(row => row.custodianAccountId));
        const eligible = rows.filter(row => !erasing.has(row.custodianAccountId));
        const runs: Array<{ id: string; accountId: string; state: string }> = [];
        for (const chunk of portableQueryChunks({ values: eligible.map(row => row.admittedActionRequestId), bindingsPerValue: 1 })) {
            runs.push(...await db.automationRun.findMany({
                where: { id: { in: [...chunk] } },
                select: { id: true, accountId: true, state: true },
            }));
        }
        const ended = new Map(runs.filter(run => isTerminalAutomationRunState(run.state)).map(run => [run.id, run.accountId]));
        for (const row of eligible) {
            const { homeCreation } = readManagedAdmissionState(row.admittedInput);
            if (homeCreation && (homeCreation.errorCode || row.creationState === 'canceled' || row.desired === 'delete')) {
                ended.set(row.admittedActionRequestId, row.custodianAccountId);
            }
        }
        await Promise.all(eligible.map(async row => {
            if (input.signal.aborted || ended.get(row.admittedActionRequestId) !== row.custodianAccountId) return;
            try {
                const reaped = row.allocation === 'may-exist' && !readManagedAdmissionState(row.admittedInput).privateProvisionBroker
                    ? await reconcileMayExistHostedPresetOrphan(row, input)
                    : await destroyMachine(row, input);
                if (reaped) {
                    if (row.allocation !== 'may-exist' && input.destroyHostedMachine) {
                        await inTx(tx => settleActiveHostedSandboxLeaseForMachineInTx(tx, {
                            managedMachineId: row.id, endedAt: endedAt(), activeStatus: 'settled',
                        }));
                    }
                } else {
                    retry = true;
                }
            } catch (error) {
                onError(error);
                retry = true;
            }
        }));
        after = rows.length === hostedLifecyclePageSize ? rows.at(-1)?.id : undefined;
    } while (after && !input.signal.aborted);
    return retry;
}

/** The one running-state commit for a hosted Machine woken or restored by Home: an owner Start, or a Run reusing a stopped Machine. */
async function commitRestoredHostedMachineInTx(
    tx: Parameters<Parameters<typeof inTx>[0]>[0],
    input: Readonly<{
        managedId: string;
        startedAt: Date;
        restoredResource?: ReturnType<typeof StrictJsonValueSchema.parse>;
        desired?: 'start' | 'stop';
    }>,
): Promise<void> {
    const currentManaged = await tx.managedMachine.findUnique({ where: { id: input.managedId } });
    if (!currentManaged || currentManaged.archivedAt !== null) return;
    if (input.restoredResource !== undefined) {
        let nextLaunch: Prisma.InputJsonValue | undefined;
        try {
            const storedLaunch = readStoredOpaquePresetLaunch(currentManaged.launch);
            const parsedContent = ManagedMachinePresetStoredContentV1Schema.safeParse(storedLaunch.content);
            if (parsedContent.success && parsedContent.data.t === 'plain'
                && parsedContent.data.v.nativeResult?.kind === 'bound') {
                nextLaunch = storeOpaquePresetLaunch({
                    contentEncryptionMode: storedLaunch.contentEncryptionMode,
                    recipients: storedLaunch.recipients,
                    ...(storedLaunch.controllerPoolId !== undefined ? { controllerPoolId: storedLaunch.controllerPoolId } : {}),
                    ...(storedLaunch.stopWhenQuiet !== undefined ? { stopWhenQuiet: storedLaunch.stopWhenQuiet } : {}),
                    content: {
                        t: 'plain',
                        v: {
                            ...parsedContent.data.v,
                            nativeResult: {
                                ...parsedContent.data.v.nativeResult,
                                resource: {
                                    ...parsedContent.data.v.nativeResult.resource,
                                    value: input.restoredResource,
                                },
                            },
                        },
                    },
                }) as unknown as Prisma.InputJsonValue;
            }
        } catch { /* Non-opaque or unparseable launch retains ManagedMachine.resource update only. */ }
        await tx.managedMachine.update({
            where: { id: input.managedId },
            data: {
                resource: input.restoredResource as Prisma.InputJsonValue,
                ...(nextLaunch !== undefined ? { launch: nextLaunch } : {}),
            },
            select: { id: true },
        });
    }
    await updateManagedHostedLifecycleInTx(tx, currentManaged, {
        state: 'running',
        archiveAt: null,
        deleteAt: null,
    }, {
        ...(input.desired && currentManaged.desired !== 'delete' ? { desired: input.desired } : {}),
        observation: { ...currentManaged.observation as ManagedMachineV1['observation'] | null,
            observedAt: input.startedAt.getTime(), availability: 'present', power: 'running' },
    });
}

type HostedMachinePower = (input: Readonly<{
    homeId: string;
    managedId: string;
    enrolledMachineId: string;
    signal: AbortSignal;
}>) => Promise<void>;

/** Start a computer the Home runs with its owner's key. When that fails, the computer is known to be stopped. */
async function startHostedMachineAndCommit(row: Parameters<typeof runHostedLifecycleNativeEffect>[0]['row']
    & Pick<StoredManagedMachine, 'enrolledMachineId' | 'intentRevision'>, input: Readonly<{
    signal: AbortSignal; fetch: typeof fetch; now(): Date; onError(error: unknown): void;
    wakeStoppedMachine?: HostedMachinePower; stopHostedMachine?: HostedMachinePower;
}>): Promise<void> {
    const power = { homeId: row.homeId, managedId: row.id, enrolledMachineId: row.enrolledMachineId!, signal: input.signal };
    const { signal, fetch } = input;
    try {
        if (input.wakeStoppedMachine) await input.wakeStoppedMachine(power);
        else await runHostedLifecycleNativeEffect({ row, effect: 'start', signal, fetch });
        await inTx(async tx => {
            const current = await tx.managedMachine.findUnique({ where: { id: row.id }, select: { intentRevision: true } });
            // Somebody who pressed Stop meanwhile gets it next: the computer is recorded as running, their choice stays.
            await commitRestoredHostedMachineInTx(tx, { managedId: row.id, startedAt: input.now(),
                ...(current?.intentRevision === row.intentRevision ? { desired: 'start' as const } : {}) });
        });
    } catch (error) {
        // A Home that shuts down repeats this start when it is back.
        // A refused start, for example of a computer deleted at the provider, started nothing.
        if (signal.aborted || error instanceof ManagedMachineNativeRefusal) throw error;
        // The provider may have started it before the answer got lost; nobody would stop it then.
        try {
            if (input.stopHostedMachine) await input.stopHostedMachine(power);
            else await runHostedLifecycleNativeEffect({ row, effect: 'stop', signal, fetch });
        } catch (stopError) {
            input.onError(stopError);
            // It may be running: say so, and the next look at this computer stops it.
            await inTx(tx => commitRestoredHostedMachineInTx(tx, { managedId: row.id, startedAt: input.now(), desired: 'stop' }));
        }
        throw error;
    }
}

/** A Start that was refused leaves the computer stopped instead of trying again and again. */
async function withdrawHostedStart(row: Pick<StoredManagedMachine, 'id' | 'intentRevision'>): Promise<boolean> {
    return await inTx(async tx => {
        const changed = await tx.managedMachine.updateMany({
            where: { id: row.id, desired: 'start', intentRevision: row.intentRevision, archivedAt: null },
            data: { desired: 'stop', desiredWhen: 'now', intentRevision: { increment: 1 } },
        });
        if (changed.count === 1) await invalidateManagedMachineInTx(tx, await tx.managedMachine.findUniqueOrThrow({ where: { id: row.id } }));
        return changed.count === 1;
    });
}

/** The last word on this computer was a person's Start, on a computer the Home starts with its owner's key. */
function isHomePowerRequest(row: Pick<StoredManagedMachine, 'desired' | 'desiredWhen' | 'admittedInput' | 'launch'>): boolean {
    const admission = readManagedAdmissionState(row.admittedInput).currentAdmission;
    return !isFundedHostedMachine(row) && row.desired === 'start' && row.desiredWhen === 'now'
        && admission?.kind === 'control' && admission.request.action === MANAGED_POWER_SET_ACTION_ID_V1;
}

function observedRunningAt(row: Pick<StoredManagedMachine, 'observation'>): number {
    const observation = row.observation as { power?: unknown; observedAt?: unknown } | null;
    return observation?.power === 'running' && typeof observation.observedAt === 'number' ? observation.observedAt : 0;
}

async function runHostedLifecycleSweep(input: Readonly<{
    homeId: string; signal: AbortSignal; fetch: typeof fetch; hearingSince: number;
    machineIds?: readonly string[];
    activeRunIds?: ReadonlySet<string>;
    nextRenewAt: Map<string, number>; retryDelayMs: number;
    now?: () => Date;
    sandboxPool?: HostedSandboxPoolOptions;
    stopHostedMachine?: HostedMachinePower;
    wakeStoppedMachine?: HostedMachinePower;
    archiveHostedMachine?: (input: Readonly<{
        homeId: string;
        managedId: string;
        enrolledMachineId: string;
        signal: AbortSignal;
    }>) => Promise<Readonly<{ recoveryRef: string; releaseVm?: () => Promise<void> }>>;
    canArchiveHostedMachine?: boolean;
    releaseArchivedMachineVm?: (input: Readonly<{
        homeId: string;
        managedId: string;
        enrolledMachineId: string;
        recoveryRef?: string;
        signal: AbortSignal;
    }>) => Promise<void>;
    deleteHostedArchive?: HostedArchiveDeleter;
    destroyHostedMachine?: (row: StoredManagedMachine, io: Readonly<{ signal: AbortSignal; fetch: typeof fetch; deleteHostedArchive?: HostedArchiveDeleter; now?: () => Date }>) => Promise<boolean>;
    /** Runs one computer's Start or Stop beside the sweep: a server takes as long as it needs, and nobody else waits for it. */
    changePower(enrolledMachineId: string, change: () => Promise<void>): void;
    /** False for every failure except a computer that no longer exists. */
    settleIfGone(error: unknown): Promise<boolean>;
    onMachineReady?: (row: Readonly<{
        managedId: string;
        runId: string;
        requesterAccountId: string;
        presetId: string;
    }>) => Promise<void>;
    onError(error: unknown): void;
}>): Promise<number | undefined> {
    let earliest: number | undefined;
    const consider = (at: number | undefined) => {
        if (at !== undefined && (earliest === undefined || at < earliest)) earliest = at;
    };
    const presenceTimeoutMs = resolvePresenceTimeoutConfig().machineTimeoutMs;
    const seen = new Set<string>();
    let after: string | undefined;
    do {
        const page = await readHostedLifecyclePage(input.homeId, after, input.machineIds);
        const erasing = await readErasingAccounts(db, page.map(row => row.custodianAccountId));
        const eligible = page.filter(row => !erasing.has(row.custodianAccountId));
        const now = Date.now();
        const leaseNow = (input.now ?? (() => new Date()))().getTime();
        const fundedByRowId = new Map<string, boolean>();
        const leaseLookupIds: string[] = [];
        const claimedStoppedRunIds: string[] = [];
        const fundedAccountIds: string[] = [];
        for (const row of eligible) {
            if (!row.enrolledMachine) continue;
            const isFunded = isFundedHostedMachine(row);
            fundedByRowId.set(row.id, isFunded);
            if (isFunded) fundedAccountIds.push(row.custodianAccountId);
            if (row.desired === 'start' || isFunded) leaseLookupIds.push(row.id);
            if (!isFunded && row.desired === 'start' && isManagedMachineObservedAsleep(row)) claimedStoppedRunIds.push(row.admittedActionRequestId);
        }
        const [leaseByManagedId, lapseByAccountId, startingRunIds] = await Promise.all([
            leaseLookupIds.length > 0
                ? (async () => {
                    const leases = new Map<string, {
                        managedMachineId: string;
                        status: string;
                        expiresAt: Date;
                        hibernatedAt: Date | null;
                        endedAt: Date | null;
                    }>();
                    for (const chunk of portableQueryChunks({ values: leaseLookupIds, bindingsPerValue: 1 })) {
                        const rows = await db.hostedSandboxLease.findMany({
                            where: { managedMachineId: { in: [...chunk] } },
                            select: { managedMachineId: true, status: true, expiresAt: true, hibernatedAt: true, endedAt: true },
                        });
                        for (const lease of rows) leases.set(lease.managedMachineId, lease);
                    }
                    return leases;
                })()
                : Promise.resolve(null),
            fundedAccountIds.length > 0
                ? inReadSnapshot(tx => readAccountsPlanLapseStateInTx(tx, fundedAccountIds, process.env, new Date(leaseNow)))
                : Promise.resolve(null),
            (async () => {
                // Once the Run has its computer, that start is over: a computer asleep now was put to sleep later, and its owner's Start counts.
                const ids = new Set(claimedStoppedRunIds.filter(id => input.activeRunIds?.has(id)));
                for (const chunk of portableQueryChunks({ values: claimedStoppedRunIds, bindingsPerValue: 1, fixedBindings: 1 })) {
                    const runs = await db.automationRun.findMany({ where: { id: { in: [...chunk] }, state: 'queued', claimedByMachineId: null,
                        assignments: { none: {} } }, select: { id: true } });
                    for (const run of runs) ids.add(run.id);
                }
                return ids;
            })(),
        ]);
        type StopDecision = Readonly<{
            kind: 'stop';
            reason?: 'quiet' | 'silent' | 'never_connected' | 'plan_lapsed' | 'lease_expired';
            deleteAt?: number;
            lapsedAt?: number;
        }>;
        type ArchiveDecision = Readonly<{
            kind: 'archive';
            reason: 'inactive' | 'plan_lapsed' | 'lease_expired';
            stopFirst: boolean;
            stoppedAt: number;
            deleteAt: number;
            lapsedAt?: number;
        }>;
        type ReleaseArchivedVmDecision = Readonly<{
            kind: 'release-archived-vm';
            recoveryRef?: string;
            deleteAt: number;
        }>;
        type RevertInterruptedRestoreDecision = Readonly<{
            kind: 'revert-interrupted-restore';
            deleteAt: number | null;
        }>;
        /** `deadline` ends a funded computer; one on its owner's key has none. */
        type StartDecision = Readonly<{ kind: 'start' }> | Readonly<{ kind: 'start'; deadline: number }>;
        type RowPlan = {
            row: HostedLifecycleRow;
            isFunded: boolean;
            decision: { kind: 'delete' } | StopDecision | ArchiveDecision | ReleaseArchivedVmDecision | RevertInterruptedRestoreDecision
                | StartDecision
                | (ReturnType<typeof decideHostedMachineLifecycle> & { initStoppedLifecycle?: ManagedHostedLifecycleV1 });
            leaseWakeAt?: number;
            privateExpiresAt?: number;
        };
        const canArchive = input.canArchiveHostedMachine === true && Boolean(input.archiveHostedMachine);
        const plans: RowPlan[] = [];
        const deleteIds: string[] = [];
        const readyCandidateRunIds: string[] = [];
        const interruptedRestoreRunIds: string[] = [];
        for (const row of eligible) {
            seen.add(row.id);
            if (!row.enrolledMachine || input.signal.aborted) continue;
            try {
                const isFunded = fundedByRowId.get(row.id) === true;
                const admission = readManagedAdmissionState(row.admittedInput);
                const hostedLifecycle = admission.hostedLifecycle;
                const privateExpiresAt = admission.privateProvisionBroker?.receipt?.expiresAt;
                const lease = leaseByManagedId?.get(row.id);
                const lapseState = isFunded ? lapseByAccountId?.get(row.custodianAccountId) : undefined;
                const retention = RetentionV1Schema.parse(row.retention);
                const machine = row.enrolledMachine;
                // Nothing to stop yet: the Run that claimed this stopped computer is starting it. It can report in before that
                // start is recorded, and how long it was idle before says nothing about this Run.
                if (startingRunIds.has(row.admittedActionRequestId)) continue;
                const activity = machine.managedActivityKind === 'idle' && machine.managedActivityIdleSince
                    ? { kind: 'idle' as const, since: machine.managedActivityIdleSince.getTime() }
                    : machine.managedActivityKind === 'busy' || machine.managedActivityKind === 'unknown'
                        ? { kind: machine.managedActivityKind } : null;

                let decision: RowPlan['decision'];
                let leaseWakeAt: number | undefined;

                if (row.desired === 'delete') {
                    decision = { kind: 'delete' as const };
                } else if (privateExpiresAt !== undefined) {
                    const deadline = Math.min(privateExpiresAt, lease?.expiresAt.getTime() ?? privateExpiresAt);
                    const observedStopped = (row.observation as { power?: unknown } | null)?.power === 'stopped';
                    if (leaseNow >= deadline) {
                        decision = { kind: 'delete' };
                    } else if ((!observedStopped || lease?.status === 'running' || lease?.status === 'reserved')
                        && ((row.desired === 'stop' && row.desiredWhen === 'now') || lapseState?.lapsed)) {
                        decision = { kind: 'stop', deleteAt: deadline,
                            ...(lapseState?.lapsed ? { reason: 'plan_lapsed', lapsedAt: lapseState.lapsedAt.getTime() } : {}) };
                    } else if (row.desired === 'start' && row.desiredWhen === 'now' && observedStopped
                        && (lease?.status === 'hibernated' || lease?.status === 'reserved')) {
                        // The owner's Start of a stopped funded Machine: Home reopens its hold and the Broker resumes the allocation.
                        // A hold that is still reserved belongs to a Start whose answer never came; that Start goes on.
                        decision = { kind: 'start', deadline };
                    } else {
                        decision = { kind: 'retain', nextAt: now + deadline - leaseNow };
                        if (row.desired === 'start' && lapseState && !lapseState.lapsed && lapseState.planEndsAt !== null) {
                            leaseWakeAt = now + Math.max(0, lapseState.planEndsAt.getTime() - leaseNow);
                        }
                    }
                } else if (isFunded && lapseState?.lapsed) {
                    const lapsedAt = hostedLifecycle?.lapsedAt ?? lapseState.lapsedAt.getTime();
                    // Never compute a past deleteAt when a Team/plan expired >30d ago; always grant 30d from observation.
                    const deleteAt = hostedLifecycle?.deleteAt
                        ?? (Math.max(leaseNow, lapsedAt) + HOSTED_SANDBOX_DELETE_AFTER_MS);
                    if (leaseNow >= deleteAt) {
                        decision = { kind: 'delete' as const };
                    } else if (hostedLifecycle?.state === 'archived' && hostedLifecycle.vmReleased === false) {
                        decision = { kind: 'release-archived-vm' as const, recoveryRef: hostedLifecycle.recoveryRef, deleteAt };
                    } else if (hostedLifecycle?.state === 'archived') {
                        decision = { kind: 'retain' as const, nextAt: now + Math.max(0, deleteAt - leaseNow) };
                    } else if (!canArchive) {
                        // Without a complete archive+restore+delete contract, stop once and retain until deleteAt (no 5s retry storm).
                        if (row.desired === 'start') {
                            decision = { kind: 'stop' as const, reason: 'plan_lapsed', deleteAt, lapsedAt };
                        } else {
                            decision = {
                                kind: 'retain' as const,
                                nextAt: now + Math.max(0, deleteAt - leaseNow),
                                ...(!hostedLifecycle || hostedLifecycle.deleteAt === null
                                    ? {
                                        initStoppedLifecycle: {
                                            state: 'stopped' as const,
                                            stoppedAt: hostedLifecycle?.stoppedAt ?? leaseNow,
                                            archiveAt: null,
                                            deleteAt,
                                            lapsedAt,
                                        },
                                    }
                                    : {}),
                            };
                        }
                    } else {
                        decision = {
                            kind: 'archive' as const,
                            reason: 'plan_lapsed',
                            stopFirst: row.desired === 'start',
                            stoppedAt: hostedLifecycle?.stoppedAt ?? leaseNow,
                            deleteAt,
                            lapsedAt,
                        };
                    }
                } else if (isFunded && row.desired === 'stop') {
                    const observedAt = (row.observation as { observedAt?: unknown } | null)?.observedAt;
                    const stoppedAt = hostedLifecycle?.stoppedAt
                        ?? lease?.hibernatedAt?.getTime()
                        ?? lease?.endedAt?.getTime()
                        ?? (typeof observedAt === 'number' ? observedAt : leaseNow);
                    const archiveAt = hostedLifecycle?.state === 'archived'
                        ? null
                        : (hostedLifecycle?.archiveAt ?? (stoppedAt + HOSTED_SANDBOX_ARCHIVE_AFTER_MS));
                    const deleteAt = hostedLifecycle?.deleteAt ?? (stoppedAt + HOSTED_SANDBOX_DELETE_AFTER_MS);
                    if (leaseNow >= deleteAt) {
                        decision = { kind: 'delete' as const };
                    } else if (hostedLifecycle?.state === 'archived' && hostedLifecycle.vmReleased === false) {
                        decision = { kind: 'release-archived-vm' as const, recoveryRef: hostedLifecycle.recoveryRef, deleteAt };
                    } else if (hostedLifecycle?.state !== 'archived' && archiveAt !== null && leaseNow >= archiveAt) {
                        if (canArchive) {
                            decision = {
                                kind: 'archive' as const,
                                reason: 'inactive',
                                stopFirst: false,
                                stoppedAt,
                                deleteAt,
                            };
                        } else {
                            // No archive contract wired: retain stopped (0 sandbox_seconds) until deleteAt without 5s retry storm.
                            decision = { kind: 'retain' as const, nextAt: now + Math.max(0, deleteAt - leaseNow) };
                        }
                    } else {
                        const nextDeadline = (canArchive && archiveAt !== null) ? archiveAt : deleteAt;
                        decision = {
                            kind: 'retain' as const,
                            nextAt: now + Math.max(0, nextDeadline - leaseNow),
                            ...(!hostedLifecycle || hostedLifecycle.state === 'running'
                                ? { initStoppedLifecycle: buildStoppedHostedLifecycle(stoppedAt) }
                                : {}),
                        };
                    }
                } else if (isFunded && hostedLifecycle?.state === 'archived') {
                    // An archived Machine with desired='start' is mid-restore if an active job owns it;
                    // otherwise check DB Run state before reverting desired back to 'stop'.
                    const deleteAt = hostedLifecycle.deleteAt;
                    if (input.activeRunIds?.has(row.admittedActionRequestId)) {
                        decision = {
                            kind: 'retain' as const,
                            ...(deleteAt !== null ? { nextAt: now + Math.max(0, deleteAt - leaseNow) } : {}),
                        };
                    } else {
                        interruptedRestoreRunIds.push(row.admittedActionRequestId);
                        decision = { kind: 'revert-interrupted-restore' as const, deleteAt };
                    }
                } else if (!isFunded && row.desired === 'stop' && row.desiredWhen === 'now'
                    && (row.observation as { power?: unknown } | null)?.power === 'running') {
                    decision = { kind: 'stop' };
                } else if (!isFunded && row.desired === 'start' && row.desiredWhen === 'now'
                    && isManagedMachineObservedAsleep(row) && isHomePowerRequest(row)) {
                    decision = { kind: 'start' };
                } else {
                    decision = decideHostedMachineLifecycle({ now, startedAt: Math.max(row.createdAt.getTime(), observedRunningAt(row)),
                        // A computer known to be stopped has nothing to say; only a running one gets time to report back.
                        hearingSince: isManagedMachineObservedAsleep(row) ? 0 : input.hearingSince,
                        active: machine.active, lastActiveAt: machine.lastActiveAt?.getTime() ?? null,
                        activity, retention, presenceTimeoutMs, automationRuns: machine.automationClaimedRuns });
                    if (lease && decision.kind === 'retain') {
                        if (!isHostedSandboxLeaseUsable(lease, leaseNow)) {
                            const deleteAt = leaseNow + HOSTED_SANDBOX_DELETE_AFTER_MS;
                            if (canArchive) {
                                // Unusable/expired lease triggers immediate stop + archive (never delete).
                                decision = {
                                    kind: 'archive' as const,
                                    reason: 'lease_expired',
                                    stopFirst: row.desired === 'start',
                                    stoppedAt: leaseNow,
                                    deleteAt,
                                };
                            } else {
                                // Without archive contract, stop & settle immediately and retain until +30d (never delete).
                                decision = { kind: 'stop' as const, reason: 'lease_expired', deleteAt };
                            }
                        } else {
                            leaseWakeAt = now + (lease.expiresAt.getTime() - leaseNow);
                        }
                    }
                    if (isFunded && lapseState && !lapseState.lapsed && lapseState.planEndsAt !== null) {
                        const planWakeAt = now + Math.max(0, lapseState.planEndsAt.getTime() - leaseNow);
                        if (leaseWakeAt === undefined || planWakeAt < leaseWakeAt) leaseWakeAt = planWakeAt;
                    }
                }
                plans.push({ row, isFunded, decision, leaseWakeAt, privateExpiresAt });
                if (decision.kind === 'delete') deleteIds.push(row.id);
                else if (row.desired === 'start' && row.presetId && decision.kind !== 'stop'
                    && (privateExpiresAt === undefined || lease?.status === 'running')
                    && decision.kind !== 'archive' && decision.kind !== 'release-archived-vm'
                    && decision.kind !== 'revert-interrupted-restore'
                    && isMachineReachableV1({ machine: serializeMachinePresence(machine) })) {
                    readyCandidateRunIds.push(row.admittedActionRequestId);
                }
            } catch (error) {
                input.onError(error);
                consider(Date.now() + input.retryDelayMs);
            }
        }
        const [deleteRowsById, queuedUnassignedRunIds, interruptedRunStateById] = await Promise.all([
            deleteIds.length > 0
                ? (async () => {
                    const map = new Map<string, StoredManagedMachine>();
                    for (const chunk of portableQueryChunks({ values: deleteIds, bindingsPerValue: 1, fixedBindings: 2 })) {
                        const rows = await db.managedMachine.findMany({
                            where: { id: { in: [...chunk] }, allocation: 'bound', archivedAt: null },
                        });
                        for (const current of rows) map.set(current.id, current);
                    }
                    return map;
                })()
                : Promise.resolve(null),
            readyCandidateRunIds.length > 0
                ? (async () => {
                    const ids = new Set<string>();
                    for (const chunk of portableQueryChunks({ values: readyCandidateRunIds, bindingsPerValue: 1, fixedBindings: 3 })) {
                        const rows = await db.automationRun.findMany({
                            where: {
                                id: { in: [...chunk] },
                                state: 'queued',
                                claimedByMachineId: null,
                                assignments: { none: {} },
                            },
                            select: { id: true },
                        });
                        for (const run of rows) ids.add(run.id);
                    }
                    return ids;
                })()
                : Promise.resolve(null),
            interruptedRestoreRunIds.length > 0
                ? (async () => {
                    const map = new Map<string, string>();
                    for (const chunk of portableQueryChunks({ values: interruptedRestoreRunIds, bindingsPerValue: 1 })) {
                        const rows = await db.automationRun.findMany({
                            where: { id: { in: [...chunk] } },
                            select: { id: true, state: true },
                        });
                        for (const run of rows) map.set(run.id, run.state);
                    }
                    return map;
                })()
                : Promise.resolve(null),
        ]);
        const stopHostedMachineAndCommit = async (
            row: HostedLifecycleRow,
            stopOptions: Readonly<{
                endedAt?: Date;
                buildHostedLifecycle?: (endedAtMs: number) => ManagedHostedLifecycleV1;
                queuedRunErrorCode?: 'lease_unavailable' | 'provider_unavailable';
                /** The computer worked before, so a Run that waits for it gets another one when this one is gone. */
                retryRunWhenGone?: boolean;
            }>,
        ): Promise<void> => {
            const failQueuedRunInTx = async (tx: Tx, now: Date, refusalCode?: string) => {
                if (stopOptions.queuedRunErrorCode) await failAutomationRunWithoutContentInTx({
                    tx,
                    // The Run this stop was decided for; one that took the computer meanwhile starts it again.
                    runId: row.admittedActionRequestId,
                    accountId: row.custodianAccountId,
                    previousState: 'queued',
                    errorCode: refusalCode ?? stopOptions.queuedRunErrorCode,
                    settleWorkflowCustody: true,
                    where: { claimedByMachineId: null, assignments: { none: {} } },
                    now,
                });
            };
            if (!await inTx(tx => submitHomeManagedStopInTx(tx, row.id, isFundedHostedMachine(row) ? undefined : row.intentRevision))) return;
            try {
                if (input.stopHostedMachine && row.enrolledMachineId) {
                    await input.stopHostedMachine({
                        homeId: row.homeId,
                        managedId: row.id,
                        enrolledMachineId: row.enrolledMachineId,
                        signal: input.signal,
                    });
                } else {
                    await runHostedLifecycleNativeEffect({
                        row,
                        effect: 'stop',
                        signal: input.signal,
                        fetch: input.fetch,
                    });
                }
            } catch (error) {
                await inTx(async tx => {
                    await withdrawHomeManagedStopInTx(tx, row.id);
                    if (error instanceof HostedMachineGoneError && !stopOptions.retryRunWhenGone) {
                        await failQueuedRunInTx(tx, (input.now ?? (() => new Date()))());
                    } else if (error instanceof ManagedMachineNativeRefusal && LASTING_HOSTED_STOP_REFUSAL_CODES.has(error.code)) {
                        // Trying again can't help until the person changes the key or deletes this computer.
                        await failQueuedRunInTx(tx, (input.now ?? (() => new Date()))(), error.code);
                    }
                }).catch(input.onError);
                throw error;
            }
            await inTx(async tx => {
                const current = await tx.managedMachine.findUnique({ where: { id: row.id } });
                if (!current || current.archivedAt !== null) return;
                // Somebody pressed Start or a Run took it while it was being stopped: it is stopped now, and that start comes next.
                const startNext = current.intentRevision !== row.intentRevision && current.desired === 'start' && !isFundedHostedMachine(current);
                // It is off now, whoever asked; only a computer meant to be on for something newer isn't recorded as stopped.
                if (!startNext && current.desired !== 'stop' && current.desired !== row.desired) {
                    await withdrawHomeManagedStopInTx(tx, row.id);
                    return;
                }
                const endedAt = stopOptions.endedAt ?? (input.now ?? (() => new Date()))();
                await reportManagedStoppedObservationInTx(tx, current, { observedAt: endedAt.getTime() }, {
                    hostedRetentionStop: true, ...(startNext ? { startNext } : {}),
                    ...(stopOptions.buildHostedLifecycle ? { hostedLifecycle: stopOptions.buildHostedLifecycle(endedAt.getTime()) } : {}),
                });
                await settleActiveHostedSandboxLeaseForMachineInTx(tx, {
                    managedMachineId: current.id,
                    endedAt,
                    activeStatus: 'hibernated',
                });
                await failQueuedRunInTx(tx, endedAt);
            });
        };
        const startFundedHostedMachine = async (row: HostedLifecycleRow, deadline: number): Promise<void> => {
            const clock = input.now ?? (() => new Date());
            const held = await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: row.id } });
            const pool = resolveHostedSandboxPoolPolicy(input.sandboxPool, process.env);
            const reserveAt = clock();
            let lease: Readonly<{ id: string; fenceToken: string }>;
            try {
                // The same funded hold as creation, bounded by the Broker allocation's own expiry.
                lease = held.status === 'reserved' ? held : await reserveHostedSandboxLease({ ...pool, funding: { kind: 'happierCredits', meter: 'awakeSeconds' },
                    accountId: row.custodianAccountId, managedMachineId: row.id, provider: held.provider,
                    resourceTier: resolveSandboxResourceTier(held.resourceTier),
                    maxLeaseSeconds: Math.min(pool.maxLeaseSeconds, Math.floor((deadline - reserveAt.getTime()) / 1000)),
                    now: reserveAt, allowReopenHibernated: true });
            } catch (error) {
                // A refused hold (no credits, lapsed plan) leaves the Machine stopped instead of retrying the Start.
                if (error instanceof SandboxCreditError) await withdrawHostedStart(row);
                throw error;
            }
            try {
                await runHostedLifecycleNativeEffect({ row, effect: 'start', signal: input.signal, fetch: input.fetch });
            } catch (error) {
                // A refused wake releases the hold and stays stopped. Without an answer the computer may be on:
                // the hold stays, and the next look finishes this Start or the person's Stop with it.
                if (error instanceof ManagedMachineNativeRefusal) {
                    await inTx(tx => settleHostedSandboxLeaseInTx(tx, {
                        leaseId: lease.id, fenceToken: lease.fenceToken, endedAt: clock(), status: 'failed',
                    })).catch(input.onError);
                    await withdrawHostedStart(row);
                }
                throw error;
            }
            const startedAt = clock();
            await inTx(async tx => {
                await beginHostedSandboxLeaseInTx(tx, { leaseId: lease.id, fenceToken: lease.fenceToken,
                    providerResourceId: held.providerResourceId ?? row.id, resource: held.resource ?? {}, startedAt });
                await commitRestoredHostedMachineInTx(tx, { managedId: row.id, startedAt });
            });
        };
        await Promise.all(plans.map(async ({ row, isFunded, decision, leaseWakeAt, privateExpiresAt }) => {
            if (input.signal.aborted) return;
            try {
                // A Start or Delete asked for while it is being stopped doesn't wait for a system that ignores its shutdown.
                // The Stop is still watched: when the computer does go off, the Start comes next.
                const stopping = readManagedAdmissionState(row.admittedInput).submittedEffect;
                if (row.desired !== 'stop' && stopping?.intent === 'stop' && stopping.expectedIntentRevision !== row.intentRevision) {
                    await inTx(tx => withdrawHomeManagedStopInTx(tx, row.id));
                }
                if (decision.kind === 'delete') {
                    const current = deleteRowsById?.get(row.id);
                    const destroyMachine = input.destroyHostedMachine ?? destroyHostedPresetMachine;
                    if (current && current.intentRevision === row.intentRevision) {
                        const recoveryRef = readManagedAdmissionState(current.admittedInput).hostedLifecycle?.recoveryRef;
                        // When a custom destroyHostedMachine hook is used, delete durable archive snapshot BEFORE terminal delete.
                        if (recoveryRef && input.destroyHostedMachine && input.deleteHostedArchive) {
                            const snapshotDeleted = await input.deleteHostedArchive({
                                homeId: current.homeId,
                                managedId: current.id,
                                recoveryRef,
                                signal: input.signal,
                            });
                            if (!snapshotDeleted) {
                                consider(now + input.retryDelayMs);
                                return;
                            }
                        }
                        if (await destroyMachine(current, {
                            signal: input.signal,
                            fetch: input.fetch,
                            deleteHostedArchive: input.deleteHostedArchive,
                            ...(input.now ? { now: input.now } : {}),
                        })) {
                            const endedAt = (input.now ?? (() => new Date()))();
                            await inTx(async tx => {
                                if (privateExpiresAt === undefined) {
                                    await settleActiveHostedSandboxLeaseForMachineInTx(tx, {
                                        managedMachineId: current.id,
                                        endedAt,
                                        activeStatus: 'settled',
                                    });
                                }
                                await failAutomationRunWithoutContentInTx({
                                    tx,
                                    runId: current.admittedActionRequestId,
                                    accountId: current.custodianAccountId,
                                    previousState: 'queued',
                                    errorCode: 'lease_unavailable',
                                    settleWorkflowCustody: true,
                                    where: { claimedByMachineId: null, assignments: { none: {} } },
                                    now: endedAt,
                                });
                            });
                        } else {
                            consider(now + Math.max(input.retryDelayMs, (privateExpiresAt ?? leaseNow) - leaseNow));
                        }
                    }
                    input.nextRenewAt.delete(row.id);
                    return;
                }
                if (decision.kind === 'revert-interrupted-restore') {
                    // Only revert if the Run is no longer queued/running in DB (queued Runs are resumed/settled by processJob).
                    const runState = interruptedRunStateById?.get(row.admittedActionRequestId);
                    if (runState === 'queued' || runState === 'running') {
                        if (decision.deleteAt !== null) consider(now + Math.max(0, decision.deleteAt - leaseNow));
                        return;
                    }
                    await inTx(async tx => {
                        const current = await tx.managedMachine.findUnique({ where: { id: row.id } });
                        if (!current || current.archivedAt !== null || current.desired !== 'start') return;
                        const currentLifecycle = readManagedAdmissionState(current.admittedInput).hostedLifecycle;
                        if (currentLifecycle?.state !== 'archived') return;
                        const activeLease = await tx.hostedSandboxLease.findUnique({ where: { managedMachineId: current.id } });
                        if (activeLease && activeLease.status === 'reserved') {
                            await settleHostedSandboxLeaseInTx(tx, {
                                leaseId: activeLease.id,
                                fenceToken: activeLease.fenceToken,
                                endedAt: (input.now ?? (() => new Date()))(),
                                status: 'failed',
                            });
                        }
                        await tx.managedMachine.updateMany({
                            where: { id: current.id, desired: 'start', archivedAt: null, intentRevision: current.intentRevision },
                            data: { desired: 'stop', desiredWhen: 'now', intentRevision: { increment: 1 } },
                        });
                    });
                    if (decision.deleteAt !== null) consider(now + Math.max(0, decision.deleteAt - leaseNow));
                    return;
                }
                if (decision.kind === 'release-archived-vm') {
                    if (input.releaseArchivedMachineVm && row.enrolledMachineId) {
                        await input.releaseArchivedMachineVm({
                            homeId: row.homeId,
                            managedId: row.id,
                            enrolledMachineId: row.enrolledMachineId,
                            recoveryRef: decision.recoveryRef,
                            signal: input.signal,
                        });
                    } else {
                        await runHostedLifecycleNativeReleaseArchivedVm({ row, signal: input.signal, fetch: input.fetch });
                    }
                    await inTx(async tx => {
                        const current = await tx.managedMachine.findUnique({ where: { id: row.id } });
                        if (!current || current.archivedAt !== null || current.desired === 'delete') return;
                        const currentLifecycle = readManagedAdmissionState(current.admittedInput).hostedLifecycle;
                        if (currentLifecycle?.state !== 'archived') return;
                        await updateManagedHostedLifecycleInTx(tx, current, { ...currentLifecycle, vmReleased: true });
                    });
                    consider(now + Math.max(0, decision.deleteAt - leaseNow));
                    return;
                }
                if (decision.kind === 'archive') {
                    const archiveAtNow = (input.now ?? (() => new Date()))();
                    if (decision.stopFirst) {
                        await stopHostedMachineAndCommit(row, {
                            endedAt: archiveAtNow,
                            buildHostedLifecycle: () => ({
                                state: 'stopped',
                                stoppedAt: decision.stoppedAt,
                                archiveAt: archiveAtNow.getTime(),
                                deleteAt: decision.deleteAt,
                                ...(decision.lapsedAt !== undefined ? { lapsedAt: decision.lapsedAt } : {}),
                            }),
                            ...(decision.reason === 'lease_expired' ? { queuedRunErrorCode: 'lease_unavailable' as const } : {}),
                        });
                    }
                    if (!input.archiveHostedMachine || !row.enrolledMachineId) {
                        throw new ManagedMachineError('provider_unavailable');
                    }
                    const archived = await input.archiveHostedMachine({
                        homeId: row.homeId,
                        managedId: row.id,
                        enrolledMachineId: row.enrolledMachineId,
                        signal: input.signal,
                    });
                    if (typeof archived.recoveryRef !== 'string' || archived.recoveryRef.trim().length === 0) {
                        throw new ManagedMachineError('provider_unavailable');
                    }
                    // Persist durable recovery state (with vmReleased: false) BEFORE releasing the provider VM.
                    const hasReleaseStep = typeof archived.releaseVm === 'function';
                    const committed = await inTx(async tx => {
                        const current = await tx.managedMachine.findUnique({ where: { id: row.id } });
                        if (!current || current.archivedAt !== null || current.desired === 'delete') return false;
                        await updateManagedHostedLifecycleInTx(tx, current, {
                            state: 'archived',
                            stoppedAt: decision.stoppedAt,
                            archivedAt: archiveAtNow.getTime(),
                            archiveAt: null,
                            deleteAt: decision.deleteAt,
                            recoveryRef: archived.recoveryRef,
                            ...(decision.lapsedAt !== undefined ? { lapsedAt: decision.lapsedAt } : {}),
                            vmReleased: !hasReleaseStep,
                        }, { desired: 'stop' });
                        return true;
                    });
                    if (committed && archived.releaseVm) {
                        await archived.releaseVm();
                        await inTx(async tx => {
                            const current = await tx.managedMachine.findUnique({ where: { id: row.id } });
                            if (!current || current.archivedAt !== null || current.desired === 'delete') return;
                            const currentLifecycle = readManagedAdmissionState(current.admittedInput).hostedLifecycle;
                            if (currentLifecycle?.state !== 'archived') return;
                            await updateManagedHostedLifecycleInTx(tx, current, { ...currentLifecycle, vmReleased: true });
                        });
                    }
                    input.nextRenewAt.delete(row.id);
                    consider(now + Math.max(0, decision.deleteAt - archiveAtNow.getTime()));
                    return;
                }
                if (decision.kind === 'start' && !('deadline' in decision)) {
                    input.changePower(row.enrolledMachineId!, async () => {
                        try {
                            await startHostedMachineAndCommit(row, { ...input, now: input.now ?? (() => new Date()) });
                        } catch (error) {
                            if (!input.signal.aborted) await withdrawHostedStart(row);
                            throw error;
                        }
                    });
                    return;
                }
                if (decision.kind === 'start') {
                    await startFundedHostedMachine(row, decision.deadline);
                    consider(now + Math.max(0, decision.deadline - leaseNow));
                    return;
                }
                if (row.desired === 'stop' && decision.kind !== 'stop') {
                    if (decision.kind === 'retain') {
                        if (decision.initStoppedLifecycle) {
                            await inTx(async tx => {
                                const current = await tx.managedMachine.findUnique({ where: { id: row.id } });
                                if (!current || current.desired !== 'stop' || current.archivedAt !== null) return;
                                await updateManagedHostedLifecycleInTx(tx, current, decision.initStoppedLifecycle!);
                            });
                        }
                        consider(decision.nextAt);
                    }
                    return;
                }
                if (decision.kind === 'stop') {
                    const stopDeleteAt = 'deleteAt' in decision ? decision.deleteAt : undefined;
                    const stopLapsedAt = 'lapsedAt' in decision ? decision.lapsedAt : undefined;
                    const stopReason = 'reason' in decision ? decision.reason : undefined;
                    const buildStopLifecycle = (endedAtMs: number): ManagedHostedLifecycleV1 => (
                        stopDeleteAt !== undefined
                            ? {
                                state: 'stopped',
                                stoppedAt: endedAtMs,
                                archiveAt: canArchive ? endedAtMs + HOSTED_SANDBOX_ARCHIVE_AFTER_MS : null,
                                deleteAt: stopDeleteAt,
                                ...(stopLapsedAt !== undefined ? { lapsedAt: stopLapsedAt } : {}),
                            }
                            : buildStoppedHostedLifecycle(endedAtMs)
                    );
                    const stop = () => stopHostedMachineAndCommit(row, {
                        ...(isFunded ? { buildHostedLifecycle: buildStopLifecycle } : {}),
                        // A Run that never reached this computer cannot start on it any more: say so instead of leaving it queued.
                        ...(stopReason === 'lease_expired' ? { queuedRunErrorCode: 'lease_unavailable' as const }
                            : stopReason === 'never_connected' || stopReason === 'silent' || stopReason === 'quiet' ? { queuedRunErrorCode: 'provider_unavailable' as const } : {}),
                        retryRunWhenGone: stopReason === 'silent',
                    });
                    input.nextRenewAt.delete(row.id);
                    if (!isFunded) {
                        input.changePower(row.enrolledMachineId!, stop);
                        return;
                    }
                    await stop();
                    if (privateExpiresAt !== undefined) {
                        consider(now + Math.max(0, (stopDeleteAt ?? privateExpiresAt) - leaseNow));
                    } else {
                        const nextWakeDelta = canArchive
                            ? HOSTED_SANDBOX_ARCHIVE_AFTER_MS
                            : (stopDeleteAt !== undefined ? Math.max(0, stopDeleteAt - leaseNow) : HOSTED_SANDBOX_DELETE_AFTER_MS);
                        consider(now + nextWakeDelta);
                    }
                    return;
                }
                if (row.desired === 'start' && row.presetId && queuedUnassignedRunIds?.has(row.admittedActionRequestId)) {
                    try {
                        await input.onMachineReady?.({
                            managedId: row.id,
                            runId: row.admittedActionRequestId,
                            requesterAccountId: row.custodianAccountId,
                            presetId: row.presetId,
                        });
                    } catch (error) {
                        input.onError(error);
                        consider(Date.now() + input.retryDelayMs);
                    }
                }
                consider(decision.nextAt);
                consider(leaseWakeAt);
                if (privateExpiresAt !== undefined) return;
                const scheduledRenewal = input.nextRenewAt.get(row.id);
                if (scheduledRenewal !== undefined && scheduledRenewal > now) {
                    if (Number.isFinite(scheduledRenewal)) consider(scheduledRenewal);
                    return;
                }
                const renewedAt = await runHostedLifecycleNativeEffect({ row, effect: 'renew',
                    signal: input.signal, fetch: input.fetch });
                if (typeof renewedAt === 'number') {
                    input.nextRenewAt.set(row.id, renewedAt);
                    consider(renewedAt);
                } else {
                    input.nextRenewAt.set(row.id, Number.POSITIVE_INFINITY);
                }
            } catch (error) {
                input.onError(error);
                if (await input.settleIfGone(error)) return;
                consider(Date.now() + input.retryDelayMs);
            }
        }));
        after = page.length === hostedLifecyclePageSize ? page.at(-1)?.id : undefined;
    } while (after && !input.signal.aborted);
    if (!input.machineIds) for (const id of input.nextRenewAt.keys()) if (!seen.has(id)) input.nextRenewAt.delete(id);
    return earliest;
}

export function createHostedPresetSandboxProvisioner(options: Readonly<{
    env?: NodeJS.ProcessEnv;
    fetch?: typeof fetch;
}> = {}): HostedPresetSandboxProvisioner {
    const env = options.env ?? process.env;
    const request = options.fetch ?? fetch;
    return async ({ job, managed, presetContent, signal }) => {
        const baseUrl = env.HAPPIER_HOSTED_PRESET_PROVISIONER_URL?.trim();
        if (job.privateProvisionArm) throw new ManagedMachineError('automation_rearm_required');
        if (baseUrl && job.hostedEscrowArmingGrantId) throw new ManagedMachineError('provider_unavailable');
        if (!baseUrl) {
            const escrow = job.hostedEscrowArmingGrantId ? await inReadSnapshot(async tx => {
                const row = await tx.managedMachine.findUnique({ where: { id: managed.id } });
                const pinned = row && row.intentRevision === managed.intentRevision
                    ? await openHostedPresetSandboxEscrowInTx(tx, job, row) : null;
                if (!pinned) throw new ManagedMachineError('automation_rearm_required');
                return pinned;
            }) : null;
            const snapshot = escrow?.presetContent ?? presetContent;
            const content = ManagedMachinePresetStoredContentV1Schema.safeParse(snapshot?.content);
            const opened = escrow?.opened ?? (content.data?.t === 'plain' ? content.data.v : undefined);
            const launch = opened?.launch;
            const ref = 'bootstrapCredentialRef' in managed ? managed.bootstrapCredentialRef : undefined;
            if (!isManagedOpaquePresetMachineV1(managed) || !snapshot || !content.success
                || !opened || !launch || !isJsonObject(launch.choices) || ref?.resourceRevision === undefined) {
                throw new ManagedMachineError('provider_unavailable');
            }
            const { resourceId } = ref;
            const resourceRevision = ref.resourceRevision;
            const { target, provider, policy, credential } = await openHostedProvider({
                managedId: managed.id, requesterAccountId: job.requesterAccountId, requestId: job.requestId,
                pluginId: launch.provider.pluginId, localId: launch.provider.localId, resourceId, resourceRevision,
            });
            // An encrypted Account's own device makes these servers; the Home has no way to finish one for it.
            if (target.transport === 'ssh' && escrow) throw new ManagedMachineNativeRefusal('automation_hosted_escrow_not_supported');
            const readHome = async () => {
                const continuityStore = createHomeConnectionDescriptorContinuityStoreForServer(env);
                const descriptor = continuityStore && await readRequiredAuthenticatedHomeConnectionDescriptor({ continuityStore });
                const applicationUrl = descriptor && resolveDescriptorApplicationOrigin(descriptor, 'remote');
                if (!applicationUrl) throw new ManagedMachineNativeRefusal('home_not_guest_reachable');
                return { descriptor, applicationUrl };
            };
            const { PLUGIN: plugin } = provider;
            // Legacy hosted aliases resolve through the bundled target. Retain its
            // canonical identity with the provider's qualified native result.
            // A rented server gets the same user and protections as one a person's device makes.
            const normalized = { ...opened, ...(target.transport === 'ssh' ? { enrollmentIdentity: MANAGED_SERVER_ENROLLMENT_IDENTITY_V1 } : {}), launch: { ...launch, provider: {
                pluginId: plugin.manifest.id, localId: target.localId,
            } } };
            const normalizedContent = content.data.t === 'plain'
                ? ManagedMachinePresetStoredContentV1Schema.parse({ t: 'plain', v: normalized }) : content.data;
            const correlation = { homeId: job.homeId, requestId: job.requestId, managedId: managed.id,
                expectedIntentRevision: managed.intentRevision };
            // Before anything is rented: a Home without an address or a secret of its own could not finish the server.
            const home = target.transport === 'ssh' ? await readHome() : undefined;
            const server = home && { keys: deriveHostedServerSshKeys(env, managed.id), credentialRef: ref, correlation,
                ...(managed.enrolledMachineId ? { enrolledMachineId: managed.enrolledMachineId } : {}),
                homeTarget: { ...resolveHomeTargetFromDescriptor({ descriptor: home.descriptor, authority: 'trusted_enrollment' as const }),
                    applicationUrl: home.applicationUrl } };
            signal.throwIfAborted();
            if (managed.allocation === 'unsubmitted' && !(await submitManagedAcquire(correlation)).submitted) {
                throw new ManagedMachineError('intent_changed');
            }
            let expectedPresetContentDigest = digestManagedControllerPresetContentV1(snapshot.content);
            const provisioned = await runManagedMachineProviderSandboxProvision({
                plugin, pluginId: plugin.manifest.id, localId: target.localId, managedId: managed.id,
                choices: launch.choices, retention: managed.retention, signal, fetch: request, requestId: job.requestId,
                ...policy,
                retainedResult: opened.nativeResult,
                recoverUnreportedSubmission: managed.allocation === 'may-exist' && opened.nativeResult === undefined,
                guest: { preset: normalized, guestCli: managed.guestCli ?? readServerGuestCliIdentity(env), readHomeUrl: async () => (await readHome()).applicationUrl,
                    ...(server ? { server } : {}) },
                async reportResult(nativeResult, preparationExecution) {
                    const dataKey = escrow ? decodeBase64(escrow.copyDataKey) : undefined;
                    let prepared: ReturnType<typeof prepareManagedOpaquePresetReportV1>;
                    try {
                        prepared = prepareManagedOpaquePresetReportV1({
                            machine: managed, content: normalizedContent, recipients: snapshot.recipients,
                            opened: normalized, accountId: job.requesterAccountId, randomBytes, nativeResult, dataKey, preparationExecution,
                        });
                    } finally {
                        dataKey?.fill(0);
                    }
                    if (!prepared) throw new ManagedMachineError('invalid_request');
                    await reportManagedAcquire({ ...correlation, presetContent: prepared.content,
                        result: projectManagedOpaquePresetAcquireResultV1(nativeResult),
                        // A computer the provider just made is on, and somebody has to stop it.
                        ...(nativeResult.kind === 'bound' ? { observation: { observedAt: Date.now(), availability: 'present' as const, power: 'running' as const } } : {}),
                    }, { expectedPresetContentDigest });
                    if (nativeResult.kind === 'bound') {
                        await inTx(async tx => {
                            const lease = await tx.hostedSandboxLease.findUnique({ where: { managedMachineId: managed.id } });
                            if (lease && lease.status === 'reserved' && lease.providerResourceId === null) {
                                await recordHostedSandboxResourceInTx(tx, {
                                    leaseId: lease.id,
                                    fenceToken: lease.fenceToken,
                                    providerResourceId: extractHostedSandboxProviderResourceId(nativeResult.resource.value, managed.id),
                                    resource: nativeResult.resource.value as Prisma.InputJsonValue,
                                });
                            }
                        });
                    }
                    expectedPresetContentDigest = digestManagedControllerPresetContentV1(prepared.content);
                },
                bindMaterializer: context => createHostedMachineMaterializer(target, provider, credential, context, { resourceId, resourceRevision }),
            });
            const { installation, ...enrollment } = provisioned;
            return { ...enrollment, hostedInstallation: installation };
        }
        const token = env.HAPPIER_HOSTED_PRESET_PROVISIONER_TOKEN?.trim();
        const response = await request(`${baseUrl.replace(/\/$/, '')}/v1/hosted-presets/provision`, {
            method: 'POST', signal,
            headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
            body: JSON.stringify({ homeId: job.homeId, requestId: job.requestId, presetId: job.presetId,
                managedId: managed.id }),
        });
        if (!response.ok) throw new ManagedMachineError('provider_unavailable');
        let body: unknown;
        try { body = await response.json(); } catch { throw new ManagedMachineError('provider_unavailable'); }
        if (!body || typeof body !== 'object' || Array.isArray(body)
            || !('nativeResource' in body)
            || ('metadata' in body && (body.metadata === null || typeof body.metadata !== 'object' || Array.isArray(body.metadata)))) {
            throw new ManagedMachineError('provider_unavailable');
        }
        if ('metadata' in body && Object.getPrototypeOf(body.metadata) !== Object.prototype) {
            throw new ManagedMachineError('provider_unavailable');
        }
        const nativeResource = StrictJsonValueSchema.safeParse(body.nativeResource);
        if (!nativeResource.success || !isJsonObject(nativeResource.data)) {
            throw new ManagedMachineError('provider_unavailable');
        }
        const encodedKey = 'installationPublicKey' in body ? body.installationPublicKey : undefined;
        if (typeof encodedKey !== 'string' || !encodedKey) throw new ManagedMachineError('provider_unavailable');
        const variant = /^[A-Za-z0-9+/]+={0,2}$/.test(encodedKey) && encodedKey.length % 4 === 0
            ? 'base64' : 'base64url';
        if (variant === 'base64url' && !/^[A-Za-z0-9_-]+={0,2}$/.test(encodedKey)) {
            throw new ManagedMachineError('provider_unavailable');
        }
        let installationPublicKey: Uint8Array;
        try { installationPublicKey = decodeBase64(encodedKey, variant); }
        catch { throw new ManagedMachineError('provider_unavailable'); }
        if (installationPublicKey.length !== tweetnacl.sign.publicKeyLength
            || encodeBase64(installationPublicKey, variant) !== (variant === 'base64url' ? encodedKey.replace(/=+$/, '') : encodedKey)) {
            throw new ManagedMachineError('provider_unavailable');
        }
        return { nativeResource: nativeResource.data, installationPublicKey,
            ...('metadata' in body ? { metadata: body.metadata as Record<string, unknown> } : {}) };
    };
}

function privateHostedProvisionCorrelation(arm: NonNullable<HostedPresetControllerJobCapability['privateProvisionArm']>) {
    if (arm.trigger.schedule.kind !== 'once') throw new ManagedMachineError('automation_rearm_required');
    const { brokerId, armId, runId, operationId, managedId, triggerId } = arm;
    return {
        v: 1, brokerId, armId, runId, operationId, managedId, triggerId,
        occurrence: { v: 1, kind: 'schedule', scheduledFor: arm.trigger.schedule.scheduledAt },
    } as const;
}

async function provisionPrivateHostedPreset(
    job: HostedPresetControllerJobCapability,
    lease: Readonly<{ id: string; fenceToken: string; expiresAt: Date; providerResourceId: string | null }>,
    clockNow: () => Date,
    signal: AbortSignal,
): Promise<void> {
    const arm = job.privateProvisionArm;
    if (!arm) throw new ManagedMachineError('automation_rearm_required');
    const { brokerId, armId, runId, operationId, managedId } = arm;
    const request = {
        ...privateHostedProvisionCorrelation(arm), operation: 'managed.provision', leaseExpiresAt: lease.expiresAt.getTime(),
    } satisfies PrivateProvisionBrokerOperationRequestV1;
    const receipt = await submitPrivateBrokerRequest(PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1,
        request, PrivateProvisionBrokerOperationReceiptV1Schema, signal);
    if ('ok' in receipt) throwPrivateProvisionRefusal(receipt);
    if (receipt.nativeResult.kind === 'rejected') throw new ManagedMachineNativeRefusal(receipt.nativeResult.code);
    if (receipt.nativeResult.kind !== 'bound') throw new ManagedMachineError('provider_unavailable');
    const nativeResource = receipt.nativeResult.resource.value;
    if (!isJsonObject(nativeResource)) throw new ManagedMachineError('automation_rearm_required');
    signal.throwIfAborted();
    const enrolled = await inTx(async tx => {
        await assertHostedPresetRunStillQueuedInTx(tx, {
            homeId: job.homeId, runId, requesterAccountId: job.requesterAccountId, presetId: job.presetId,
        });
        if (lease.providerResourceId === null) {
            await recordHostedSandboxResourceInTx(tx, { leaseId: lease.id, fenceToken: lease.fenceToken,
                providerResourceId: extractHostedSandboxProviderResourceId(nativeResource, managedId), resource: nativeResource });
        }
        return enrollHostedPresetSandboxInTx(tx, {
            job, managedId, nativeResource,
            installationPublicKey: decodeBase64(receipt.installation.installationEd25519Pk, 'base64url'),
            privateProvision: { arm, receipt },
        });
    });
    if (!enrolled.nativeRegistration || enrolled.nativeRegistrationIntentRevision === undefined) {
        throw new ManagedMachineError('automation_rearm_required');
    }
    const completion = {
        v: 1, brokerId, armId, runId, operationId, managedId,
        operation: 'managed.provision.complete', token: enrolled.nativeRegistration.token,
        intentRevision: enrolled.nativeRegistrationIntentRevision,
    } satisfies PrivateProvisionBrokerOperationCompletionV1;
    const result = await submitPrivateBrokerRequest(PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1, completion,
        PrivateProvisionBrokerOperationCompletionAcceptedV1Schema, signal);
    if ('ok' in result) throwPrivateProvisionRefusal(result);
    const startedAt = clockNow();
    await inTx(async tx => {
        await assertHostedPresetRunStillQueuedInTx(tx, {
            homeId: job.homeId, runId, requesterAccountId: job.requesterAccountId, presetId: job.presetId,
        });
        const row = await tx.managedMachine.findUniqueOrThrow({ where: { id: managedId } });
        if (row.desired !== 'start' || row.archivedAt !== null) throw new ManagedMachineError('intent_changed');
        await beginHostedSandboxLeaseInTx(tx, {
            leaseId: lease.id, fenceToken: lease.fenceToken,
            providerResourceId: extractHostedSandboxProviderResourceId(nativeResource, managedId), resource: nativeResource, startedAt,
        });
        await updateManagedHostedLifecycleInTx(tx, row, { state: 'running', archiveAt: null, deleteAt: null });
    });
}

/** Drains committed Home-owned preset Runs on startup and on durable-change wakes. */
export function startHostedPresetWorker(options: Readonly<{
    fetch?: typeof fetch;
    redisEnabled?: boolean;
    redisClient?: NonNullable<Parameters<typeof subscribeHostedPresetWake>[1]>['redisClient'];
    serverRole?: 'all' | 'api' | 'worker';
    fallbackPollMs?: number;
    provisionSandbox?: HostedPresetSandboxProvisioner;
    /** Invoked ONLY after shared enrollment and first ready observation of the credential-bound installation. */
    onReadyPlacement?: (placement: HostedReadyPlacementV1) => Promise<HostedReadyRunGrant | void> | HostedReadyRunGrant | void;
    /** Optional host hook to wake a reused stopped hosted Machine (defaults to provider `power: start`). */
    wakeStoppedMachine?: HostedMachinePower;
    /** Optional host hook to stop a hosted Machine at retention stop (defaults to provider `power: stop`). */
    stopHostedMachine?: HostedMachinePower;
    /** Optional host hook to archive a stopped hosted Machine (creates durable recovery checkpoint before VM release). */
    archiveHostedMachine?: (input: Readonly<{
        homeId: string;
        managedId: string;
        enrolledMachineId: string;
        signal: AbortSignal;
    }>) => Promise<Readonly<{ recoveryRef: string; releaseVm?: () => Promise<void> }>>;
    /** Optional host hook to retry releasing a provider VM after durable archive checkpoint is already persisted. */
    releaseArchivedMachineVm?: (input: Readonly<{
        homeId: string;
        managedId: string;
        enrolledMachineId: string;
        recoveryRef?: string;
        signal: AbortSignal;
    }>) => Promise<void>;
    /** Optional host hook to delete a durable archive snapshot before terminal Machine deletion. */
    deleteHostedArchive?: HostedArchiveDeleter;
    /** Optional host hook to restore an archived hosted Machine from its durable recovery reference. */
    restoreHostedMachine?: (input: Readonly<{
        homeId: string;
        managedId: string;
        enrolledMachineId: string;
        recoveryRef?: string;
        signal: AbortSignal;
    }>) => Promise<Readonly<{ nativeResource?: unknown }> | void>;
    /** Optional host hook to destroy a hosted Machine at delete/orphan-reap (defaults to `destroyHostedPresetMachine`). */
    destroyHostedMachine?: (row: StoredManagedMachine, io: Readonly<{ signal: AbortSignal; fetch: typeof fetch; deleteHostedArchive?: HostedArchiveDeleter; now?: () => Date }>) => Promise<boolean>;
    /** Optional hosted compute pool metering overrides (defaults to fail-closed env policy). */
    sandboxPool?: HostedSandboxPoolOptions;
    onError?: (error: unknown) => void;
}> = {}) {
    const controller = new AbortController();
    const hearingSince = Date.now();
    const provisionSandbox = options.provisionSandbox ?? createHostedPresetSandboxProvisioner({ env: process.env, fetch: options.fetch });
    const clockNow = options.sandboxPool?.now ?? (() => new Date());
    let active: Promise<void> | null = null;
    let dirty = false;
    let redisAvailable = false;
    let retryPending = false;
    let fullLifecyclePending = true;
    let jobWakePending = true;
    /** Machines whose accepted work was just committed; `null` reads every sleeping one, after hints may have been missed. */
    let acceptedWorkMachineIds: Set<string> | null = null;
    const changedMachineIds = new Set<string>();
    const changedRunIds = new Set<string>();
    let lifecycleNextAt: number | undefined;
    const nextRenewAt = new Map<string, number>();
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const recoveryDelayMs = options.fallbackPollMs ?? 5_000;
    const onError = options.onError ?? ((error: unknown) => warn(
        { module: 'hosted-preset-worker', errorName: error instanceof Error ? error.name : 'unknown',
            errorCode: readActionErrorCodeV1(error) }, 'Could not process hosted preset Run',
    ));

    type Candidate = Awaited<ReturnType<typeof readHostedPresetAutomationRunJobsInTx>>['jobs'][number];
    const jobs = new Map<string, { controller: AbortController; completion: Promise<void> }>();
    /** Starts and Stops that are going on, by enrolled Machine. */
    const powering = new Map<string, Promise<void>>();

    function changePower(enrolledMachineId: string, change: () => Promise<void>): void {
        if (powering.has(enrolledMachineId)) return;
        powering.set(enrolledMachineId, change().then(() => true, (error: unknown) => { onError(error); return settleIfGone(error); }).then(changed => {
            powering.delete(enrolledMachineId);
            // What comes next for this computer is decided from its new state.
            if (changed) wake({ kind: 'machine', machineId: enrolledMachineId });
            else { retryPending = true; scheduleRecovery(); }
        }));
    }

    /** Every way to notice a missing computer ends here: it is recorded as deleted, and a Run that waited for it gets another. */
    async function settleIfGone(error: unknown): Promise<boolean> {
        if (!(error instanceof HostedMachineGoneError)) return false;
        try {
            const { settled, waitingRunId } = await settleGoneHostedMachine(error.managedId, { signal: controller.signal, fetch: options.fetch ?? fetch,
                deleteHostedArchive: options.deleteHostedArchive, destroyHostedMachine: options.destroyHostedMachine, now: clockNow });
            if (waitingRunId) wake({ kind: 'run', runId: waitingRunId });
            return settled;
        } catch (settlementError) {
            onError(settlementError);
            return false;
        }
    }

    function scheduleRecovery(): void {
        const needsRemoteWakeFallback = !redisAvailable
            && (options.serverRole === 'worker' || options.redisEnabled === true);
        const needsRecovery = (options.serverRole === 'worker' || options.serverRole === 'all') && !controller.signal.aborted
            && (needsRemoteWakeFallback || retryPending || lifecycleNextAt !== undefined);
        clearTimeout(deadline);
        deadline = undefined;
        if (needsRecovery) {
            const delay = Math.max(0, Math.min(
                needsRemoteWakeFallback || retryPending ? recoveryDelayMs : Number.POSITIVE_INFINITY,
                lifecycleNextAt === undefined ? Number.POSITIVE_INFINITY : lifecycleNextAt - Date.now(),
            ));
            const maxTimerDelayMs = 2_147_483_647;
            deadline = setTimeout(() => {
                deadline = undefined;
                if (delay > maxTimerDelayMs) {
                    scheduleRecovery();
                    return;
                }
                const fireJobScan = needsRemoteWakeFallback || retryPending;
                const fireLifecycle = needsRemoteWakeFallback
                    || retryPending
                    || fullLifecyclePending
                    || (lifecycleNextAt !== undefined && lifecycleNextAt <= Date.now());
                if (!fireJobScan && !fireLifecycle) {
                    scheduleRecovery();
                    return;
                }
                retryPending = false;
                if (fireLifecycle) fullLifecyclePending = true;
                if (fireJobScan) wake();
                else wake({ kind: 'lifecycle' });
            }, Math.min(delay, maxTimerDelayMs));
            deadline.unref();
        }
    }

    /** The sweep only sees signed-in computers. One that was made and never got that far gets the same time, and its Run knows the cause. */
    async function neverConnected(managedId: string): Promise<boolean> {
        const row = await db.managedMachine.findFirst({ where: { id: managedId, allocation: 'bound', enrolledMachineId: null, archivedAt: null } });
        if (!row) return false;
        const kept = RetentionV1Schema.parse(row.retention);
        // Keeping it until deleted is a promise about a computer someone uses. Nobody ever got this one.
        const retention = kept.kind === 'until-delete' ? { kind: 'unused', afterMs: DEFAULT_MACHINE_UNUSED_RETENTION_MS_V1, effect: 'delete' } as const : kept;
        return decideHostedMachineLifecycle({ now: Date.now(), startedAt: Math.max(row.createdAt.getTime(), observedRunningAt(row)),
            hearingSince, active: false, lastActiveAt: null, activity: null, retention,
            presenceTimeoutMs: resolvePresenceTimeoutConfig().machineTimeoutMs }).kind !== 'retain';
    }

    async function settleUnassignedRunRefusal(input: Readonly<{
        runId: string;
        requesterAccountId: string;
    }>, errorCode: string): Promise<void> {
        try {
            await inTx(tx => failAutomationRunWithoutContentInTx({
                tx,
                runId: input.runId,
                accountId: input.requesterAccountId,
                previousState: 'queued',
                errorCode,
                settleWorkflowCustody: true,
                where: { claimedByMachineId: null, assignments: { none: {} } },
                now: clockNow(),
            }));
        } catch (settlementError) {
            onError(settlementError);
        }
    }

    async function tryEmitReadyPlacementAndBind(input: Readonly<{
        homeId: string;
        managedId: string;
        runId: string;
        requesterAccountId: string;
        presetId: string;
        job?: HostedPresetControllerJobCapability;
        readyPlacement?: HostedReadyPlacementV1;
        signal?: AbortSignal;
    }>): Promise<'bound' | 'not_bound'> {
        const signal = input.signal ?? controller.signal;
        if (signal.aborted) return 'not_bound';
        const placement = input.readyPlacement ?? await inReadSnapshot(tx => readHostedPresetReadyPlacementInTx(tx, {
            homeId: input.homeId,
            managedId: input.managedId,
            runId: input.runId,
        }));
        if (!placement || signal.aborted) return 'not_bound';
        let hostedRunGrant: HostedReadyRunGrant | void;
        try {
            // Forward any typed refusal from the ready-placement consumer unchanged without fallback.
            hostedRunGrant = await options.onReadyPlacement?.(placement);
        } catch (error) {
            if (signal.aborted) return 'not_bound';
            const errorCode = error instanceof HostedTermsOptInRequiredError ? 'terms_acceptance_required'
                : readActionErrorCodeV1(error);
            if (errorCode) await settleUnassignedRunRefusal(input, errorCode);
            throw error;
        }
        if (signal.aborted) return 'not_bound';
        const job = input.job ?? await inReadSnapshot(tx => issueHostedPresetControllerJobCapabilityInTx(tx, {
            homeId: input.homeId,
            requesterAccountId: input.requesterAccountId,
            requestId: input.runId,
            presetId: input.presetId,
        }));
        try {
            return await inTx(async tx => {
                if (signal.aborted) return 'not_bound' as const;
                const binding = await bindHostedPresetSandboxToAutomationRunInTx(tx, {
                    job,
                    managedId: placement.managedId,
                    enrolledMachineId: placement.machineId,
                    expectedInstallationId: placement.installationId,
                    ...(hostedRunGrant ? { hostedRunGrant } : {}),
                });
                return binding.bound ? 'bound' as const : 'not_bound' as const;
            });
        } catch (error) {
            if (signal.aborted) return 'not_bound';
            if (error instanceof ManagedMachineError
                && (error.code === 'no_trusted_machine_online' || error.code === 'automation_rearm_required')) {
                await settleUnassignedRunRefusal(input, error.code);
            }
            throw error;
        }
    }

    async function wakeStoppedHostedMachine(input: Readonly<{
        homeId: string;
        managedId: string;
        enrolledMachineId: string;
        signal?: AbortSignal;
    }>): Promise<void> {
        const signal = input.signal ?? controller.signal;
        if (options.wakeStoppedMachine) {
            await options.wakeStoppedMachine({ ...input, signal });
            return;
        }
        const rows = await readHostedLifecyclePage(input.homeId, undefined, [input.enrolledMachineId]);
        const row = rows.find(candidate => candidate.id === input.managedId);
        if (!row) throw new ManagedMachineError('provider_unavailable');
        await runHostedLifecycleNativeEffect({
            row,
            effect: 'start',
            signal,
            fetch: options.fetch ?? fetch,
        });
    }

    /** Accepted work wakes the sleeping computer it waits for: the Home is the controller of the computers it runs. */
    async function wakeForAcceptedWork(homeId: string, machineIds: readonly string[] | undefined,
        sweepMachines: (machineIds: readonly string[]) => Promise<void>): Promise<void> {
        const waiting = await inReadSnapshot(tx => readHomeStartWakeTargetsInTx(tx, { homeId, ...(machineIds ? { machineIds } : {}) }));
        if (waiting.length === 0) return;
        const erasing = await readErasingAccounts(db, waiting.map(({ row }) => row.custodianAccountId));
        await Promise.all(waiting.map(async ({ row, targets }) => {
            // A Run that is already starting this computer brings it up for the other work too.
            if (controller.signal.aborted || erasing.has(row.custodianAccountId) || jobs.has(row.admittedActionRequestId)) return;
            const start = async () => { try {
                if (isFundedHostedMachine(row)) {
                    // The sweep owns funded Starts, with their hold on the person's credits.
                    await inTx(async tx => {
                        const changed = await tx.managedMachine.updateMany({
                            where: { id: row.id, desired: 'stop', intentRevision: row.intentRevision, archivedAt: null },
                            data: { desired: 'start', desiredWhen: 'now', intentRevision: { increment: 1 } },
                        });
                        if (changed.count === 1) await invalidateManagedMachineInTx(tx, await tx.managedMachine.findUniqueOrThrow({ where: { id: row.id } }));
                    });
                    await sweepMachines([row.enrolledMachineId!]);
                    const swept = await db.managedMachine.findUnique({ where: { id: row.id }, select: { observation: true } });
                    if ((swept?.observation as { power?: unknown } | null)?.power === 'running' || controller.signal.aborted) return;
                    // The message says it failed, so the start ends here too; the next look stops what may have started.
                    await withdrawHostedStart({ id: row.id, intentRevision: row.intentRevision + 1 });
                    throw new ManagedMachineError('provider_unavailable');
                }
                await startHostedMachineAndCommit(row, { signal: controller.signal, fetch: options.fetch ?? fetch, now: clockNow, onError,
                    wakeStoppedMachine: options.wakeStoppedMachine, stopHostedMachine: options.stopHostedMachine });
                changedMachineIds.add(row.enrolledMachineId!);
                dirty = true;
            } catch (error) {
                onError(error);
                // The next Home start reads all waiting work again.
                if (controller.signal.aborted) return;
                changedMachineIds.add(row.enrolledMachineId!);
                dirty = true;
                // The person sees on the message itself that its computer did not start, and can send it again.
                for (const target of targets) {
                    if (target.origin.kind !== 'session-input') continue;
                    const { session, pendingRequestId, requestedAt } = target.origin;
                    const failed = await markPendingActivationFailed({ actorUserId: row.custodianAccountId, sessionId: session.sessionId,
                        requestId: pendingRequestId, requestedAt, failureCode: 'managed_start_failed',
                        managedController: { custodianAccountId: row.custodianAccountId, target } });
                    if (failed.ok && failed.didFail) await emitPendingChanged({ sessionId: session.sessionId,
                        changedByAccountId: row.custodianAccountId, pendingCount: failed.pendingCount,
                        pendingBlockedCount: failed.pendingBlockedCount, pendingVersion: failed.pendingVersion,
                        recipientCursors: failed.recipientCursors });
                }
                await settleIfGone(error);
            } };
            if (isFundedHostedMachine(row)) await start();
            else changePower(row.enrolledMachineId!, start);
        }));
    }

    async function stopWokenHostedMachineBestEffort(input: Readonly<{
        homeId: string;
        managedId: string;
        enrolledMachineId: string;
        overrideResource?: unknown;
    }>): Promise<void> {
        if (options.stopHostedMachine) {
            await options.stopHostedMachine({
                homeId: input.homeId,
                managedId: input.managedId,
                enrolledMachineId: input.enrolledMachineId,
                signal: controller.signal,
            }).catch(onError);
            return;
        }
        const rows = await readHostedLifecyclePage(input.homeId, undefined, [input.enrolledMachineId]).catch(() => []);
        const stopRow = rows.find(candidateRow => candidateRow.id === input.managedId);
        if (stopRow) {
            await runHostedLifecycleNativeEffect({
                row: stopRow,
                effect: 'stop',
                signal: controller.signal,
                fetch: options.fetch ?? fetch,
                ...(input.overrideResource !== undefined ? { overrideResource: input.overrideResource } : {}),
            }).catch(onError);
        }
    }

    function startBestEffortHostedArchiveDelete(input: Parameters<HostedArchiveDeleter>[0]): Promise<void> | undefined {
        if (!options.deleteHostedArchive) return undefined;
        try {
            return Promise.resolve(options.deleteHostedArchive(input)).then(
                () => undefined,
                error => {
                    try { onError(error); } catch { /* Cleanup failure never overwrites restore/bind result. */ }
                },
            );
        } catch (error) {
            try { onError(error); } catch { /* Cleanup failure never overwrites restore/bind result. */ }
            return undefined;
        }
    }

    /** Makes and signs in one computer. Whoever asked says whether that is still wanted before each lasting step. */
    async function makeHostedComputer(input: Readonly<{
        job: HostedPresetControllerJobCapability;
        managed: ManagedMachineV1;
        presetContent?: Parameters<HostedPresetSandboxProvisioner>[0]['presetContent'];
        /** The computer signed in before, but its Happier never reported. */
        resume: boolean;
        assertCurrentInTx(tx: Tx): Promise<void>;
        signal: AbortSignal;
    }>): Promise<void> {
        const { job, managed, presetContent, resume, assertCurrentInTx, signal } = input;
        const { homeId } = job;
        let reservedLease: Readonly<{ id: string; fenceToken: string }> | undefined;
        if (!resume && presetContent) {
            const parsedPreset = ManagedMachinePresetStoredContentV1Schema.safeParse(presetContent.content);
            const presetValue = parsedPreset.success && parsedPreset.data.t === 'plain' ? parsedPreset.data.v : undefined;
            if (presetValue?.funding?.kind === 'happierCredits') {
                const existingLease = await readPendingHostedSandboxReservation(managed.id, clockNow);
                if (existingLease) {
                    reservedLease = existingLease;
                } else {
                    const launch = presetValue.launch;
                    if (!launch || !isJsonObject(launch.choices)) throw new SandboxCreditError('lease_unavailable');
                    const poolPolicy = resolveHostedSandboxPoolPolicy(options.sandboxPool, process.env);
                    const lease = await reserveHostedSandboxLease({
                        funding: presetValue.funding,
                        accountId: job.requesterAccountId,
                        managedMachineId: managed.id,
                        provider: resolveHostedSandboxProviderId(launch.provider.pluginId),
                        resourceTier: resolveSandboxResourceTier(launch.choices.resourceTier ?? launch.choices.size),
                        now: clockNow(),
                        maxLeaseSeconds: poolPolicy.maxLeaseSeconds,
                        globalDailyLimitUsd: poolPolicy.globalDailyLimitUsd,
                        providerRates: poolPolicy.providerRates,
                    });
                    reservedLease = { id: lease.id, fenceToken: lease.fenceToken };
                }
            }
        }
        if (!managed.enrolledMachineId) {
            await inReadSnapshot(tx => assertHostedPlainGuestAccessInTx(tx, { job, managedId: managed.id }));
        }
        const { nativeExecutor, service, close, ...provisioned } = await provisionSandbox({ job, managed, ...(presetContent ? { presetContent } : {}), signal });
        try {
            if (signal.aborted) return;
            const enrollment = await inTx(async tx => {
                await assertCurrentInTx(tx);
                const enrolled = await enrollHostedPresetSandboxInTx(tx, {
                    job, managedId: managed.id, ...provisioned,
                });
                if (reservedLease) {
                    const currentLease = await tx.hostedSandboxLease.findUnique({ where: { id: reservedLease.id } });
                    if (!currentLease) throw new SandboxCreditError('lease_unavailable');
                    const providerResourceId = currentLease.providerResourceId
                        ?? extractHostedSandboxProviderResourceId(provisioned.nativeResource, managed.id);
                    await beginHostedSandboxLeaseInTx(tx, {
                        leaseId: reservedLease.id,
                        fenceToken: reservedLease.fenceToken,
                        providerResourceId,
                        resource: provisioned.nativeResource,
                        startedAt: clockNow(),
                    });
                    const enrolledRow = await tx.managedMachine.findUnique({ where: { id: managed.id } });
                    if (enrolledRow && enrolledRow.archivedAt === null) {
                        await updateManagedHostedLifecycleInTx(tx, enrolledRow, {
                            state: 'running',
                            archiveAt: null,
                            deleteAt: null,
                        });
                    }
                }
                return enrolled;
            });
            if (enrollment.nativeRegistration && enrollment.nativeRegistrationIntentRevision !== undefined) {
                if (!nativeExecutor) throw new ManagedMachineError('provider_unavailable');
                const continuityStore = createHomeConnectionDescriptorContinuityStoreForServer(process.env);
                const descriptor = continuityStore && await readRequiredAuthenticatedHomeConnectionDescriptor({ continuityStore });
                if (descriptor?.homeServerIdentityId !== homeId) throw new ManagedMachineError('admission_unavailable');
                await runHostedGuestBootstrap({
                    executor: nativeExecutor, service, homeTargetInput: { kind: 'descriptor', descriptor, authority: 'trusted_enrollment' },
                    managedEnrollment: { homeId, managedId: enrollment.managedId, requestId: job.requestId,
                        expectedIntentRevision: enrollment.nativeRegistrationIntentRevision },
                    registration: enrollment.nativeRegistration, signal,
                    assertCurrent: () => inReadSnapshot(assertCurrentInTx),
                });
            }
        } finally { await close?.(); }
    }

    async function processJob(homeId: string, candidate: Candidate, signal: AbortSignal): Promise<void> {
        let managedId: string | undefined;
        try {
            const { job, reusableCandidate, claimed } = await inTx(async tx => {
                const issuedJob = await issueHostedPresetControllerJobCapabilityInTx(tx, {
                    homeId, requesterAccountId: candidate.requesterAccountId,
                    requestId: candidate.runId, presetId: candidate.presetId,
                });
                const reusable = issuedJob.hostedEscrowArmingGrantId || issuedJob.privateProvisionArm ? null
                    : await findReusableHostedPresetMachineCandidateInTx(tx, {
                        homeId,
                        requesterAccountId: candidate.requesterAccountId,
                        presetId: candidate.presetId,
                        runId: candidate.runId,
                        now: clockNow(),
                    });
                // Once claimed, the computer belongs to this Run: admission below replays onto it.
                const claim = reusable && reusable.fundingSource !== 'happier_compute_pool'
                    ? await findAndClaimStoppedHostedPresetMachineInTx(tx, {
                        homeId, requesterAccountId: candidate.requesterAccountId, presetId: candidate.presetId,
                        runId: candidate.runId, selection: reusable.selection,
                    }) : null;
                return { job: issuedJob, reusableCandidate: reusable, claimed: claim };
            });
            // One that is still shutting down goes off first: started now, it would go off under this Run.
            if (claimed) await powering.get(claimed.enrolledMachineId);
            if (signal.aborted) return;
            if (reusableCandidate) {
                if (reusableCandidate.fundingSource === 'happier_compute_pool') {
                    // Never claim an archived Machine when no restore path exists; settle the Run cleanly without infinite retries.
                    if (reusableCandidate.lifecycleState === 'archived' && (!reusableCandidate.recoveryRef || !options.restoreHostedMachine)) {
                        await settleUnassignedRunRefusal(candidate, 'provider_unavailable');
                        return;
                    }
                    const launch = reusableCandidate.launch;
                    if (reusableCandidate.funding?.kind !== 'happierCredits' || !launch || !isJsonObject(launch.choices)) {
                        throw new SandboxCreditError('lease_unavailable');
                    }
                    const poolPolicy = resolveHostedSandboxPoolPolicy(options.sandboxPool, process.env);
                    const lease = await reserveHostedSandboxLease({
                        funding: reusableCandidate.funding,
                        accountId: job.requesterAccountId,
                        managedMachineId: reusableCandidate.managedId,
                        provider: resolveHostedSandboxProviderId(launch.provider.pluginId),
                        resourceTier: resolveSandboxResourceTier(launch.choices.resourceTier ?? launch.choices.size),
                        now: clockNow(),
                        maxLeaseSeconds: poolPolicy.maxLeaseSeconds,
                        globalDailyLimitUsd: poolPolicy.globalDailyLimitUsd,
                        providerRates: poolPolicy.providerRates,
                        allowReopenHibernated: true,
                    });
                    if (signal.aborted) {
                        await inTx(tx => settleHostedSandboxLeaseInTx(tx, {
                            leaseId: lease.id, fenceToken: lease.fenceToken, endedAt: clockNow(), status: 'failed',
                        }));
                        return;
                    }
                    const reused = await inTx(tx => findAndClaimStoppedHostedPresetMachineInTx(tx, {
                        homeId,
                        requesterAccountId: candidate.requesterAccountId,
                        presetId: candidate.presetId,
                        runId: candidate.runId,
                        managedId: reusableCandidate.managedId,
                        fundedLease: { leaseId: lease.id, fenceToken: lease.fenceToken },
                        now: clockNow(),
                    }));
                    if (!reused) {
                        await inTx(tx => settleHostedSandboxLeaseInTx(tx, {
                            leaseId: lease.id, fenceToken: lease.fenceToken, endedAt: clockNow(), status: 'failed',
                        }));
                    } else {
                        managedId = reused.managedId;
                        let vmWoken = false;
                        let leaseBegun = false;
                        let lastRestoredResource: unknown;
                        try {
                            let restoredResource: unknown;
                            if (reusableCandidate.lifecycleState === 'archived') {
                                const restored = await options.restoreHostedMachine!({
                                    homeId,
                                    managedId: reused.managedId,
                                    enrolledMachineId: reused.enrolledMachineId,
                                    recoveryRef: reusableCandidate.recoveryRef,
                                    signal,
                                });
                                if (restored && typeof restored === 'object' && 'nativeResource' in restored) {
                                    restoredResource = restored.nativeResource;
                                    lastRestoredResource = restoredResource;
                                }
                            } else {
                                await wakeStoppedHostedMachine({
                                    homeId,
                                    managedId: reused.managedId,
                                    enrolledMachineId: reused.enrolledMachineId,
                                    signal,
                                });
                            }
                            vmWoken = true;
                            // Attempt billing even if the signal aborted mid-wake. If the lease has expired,
                            // the failed-start path stops the resource and releases the hold.
                            const startedAt = clockNow();
                            await inTx(async tx => {
                                const currentLease = await tx.hostedSandboxLease.findUnique({ where: { id: lease.id } });
                                if (!currentLease || currentLease.status !== 'reserved' || currentLease.fenceToken !== lease.fenceToken) {
                                    throw new SandboxCreditError('lease_unavailable');
                                }
                                const parsedRestoredResource = restoredResource !== undefined
                                    ? StrictJsonValueSchema.parse(restoredResource)
                                    : undefined;
                                const nextResource = parsedRestoredResource ?? (currentLease.resource ?? { sandboxId: reused.managedId });
                                const nextProviderResourceId = parsedRestoredResource !== undefined
                                    ? extractHostedSandboxProviderResourceId(parsedRestoredResource, reused.managedId)
                                    : (currentLease.providerResourceId ?? reused.managedId);
                                await beginHostedSandboxLeaseInTx(tx, {
                                    leaseId: lease.id,
                                    fenceToken: lease.fenceToken,
                                    providerResourceId: nextProviderResourceId,
                                    resource: nextResource,
                                    startedAt,
                                });
                                await commitRestoredHostedMachineInTx(tx, {
                                    managedId: reused.managedId,
                                    startedAt,
                                    ...(parsedRestoredResource !== undefined ? { restoredResource: parsedRestoredResource } : {}),
                                });
                            });
                            leaseBegun = true;
                        } catch (wakeError) {
                            if (!leaseBegun) {
                                if (vmWoken) {
                                    // Best-effort stop (injected OR native) if provider wake/restore succeeded but beginHostedSandboxLeaseInTx failed.
                                    await stopWokenHostedMachineBestEffort({
                                        homeId,
                                        managedId: reused.managedId,
                                        enrolledMachineId: reused.enrolledMachineId,
                                        ...(lastRestoredResource !== undefined ? { overrideResource: lastRestoredResource } : {}),
                                    });
                                }
                                await inTx(async tx => {
                                    const currentLease = await tx.hostedSandboxLease.findUnique({ where: { id: lease.id } });
                                    if (currentLease && currentLease.status === 'reserved' && currentLease.fenceToken === lease.fenceToken) {
                                        await settleHostedSandboxLeaseInTx(tx, {
                                            leaseId: lease.id, fenceToken: lease.fenceToken, endedAt: clockNow(), status: 'failed',
                                        });
                                    }
                                    // Revert desired back to 'stop' while preserving intact hostedLifecycle (including recoveryRef).
                                    await tx.managedMachine.updateMany({
                                        where: { id: reused.managedId, admittedActionRequestId: candidate.runId, archivedAt: null },
                                        data: {
                                            desired: 'stop',
                                            desiredWhen: 'now',
                                            admittedActionRequestId: reused.previousAdmittedActionRequestId,
                                            intentRevision: { increment: 1 },
                                        },
                                    });
                                }).catch(() => undefined);
                            }
                            throw wakeError;
                        }
                        // Best-effort cleanup of the consumed archive snapshot after restore succeeds;
                        // start off the wake/bind critical path and settle before job completion so
                        // cleanup neither blocks binding nor escapes worker lifecycle.
                        const archiveCleanupPromise = reusableCandidate.lifecycleState === 'archived' && reusableCandidate.recoveryRef
                            ? startBestEffortHostedArchiveDelete({
                                homeId,
                                managedId: reused.managedId,
                                recoveryRef: reusableCandidate.recoveryRef,
                                signal,
                            })
                            : undefined;
                        try {
                            if (signal.aborted) return;
                            if (await tryEmitReadyPlacementAndBind({
                                homeId,
                                managedId: reused.managedId,
                                runId: candidate.runId,
                                requesterAccountId: candidate.requesterAccountId,
                                presetId: candidate.presetId,
                                job,
                                signal,
                            }) === 'bound') {
                                wake();
                            }
                        } finally {
                            await archiveCleanupPromise;
                        }
                        return;
                    }
                }
            }
            const admitted = await admitHostedPresetSandbox({ job });
            managedId = admitted.machine.id;
            if (signal.aborted) return;
            if (job.privateProvisionArm) {
                const binding = { homeId, managedId, runId: candidate.runId,
                    requesterAccountId: candidate.requesterAccountId, presetId: candidate.presetId, job, signal };
                let lease = await db.hostedSandboxLease.findUnique({ where: { managedMachineId: managedId } });
                if (!lease) {
                    if (admitted.machine.allocation !== 'unsubmitted') throw new SandboxCreditError('lease_unavailable');
                    const request = { ...privateHostedProvisionCorrelation(job.privateProvisionArm),
                        operation: 'managed.provision.funding' } satisfies PrivateProvisionBrokerFundingRequestV1;
                    const terms = await submitPrivateBrokerRequest(PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1,
                        request, PrivateProvisionBrokerFundingTermsV1Schema, signal);
                    if ('ok' in terms) throwPrivateProvisionRefusal(terms);
                    const pool = resolveHostedSandboxPoolPolicy(options.sandboxPool, process.env);
                    lease = await reserveHostedSandboxLease({
                        ...pool,
                        funding: { kind: 'happierCredits', meter: 'awakeSeconds' },
                        accountId: job.requesterAccountId, managedMachineId: managedId,
                        provider: resolveHostedSandboxProviderId(PRIVATE_PROVISION_BROKER_FUNDED_PROVIDER_V1.pluginId),
                        resourceTier: resolveSandboxResourceTier(terms.resourceTier),
                        maxLeaseSeconds: Math.min(terms.maxLeaseSeconds, pool.maxLeaseSeconds), now: clockNow(),
                    });
                }
                // Until creation begins the hold and records the hosted lifecycle, this Run owns its creation, retries and a
                // replay's wake. Afterwards the funded lifecycle sweep owns Start, Stop and the hold, and the Run only binds.
                if (admitted.machine.hostedLifecycle === undefined) {
                    if (!isHostedSandboxLeaseUsable(lease, clockNow().getTime())) throw new SandboxCreditError('lease_unavailable');
                    if (admitted.replayed && admitted.machine.enrolledMachineId && admitted.machine.desired === 'start'
                        && admitted.machine.observation?.power === 'stopped') {
                        await wakeStoppedHostedMachine({ homeId, managedId, enrolledMachineId: admitted.machine.enrolledMachineId, signal });
                    }
                    if (lease.status === 'reserved') {
                        if (admitted.machine.allocation === 'unsubmitted' && !(await submitManagedAcquire({ homeId, managedId,
                            requestId: candidate.runId, expectedIntentRevision: admitted.machine.intentRevision }, job.privateProvisionArm)).submitted) {
                            throw new ManagedMachineError('intent_changed');
                        }
                        await provisionPrivateHostedPreset(job, lease, clockNow, signal);
                    }
                }
                if (await tryEmitReadyPlacementAndBind(binding) === 'bound') wake();
                return;
            }
            // The Run that claimed a stopped computer starts it, and hands over the sign-in below if that never happened.
            if (admitted.replayed && admitted.machine.enrolledMachineId && admitted.machine.desired === 'start'
                && admitted.machine.observation?.power === 'stopped' && admitted.machine.hostedLifecycle?.state !== 'archived') {
                if (await tryEmitReadyPlacementAndBind({
                    homeId,
                    managedId: admitted.machine.id,
                    runId: candidate.runId,
                    requesterAccountId: candidate.requesterAccountId,
                    presetId: candidate.presetId,
                    job,
                    signal,
                }) === 'bound') {
                    // It is on, but this Home stopped before it could record the start.
                    if (await db.hostedSandboxLease.count({ where: { managedMachineId: admitted.machine.id } }) === 0) {
                        await inTx(tx => commitRestoredHostedMachineInTx(tx, { managedId: admitted.machine.id, startedAt: clockNow() }));
                    }
                    wake();
                    return;
                }
                if (signal.aborted) return;
                const existingLease = await db.hostedSandboxLease.findUnique({
                    where: { managedMachineId: admitted.machine.id },
                    select: { status: true, expiresAt: true },
                });
                if (existingLease && !isHostedSandboxLeaseUsable(existingLease, clockNow().getTime())) {
                    throw new SandboxCreditError('lease_unavailable');
                }
                await wakeStoppedHostedMachine({
                    homeId,
                    managedId: admitted.machine.id,
                    enrolledMachineId: admitted.machine.enrolledMachineId,
                    signal,
                }).catch(async (error: unknown) => {
                    if (error instanceof ManagedMachineNativeRefusal) await withdrawHostedStart(admitted.machine);
                    throw error;
                });
                await inTx(tx => commitRestoredHostedMachineInTx(tx, { managedId: admitted.machine.id, startedAt: clockNow() }));
            }
            // A crash can separate enrollment from the guest's sign-in. A plain guest whose daemon already reported once keeps
            // its sign-in, so only the ordinary wake below applies to it.
            const enrolledMachineId = admitted.machine.enrolledMachineId;
            const mayResumeNativeEnrollment = enrolledMachineId && admitted.machine.desired === 'start' && admitted.machine.hostedLifecycle?.state !== 'archived'
                && (job.hostedEscrowArmingGrantId || await db.machine.count({ where: { id: enrolledMachineId, daemonStateVersion: 0,
                    signInId: { not: null }, accessClass: 'full' } }) === 1);
            const readyPlacement = mayResumeNativeEnrollment
                ? await inReadSnapshot(tx => readHostedPresetReadyPlacementInTx(tx, {
                    homeId, managedId: admitted.machine.id, runId: candidate.runId,
                })) : null;
            const resumeNativeEnrollment = Boolean(mayResumeNativeEnrollment) && !readyPlacement;
            let replayArchiveCleanupPromise: Promise<void> | undefined;
            if (!admitted.machine.enrolledMachineId || resumeNativeEnrollment) {
                await makeHostedComputer({ job, managed: admitted.machine, resume: resumeNativeEnrollment,
                    ...('presetContent' in admitted ? { presetContent: admitted.presetContent } : {}), signal,
                    assertCurrentInTx: tx => assertHostedPresetRunStillQueuedInTx(tx, { homeId, runId: candidate.runId,
                        requesterAccountId: candidate.requesterAccountId, presetId: candidate.presetId }) });
                if (signal.aborted) return;
            } else if (admitted.replayed && admitted.machine.desired === 'start' && admitted.machine.hostedLifecycle?.state === 'archived') {
                // Replayed archived Run (e.g. worker restart mid-restore): NEVER power-start a destroyed VM.
                const archivedLifecycle = admitted.machine.hostedLifecycle;
                const existingLease = await db.hostedSandboxLease.findUnique({
                    where: { managedMachineId: admitted.machine.id },
                    select: { id: true, status: true, expiresAt: true, fenceToken: true, providerResourceId: true, resource: true },
                });
                const revertArchivedReplay = async () => {
                    await inTx(async tx => {
                        if (existingLease && existingLease.status === 'reserved') {
                            const currentLease = await tx.hostedSandboxLease.findUnique({ where: { id: existingLease.id } });
                            if (currentLease && currentLease.status === 'reserved' && currentLease.fenceToken === existingLease.fenceToken) {
                                await settleHostedSandboxLeaseInTx(tx, {
                                    leaseId: existingLease.id, fenceToken: existingLease.fenceToken, endedAt: clockNow(), status: 'failed',
                                });
                            }
                        }
                        await tx.managedMachine.updateMany({
                            where: { id: admitted.machine.id, desired: 'start', archivedAt: null },
                            data: { desired: 'stop', desiredWhen: 'now', intentRevision: { increment: 1 } },
                        });
                    }).catch(() => undefined);
                };
                if (!archivedLifecycle.recoveryRef || !options.restoreHostedMachine) {
                    await revertArchivedReplay();
                    await settleUnassignedRunRefusal(candidate, 'provider_unavailable');
                    return;
                }
                if (existingLease && !isHostedSandboxLeaseUsable(existingLease, clockNow().getTime())) {
                    await revertArchivedReplay();
                    throw new SandboxCreditError('lease_unavailable');
                }
                let restoredResource: unknown;
                let vmRestored = false;
                let leaseBegun = false;
                try {
                    const restored = await options.restoreHostedMachine({
                        homeId,
                        managedId: admitted.machine.id,
                        enrolledMachineId: admitted.machine.enrolledMachineId,
                        recoveryRef: archivedLifecycle.recoveryRef,
                        signal,
                    });
                    if (restored && typeof restored === 'object' && 'nativeResource' in restored) {
                        restoredResource = restored.nativeResource;
                    }
                    vmRestored = true;
                    const startedAt = clockNow();
                    await inTx(async tx => {
                        const nextResource = restoredResource !== undefined ? StrictJsonValueSchema.parse(restoredResource) : undefined;
                        if (existingLease && existingLease.status === 'reserved') {
                            await beginHostedSandboxLeaseInTx(tx, {
                                leaseId: existingLease.id,
                                fenceToken: existingLease.fenceToken,
                                providerResourceId: nextResource !== undefined
                                    ? extractHostedSandboxProviderResourceId(nextResource, admitted.machine.id)
                                    : (existingLease.providerResourceId ?? admitted.machine.id),
                                resource: nextResource ?? existingLease.resource ?? { sandboxId: admitted.machine.id },
                                startedAt,
                            });
                        }
                        await commitRestoredHostedMachineInTx(tx, {
                            managedId: admitted.machine.id,
                            startedAt,
                            ...(nextResource !== undefined ? { restoredResource: nextResource } : {}),
                        });
                    });
                    leaseBegun = true;
                } catch (replayRestoreError) {
                    if (!leaseBegun) {
                        if (vmRestored) {
                            await stopWokenHostedMachineBestEffort({
                                homeId,
                                managedId: admitted.machine.id,
                                enrolledMachineId: admitted.machine.enrolledMachineId,
                                ...(restoredResource !== undefined ? { overrideResource: restoredResource } : {}),
                            });
                        }
                        await revertArchivedReplay();
                    }
                    throw replayRestoreError;
                }
                replayArchiveCleanupPromise = startBestEffortHostedArchiveDelete({
                    homeId,
                    managedId: admitted.machine.id,
                    recoveryRef: archivedLifecycle.recoveryRef,
                    signal,
                });
            }
            try {
                if (signal.aborted) return;
                if (await tryEmitReadyPlacementAndBind({
                    homeId,
                    managedId: admitted.machine.id,
                    runId: candidate.runId,
                    requesterAccountId: candidate.requesterAccountId,
                    presetId: candidate.presetId,
                    job,
                    ...(readyPlacement ? { readyPlacement } : {}),
                    signal,
                }) === 'bound') {
                    wake();
                }
            } finally {
                await replayArchiveCleanupPromise;
            }
        } catch (error) {
            if (signal.aborted) return;
            onError(error);
            // One computer less each time, so this ends at a free one or a new one.
            if (await settleIfGone(error)) return await processJob(homeId, candidate, signal);
            // Still being deleted at the provider: the Run was let go already and looks again after that.
            let errorCode = error instanceof HostedMachineGoneError ? undefined : readHostedCreationRefusalCode(error);
            if (!errorCode && managedId && await neverConnected(managedId).catch(onError)) errorCode = readActionErrorCodeV1(error) ?? 'provider_unavailable';
            if (errorCode) {
                try {
                    const failed = await inTx(tx => failAutomationRunWithoutContentInTx({
                        tx, runId: candidate.runId, accountId: candidate.requesterAccountId,
                        previousState: 'queued', errorCode, settleWorkflowCustody: true,
                        where: { revision: candidate.revision, claimedByMachineId: null, assignments: { none: {} } },
                        now: new Date(),
                    }));
                    if (failed.changed && managedId && await reapHostedPresetOrphans({ homeId, managedId,
                        signal: controller.signal, fetch: options.fetch ?? fetch,
                        destroyHostedMachine: options.destroyHostedMachine, now: clockNow }, onError)) {
                        retryPending = true;
                        scheduleRecovery();
                    }
                    return;
                } catch (settlementError) { onError(settlementError); }
            }
            retryPending = true;
            scheduleRecovery();
        }
    }

    /** A person pressed for this computer. The Home makes it; the computer itself then finishes its setup and the Start it was given. */
    async function processHomeCreation(homeId: string, row: StoredManagedMachine, signal: AbortSignal): Promise<void> {
        const { id: managedId, custodianAccountId: requesterAccountId, admittedActionRequestId: requestId } = row;
        try {
            const job = await inReadSnapshot(tx => issueHostedPresetControllerJobCapabilityInTx(tx, { homeId, requesterAccountId, requestId, presetId: row.presetId! }));
            await makeHostedComputer({ job, managed: projectManagedMachine(row), presetContent: readManagedOpaquePresetContent(row),
                resume: row.enrolledMachineId !== null, signal, assertCurrentInTx: tx => assertHomeCreationPendingInTx(tx, homeId, managedId) });
        } catch (error) {
            if (signal.aborted) return;
            onError(error);
            let errorCode = readHostedCreationRefusalCode(error);
            if (!errorCode && await neverConnected(managedId).catch(onError)) errorCode = readActionErrorCodeV1(error) ?? 'provider_unavailable';
            if (errorCode) try {
                const reason = errorCode;
                await inTx(async tx => {
                    await assertHomeCreationPendingInTx(tx, homeId, managedId);
                    await settleManagedHomeCreationInTx(tx, managedId, reason);
                });
                if (!await reapHostedPresetOrphans({ homeId, managedId, signal: controller.signal, fetch: options.fetch ?? fetch,
                    destroyHostedMachine: options.destroyHostedMachine, now: clockNow }, onError)) return;
            } catch (settlementError) { onError(settlementError); }
            retryPending = true;
            scheduleRecovery();
        }
    }

    async function drain(): Promise<void> {
        const homeId = await readCurrentServerIdentityId(process.env);
        if (!homeId || controller.signal.aborted) return;
        const scanJobs = jobWakePending;
        jobWakePending = false;
        const runIds = [...changedRunIds];
        changedRunIds.clear();
        const machineIds = [...changedMachineIds];
        changedMachineIds.clear();
        const scanLifecycle = fullLifecyclePending || (lifecycleNextAt !== undefined && lifecycleNextAt <= Date.now());
        fullLifecyclePending = false;
        if (scanJobs || runIds.length > 0) {
        let creations: StoredManagedMachine[] | undefined;
        for (const legacy of (scanJobs ? [false, true] : [false])) {
            let after: Awaited<ReturnType<typeof readHostedPresetAutomationRunJobsInTx>>['next'];
            do {
                const page = await inReadSnapshot(async tx => {
                    creations ??= await readPendingHomeCreationsInTx(tx, { homeId, ...(scanJobs ? {} : { requestIds: runIds }) });
                    return await readHostedPresetAutomationRunJobsInTx(tx, { homeId, legacy, after, ...(scanJobs ? {} : { runIds }) });
                });
                for (const candidate of page.jobs) {
                    if (controller.signal.aborted) return;
                    if (jobs.has(candidate.runId)) continue;
                    const jobController = new AbortController();
                    const signal = AbortSignal.any([controller.signal, jobController.signal]);
                    const completion = processJob(homeId, candidate, signal).finally(() => { jobs.delete(candidate.runId); });
                    jobs.set(candidate.runId, { controller: jobController, completion });
                }
                after = page.next;
            } while (after && !controller.signal.aborted);
        }
        for (const row of creations ?? []) {
            const requestId = row.admittedActionRequestId;
            if (controller.signal.aborted) return;
            if (jobs.has(requestId)) continue;
            const jobController = new AbortController();
            const completion = processHomeCreation(homeId, row, AbortSignal.any([controller.signal, jobController.signal])).finally(() => { jobs.delete(requestId); });
            jobs.set(requestId, { controller: jobController, completion });
        }
        }
        const onMachineReady = async (row: Readonly<{
            managedId: string;
            runId: string;
            requesterAccountId: string;
            presetId: string;
        }>) => {
            if (jobs.has(row.runId)) return;
            await tryEmitReadyPlacementAndBind({ homeId, ...row });
        };
        const canArchiveHostedMachine = Boolean(options.archiveHostedMachine && options.restoreHostedMachine && options.deleteHostedArchive);
        const sweep = (machineIds?: readonly string[]) => runHostedLifecycleSweep({ homeId, hearingSince, signal: controller.signal,
            ...(machineIds ? { machineIds } : {}),
            activeRunIds: new Set(jobs.keys()),
            fetch: options.fetch ?? fetch, nextRenewAt, retryDelayMs: recoveryDelayMs,
            now: clockNow, sandboxPool: options.sandboxPool, stopHostedMachine: options.stopHostedMachine,
            wakeStoppedMachine: options.wakeStoppedMachine,
            archiveHostedMachine: options.archiveHostedMachine,
            canArchiveHostedMachine,
            releaseArchivedMachineVm: options.releaseArchivedMachineVm,
            deleteHostedArchive: options.deleteHostedArchive,
            destroyHostedMachine: options.destroyHostedMachine, changePower, settleIfGone, onMachineReady, onError });
        const considerLifecycleAt = (nextAt: number | undefined) => {
            if (nextAt !== undefined && (lifecycleNextAt === undefined || nextAt < lifecycleNextAt)) lifecycleNextAt = nextAt;
        };
        if (scanLifecycle) {
            retryPending = await reapHostedPresetOrphans({ homeId, signal: controller.signal,
                fetch: options.fetch ?? fetch, destroyHostedMachine: options.destroyHostedMachine, now: clockNow }, onError) || retryPending;
            lifecycleNextAt = await sweep();
        } else if (machineIds.length > 0) {
            considerLifecycleAt(await sweep(machineIds));
        }
        // After the sweep, so work accepted while a computer was being stopped finds it stopped and starts it again.
        // Only new work asks: a computer that never takes its work isn't stopped and started for ever.
        const acceptedWork = acceptedWorkMachineIds;
        // Work for a computer that is being stopped or started is read again when that is done.
        acceptedWorkMachineIds = new Set([...powering.keys()].filter(id => !acceptedWork || acceptedWork.has(id)));
        try {
            if (acceptedWork === null || acceptedWork.size > 0) await wakeForAcceptedWork(homeId,
                acceptedWork ? [...acceptedWork] : undefined, async ids => considerLifecycleAt(await sweep(ids)));
        } catch (error) {
            acceptedWorkMachineIds = null;
            throw error;
        }
    }

    function wake(hint?: HostedPresetWakeHint): void {
        if (controller.signal.aborted) return;
        if (hint?.kind === 'run-stopped') {
            const job = jobs.get(hint.runId);
            if (job) {
                job.controller.abort();
                retryPending = true;
                scheduleRecovery();
            }
            return;
        }
        if (hint?.kind === 'run') changedRunIds.add(hint.runId);
        else if (hint?.kind === 'machine') {
            changedMachineIds.add(hint.machineId);
            if (hint.acceptedWork) acceptedWorkMachineIds?.add(hint.machineId);
        }
        else if (hint?.kind === 'lifecycle') fullLifecyclePending = true;
        else jobWakePending = true;
        dirty = true;
        if (active) return;
        active = (async () => {
            do {
                dirty = false;
                try { await drain(); } catch (error) {
                    onError(error);
                    retryPending = true;
                }
            } while (dirty && !controller.signal.aborted);
        })().finally(() => {
            active = null;
            clearTimeout(deadline);
            deadline = undefined;
            scheduleRecovery();
            if (dirty) wake();
        });
    }

    async function settled(): Promise<void> {
        while (active || jobs.size > 0 || powering.size > 0) {
            await Promise.all([active, ...Array.from(jobs.values(), job => job.completion), ...powering.values()]);
        }
    }

    const unsubscribe = subscribeHostedPresetWake(wake, { redisEnabled: options.redisEnabled ?? false,
        redisClient: options.redisClient, onRedisAvailabilityChange(available) {
            redisAvailable = available;
            if (available) acceptedWorkMachineIds = null;
            scheduleRecovery();
        } });
    wake();
    return {
        wake: () => { fullLifecyclePending = true; wake(); },
        settled,
        stop: async () => {
            controller.abort();
            scheduleRecovery();
            unsubscribe();
            await settled();
        },
    };
}
