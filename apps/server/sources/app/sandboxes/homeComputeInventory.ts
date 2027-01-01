import { armDeadlineTimer } from '@happier-dev/protocol/common/deadlineTimer';
import { HomeComputeConnectionInventoryV1Schema, HomeComputeInventoryItemV1Schema, type HomeComputeConnectionInventoryV1 } from '@happier-dev/protocol/home/governance';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { MachineProvisionerInventoryDeletionV1Schema, type MachineProvisionerInventoryDeleteResultV1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import * as z from 'zod/mini';
import { ManagedInventoryDeleteRefusalCodeV1Schema, type ManagedInventoryDeleteRequestV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import type { HomeComputeProviderV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';

import { BROKER_RENTAL_HOME_PATH_V1, BrokerRentalInventoryReadSuccessV1Schema,
    BrokerRentalInventoryDeleteSuccessV1Schema } from '@/app/deployments/privateBroker/privateBrokerRentalWire';
import { submitPrivateBrokerRequest } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import { reportUnmatchedProviderComputerNotice } from '@/app/activity/managedComputerNoticeEpisodes';
import { readHomeEffectiveEnv } from '@/app/features/catalog/serverFeatureGate';
import { recordManagedInfrastructureActionInTx } from '@/app/home/audit/homeAdministrationEvents';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { createManagedMachineProviderEffectContext } from '@/app/workers/hostedMachineProviderEffectHost';
import { createHostedMachineMaterializer, hostedMachineProvisionerTargets, readHostedMachineNetworkPolicy,
    readHostedMachineProvisionerTargetKey } from '@/app/workers/hostedMachineProvisionerTargets';
import { db } from '@/storage/db';
import { acquireGlobalLock, readGlobalLockExpiryMs } from '@/storage/globalLock';
import { inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { warn } from '@/utils/logging/log';

import { readComputeNoticeRecipients } from './computeNotices';
import { readComputeProviderSlotsInTx, readHomeComputeProviderSlots, readTeamComputeProviderSlotsInTx,
    STANDING_COMPUTE_LEASE_STATUSES } from './homeComputeProviderStorage';
import { openHomeComputeConnectionKeyInTx } from './homeComputeProviders';
import { managedMachineExpectingProviderResource } from './sandboxLedger';

export const HOME_COMPUTE_INVENTORY_PERIOD_MS = 60 * 60_000;

type Connection = Readonly<{ entry: HomeComputeProviderV1; teamId: string | null }>;
const cachedInventorySchema = z.extend(HomeComputeConnectionInventoryV1Schema, {
    items: z.array(z.extend(HomeComputeInventoryItemV1Schema, {
        deletion: z.optional(MachineProvisionerInventoryDeletionV1Schema),
    })),
});
type Inventory = z.infer<typeof cachedInventorySchema>;
type Item = Inventory['items'][number];
type Pending = Extract<NonNullable<Item['deletion']>, { kind: 'pending' }>;
const brokerOperationId = z.uuid();

const matchesItem = (left: Item, right: Item) => left.nativeId === right.nativeId && left.managedId === right.managedId;
const matchesOperation = (left: Item, right: Item) => matchesItem(left, right) && left.deletion?.kind === 'pending'
    && right.deletion?.kind === 'pending' && sameStrictJsonValue(left.deletion.operation, right.deletion.operation);
type Slots = ReturnType<typeof readHomeComputeProviderSlots>;

function inventoryConnections(slots: Slots, teamId: string | null): Connection[] {
    return slots.flatMap(({ entry, hasKey }) => entry && hasKey ? [{ entry, teamId }] : []);
}

async function resolveInventoryProvider(connection: Connection) {
    const { pluginId, localId } = connection.entry.provider;
    const targetKey = readHostedMachineProvisionerTargetKey(pluginId, localId);
    if (!targetKey) return null;
    const target = hostedMachineProvisionerTargets[targetKey];
    const provider = await target.load();
    const openInventory = provider.openHostedComputeInventory;
    return openInventory ? { target, provider, openInventory } : null;
}

function cacheKey(homeId: string, { teamId, entry }: Connection) {
    return `home-compute-inventory:${JSON.stringify([homeId, teamId, entry.id])}`;
}

function parseInventory(value: string | undefined) {
    if (value === undefined) return null;
    try {
        const parsed = cachedInventorySchema.safeParse(JSON.parse(value));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

async function readInventory(key: string, reader: Pick<Tx, 'simpleCache'> = db) {
    return parseInventory((await reader.simpleCache.findUnique({ where: { key }, select: { value: true } }))?.value);
}

export async function readHomeComputeInventoryInTx(
    tx: Tx, teamId: string | undefined, includeDeleteStatus?: true,
): Promise<HomeComputeConnectionInventoryV1[]> {
    const homeId = await readCurrentServerIdentityId(process.env);
    if (!homeId) return [];
    const scope = teamId ? { kind: 'team' as const, teamId } : { kind: 'home' as const, env: await readHomeEffectiveEnv({ tx }) };
    const connections = inventoryConnections(await readComputeProviderSlotsInTx(tx, scope), teamId ?? null);
    const keys = (await Promise.all(connections.map(async connection =>
        await resolveInventoryProvider(connection) ? { key: cacheKey(homeId, connection), providerId: connection.entry.id } : null
    ))).flatMap(connection => connection ? [connection] : []);
    if (!keys.length) return [];
    const rows = new Map((await tx.simpleCache.findMany({
        where: { key: { in: keys.map(({ key }) => key) } }, select: { key: true, value: true },
    })).map(({ key, value }) => [key, value]));
    return keys.map(({ key, providerId }) => {
        const inventory = parseInventory(rows.get(key));
        if (!inventory) return { providerId, status: 'pending', lastCheckedAt: null, items: [] };
        return { ...inventory, items: inventory.items.map(({ deletion, ...item }) => includeDeleteStatus && deletion
            ? { ...item, deletion: deletion.kind === 'pending' ? 'pending' : deletion.code }
            : item) };
    });
}

/**
 * Reservations precede the create request, including requests whose response is lost.
 * A native response can still show a computer whose deletion settled while the read was in flight.
 * Only terminal records last updated before that read can be treated as leftover.
 */
async function filterUnrecordedPage(providerId: string, page: readonly Item[], readStartedAt: Date): Promise<Item[]> {
    if (!page.length) return [];
    return await inReadSnapshot(async tx => {
        const managedIds = [...new Set(page.map(({ managedId }) => managedId))];
        const recentlyChanged = { updatedAt: { gte: readStartedAt } };
        const machines = new Set((await tx.managedMachine.findMany({
            where: { id: { in: managedIds }, OR: [managedMachineExpectingProviderResource, recentlyChanged] },
            select: { id: true },
        })).map(({ id }) => id));
        const leases = await tx.hostedSandboxLease.findMany({
            where: { OR: [{ managedMachineId: { in: managedIds } },
                { provider: providerId, providerResourceId: { in: page.map(({ nativeId }) => nativeId) } }],
                AND: [{ OR: [{ status: { in: [...STANDING_COMPUTE_LEASE_STATUSES] } }, recentlyChanged] }],
            },
            select: { managedMachineId: true, providerResourceId: true },
        });
        const nativeIds = new Set(leases.map(({ providerResourceId }) => providerResourceId));
        for (const { managedMachineId } of leases) machines.add(managedMachineId);
        return page.filter(({ managedId, nativeId }) => !machines.has(managedId) && !nativeIds.has(nativeId));
    });
}

function openInventoryClient(
    client: NonNullable<Awaited<ReturnType<typeof resolveInventoryProvider>>>,
    secret: NonNullable<Awaited<ReturnType<typeof openHomeComputeConnectionKeyInTx>>>,
    resourceId: string, fetch: typeof globalThis.fetch, signal: AbortSignal,
) {
    const { target, provider, openInventory } = client;
    const context = createManagedMachineProviderEffectContext({
        ...readHostedMachineNetworkPolicy(target, provider.PLUGIN), pluginId: target.pluginId, localId: target.localId,
        signal, fetch,
        materialize: (purpose, request, options) => createHostedMachineMaterializer(target, provider, secret, context,
            { resourceId, resourceRevision: 1 })(purpose, request, options),
    });
    return openInventory(context);
}

async function readBrokerInventory(
    { entry, teamId }: Connection, scope: { homeId: string }, previous: Inventory | undefined,
    env: NodeJS.ProcessEnv, signal: AbortSignal,
) {
    const pending = new Map<string, Item>();
    for (const item of previous?.items ?? []) {
        const operation = item.deletion?.kind === 'pending' && brokerOperationId.safeParse(item.deletion.operation);
        if (operation && operation.success) pending.set(operation.data, item);
    }
    const result = await submitPrivateBrokerRequest(BROKER_RENTAL_HOME_PATH_V1, {
        command: 'inventory', homeId: scope.homeId, providerId: entry.id, ...(teamId ? { teamId } : {}),
        entryDigest: entry.broker?.entryDigest, ...(pending.size ? { pending: [...pending.keys()] } : {}),
    }, BrokerRentalInventoryReadSuccessV1Schema, signal, env);
    if (!result.ok) throw new Error(result.errorCode);
    return { ...result, pending };
}

async function openLocalInventory(
    { entry, teamId }: Connection, client: NonNullable<Awaited<ReturnType<typeof resolveInventoryProvider>>>,
    env: NodeJS.ProcessEnv, fetch: typeof globalThis.fetch, signal: AbortSignal,
) {
    const secret = await inReadSnapshot(tx => openHomeComputeConnectionKeyInTx(tx, { provider: entry.id, teamId }, { env }));
    if (!secret) throw new Error('credential_unavailable');
    return openInventoryClient(client, secret, entry.id, fetch, signal);
}

async function reconcileInventoryDelete(client: ReturnType<typeof openInventoryClient>, deletion: Pending) {
    // A provider with an asynchronous delete owns observation of its operation.
    return await client.reconcileDestroy?.(deletion.operation) ?? deletion;
}

export async function deleteHomeComputeInventoryResource(
    { brokerJob, ...input }: ManagedInventoryDeleteRequestV1,
    options: Readonly<{ actorAccountId: string; env: NodeJS.ProcessEnv; fetch: typeof fetch; signal: AbortSignal }>,
) {
    const { homeId, providerInventory: { teamId, providerId, nativeId, managedId } } = input;
    const opened = await inReadSnapshot(async tx => {
        const scope = teamId ? { kind: 'team' as const, teamId } : { kind: 'home' as const, env: options.env };
        const connection = inventoryConnections(await readComputeProviderSlotsInTx(tx, scope), teamId ?? null)
            .find(({ entry }) => entry.id === providerId);
        if (!connection) return null;
        if (connection.entry.broker) return { connection, broker: connection.entry.broker };
        const client = await resolveInventoryProvider(connection);
        if (!client) return null;
        const secret = await openHomeComputeConnectionKeyInTx(tx, { provider: providerId, teamId: connection.teamId }, options);
        return secret ? { connection, client, secret } : null;
    });
    if (!opened) return { ok: false as const, code: 'inventory_connection_unavailable' as const };
    const scope = { homeId, connectionId: providerId };
    const key = cacheKey(homeId, opened.connection);
    const item = { nativeId, managedId };
    const cached = (await readInventory(key))?.items.find(candidate => matchesItem(candidate, item));
    const pending = cached?.deletion?.kind === 'pending' ? cached.deletion : undefined;
    let refusal: 'inventory_resource_missing' | 'inventory_resource_recorded' | undefined;
    let result: MachineProvisionerInventoryDeleteResultV1 = { kind: 'gone' };
    try {
        if (opened.broker) {
            const request = brokerJob?.press.request;
            if (!request || request.requester.accountId !== options.actorAccountId
                || request.entries.length !== 1 || request.entries[0]!.entryDigest !== opened.broker.entryDigest
                || !sameStrictJsonValue(brokerJob.input, input)) return { ok: false as const, code: 'permission_denied' as const };
            if (!(await filterUnrecordedPage(providerId, [item], new Date())).length) {
                return { ok: false as const, code: 'inventory_resource_recorded' as const };
            }
            if (pending) return { ok: false as const, code: 'inventory_delete_pending' as const };
            const answer = await submitPrivateBrokerRequest(BROKER_RENTAL_HOME_PATH_V1,
                { command: 'inventory-delete', job: brokerJob }, BrokerRentalInventoryDeleteSuccessV1Schema, options.signal, options.env);
            if (answer.ok) {
                result = answer.deletion;
            } else if (answer.errorCode === 'inventory_resource_missing') {
                refusal = answer.errorCode;
            } else {
                const code = ManagedInventoryDeleteRefusalCodeV1Schema.safeParse(answer.errorCode);
                return { ok: false as const, code: code.success ? code.data : 'provider_unavailable' as const };
            }
        } else {
            if (brokerJob) return { ok: false as const, code: 'permission_denied' as const };
            const client = openInventoryClient(opened.client, opened.secret, providerId, options.fetch, options.signal);
            if (pending) {
                result = await reconcileInventoryDelete(client, pending);
            } else {
                const readStartedAt = new Date();
                const native = await client.inspect(scope, item);
                if (native.kind === 'mismatch') return { ok: false as const, code: 'inventory_ownership_mismatch' as const };
                if (native.kind === 'missing') {
                    refusal = 'inventory_resource_missing';
                } else if (!(await filterUnrecordedPage(providerId, [item], readStartedAt)).length) {
                    refusal = 'inventory_resource_recorded';
                } else {
                    result = await native.remove();
                }
            }
        }
    } catch {
        return { ok: false as const, code: 'provider_unavailable' as const };
    }
    if (!pending || result.kind !== 'pending') {
        await inTx(async tx => {
            const inventory = await readInventory(key, tx);
            const current = inventory?.items.find(candidate => matchesItem(candidate, item));
            if (pending && (!cached || !current || !matchesOperation(cached, current))) return;

            const remaining = result.kind === 'gone' ? null : { ...item, deletion: result };
            if (current && remaining && matchesOperation(current, remaining)) return;

            const items = (inventory?.items ?? []).filter(candidate => !matchesItem(candidate, item));
            if (remaining) items.push(remaining);
            if (current || remaining) {
                const value = JSON.stringify({ providerId, status: 'pending', lastCheckedAt: null, ...inventory, items });
                await tx.simpleCache.upsert({ where: { key }, create: { key, value }, update: { value } });
            }
            if (!pending && !refusal && result.kind !== 'blocked' && (!opened.broker || current)) {
                await recordManagedInfrastructureActionInTx(tx, managedId, 'delete', options.actorAccountId);
            }
        }, { isolationLevel: 'Serializable' }).catch(() => {
            warn({ module: 'home-compute-inventory' }, 'Could not save provider inventory Delete changes');
        });
    }
    if (refusal) return { ok: false as const, code: refusal };
    if (result.kind === 'pending') return { ok: false as const, code: 'inventory_delete_pending' as const };
    if (result.kind === 'blocked') return { ok: false as const, code: result.code };
    return { ok: true as const, kind: 'provider-inventory-deleted' as const };
}

type Pass = Readonly<{ homeId: string; now: number; fetch: typeof fetch; signal: AbortSignal }>;

export async function runHomeComputeInventoryPass(input: Pass): Promise<number> {
    const { homeId, now } = input;
    const nextAt = now + HOME_COMPUTE_INVENTORY_PERIOD_MS;
    const { env, connections } = await inReadSnapshot(async tx => {
        const env = await readHomeEffectiveEnv({ tx });
        const teams = await readTeamComputeProviderSlotsInTx(tx);
        return { env, connections: [...inventoryConnections(readHomeComputeProviderSlots(env), null),
            ...[...teams].flatMap(([teamId, slots]) => inventoryConnections(slots, teamId))] };
    });
    const supported = (await Promise.all(connections.map(async connection => {
        const client = await resolveInventoryProvider(connection);
        return client ? [{ connection, ...client }] : [];
    }))).flat();
    if (!supported.length || input.signal.aborted) return nextAt;

    // One claim for the existing worker's hourly inventory, shared across replicas.
    const lockKey = `home-compute-inventory:${homeId}`;
    const currentExpiry = await readGlobalLockExpiryMs(lockKey);
    if (currentExpiry !== null && currentExpiry > now) return currentExpiry;
    const claim = await acquireGlobalLock({ key: lockKey, ttlMs: HOME_COMPUTE_INVENTORY_PERIOD_MS, now: new Date(now) });
    if (!claim) return (await readGlobalLockExpiryMs(lockKey)) ?? nextAt;
    const deadline = new AbortController();
    const disarm = armDeadlineTimer(claim.expiresAtMs, () => deadline.abort(), { unref: true });
    const signal = AbortSignal.any([input.signal, deadline.signal]);
    try {
        for (const { connection, ...client } of supported) {
            if (signal.aborted) break;
            const { id: providerId } = connection.entry;
            const key = cacheKey(homeId, connection);
            const previous = await readInventory(key);
            const observed = new Map<string, { before: Item; result: MachineProvisionerInventoryDeleteResultV1 }>();
            let inventory: Inventory | undefined;
            try {
                const scope = { homeId, connectionId: providerId };
                const found = new Map<string, Item>();
                let readStartedAt = new Date();
                if (connection.entry.broker) {
                    const answer = await readBrokerInventory(connection, scope, previous, env, signal);
                    for (const { operation, deletion } of answer.settled) {
                        const before = answer.pending.get(operation);
                        if (before) observed.set(before.nativeId, { before, result: deletion });
                    }
                    for (const page of answer.pages) {
                        signal.throwIfAborted();
                        for (const item of await filterUnrecordedPage(providerId, page, readStartedAt)) found.set(item.nativeId, item);
                    }
                } else {
                    const inventoryClient = await openLocalInventory(connection, client, env, input.fetch, signal);
                    for (const before of previous?.items ?? []) {
                        if (before.deletion?.kind !== 'pending') continue;
                        signal.throwIfAborted();
                        const pending = before.deletion;
                        const result = await reconcileInventoryDelete(inventoryClient, pending).catch(() => pending);
                        if (result.kind !== 'pending') observed.set(before.nativeId, { before, result });
                    }
                    readStartedAt = new Date();
                    for await (const page of inventoryClient.pages(scope)) {
                        signal.throwIfAborted();
                        for (const item of await filterUnrecordedPage(providerId, page, readStartedAt)) found.set(item.nativeId, item);
                        readStartedAt = new Date();
                    }
                }
                inventory = { providerId, status: 'checked', lastCheckedAt: Date.now(), items: [...found.values()] };
            } catch {
                if (signal.aborted) break;
            }
            const phase = await inTx(async tx => {
                if (signal.aborted || !await claim.isHeldInTx(tx)) return;
                const current = await readInventory(key, tx);
                const next = inventory ?? { providerId, status: 'unavailable', lastCheckedAt: current?.lastCheckedAt ?? null, items: current?.items ?? [] };
                const items = new Map(next.items.map(item => [item.nativeId, item]));
                const currentById = new Map(current?.items.map(item => [item.nativeId, item]));
                // An explicit Delete may settle while the provider pages are being read.
                for (const before of previous?.items ?? []) {
                    const latest = currentById.get(before.nativeId);
                    if (!latest && items.get(before.nativeId)?.managedId === before.managedId) items.delete(before.nativeId);
                }
                for (const item of current?.items ?? []) {
                    if (!item.deletion) continue;
                    const observation = observed.get(item.nativeId);
                    if (observation && matchesOperation(item, observation.before)) {
                        if (observation.result.kind === 'gone') items.delete(item.nativeId);
                        else items.set(item.nativeId, { ...item, deletion: observation.result });
                    } else if (item.deletion.kind === 'pending' || items.has(item.nativeId)) {
                        items.set(item.nativeId, item);
                    }
                }
                const savedItems = [...items.values()];
                const value = JSON.stringify({ ...next, items: savedItems });
                await tx.simpleCache.upsert({ where: { key }, create: { key, value }, update: { value } });
                if (!inventory) return;
                if (savedItems.some(item => item.deletion?.kind !== 'pending')) return 'open' as const;
                if (!savedItems.length) return 'recovered' as const;
            }, { isolationLevel: 'Serializable' });
            if (phase) {
                const teamId = connection.teamId ?? undefined;
                const failed = () => warn({ module: 'home-compute-inventory' }, 'Could not deliver a provider inventory notice');
                const recipients = await readComputeNoticeRecipients(teamId).catch(() => { failed(); return []; });
                for (const recipientAccountId of recipients) {
                    await reportUnmatchedProviderComputerNotice({ recipientAccountId, connectionId: providerId,
                        provider: connection.entry.provider, serverId: homeId, ...(teamId ? { teamId } : {}), phase }).catch(failed);
                }
            }
        }
    } finally {
        disarm();
    }
    return claim.expiresAtMs;
}
