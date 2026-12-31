import { INVALID_COMPUTE_PROVIDER_ENTRY } from '@happier-dev/protocol/home/governance';
import { randomUUID } from 'node:crypto';
import type { z } from 'zod/mini';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { BROKER_JOBS_PATH_V1, BrokerWithdrawalReceiptV1Schema, BrokerJobSuccessV1Schema,
    computeBrokerEntryDigestV1, type BrokerJobV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { DEPLOYMENT_BROKER_CREDENTIAL_WITHDRAW_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';

import { HOME_COMPUTE_PROVIDER_CONNECT_ACTION_ID_V1, HOME_COMPUTE_PROVIDER_REPLACE_ACTION_ID_V1,
    type HomeComputeProviderRemoveInputV1, type HomeComputeMachinesListResultV1, type HomeComputeProvidersSetInputV1,
    type HomeComputeReadV1, type HomeGovernanceErrorCodeV1, type TeamComputeReadV1, type TeamComputeProvidersSetInputV1,
    type TeamComputeMachinesListResultV1 } from '@happier-dev/protocol/home/governance';
import { MANAGED_POWER_SET_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { HOME_ACCOUNT_PAGE_LIMIT_DEFAULT_V1 } from '@happier-dev/protocol/home/governance';
import { isJsonObject, StrictJsonValueSchema, type JsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import { BrokerHomeComputeSaveV1Schema, BrokerHomeComputeTermsV1Schema, HomeComputeSizeV1Schema, isComputeProviderPaused,
    TeamComputeStartPermissionsResultV1Schema, type TeamComputeStartPermissionPrepareInputV1Schema,
    type TeamComputeStartPermissionsInputV1Schema, type HomeComputeAccessV1, type HomeComputeProviderV1, type HomeComputeSizeV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import type { ProviderObservationV1 } from '@happier-dev/protocol/machines/managed/providerFactsV1';
import { ManagedRecoveryHintV1Schema } from '@happier-dev/protocol/machines/managed/managedResourceDependencyV1';
import { MachineProvisionerObservationV1Schema } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { decodeKeysetCursorV1, encodeKeysetCursorV1, readKeysetCursorIdV1 } from '@happier-dev/protocol/pagination/keysetCursorV1';
import { SANDBOX_MILLICREDITS_PER_STANDARD_HOUR } from '@happier-dev/protocol/plans/accountPlanV1';
import { HOSTED_COMPUTE_SIZES } from '@happier-dev/protocol/plans/hostedComputeSizes';

import { ACCOUNT_DISPLAY_PROFILE_SELECT, projectAccountDisplayProfileV1 } from '@/app/account/profile/accountDisplayProfile';
import { emitHostedPresetWake } from '@/app/automations/automationScheduleWake';
import { isServerFeatureEnabledForHome } from '@/app/features/catalog/serverFeatureGate';
import { isHappierCloudCredentialDeployment } from '@/app/serverUrls/effectiveServerUrls';
import { BROKER_RENTAL_PROVIDER_WITHDRAW_PATH_V1, BrokerRentalAbandonmentV1Schema } from '@/app/deployments/privateBroker/privateBrokerRentalWire';
import { BROKER_TEAM_COMPUTE_PERMISSIONS_PATH, BrokerTeamComputePermissionPreparationResultV1Schema }
    from '@/app/deployments/privateBroker/privateBrokerTeamStartPermissionWire';
import { brokerUnavailable } from '@/app/deployments/privateBroker/runPrivateBrokerOperation';
import { readDeploymentCredentialCustody, submitPrivateBrokerRequestWithStatus } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import { authorizeHomeGovernanceMutationInTx } from '@/app/home/governance/homeCapabilities';
import { buildHomeConfigEnvFromRecord, COMPUTE_ROUTED_SETTING_KEYS, HomeSettingsMutationAbortError, readHomeConfigSnapshot,
    setHomeSettingsInTx } from '@/app/home/settings/homeSettings';
import { admitManagedControl, hasActiveBoundManagedLifecycle } from '@/app/machines/managed/managedMutations';
import { ManagedMachineError, readManagedAdmissionState } from '@/app/machines/managed/managedRows';
import { openManagedMachineProviderEffectHost } from '@/app/workers/hostedMachineProviderEffectHost';
import { readHomeComputeInventoryInTx } from './homeComputeInventory';
import { createHostedMachineAccountContext, createHostedMachineMaterializer, hostedMachineProvisionerTargets, readHostedMachineNetworkPolicy,
    readHostedMachineProvisionerTargetKey } from '@/app/workers/hostedMachineProvisionerTargets';
import { acquireTeamMutationLockInTx, qualifyTeamOperationAuthenticationInTx, resolveTeamActorContextInTx,
    type TeamOperationAuthenticationContext } from '@/app/teams/actorContext';
import { resolveTeamCredentialCapabilities } from '@/app/teams/capabilities';
import { projectTeamComputeMemberLimit, readStoredTeamComputeMemberLimit, writeStoredTeamComputeMemberLimit } from '@/app/teams/storedPolicyDocument';
import { EFFECTIVE_TEAM_MEMBERSHIP_WHERE, SEATED_TEAM_ROLE_WHERE } from '@/app/teams/memberships/effectiveMembership';
import { acquireTeamMutationAccountAdmissionInTx } from '@/app/teams/memberships/sessionAccessEffects';
import { afterTx, inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { storageSql } from '@/storage/storageSql';

import { endHomeProviderKeyRefusalInTx, readHomeProviderRefusalInTx } from './homeComputeProviders';
import { HOME_COMPUTE_SETTINGS, isHomeComputeDeploymentLocked, readHomeComputeAccess, readHomeComputePayerSpendLimits, readHomeComputeProviderKeys, resolveHomeComputerPlans } from './homeComputeSettings';
import { hostedComputeSizeForTier, readHomeProviderUsageInTx, readTeamProviderMachineUsageInTx, sandboxReserveTx } from './sandboxLedger';

import { readComputeProviderSlotsInTx, sealTeamComputeProviderKey, teamOwnsStandingComputeProviderInTx, teamProviderExistsSql,
    matchesSignedBrokerRentalTerms, STANDING_COMPUTE_LEASE_STATUSES } from './homeComputeProviderStorage';

import { canEnrollTeamComputeStartPermissionsInTx, readTeamComputeStartRecipientsInTx,
    withdrawTeamComputeStartPermissionsAfterCommit } from './teamComputeStartPermissions';

const [PROVIDERS, KEYS, ACCESS, DAILY_SPEND, MONTHLY_SPEND] = HOME_COMPUTE_SETTINGS;
const MACHINES_QUERY = 'home-compute-machines:v1';

type Refusal = Extract<HomeGovernanceErrorCodeV1, 'home_governance_forbidden' | 'home_settings_revision_conflict' | 'invalid_home_input'
    | `home_compute_${string}` | 'invalid_home_cursor'>;
type TeamRefusal = 'team_forbidden' | 'team_authentication_required' | 'team_authentication_unavailable';
export type ComputeAdministrationRefusal = Refusal | TeamRefusal;
export type ComputeAdministrationBrokerRefusal = Readonly<{ ok: false; error: string; brokerFailure: ActionExecuteFailure; status: number }>;
type Outcome<T> = Readonly<{ ok: true; result: T }> | Readonly<{ ok: false; error: ComputeAdministrationRefusal }>;
const refuse = (error: ComputeAdministrationRefusal) => ({ ok: false as const, error });
function refuseBroker(brokerFailure: ActionExecuteFailure, status: number): ComputeAdministrationBrokerRefusal {
    return { ok: false, error: brokerFailure.errorCode ?? brokerFailure.error, brokerFailure, status };
}

/** The settings one request read, with their revision. */
export type HomeComputeSettingsRead = Readonly<{ env: NodeJS.ProcessEnv; revision: number }>;
type ProviderRef = HomeComputeProviderV1['provider'];
type Credential = Readonly<{ key: string; configuration?: Readonly<Record<string, string>> }>;

async function mayManageInTx(tx: Tx, actorAccountId: string): Promise<boolean> {
    return (await authorizeHomeGovernanceMutationInTx(tx, { actorAccountId, request: { operation: 'manage_home_settings' } })).status !== 'rejected';
}

type ComputeScope = string | undefined;
type ComputeAdministrationInput<Scope extends ComputeScope = ComputeScope> = HomeComputeSettingsRead & Readonly<{
    actorAccountId: string; now: Date; teamId?: Scope; authentication?: TeamOperationAuthenticationContext; includeProviderPolicy?: true; includeOperatorDetails?: true; includeMemberOverrides?: true; includePayerSpendLimits?: true;
}>;
type ComputeRead<Scope extends ComputeScope> = Scope extends string ? TeamComputeReadV1 : HomeComputeReadV1;

type ComputeAdministrationActor<Scope extends ComputeScope = ComputeScope> = Pick<ComputeAdministrationInput<Scope>,
    'actorAccountId' | 'teamId' | 'authentication'>;

export async function authorizeComputeAdministrationInTx(tx: Tx, input: ComputeAdministrationActor): Promise<ComputeAdministrationRefusal | null> {
    if (!input.teamId) return await mayManageInTx(tx, input.actorAccountId) ? null : 'home_governance_forbidden';
    const context = await resolveTeamActorContextInTx(tx, { teamId: input.teamId, actorAccountId: input.actorAccountId });
    if (!context || !resolveTeamCredentialCapabilities({ ...context, teamArchivedAt: context.team.archivedAt }).manageCredentials) return 'team_forbidden';
    const authorization = await qualifyTeamOperationAuthenticationInTx(tx, { context, ...input.authentication });
    return authorization.ok ? null : authorization.error;
}

function readSlotsInTx(tx: Tx, input: ComputeAdministrationInput) {
    return readComputeProviderSlotsInTx(tx, input.teamId ? { kind: 'team', teamId: input.teamId } : { kind: 'home', env: input.env });
}

function readTeamRevision(slots: Awaited<ReturnType<typeof readSlotsInTx>>): number {
    return slots.reduce((latest, slot) => Math.max(latest, slot.revision), 0);
}

function readTarget({ pluginId, localId }: ProviderRef) {
    const key = readHostedMachineProvisionerTargetKey(pluginId, localId);
    return key ? hostedMachineProvisionerTargets[key] : null;
}

async function describeProvider(ref: ProviderRef) {
    const target = readTarget(ref);
    if (!target) return null;
    const { PLUGIN, ACCOUNT_ID } = await target.load();
    const { title, billing } = PLUGIN.manifest.contributes.machineProvisioners!.find(item => item.id === target.localId)!;
    const provider = { provider: { pluginId: target.pluginId, localId: target.localId },
        name: typeof title === 'string' ? title : title?.fallback ?? target.localId,
        service: { pluginId: target.pluginId, localId: ACCOUNT_ID } };
    if (!billing) return { ...provider, billing: undefined };
    const { storageCharges, ...terms } = billing;
    return { ...provider, billing: { ...terms, ...(storageCharges ? { storageCharges: [...storageCharges] } : {}) } };
}

function supportedSizes(ref: ProviderRef): HomeComputeSizeV1[] {
    const sizes = readTarget(ref)?.sizes;
    return HomeComputeSizeV1Schema.options.filter(id => sizes?.[id] !== undefined);
}

async function listChoices(includeProviderPolicy: boolean): Promise<HomeComputeReadV1['choices']> {
    // An alias points at the same target.
    const offered = [...new Set(Object.values(hostedMachineProvisionerTargets))].filter(target => target.sizes);
    const choices = await Promise.all(offered.map(describeProvider));
    return choices.flatMap(choice => choice ? [{
        provider: choice.provider, name: choice.name, service: choice.service,
        ...(includeProviderPolicy ? { sizes: supportedSizes(choice.provider) } : {}),
    }] : []).sort((left, right) => left.name.localeCompare(right.name));
}

export function readHomeCompute<Scope extends ComputeScope = undefined>(input: ComputeAdministrationInput<Scope>): Promise<Outcome<ComputeRead<Scope>>> {
    return projectHomeCompute(input, false);
}

async function projectHomeCompute<Scope extends ComputeScope>(input: ComputeAdministrationInput<Scope>, teamAdmitted: boolean): Promise<Outcome<ComputeRead<Scope>>> {
    const choices = await listChoices(input.includeProviderPolicy === true);
    const payerSpendLimits = input.teamId ? undefined : readHomeComputePayerSpendLimits(input.env);
    const dailySpendUsd = payerSpendLimits?.dailySpendUsd;
    return await inReadSnapshot(async (tx): Promise<Outcome<ComputeRead<Scope>>> => {
        const denied = teamAdmitted ? null : await authorizeComputeAdministrationInTx(tx, input);
        if (denied) return refuse(denied);
        const slots = await readSlotsInTx(tx, input);
        const valid = slots.flatMap(slot => slot.entry ? [{ entry: slot.entry, hasKey: slot.hasKey }] : []);
        const entries = valid.map(slot => slot.entry);
        const described = await Promise.all(entries.map(entry => describeProvider(entry.provider)));
        const ids = entries.map(entry => entry.id);
        const usage = await readHomeProviderUsageInTx(tx, ids, input.now);
        const leaseCounts = await tx.hostedSandboxLease.groupBy({ by: ['provider', 'status'],
            where: { provider: { in: ids }, status: { in: input.includeOperatorDetails ? ['hibernated', 'failed'] : ['hibernated'] } },
            _count: { _all: true } });
        const stopped = new Map(leaseCounts.filter(row => row.status === 'hibernated').map(row => [row.provider, row._count._all]));
        const failed = new Map(leaseCounts.filter(row => row.status === 'failed').map(row => [row.provider, row._count._all]));
        const providers: HomeComputeReadV1['providers'] = [];
        const operatorDetails: NonNullable<HomeComputeReadV1['operatorDetails']> = {};
        for (const [index, entry] of entries.entries()) {
            const refusal = await readHomeProviderRefusalInTx(tx, entry.id);
            const last = await tx.hostedSandboxLease.findFirst({ where: { provider: entry.id,
                OR: [{ startedAt: { not: null }, status: { not: 'failed' } },
                    { status: 'failed', ...(refusal?.isEnded ? { endedAt: { gt: new Date(refusal.at) } } : {}) }] }, orderBy: { createdAt: 'desc' },
                select: { accountId: true, managedMachineId: true, status: true, startedAt: true, createdAt: true } });
            // A failed reservation can name the same refusal the Home already recorded on the unjoined creation.
            const failedCreation = last?.status === 'failed' && (!refusal || refusal.isEnded) ? await tx.managedMachine.findFirst({
                where: { id: last.managedMachineId, custodianAccountId: last.accountId, enrolledMachineId: null },
                select: { admittedInput: true },
            }) : null;
            const code = failedCreation ? readManagedAdmissionState(failedCreation.admittedInput).homeCreation?.errorCode : undefined;
            const { on, millicredits } = usage.get(entry.id)!;
            const provider = described[index];
            if (input.includeOperatorDetails) {
                const rate = entry.standardHourUsd;
                operatorDetails[entry.id] = {
                    sizeRates: rate === undefined ? [] : supportedSizes(entry.provider).flatMap(size => {
                        const estimatedHourUsd = rate * HOSTED_COMPUTE_SIZES[size].multiplier;
                        return Number.isFinite(estimatedHourUsd) ? [{ size, estimatedHourUsd }] : [];
                    }),
                    ...(provider?.billing ? { billing: provider.billing } : {}),
                    failedLeaseCount: failed.get(entry.id) ?? 0,
                };
            }
            const { allowedSizes, broker, ...legacyEntry } = entry;
            providers.push({ entry: input.includeProviderPolicy ? entry : legacyEntry, ...(provider ? { name: provider.name, service: provider.service } : {}),
                hasKey: valid[index]!.hasKey, running: on, stopped: stopped.get(entry.id) ?? 0,
                standardHoursThisMonth: millicredits / SANDBOX_MILLICREDITS_PER_STANDARD_HOUR,
                ...(refusal && !refusal.isEnded ? { lastStart: { result: 'failed' as const, code: refusal.code, at: refusal.at } } : last ? { lastStart: { result: last.status === 'failed' ? 'failed' : 'started',
                    at: (last.startedAt ?? last.createdAt).getTime(), ...(code && code !== 'creation_canceled' ? { code } : {}) } } : {}) });
        }
        const invalidProviders: NonNullable<TeamComputeReadV1['invalidProviders']> = slots.filter(slot => !slot.entry).map(({ id }) => ({ id, code: INVALID_COMPUTE_PROVIDER_ENTRY }));
        const common = { revision: input.teamId ? readTeamRevision(slots) : input.revision,
            isDeploymentLocked: !input.teamId && isHomeComputeDeploymentLocked(process.env),
            providers, choices, ...(input.includeOperatorDetails ? { operatorDetails } : {}),
            ...(input.includeProviderPolicy && readDeploymentCredentialCustody() === 'broker' ? { brokerRequired: true as const } : {}) };
        const result = input.teamId ? { ...common, ...(invalidProviders.length ? { invalidProviders } : {}),
            ...projectTeamComputeMemberLimit((await tx.team.findUniqueOrThrow({
                where: { id: input.teamId }, select: { managedDefaults: true },
            })).managedDefaults, input) } satisfies TeamComputeReadV1
            : { ...common, ...(dailySpendUsd === undefined ? {} : { dailySpendUsd }),
                ...(input.includePayerSpendLimits ? { payerSpendLimits } : {}),
                access: readHomeComputeAccess(input.env), plansDecide: resolveHomeComputerPlans(input.env, input.now).plansDecide } satisfies HomeComputeReadV1;
        return { ok: true, result: result as ComputeRead<Scope> };
    });
}

type SettingsChange = Readonly<{
    providers?: readonly HomeComputeProviderV1[]; key?: Readonly<{ id: string; secret: string }>;
    memberLimit?: TeamComputeProvidersSetInputV1['memberLimit'];
    remove?: string; access?: HomeComputeAccessV1; dailySpendUsd?: number | null; monthlySpendUsd?: number | null;
    clearKey?: string;
    withdrawTeamStart?: string[];
}>;
type SaveComputeInput<Scope extends ComputeScope = ComputeScope> = ComputeAdministrationInput<Scope> & Readonly<{
    expectedRevision: number;
    prepareInTx: (tx: Tx, slots: Awaited<ReturnType<typeof readSlotsInTx>>) => Promise<SettingsChange | Refusal>;
    settleInTx?: (tx: Tx) => Promise<void>;
}>;

async function saveTeamComputeInTx(tx: Tx, input: SaveComputeInput, teamId: string, teamAdmitted: boolean): Promise<ComputeAdministrationRefusal | null> {
    await acquireTeamMutationAccountAdmissionInTx(tx, { teamId, accountIds: [input.actorAccountId] });
    await acquireTeamMutationLockInTx(tx, teamId);
    const denied = teamAdmitted ? null : await authorizeComputeAdministrationInTx(tx, input);
    if (denied) return denied;
    const slots = await readSlotsInTx(tx, input);
    const revision = readTeamRevision(slots);
    const change = await input.prepareInTx(tx, slots);
    if (revision !== input.expectedRevision && (typeof change === 'string' || !change.memberLimit || change.providers)) {
        return 'home_settings_revision_conflict';
    }
    if (typeof change === 'string') return change;
    if (change.memberLimit) {
        const { expectedRevision } = change.memberLimit;
        const { managedDefaults } = await tx.team.findUniqueOrThrow({ where: { id: teamId }, select: { managedDefaults: true } });
        const current = readStoredTeamComputeMemberLimit(managedDefaults);
        if (current.revision !== expectedRevision) return 'home_settings_revision_conflict';
        const next = { ...current, revision: expectedRevision + 1 };
        if ('memberOverride' in change.memberLimit) {
            const { accountId, standardHoursPerMonth } = change.memberLimit.memberOverride;
            if (standardHoursPerMonth !== undefined && !await tx.teamMembership.findFirst({
                where: { teamId, accountId, ...EFFECTIVE_TEAM_MEMBERSHIP_WHERE, ...SEATED_TEAM_ROLE_WHERE },
                select: { id: true },
            })) return 'invalid_home_input';
            next.memberOverrides = { ...current.memberOverrides };
            if (standardHoursPerMonth === undefined) delete next.memberOverrides[accountId];
            else next.memberOverrides[accountId] = standardHoursPerMonth;
        } else if ('payerSpendLimits' in change.memberLimit) {
            const limits = { ...current.payerSpendLimits };
            for (const key of ['dailySpendUsd', 'monthlySpendUsd'] as const) {
                const amount = change.memberLimit.payerSpendLimits[key];
                if (amount === null) delete limits[key];
                else if (amount !== undefined) limits[key] = amount;
            }
            next.payerSpendLimits = limits;
        } else {
            next.standardHoursPerMemberPerMonth = change.memberLimit.standardHoursPerMemberPerMonth;
        }
        await tx.team.update({ where: { id: teamId }, data: {
            managedDefaults: writeStoredTeamComputeMemberLimit(managedDefaults, next),
        } });
    }
    if (change.remove) await tx.teamComputeProvider.delete({ where: { id: change.remove, teamId } });
    const retained = new Set(slots.map(slot => slot.id));
    if (change.providers) {
        for (const [position, entry] of change.providers.entries()) {
            if (retained.has(entry.id)) {
                await tx.teamComputeProvider.update({ where: { id: entry.id, teamId }, data: { position, entry, revision: revision + 1,
                    ...(change.clearKey === entry.id ? { encryptedSecrets: Buffer.alloc(0) } : {}) } });
            } else if (change.key?.id === entry.id || entry.broker) {
                await tx.teamComputeProvider.create({ data: { id: entry.id, teamId, position, entry, revision: revision + 1,
                    encryptedSecrets: change.key ? sealTeamComputeProviderKey(teamId, entry.id, change.key.secret) : Buffer.alloc(0) } });
            }
        }
    }
    if (change.key && retained.has(change.key.id)) {
        await tx.teamComputeProvider.update({ where: { id: change.key.id, teamId }, data: {
            encryptedSecrets: sealTeamComputeProviderKey(teamId, change.key.id, change.key.secret), revision: revision + 1,
        } });
    }
    const removedBroker = change.remove ? slots.find(slot => slot.id === change.remove)?.entry?.broker : undefined;
    const entryDigests = [...(change.withdrawTeamStart ?? []),
        ...(removedBroker && !removedBroker.withdrawn ? [removedBroker.entryDigest] : [])];
    if (entryDigests.length) withdrawTeamComputeStartPermissionsAfterCommit(tx, { teamId, entryDigests });
    // A remove may leave only malformed rows. Keep revision monotonic while anything remains.
    if (change.remove) await tx.teamComputeProvider.updateMany({ where: { teamId }, data: { revision: revision + 1 } });
    await input.settleInTx?.(tx);
    return null;
}

/** Every change goes through the Home settings owner: its rights, revision and audit. The answer is the new state. */
async function saveCompute<Scope extends ComputeScope>(input: SaveComputeInput<Scope>, teamAdmitted = false): Promise<Outcome<ComputeRead<Scope>>> {
    if (input.teamId) {
        const teamId = input.teamId;
        const denied = await inTx(tx => saveTeamComputeInTx(tx, input, teamId, teamAdmitted), sandboxReserveTx);
        return denied ? refuse(denied) : await projectHomeCompute(input, teamAdmitted);
    }
    let change: SettingsChange = {};
    let keys: Readonly<Record<string, string>> | undefined;
    const outcome = await inTx(async tx => {
        const prepared = await input.prepareInTx(tx, await readSlotsInTx(tx, input));
        const saved = await setHomeSettingsInTx<Readonly<{ status: 'preparation_refused'; error: Refusal }>>(tx, {
            actorAccountId: input.actorAccountId, routedKeys: COMPUTE_ROUTED_SETTING_KEYS, basisRevision: input.revision,
            write: () => {
                if (isHomeComputeDeploymentLocked(process.env)) return { status: 'preparation_refused', error: 'home_compute_deployment_locked' };
                if (typeof prepared === 'string') return { status: 'preparation_refused', error: prepared };
                change = prepared;
                if (change.key || change.remove || change.clearKey) {
                    const current = { ...readHomeComputeProviderKeys(input.env) };
                    if (change.key) current[change.key.id] = change.key.secret;
                    if (change.remove) delete current[change.remove];
                    if (change.clearKey) delete current[change.clearKey];
                    keys = current;
                }
                return { expectedRevision: input.expectedRevision,
                    values: {
                        ...(change.providers ? { [PROVIDERS.key]: change.providers } : {}),
                        ...(change.access ? { [ACCESS.key]: change.access } : {}),
                        ...(change.dailySpendUsd === undefined ? {} : { [DAILY_SPEND.key]: change.dailySpendUsd }),
                        ...(change.monthlySpendUsd === undefined ? {} : { [MONTHLY_SPEND.key]: change.monthlySpendUsd }),
                    },
                    ...(keys ? { secrets: { [KEYS.key]: Object.keys(keys).length > 0
                        ? { replace: JSON.stringify(keys) } : { clear: true as const } } } : {}) };
            },
        });
        if (saved.status === 'applied') await input.settleInTx?.(tx);
        return saved;
    }, { isolationLevel: 'ReadCommitted' }).catch((error: unknown) => {
        if (error instanceof HomeSettingsMutationAbortError) return { status: error.status } as const;
        throw error;
    });
    if (outcome.status === 'forbidden') return refuse('home_governance_forbidden');
    if (outcome.status === 'revision_conflict') return refuse('home_settings_revision_conflict');
    if (outcome.status === 'preparation_refused') return refuse(outcome.error);
    if (outcome.status !== 'applied') return refuse('invalid_home_input');
    return await readHomeCompute({ ...input, revision: outcome.projection.revision, env: { ...input.env,
        ...(change.providers ? { [PROVIDERS.key]: JSON.stringify(change.providers) } : {}),
        ...(keys ? { [KEYS.key]: JSON.stringify(keys) } : {}),
        ...(change.access ? { [ACCESS.key]: JSON.stringify(change.access) } : {}),
        ...(change.dailySpendUsd === undefined ? {} : { [DAILY_SPEND.key]: change.dailySpendUsd === null ? undefined : String(change.dailySpendUsd) }),
        ...(change.monthlySpendUsd === undefined ? {} : { [MONTHLY_SPEND.key]: change.monthlySpendUsd === null ? undefined : String(change.monthlySpendUsd) }) } });
}

type Write<T, Scope extends ComputeScope = undefined> = ComputeAdministrationInput<Scope> & T;

/** A new order, state or limits. Which providers are connected changes only by connecting and removing. */
export async function setHomeComputeProviders<Scope extends ComputeScope = undefined>(
    input: Write<HomeComputeProvidersSetInputV1 & Pick<TeamComputeProvidersSetInputV1, 'memberLimit'>, Scope>,
) {
    const { providers, dailySpendUsd, monthlySpendUsd, memberLimit } = input;
    const includeMemberOverrides = memberLimit && 'memberOverride' in memberLimit ? true : input.includeMemberOverrides;
    const includePayerSpendLimits = monthlySpendUsd !== undefined || (memberLimit && 'payerSpendLimits' in memberLimit)
        ? true : input.includePayerSpendLimits;
    return await saveCompute({ ...input, includeMemberOverrides, includePayerSpendLimits, prepareInTx: async (_tx, slots) => {
        if (providers === undefined) return { dailySpendUsd, monthlySpendUsd, memberLimit };
        const current = new Map(slots.flatMap(slot => slot.entry ? [[slot.id, slot.entry] as const] : []));
        const isSameSet = providers.length === current.size && new Set(providers.map(entry => entry.id)).size === current.size
            && providers.every(({ id, provider }) => current.get(id)?.provider.pluginId === provider.pluginId && current.get(id)?.provider.localId === provider.localId);
        if (!isSameSet) return 'invalid_home_input';
        const updated: HomeComputeProviderV1[] = [];
        const withdrawTeamStart: string[] = [];
        for (const { allowedSizes, ...entry } of providers) {
            const previous = current.get(entry.id)!;
            const sizeChoices = supportedSizes(entry.provider);
            if (allowedSizes?.some(id => !sizeChoices.some(size => size === id) && !previous.allowedSizes?.some(size => size === id))) {
                return 'home_compute_provider_options_invalid';
            }
            const sizes = allowedSizes === undefined ? previous.allowedSizes : HomeComputeSizeV1Schema.options.filter(id => allowedSizes.includes(id));
            if (previous.broker?.withdrawn && entry.state === 'active') return 'invalid_home_input';
            const next = { ...entry, ...(sizes?.length ? { allowedSizes: sizes } : {}), ...(previous.broker ? { broker: previous.broker } : {}) };
            if (previous.broker && !previous.broker.withdrawn && !matchesSignedBrokerRentalTerms(next, previous.broker.entryDigest)) {
                return 'invalid_home_input';
            }
            if (input.teamId && !isComputeProviderPaused(previous) && isComputeProviderPaused(next) && previous.broker && !previous.broker.withdrawn) {
                withdrawTeamStart.push(previous.broker.entryDigest);
            }
            updated.push(next);
        }
        return { providers: updated, dailySpendUsd, monthlySpendUsd, memberLimit, withdrawTeamStart };
    } });
}

export async function setHomeComputeAccess(input: Write<Readonly<{ expectedRevision: number; access: HomeComputeAccessV1 }>>) {
    return await saveCompute({ ...input, prepareInTx: async () => ({ access: input.access }) });
}

/** Asks the provider itself, with the check its connected account uses. The key goes nowhere else. */
async function checkKey(ref: ProviderRef, credential: Credential, input: Readonly<{ signal: AbortSignal; fetch: typeof fetch }>):
    Promise<Refusal | Readonly<{ secret: string; inspect: (resource: JsonObject) => Promise<ProviderObservationV1['availability']> }>> {
    const target = readTarget(ref);
    if (!target) return 'home_compute_provider_not_found';
    const provider = await target.load();
    const secret = target.credential.kind === 'json' ? JSON.stringify({ ...credential.configuration, token: credential.key }) : credential.key;
    const account = { resourceId: 'home-compute-candidate', resourceRevision: 1 };
    const { context, provisioner, invoke } = openManagedMachineProviderEffectHost({ plugin: provider.PLUGIN, pluginId: target.pluginId, localId: target.localId,
        ...input, ...readHostedMachineNetworkPolicy(target, provider.PLUGIN),
        bindMaterializer: bound => createHostedMachineMaterializer(target, provider, secret, bound, account) });
    const health = await provider.connectedAccountRuntime.status(createHostedMachineAccountContext(target, provider, secret, context, account));
    if (health.status === 'reconnectRequired') return 'home_compute_key_refused';
    if (health.status !== 'connected') return 'home_compute_provider_unavailable';
    return { secret, inspect: async resource => MachineProvisionerObservationV1Schema.parse(
        await invoke(provisioner.actions.inspect, { resource })).availability };
}

type KeyWrite<T, Scope extends ComputeScope> = Write<T & (Credential | Readonly<{ brokerJob: BrokerJobV1 }>) &
    Readonly<{ expectedRevision: number; signal: AbortSignal; fetch: typeof fetch }>, Scope>;

/** Someone without the right must not make this server ask a provider anything. */
async function authorizeComputeAdministration(input: ComputeAdministrationInput) {
    return await inReadSnapshot(tx => authorizeComputeAdministrationInTx(tx, input));
}

export async function connectHomeComputeProvider<Scope extends ComputeScope = undefined>(input: KeyWrite<Readonly<{ provider: ProviderRef }>, Scope>) {
    const denied = await authorizeComputeAdministration(input);
    if (denied) return refuse(denied);
    const target = readTarget(input.provider);
    if (!target?.sizes) return refuse('home_compute_provider_not_found');
    if ('brokerJob' in input) {
        return await saveBrokerComputeProvider(input, input.provider);
    }
    if (isHappierCloudCredentialDeployment()) return refuseBroker(brokerUnavailable(), 503);
    if (readDeploymentCredentialCustody() === 'broker') return refuse('invalid_home_input');
    const checked = await checkKey(input.provider, input, input);
    if (typeof checked === 'string') return refuse(checked);
    return await saveCompute({ ...input, prepareInTx: async (_tx, slots) => {
        // Computers and their costs stay booked on an entry after it is removed, so an id is never used twice.
        const id = randomUUID();
        return { providers: [...slots.flatMap(slot => slot.entry ? [slot.entry] : []), { id, provider: { pluginId: target.pluginId, localId: target.localId }, state: 'active' }],
            key: { id, secret: checked.secret } };
    } });
}

export async function replaceHomeComputeProviderKey<Scope extends ComputeScope = undefined>(input: KeyWrite<Readonly<{ providerId: string }>, Scope>) {
    const denied = await authorizeComputeAdministration(input);
    if (denied) return refuse(denied);
    const entry = await inReadSnapshot(async tx => (await readSlotsInTx(tx, input)).find(slot => slot.id === input.providerId)?.entry);
    if (!entry) return refuse('home_compute_provider_not_found');
    if ('brokerJob' in input) {
        return await saveBrokerComputeProvider(input, entry.provider, entry);
    }
    if (isHappierCloudCredentialDeployment()) return refuseBroker(brokerUnavailable(), 503);
    if (entry.broker || readDeploymentCredentialCustody() === 'broker') return refuse('invalid_home_input');
    const checked = await checkKey(entry.provider, input, input);
    if (typeof checked === 'string') return refuse(checked);
    // One present computer proves access. Only definitive absences indicate another account's key.
    const resources = (await inReadSnapshot(tx => tx.hostedSandboxLease.findMany({ where: { provider: entry.id, status: { in: [...STANDING_COMPUTE_LEASE_STATUSES] },
        providerResourceId: { not: null } }, orderBy: { updatedAt: 'desc' }, select: { resource: true } })))
        .flatMap(({ resource }) => {
            const { data } = StrictJsonValueSchema.safeParse(resource);
            return isJsonObject(data) ? [data] : [];
        });
    let refusal: Refusal | undefined = resources.length === 0 ? undefined : 'home_compute_key_other_account';
    for (const resource of resources) {
        const availability = await checked.inspect(resource).catch(() => 'unavailable' as const);
        if (availability === 'present') {
            refusal = undefined;
            break;
        }
        if (availability === 'unavailable') refusal = 'home_compute_provider_unavailable';
    }
    if (refusal) return refuse(refusal);
    return await saveCompute({ ...input, prepareInTx: async tx => {
        // A start whose answer got lost is found again by asking with the key it was made with.
        const open = await tx.hostedSandboxLease.findMany({ where: { provider: entry.id, status: 'reserved', providerResourceId: null }, select: { managedMachineId: true } });
        if (open.length > 0 && await tx.managedMachine.count({ where: { id: { in: open.map(lease => lease.managedMachineId) }, allocation: 'may-exist' } }) > 0) {
            return 'home_compute_provider_has_machines';
        }
        return { key: { id: entry.id, secret: checked.secret } };
    }, settleInTx: async tx => {
        await endHomeProviderKeyRefusalInTx(tx, { provider: entry.id, at: input.now });
        afterTx(tx, () => emitHostedPresetWake({ kind: 'lifecycle' }));
    } });
}

type BrokerWrite<Scope extends ComputeScope> = Write<Readonly<{ expectedRevision: number; signal: AbortSignal }>, Scope>;

async function saveAcceptedBrokerComputeChange<Scope extends ComputeScope>(input: SaveComputeInput<Scope>,
    providerId: string, previous: HomeComputeProviderV1 | undefined, teamAdmitted = false) {
    const prepareInTx: SaveComputeInput<Scope>['prepareInTx'] = async (tx, slots) => {
        const current = slots.find(slot => slot.id === providerId)?.entry;
        if (!!current !== !!previous || current?.broker?.entryDigest !== previous?.broker?.entryDigest
            || current?.broker?.withdrawn !== previous?.broker?.withdrawn) return 'home_settings_revision_conflict';
        return input.prepareInTx(tx, slots);
    };
    const first = await saveCompute({ ...input, prepareInTx }, teamAdmitted);
    if (first.ok || first.error !== 'home_settings_revision_conflict') return first;
    // The Broker already applied the signed mutation. Preserve unrelated edits while applying its result.
    if (input.teamId) {
        const expectedRevision = await inReadSnapshot(async tx => readTeamRevision(await readSlotsInTx(tx, input)));
        return saveCompute({ ...input, prepareInTx, expectedRevision }, teamAdmitted);
    }
    const { base, record, policyValues } = await readHomeConfigSnapshot();
    return saveCompute({ ...input, prepareInTx, revision: record.revision, expectedRevision: record.revision,
        env: buildHomeConfigEnvFromRecord(base, record, undefined, policyValues) });
}

async function saveBrokerComputeProvider<Scope extends ComputeScope>(input: BrokerWrite<Scope> & Readonly<{ brokerJob: BrokerJobV1 }>,
    provider: ProviderRef, previous?: HomeComputeProviderV1) {
    if (readDeploymentCredentialCustody() !== 'broker') return refuseBroker(brokerUnavailable(), 503);
    if (!input.teamId && input.revision !== input.expectedRevision) return refuse('home_settings_revision_conflict');
    if (!input.teamId && isHomeComputeDeploymentLocked(process.env)) return refuse('home_compute_deployment_locked');
    const parsed = BrokerHomeComputeSaveV1Schema.safeParse(input.brokerJob.input);
    if (!parsed.success) return refuse('invalid_home_input');
    const { entry, signature } = parsed.data.enrollment;
    const { actionId, requester } = input.brokerJob.press.request;
    const terms = BrokerHomeComputeTermsV1Schema.safeParse(entry.settings.rental);
    if (actionId !== (previous ? HOME_COMPUTE_PROVIDER_REPLACE_ACTION_ID_V1 : HOME_COMPUTE_PROVIDER_CONNECT_ACTION_ID_V1)
        || requester.accountId !== input.actorAccountId || entry.accountId !== input.actorAccountId
        || !terms.success || terms.data.authority !== (input.teamId ? 'team' : 'operator')
        || entry.settings.rentalTeamId !== input.teamId || entry.entryId !== terms.data.provider.id
        || terms.data.provider.provider.pluginId !== provider.pluginId || terms.data.provider.provider.localId !== provider.localId
        || (previous && entry.entryId !== previous.id) || parsed.data.previousEntryDigest !== previous?.broker?.entryDigest) {
        return refuse('invalid_home_input');
    }
    const id = entry.entryId;
    const { teamStartPermissions } = parsed.data;
    const teamId = input.teamId;
    if (!teamId && teamStartPermissions !== undefined) return refuse('invalid_home_input');
    if (terms.data.provider.allowedSizes?.some(size => !supportedSizes(provider).includes(size)
        && !terms.data.presetLaunches?.some(launch => launch.size === size) && !previous?.allowedSizes?.includes(size))) {
        return refuse('home_compute_provider_options_invalid');
    }
    const before = await inReadSnapshot(async tx => {
        const slots = await readSlotsInTx(tx, input);
        if (input.teamId && readTeamRevision(slots) !== input.expectedRevision) return 'home_settings_revision_conflict';
        if (!previous && slots.some(slot => slot.id === id)) return 'invalid_home_input';
        if (!previous?.broker && await tx.hostedSandboxLease.count({ where: { provider: id,
            ...(previous ? { status: { in: [...STANDING_COMPUTE_LEASE_STATUSES] } } : {}) } })) {
            return previous ? 'home_compute_provider_has_machines' : 'invalid_home_input';
        }
        if (teamId && teamStartPermissions && !await canEnrollTeamComputeStartPermissionsInTx(tx, { ...input, teamId }, teamStartPermissions)) {
            return 'invalid_home_input';
        }
    });
    if (before) return refuse(before);
    const result = await submitPrivateBrokerRequestWithStatus(BROKER_JOBS_PATH_V1, input.brokerJob, BrokerJobSuccessV1Schema, input.signal);
    if (!result.body.ok) return refuseBroker(result.body, result.status);
    const entryDigest = computeBrokerEntryDigestV1(entry);
    const accepted = result.body.result;
    if (!isJsonObject(accepted) || accepted.entryDigest !== entryDigest) return refuse('home_compute_provider_unavailable');
    const broker = { signedEntry: { entry, signature }, entryDigest };
    return await saveAcceptedBrokerComputeChange({ ...input, prepareInTx: async (_tx, slots) => {
        const providers = slots.flatMap(slot => slot.entry ? [slot.entry] : []);
        return { providers: previous ? providers.map(current => current.id === id ? { ...terms.data.provider, state: current.state, broker } : current)
            : [...providers, { ...terms.data.provider, broker }], ...(previous && !previous.broker ? { clearKey: id } : {}) };
    }, settleInTx: previous ? async tx => {
        await endHomeProviderKeyRefusalInTx(tx, { provider: id, at: input.now });
        afterTx(tx, () => emitHostedPresetWake({ kind: 'lifecycle' }));
    } : undefined }, id, previous, Boolean(input.teamId));
}

type TeamStartPermissionActor = ComputeAdministrationInput<string> & Readonly<{ teamId: string; signal: AbortSignal }>;

export async function prepareTeamComputeStartPermissions(input: TeamStartPermissionActor
    & z.output<typeof TeamComputeStartPermissionPrepareInputV1Schema>) {
    if (readDeploymentCredentialCustody() !== 'broker') return refuseBroker(brokerUnavailable(), 503);
    const prepared = await inReadSnapshot(async tx => {
        const denied = await authorizeComputeAdministrationInTx(tx, input);
        if (denied) return refuse(denied);
        const slot = (await readSlotsInTx(tx, input)).find(slot => slot.id === input.providerId);
        const broker = slot?.entry?.broker;
        if (slot && (!slot.entry || (broker && (broker.withdrawn || broker.signedEntry.entry.accountId !== input.actorAccountId
            || !matchesSignedBrokerRentalTerms(slot.entry, broker.entryDigest))))) return refuse('team_forbidden');
        const recipients = await readTeamComputeStartRecipientsInTx(tx, input);
        return { ok: true as const, recipients, entryDigest: broker?.entryDigest };
    });
    if (!prepared.ok) return prepared;
    if (!prepared.recipients.size) return { ok: true as const, result: { recipients: [] } };
    const response = await submitPrivateBrokerRequestWithStatus(BROKER_TEAM_COMPUTE_PERMISSIONS_PATH, {
        kind: 'prepare', teamId: input.teamId, providerId: input.providerId, ownerAccountId: input.actorAccountId,
        accountIds: [...prepared.recipients.keys()],
        ...(prepared.entryDigest ? { entryDigest: prepared.entryDigest }
            : input.ownerSigningPublicKey ? { ownerSigningPublicKey: input.ownerSigningPublicKey } : {}),
    }, BrokerTeamComputePermissionPreparationResultV1Schema, input.signal);
    if (!response.body.ok) return refuseBroker(response.body, response.status);
    const pins = new Map(response.body.pins.map(({ accountId, ...prior }) => [accountId, prior]));
    const recipients = [...prepared.recipients].map(([accountId, signingPublicKey]) => ({
        accountId, signingPublicKey, ...pins.get(accountId),
    }));
    return { ok: true as const, result: { recipients } };
}

export async function enrollTeamComputeStartPermissions(input: TeamStartPermissionActor
    & z.output<typeof TeamComputeStartPermissionsInputV1Schema>) {
    if (readDeploymentCredentialCustody() !== 'broker') return refuseBroker(brokerUnavailable(), 503);
    const denied = await inReadSnapshot(async tx => {
        const refused = await authorizeComputeAdministrationInTx(tx, input);
        if (refused) return refused;
        const entry = (await readSlotsInTx(tx, input)).find(slot => slot.id === input.providerId)?.entry;
        if (!entry || entry.broker?.signedEntry.entry.accountId !== input.actorAccountId
            || !matchesSignedBrokerRentalTerms(entry, input.entryDigest)) return 'team_forbidden';
        return await canEnrollTeamComputeStartPermissionsInTx(tx, input, input.permissions) ? null : 'invalid_home_input';
    });
    if (denied) return refuse(denied);
    const response = await submitPrivateBrokerRequestWithStatus(BROKER_TEAM_COMPUTE_PERMISSIONS_PATH, {
        kind: 'enroll', teamId: input.teamId, providerId: input.providerId, ownerAccountId: input.actorAccountId,
        entryDigest: input.entryDigest, permissions: input.permissions,
    }, TeamComputeStartPermissionsResultV1Schema, input.signal);
    return response.body.ok ? { ok: true as const, result: response.body } : refuseBroker(response.body, response.status);
}

async function removeBrokerComputeProvider<Scope extends ComputeScope>(input: BrokerWrite<Scope> & HomeComputeProviderRemoveInputV1,
    previous: HomeComputeProviderV1 & Readonly<{ broker: NonNullable<HomeComputeProviderV1['broker']> }>) {
    if (!input.teamId && input.revision !== input.expectedRevision) return refuse('home_settings_revision_conflict');
    if (!input.teamId && isHomeComputeDeploymentLocked(process.env)) return refuse('home_compute_deployment_locked');
    const { withdrawal, abandonment, actorAccountId, providerId } = input;
    const { broker } = previous;
    if (broker.withdrawn ? !!withdrawal || !abandonment : !withdrawal || !!abandonment) return refuse('invalid_home_input');
    if (withdrawal) {
        if (withdrawal.request.accountId !== actorAccountId || withdrawal.request.entryDigest !== broker.entryDigest) return refuse('invalid_home_input');
        const result = await submitPrivateBrokerRequestWithStatus(BROKER_RENTAL_PROVIDER_WITHDRAW_PATH_V1, withdrawal, BrokerWithdrawalReceiptV1Schema, input.signal);
        if (!result.body.ok) return refuseBroker(result.body, result.status);
    } else if (abandonment) {
        const { request } = abandonment.press;
        const command = BrokerRentalAbandonmentV1Schema.safeParse(abandonment.input);
        if (request.requester.accountId !== actorAccountId || request.entries.length !== 1
            || request.entries[0]!.entryDigest !== broker.entryDigest || request.actionId !== DEPLOYMENT_BROKER_CREDENTIAL_WITHDRAW_ACTION_ID_V1
            || !command.success || command.data.command !== 'remove') {
            return refuse('invalid_home_input');
        }
        const result = await submitPrivateBrokerRequestWithStatus(BROKER_JOBS_PATH_V1, abandonment, BrokerJobSuccessV1Schema, input.signal);
        if (!result.body.ok) return refuseBroker(result.body, result.status);
    }
    return await saveAcceptedBrokerComputeChange({ ...input, prepareInTx: async (_tx, slots) => ({
        providers: slots.flatMap(({ id, entry }) => !entry ? [] : id !== providerId ? [entry] : withdrawal
            ? [{ ...entry, state: 'draining', broker: { ...broker, withdrawn: true } }] : []),
    }), settleInTx: withdrawal ? async tx => {
        afterTx(tx, () => emitHostedPresetWake({ kind: 'lifecycle' }));
    } : undefined }, providerId, previous, Boolean(input.teamId));
}

export async function removeHomeComputeProvider<Scope extends ComputeScope = undefined>(input: Write<HomeComputeProviderRemoveInputV1 & Readonly<{ signal?: AbortSignal }>, Scope>) {
    const localOnly = input.removeWithoutBrokerWithdrawal === true;
    if (!input.teamId || input.withdrawal) {
        const entry = await inReadSnapshot(async tx => {
            const denied = await authorizeComputeAdministrationInTx(tx, input);
            if (denied || localOnly) return denied;
            const slots = await readSlotsInTx(tx, input);
            if (input.teamId && readTeamRevision(slots) !== input.expectedRevision) return 'home_settings_revision_conflict' as const;
            return slots.find(slot => slot.id === input.providerId)?.entry;
        });
        if (typeof entry === 'string') return refuse(entry);
        if (entry?.broker && input.signal) return await removeBrokerComputeProvider({ ...input, signal: input.signal }, { ...entry, broker: entry.broker });
        if (entry?.broker) return refuse('invalid_home_input');
    }
    if (input.withdrawal || input.abandonment) return refuse('invalid_home_input');
    return await saveCompute({ ...input, prepareInTx: async (tx, slots) => {
        const slot = slots.find(slot => slot.id === input.providerId);
        if (!slot) return localOnly ? 'invalid_home_input' : 'home_compute_provider_not_found';
        if (Boolean(slot.entry?.broker) !== localOnly) return 'invalid_home_input';
        // Team ownership of a standing lease is resolved through its provider row.
        const remove = Boolean(input.teamId) || !localOnly;
        if (remove && await tx.hostedSandboxLease.count({ where: { provider: input.providerId,
            status: { in: [...STANDING_COMPUTE_LEASE_STATUSES] } } }) > 0) return 'home_compute_provider_has_machines';
        return { providers: slots.flatMap(slot => slot.entry && slot.id !== input.providerId ? [slot.entry] : []),
            ...(remove ? { remove: input.providerId } : {}) };
    } });
}

type ComputeMachinesList<Scope extends ComputeScope> = Scope extends string ? TeamComputeMachinesListResultV1 : HomeComputeMachinesListResultV1;

/** A page of computers with a standing provider lease, scoped to the provider's operator. */
export async function listHomeComputeMachines<Scope extends ComputeScope = undefined>(
    input: ComputeAdministrationActor<Scope> & Readonly<{ now?: Date; cursor?: string | null; limit?: number; includeRecovery?: true; includeInventory?: true; includeInventoryDeleteStatus?: true }>,
): Promise<Outcome<ComputeMachinesList<Scope>>> {
    const { teamId } = input;
    const queryKey = teamId ? `team-compute-machines:v1:${teamId}` : MACHINES_QUERY;
    const limit = input.limit ?? HOME_ACCOUNT_PAGE_LIMIT_DEFAULT_V1;
    const decoded = input.cursor ? decodeKeysetCursorV1(input.cursor, queryKey) : null;
    const before = decoded?.status === 'ok' ? readKeysetCursorIdV1(decoded.parts[0]) : null;
    if (input.cursor && !before) return refuse('invalid_home_cursor');
    return await inReadSnapshot(async (tx): Promise<Outcome<ComputeMachinesList<Scope>>> => {
        const denied = await authorizeComputeAdministrationInTx(tx, input);
        if (denied) return refuse(denied);
        const { sql, identifier } = storageSql();
        const teamProvider = teamProviderExistsSql(sql.sql`lease.${identifier('teamId')}`, sql.sql`lease.provider`);
        const scope = teamId ? sql.sql`lease.${identifier('teamId')} = ${teamId} AND ${teamProvider}` : sql.sql`NOT ${teamProvider}`;
        const includeStopped = teamId ? sql.empty : sql.sql`AND EXISTS (
            SELECT 1 FROM ${identifier('ManagedMachine')} machine
            WHERE machine.id = lease.${identifier('managedMachineId')}
                AND machine.desired = 'delete' AND machine.${identifier('desiredWhen')} = 'now'
                AND machine.allocation = 'bound' AND machine.${identifier('archivedAt')} IS NULL
        )`;
        const positions = await tx.$queryRaw<{ id: string }[]>(sql.sql`
            SELECT lease.id FROM ${identifier('HostedSandboxLease')} lease
            WHERE (lease.status IN ('reserved', 'running') OR (lease.status = 'hibernated' ${includeStopped}))
                ${before ? sql.sql`AND lease.id < ${before}` : sql.empty}
                AND ${scope}
            ORDER BY lease.id DESC LIMIT ${limit + 1}
        `);
        const rows = await tx.hostedSandboxLease.findMany({ where: { id: { in: positions.map(row => row.id) } },
            orderBy: { id: 'desc' }, select: { id: true, managedMachineId: true, accountId: true, teamId: true, provider: true, resourceTier: true,
                status: true, startedAt: true, createdAt: true, account: { select: ACCOUNT_DISPLAY_PROFILE_SELECT } } });
        const page = rows.slice(0, limit);
        const teamIds = teamId ? [] : [...new Set(page.flatMap(row => row.teamId === null ? [] : [row.teamId]))];
        const teams = teamIds.length > 0 ? await tx.team.findMany({
            where: { id: { in: teamIds } }, select: { id: true, name: true },
        }) : [];
        const teamNames = new Map(teams.map(team => [team.id, team.name]));
        const machines = new Map((await tx.managedMachine.findMany({ where: { id: { in: page.map(row => row.managedMachineId) } },
            select: { id: true, desired: true, creationState: true, allocation: true, presetId: true, launch: true, resource: true,
                recovery: input.includeRecovery === true } }))
            .map(row => [row.id, row]));
        const showsSupporters = page.some(row => row.account.supporterRing === true) && await isServerFeatureEnabledForHome('supporter', { tx });
        const teamUsage = teamId && page.length > 0 ? {
            byLease: await readTeamProviderMachineUsageInTx(tx, teamId, page, input.now ?? new Date()),
            rates: new Map((await readComputeProviderSlotsInTx(tx, { kind: 'team', teamId }))
                .map(slot => [slot.id, slot.entry?.standardHourUsd])),
        } : null;
        const items = page.map(row => {
            const machine = machines.get(row.managedMachineId);
            const status = machine?.desired === 'delete' ? 'deleting'
                : teamId && row.status === 'hibernated' ? 'stopped'
                : machine?.desired === 'stop' ? 'stopping' : row.status === 'reserved' ? 'starting' : 'running';
            const recovery = machine?.allocation === 'may-exist' && machine.recovery != null
                ? ManagedRecoveryHintV1Schema.safeParse(machine.recovery) : undefined;
            const common = { managedId: row.managedMachineId, accountId: row.accountId,
                ...(recovery?.success ? { recovery: recovery.data } : {}),
                profile: projectAccountDisplayProfileV1(row.account, showsSupporters), providerId: row.provider,
                size: hostedComputeSizeForTier(row.resourceTier), status,
                canStop: (status === 'starting' || status === 'running') && machine !== undefined && hasActiveBoundManagedLifecycle(machine),
                since: (row.startedAt ?? row.createdAt).getTime() };
            if (teamUsage) {
                const standardHoursThisMonth = (teamUsage.byLease.get(row.id) ?? 0) / SANDBOX_MILLICREDITS_PER_STANDARD_HOUR;
                const rate = teamUsage.rates.get(row.provider);
                return { ...common, standardHoursThisMonth, ...(rate === undefined ? {} : { estimatedCostUsd: standardHoursThisMonth * rate }) };
            }
            const teamName = row.teamId === null ? undefined : teamNames.get(row.teamId);
            return { ...common, ...(teamName === undefined ? {} : { teamName }) };
        });
        const inventory = input.includeInventory && !input.cursor ? await readHomeComputeInventoryInTx(tx, teamId, input.includeInventoryDeleteStatus) : undefined;
        return { ok: true, result: { items, ...(inventory ? { inventory } : {}), nextCursor: rows.length > limit
            ? encodeKeysetCursorV1({ queryKey, parts: [page.at(-1)!.id] }) : null } as ComputeMachinesList<Scope> };
    });
}

/** Use the ordinary computer control path, with the verified operator's provider scope. */
export async function controlComputeMachine(
    input: ComputeAdministrationActor & Readonly<{ managedId: string; intent: 'stop' | 'delete' }>,
): Promise<Outcome<Readonly<{ ok: true }>>> {
    const { actorAccountId, teamId, managedId, intent } = input;
    const found = await inReadSnapshot(async tx => {
        const denied = await authorizeComputeAdministrationInTx(tx, input);
        if (denied) return { denied } as const;
        if (!teamId) {
            const lease = await tx.hostedSandboxLease.findUnique({ where: { managedMachineId: managedId },
                select: { provider: true, teamId: true, status: true } });
            if (lease && await teamOwnsStandingComputeProviderInTx(tx, lease)) return null;
        }
        return await tx.managedMachine.findUnique({ where: { id: managedId },
            select: { homeId: true, custodianAccountId: true, intentRevision: true, desired: true } });
    });
    if (!found) return refuse('home_compute_machine_changed');
    if ('denied' in found) return refuse(found.denied);
    if (intent === 'stop' && found.desired === 'delete') return refuse('home_compute_machine_changed');
    const target = { homeId: found.homeId, managedId, when: 'now' as const, expectedRevision: found.intentRevision };
    const requestId = randomUUID();
    try {
        await admitManagedControl({ actorAccountId, custodianAccountId: found.custodianAccountId,
            ...(teamId ? { admittedTeamComputeOperator: teamId } : { admittedHomeOperator: true }),
            input: intent === 'delete'
                ? { action: 'machines.managed.delete', requestId, input: { ...target, intent, reviewedDependencies: true } }
                : { action: MANAGED_POWER_SET_ACTION_ID_V1, requestId, input: { ...target, intent } } });
    } catch (error) {
        if (error instanceof ManagedMachineError) return refuse('home_compute_machine_changed');
        throw error;
    }
    return { ok: true, result: { ok: true } };
}
