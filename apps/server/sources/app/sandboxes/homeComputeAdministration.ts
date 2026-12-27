import { randomUUID } from 'node:crypto';

import type { HomeComputeMachinesListResultV1, HomeComputeProvidersSetInputV1, HomeComputeReadV1, HomeGovernanceErrorCodeV1 } from '@happier-dev/protocol/home/governance';
import { HOME_ACCOUNT_PAGE_LIMIT_DEFAULT_V1 } from '@happier-dev/protocol/home/governance';
import { isJsonObject, StrictJsonValueSchema, type JsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import type { HomeComputeAccessV1, HomeComputeProviderV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import type { ProviderObservationV1 } from '@happier-dev/protocol/machines/managed/providerFactsV1';
import { MachineProvisionerObservationV1Schema } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { decodeKeysetCursorV1, encodeKeysetCursorV1, readKeysetCursorIdV1 } from '@happier-dev/protocol/pagination/keysetCursorV1';
import { SANDBOX_MILLICREDITS_PER_STANDARD_HOUR } from '@happier-dev/protocol/plans/accountPlanV1';
import { SERVER_CONFIG } from '@happier-dev/protocol/serverConfig/registry';
import { readServerConfigRaw } from '@happier-dev/protocol/serverConfig/serverConfigCodec';

import { ACCOUNT_DISPLAY_PROFILE_SELECT, projectAccountDisplayProfileV1 } from '@/app/account/profile/accountDisplayProfile';
import { emitHostedPresetWake } from '@/app/automations/automationScheduleWake';
import { isServerFeatureEnabledForHome } from '@/app/features/catalog/serverFeatureGate';
import { authorizeHomeGovernanceMutationInTx } from '@/app/home/governance/homeCapabilities';
import { COMPUTE_ROUTED_SETTING_KEYS, HomeSettingsMutationAbortError, setHomeSettingsInTx } from '@/app/home/settings/homeSettings';
import { admitManagedControl, hasActiveBoundManagedLifecycle } from '@/app/machines/managed/managedMutations';
import { ManagedMachineError, readManagedAdmissionState } from '@/app/machines/managed/managedRows';
import { openManagedMachineProviderEffectHost } from '@/app/workers/hostedMachineProviderEffectHost';
import { createHostedMachineAccountContext, createHostedMachineMaterializer, hostedMachineProvisionerTargets, readHostedMachineNetworkPolicy,
    readHostedMachineProvisionerTargetKey } from '@/app/workers/hostedMachineProvisionerTargets';
import { afterTx, inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { storageSql } from '@/storage/storageSql';

import { endHomeProviderKeyRefusalInTx, readHomeProviderRefusalInTx } from './homeComputeProviders';
import { readHomeComputeAccess, readHomeComputeDailySpendUsd, readHomeComputeProviderKeys, readHomeComputeProviders, resolveHomeComputerPlans } from './homeComputeSettings';
import { hostedComputeSizeForTier, readHomeProviderUsageInTx } from './sandboxLedger';

const ENTRIES = [SERVER_CONFIG.HAPPIER_COMPUTE_PROVIDERS, SERVER_CONFIG.HAPPIER_COMPUTE_PROVIDER_KEYS, SERVER_CONFIG.HAPPIER_COMPUTE_ACCESS,
    SERVER_CONFIG.HAPPIER_COMPUTE_DAILY_SPEND_USD] as const;
const [PROVIDERS, KEYS, ACCESS, DAILY_SPEND] = ENTRIES;
/** A lease a computer still belongs to, on or off. */
const KEPT_STATUSES = ['reserved', 'running', 'hibernated'];
const MACHINES_QUERY = 'home-compute-machines:v1';

type Refusal = Extract<HomeGovernanceErrorCodeV1, 'home_governance_forbidden' | 'home_settings_revision_conflict' | 'invalid_home_input'
    | `home_compute_${string}` | 'invalid_home_cursor'>;
type Outcome<T> = Readonly<{ ok: true; result: T }> | Readonly<{ ok: false; error: Refusal }>;
const refuse = (error: Refusal) => ({ ok: false as const, error });
/** The settings one request read, with their revision. */
export type HomeComputeSettingsRead = Readonly<{ env: NodeJS.ProcessEnv; revision: number }>;
type ProviderRef = HomeComputeProviderV1['provider'];
type Credential = Readonly<{ key: string; configuration?: Readonly<Record<string, string>> }>;

async function mayManageInTx(tx: Tx, actorAccountId: string): Promise<boolean> {
    return (await authorizeHomeGovernanceMutationInTx(tx, { actorAccountId, request: { operation: 'manage_home_settings' } })).status !== 'rejected';
}

function readTarget({ pluginId, localId }: ProviderRef) {
    const key = readHostedMachineProvisionerTargetKey(pluginId, localId);
    return key ? hostedMachineProvisionerTargets[key] : null;
}

async function describeProvider(ref: ProviderRef) {
    const target = readTarget(ref);
    if (!target) return null;
    const { PLUGIN, ACCOUNT_ID } = await target.load();
    const { title } = PLUGIN.manifest.contributes.machineProvisioners!.find(item => item.id === target.localId)!;
    return { provider: { pluginId: target.pluginId, localId: target.localId },
        name: typeof title === 'string' ? title : title?.fallback ?? target.localId,
        service: { pluginId: target.pluginId, localId: ACCOUNT_ID } };
}

async function listChoices(): Promise<HomeComputeReadV1['choices']> {
    // An alias points at the same target.
    const offered = [...new Set(Object.values(hostedMachineProvisionerTargets))].filter(target => target.sizes);
    const choices = await Promise.all(offered.map(describeProvider));
    return choices.flatMap(choice => choice ? [choice] : []).sort((left, right) => left.name.localeCompare(right.name));
}

export async function readHomeCompute(input: HomeComputeSettingsRead & Readonly<{ actorAccountId: string; now: Date }>): Promise<Outcome<HomeComputeReadV1>> {
    const entries = readHomeComputeProviders(input.env);
    const keys = readHomeComputeProviderKeys(input.env);
    const dailySpendUsd = readHomeComputeDailySpendUsd(input.env);
    const [choices, described] = await Promise.all([listChoices(), Promise.all(entries.map(entry => describeProvider(entry.provider)))]);
    return await inReadSnapshot(async (tx): Promise<Outcome<HomeComputeReadV1>> => {
        if (!await mayManageInTx(tx, input.actorAccountId)) return refuse('home_governance_forbidden');
        const ids = entries.map(entry => entry.id);
        const usage = await readHomeProviderUsageInTx(tx, ids, input.now);
        const stopped = new Map((await tx.hostedSandboxLease.groupBy({ by: ['provider'],
            where: { provider: { in: ids }, status: 'hibernated' }, _count: { _all: true } })).map(row => [row.provider, row._count._all]));
        const providers: HomeComputeReadV1['providers'] = [];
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
            providers.push({ entry, ...(provider ? { name: provider.name, service: provider.service } : {}),
                hasKey: Object.hasOwn(keys, entry.id), running: on, stopped: stopped.get(entry.id) ?? 0,
                standardHoursThisMonth: millicredits / SANDBOX_MILLICREDITS_PER_STANDARD_HOUR,
                ...(refusal && !refusal.isEnded ? { lastStart: { result: 'failed' as const, code: refusal.code, at: refusal.at } } : last ? { lastStart: { result: last.status === 'failed' ? 'failed' : 'started',
                    at: (last.startedAt ?? last.createdAt).getTime(), ...(code && code !== 'creation_canceled' ? { code } : {}) } } : {}) });
        }
        return { ok: true, result: { revision: input.revision, isDeploymentLocked: ENTRIES.some(entry => readServerConfigRaw(process.env, entry)),
            ...(dailySpendUsd === undefined ? {} : { dailySpendUsd }),
            providers, choices, access: readHomeComputeAccess(input.env), plansDecide: resolveHomeComputerPlans(input.env, input.now).plansDecide } };
    });
}

type SettingsChange = Readonly<{ providers?: readonly HomeComputeProviderV1[]; keys?: Readonly<Record<string, string>>;
    access?: HomeComputeAccessV1; dailySpendUsd?: number | null }>;

/** Every change goes through the Home settings owner: its rights, revision and audit. The answer is the new state. */
async function saveCompute(input: HomeComputeSettingsRead & Readonly<{ actorAccountId: string; now: Date; expectedRevision: number;
    prepareInTx: (tx: Tx) => Promise<SettingsChange | Refusal>; settleInTx?: (tx: Tx) => Promise<void>;
}>): Promise<Outcome<HomeComputeReadV1>> {
    let change: SettingsChange = {};
    const outcome = await inTx(async tx => {
        const prepared = await input.prepareInTx(tx);
        const saved = await setHomeSettingsInTx<Readonly<{ status: 'preparation_refused'; error: Refusal }>>(tx, {
            actorAccountId: input.actorAccountId, routedKeys: COMPUTE_ROUTED_SETTING_KEYS, basisRevision: input.revision,
            write: () => {
                if (ENTRIES.some(entry => readServerConfigRaw(process.env, entry))) return { status: 'preparation_refused', error: 'home_compute_deployment_locked' };
                if (typeof prepared === 'string') return { status: 'preparation_refused', error: prepared };
                change = prepared;
                return { expectedRevision: input.expectedRevision,
                    values: {
                        ...(change.providers ? { [PROVIDERS.key]: change.providers } : {}),
                        ...(change.access ? { [ACCESS.key]: change.access } : {}),
                        ...(change.dailySpendUsd === undefined ? {} : { [DAILY_SPEND.key]: change.dailySpendUsd }),
                    },
                    ...(change.keys ? { secrets: { [KEYS.key]: Object.keys(change.keys).length > 0
                        ? { replace: JSON.stringify(change.keys) } : { clear: true as const } } } : {}) };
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
        ...(change.keys ? { [KEYS.key]: JSON.stringify(change.keys) } : {}),
        ...(change.access ? { [ACCESS.key]: JSON.stringify(change.access) } : {}),
        ...(change.dailySpendUsd === undefined ? {} : { [DAILY_SPEND.key]: change.dailySpendUsd === null ? undefined : String(change.dailySpendUsd) }) } });
}

type Write<T> = HomeComputeSettingsRead & Readonly<{ actorAccountId: string; now: Date }> & T;

/** A new order, state or limits. Which providers are connected changes only by connecting and removing. */
export async function setHomeComputeProviders(input: Write<HomeComputeProvidersSetInputV1>) {
    return await saveCompute({ ...input, prepareInTx: async () => {
        if (input.providers === undefined) return { dailySpendUsd: input.dailySpendUsd };
        const current = new Map(readHomeComputeProviders(input.env).map(entry => [entry.id, entry.provider]));
        const isSameSet = input.providers.length === current.size && new Set(input.providers.map(entry => entry.id)).size === current.size
            && input.providers.every(({ id, provider }) => current.get(id)?.pluginId === provider.pluginId && current.get(id)?.localId === provider.localId);
        return isSameSet ? { providers: input.providers, dailySpendUsd: input.dailySpendUsd } : 'invalid_home_input';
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

type KeyWrite<T> = Write<T & Credential & Readonly<{ expectedRevision: number; signal: AbortSignal; fetch: typeof fetch }>>;

/** Someone without the right must not make this server ask a provider anything. */
async function mayManage(actorAccountId: string): Promise<boolean> {
    return await inReadSnapshot(tx => mayManageInTx(tx, actorAccountId));
}

export async function connectHomeComputeProvider(input: KeyWrite<Readonly<{ provider: ProviderRef }>>): Promise<Outcome<HomeComputeReadV1>> {
    if (!await mayManage(input.actorAccountId)) return refuse('home_governance_forbidden');
    const target = readTarget(input.provider);
    if (!target?.sizes) return refuse('home_compute_provider_not_found');
    const checked = await checkKey(input.provider, input, input);
    if (typeof checked === 'string') return refuse(checked);
    return await saveCompute({ ...input, prepareInTx: async () => {
        // Computers and their costs stay booked on an entry after it is removed, so an id is never used twice.
        const id = randomUUID();
        return { providers: [...readHomeComputeProviders(input.env), { id, provider: { pluginId: target.pluginId, localId: target.localId }, state: 'active' }],
            keys: { ...readHomeComputeProviderKeys(input.env), [id]: checked.secret } };
    } });
}

export async function replaceHomeComputeProviderKey(input: KeyWrite<Readonly<{ providerId: string }>>): Promise<Outcome<HomeComputeReadV1>> {
    if (!await mayManage(input.actorAccountId)) return refuse('home_governance_forbidden');
    const entry = readHomeComputeProviders(input.env).find(item => item.id === input.providerId);
    if (!entry) return refuse('home_compute_provider_not_found');
    const checked = await checkKey(entry.provider, input, input);
    if (typeof checked === 'string') return refuse(checked);
    // One present computer proves access. Only definitive absences indicate another account's key.
    const resources = (await inReadSnapshot(tx => tx.hostedSandboxLease.findMany({ where: { provider: entry.id, status: { in: KEPT_STATUSES },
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
        return { keys: { ...readHomeComputeProviderKeys(input.env), [entry.id]: checked.secret } };
    }, settleInTx: async tx => {
        await endHomeProviderKeyRefusalInTx(tx, { provider: entry.id, at: input.now });
        afterTx(tx, () => emitHostedPresetWake({ kind: 'lifecycle' }));
    } });
}

export async function removeHomeComputeProvider(input: Write<Readonly<{ expectedRevision: number; providerId: string }>>) {
    return await saveCompute({ ...input, prepareInTx: async tx => {
        const providers = readHomeComputeProviders(input.env);
        if (!providers.some(entry => entry.id === input.providerId)) return 'home_compute_provider_not_found';
        if (await tx.hostedSandboxLease.count({ where: { provider: input.providerId, status: { in: KEPT_STATUSES } } }) > 0) return 'home_compute_provider_has_machines';
        const { [input.providerId]: _removed, ...keys } = readHomeComputeProviderKeys(input.env);
        return { providers: providers.filter(entry => entry.id !== input.providerId), keys };
    } });
}

/** The computers this Home pays for that are on or starting, or that it still has to get deleted. */
export async function listHomeComputeMachines(input: Readonly<{ actorAccountId: string; cursor?: string | null; limit?: number }>):
    Promise<Outcome<HomeComputeMachinesListResultV1>> {
    const limit = input.limit ?? HOME_ACCOUNT_PAGE_LIMIT_DEFAULT_V1;
    const decoded = input.cursor ? decodeKeysetCursorV1(input.cursor, MACHINES_QUERY) : null;
    const before = decoded?.status === 'ok' ? readKeysetCursorIdV1(decoded.parts[0]) : null;
    if (input.cursor && !before) return refuse('invalid_home_cursor');
    return await inReadSnapshot(async (tx): Promise<Outcome<HomeComputeMachinesListResultV1>> => {
        if (!await mayManageInTx(tx, input.actorAccountId)) return refuse('home_governance_forbidden');
        const { sql, identifier } = storageSql();
        const positions = await tx.$queryRaw<{ id: string }[]>(sql.sql`
            SELECT lease.id FROM ${identifier('HostedSandboxLease')} lease
            WHERE (lease.status IN ('reserved', 'running') OR (
                lease.status = 'hibernated' AND EXISTS (
                    SELECT 1 FROM ${identifier('ManagedMachine')} machine
                    WHERE machine.id = lease.${identifier('managedMachineId')}
                        AND machine.desired = 'delete' AND machine.${identifier('desiredWhen')} = 'now'
                        AND machine.allocation = 'bound' AND machine.${identifier('archivedAt')} IS NULL
                )
            )) ${before ? sql.sql`AND lease.id < ${before}` : sql.empty}
            ORDER BY lease.id DESC LIMIT ${limit + 1}
        `);
        const rows = await tx.hostedSandboxLease.findMany({ where: { id: { in: positions.map(row => row.id) } },
            orderBy: { id: 'desc' }, select: { id: true, managedMachineId: true, accountId: true, teamId: true, provider: true, resourceTier: true,
                status: true, startedAt: true, createdAt: true, account: { select: ACCOUNT_DISPLAY_PROFILE_SELECT } } });
        const page = rows.slice(0, limit);
        const teamIds = [...new Set(page.flatMap(row => row.teamId === null ? [] : [row.teamId]))];
        const teams = teamIds.length > 0 ? await tx.team.findMany({
            where: { id: { in: teamIds } }, select: { id: true, name: true },
        }) : [];
        const teamNames = new Map(teams.map(team => [team.id, team.name]));
        const machines = new Map((await tx.managedMachine.findMany({ where: { id: { in: page.map(row => row.managedMachineId) } },
            select: { id: true, desired: true, creationState: true, allocation: true, presetId: true, launch: true, resource: true } }))
            .map(row => [row.id, row]));
        const showsSupporters = page.some(row => row.account.supporterRing === true) && await isServerFeatureEnabledForHome('supporter', { tx });
        return { ok: true, result: { items: page.map(row => {
            const teamName = row.teamId === null ? undefined : teamNames.get(row.teamId);
            const machine = machines.get(row.managedMachineId);
            const status = machine?.desired === 'delete' ? 'deleting' : machine?.desired === 'stop' ? 'stopping'
                : row.status === 'reserved' ? 'starting' : 'running';
            return { managedId: row.managedMachineId, accountId: row.accountId,
                profile: projectAccountDisplayProfileV1(row.account, showsSupporters), ...(teamName === undefined ? {} : { teamName }),
                providerId: row.provider, size: hostedComputeSizeForTier(row.resourceTier), status,
                canStop: (status === 'starting' || status === 'running') && machine !== undefined && hasActiveBoundManagedLifecycle(machine),
                since: (row.startedAt ?? row.createdAt).getTime() };
        }), nextCursor: rows.length > limit ? encodeKeysetCursorV1({ queryKey: MACHINES_QUERY, parts: [page.at(-1)!.id] }) : null } };
    });
}

/** Stops one computer as its person would: the files stay, and they can start it again. */
export async function stopHomeComputeMachine(input: Readonly<{ actorAccountId: string; managedId: string }>): Promise<Outcome<Readonly<{ ok: true }>>> {
    const found = await inReadSnapshot(async tx => await mayManageInTx(tx, input.actorAccountId)
        ? await tx.managedMachine.findUnique({ where: { id: input.managedId }, select: { homeId: true, custodianAccountId: true, intentRevision: true } }) : 'forbidden' as const);
    if (found === 'forbidden') return refuse('home_governance_forbidden');
    if (!found) return refuse('home_compute_machine_changed');
    try {
        await admitManagedControl({ actorAccountId: input.actorAccountId, custodianAccountId: found.custodianAccountId, admittedHomeOperator: true,
            input: { action: 'machines.managed.power.set', requestId: randomUUID(), input: { homeId: found.homeId, managedId: input.managedId,
                intent: 'stop', when: 'now', expectedRevision: found.intentRevision } } });
    } catch (error) {
        if (error instanceof ManagedMachineError) return refuse('home_compute_machine_changed');
        throw error;
    }
    return { ok: true, result: { ok: true } };
}
