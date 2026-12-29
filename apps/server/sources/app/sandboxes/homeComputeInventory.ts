import { armDeadlineTimer } from '@happier-dev/protocol/common/deadlineTimer';
import { HomeComputeConnectionInventoryV1Schema, type HomeComputeConnectionInventoryV1 } from '@happier-dev/protocol/home/governance';
import type { ManagedInventoryDeleteInputV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import type { HomeComputeProviderV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';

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

import { readComputeProviderSlotsInTx, readHomeComputeProviderSlots, readTeamComputeProviderSlotsInTx,
    STANDING_COMPUTE_LEASE_STATUSES } from './homeComputeProviderStorage';
import { openHomeComputeConnectionKeyInTx } from './homeComputeProviders';
import { managedMachineExpectingProviderResource } from './sandboxLedger';

export const HOME_COMPUTE_INVENTORY_PERIOD_MS = 60 * 60_000;

type Connection = Readonly<{ entry: HomeComputeProviderV1; teamId: string | null }>;
type Item = HomeComputeConnectionInventoryV1['items'][number];
type Slots = ReturnType<typeof readHomeComputeProviderSlots>;

function activeConnections(slots: Slots, teamId: string | null): Connection[] {
    return slots.flatMap(({ entry, hasKey }) => entry?.state === 'active' && hasKey ? [{ entry, teamId }] : []);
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
        const parsed = HomeComputeConnectionInventoryV1Schema.safeParse(JSON.parse(value));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

async function removeCachedInventoryItemInTx(tx: Tx, key: string, nativeId: string): Promise<void> {
    const cached = await tx.simpleCache.findUnique({ where: { key }, select: { value: true } });
    const inventory = parseInventory(cached?.value);
    if (!inventory) return;
    const items = inventory.items.filter(item => item.nativeId !== nativeId);
    if (items.length === inventory.items.length) return;
    await tx.simpleCache.update({ where: { key }, data: { value: JSON.stringify({ ...inventory, items }) } });
}

export async function readHomeComputeInventoryInTx(tx: Tx, teamId: string | undefined): Promise<HomeComputeConnectionInventoryV1[]> {
    const homeId = await readCurrentServerIdentityId(process.env);
    if (!homeId) return [];
    const scope = teamId ? { kind: 'team' as const, teamId } : { kind: 'home' as const, env: await readHomeEffectiveEnv({ tx }) };
    const connections = activeConnections(await readComputeProviderSlotsInTx(tx, scope), teamId ?? null);
    const keys = (await Promise.all(connections.map(async connection =>
        await resolveInventoryProvider(connection) ? { key: cacheKey(homeId, connection), providerId: connection.entry.id } : null
    ))).flatMap(connection => connection ? [connection] : []);
    if (!keys.length) return [];
    const rows = new Map((await tx.simpleCache.findMany({
        where: { key: { in: keys.map(({ key }) => key) } }, select: { key: true, value: true },
    })).map(({ key, value }) => [key, value]));
    return keys.map(({ key, providerId }) => parseInventory(rows.get(key)) ?? { providerId, status: 'pending', lastCheckedAt: null, items: [] });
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

export async function deleteHomeComputeInventoryResource(
    input: ManagedInventoryDeleteInputV1,
    options: Readonly<{ actorAccountId: string; env: NodeJS.ProcessEnv; fetch: typeof fetch; signal: AbortSignal }>,
) {
    const { homeId, providerInventory: { teamId, providerId, nativeId, managedId } } = input;
    const opened = await inReadSnapshot(async tx => {
        const scope = teamId ? { kind: 'team' as const, teamId } : { kind: 'home' as const, env: options.env };
        const connection = activeConnections(await readComputeProviderSlotsInTx(tx, scope), teamId ?? null)
            .find(({ entry }) => entry.id === providerId);
        if (!connection) return null;
        const client = await resolveInventoryProvider(connection);
        if (!client) return null;
        const secret = await openHomeComputeConnectionKeyInTx(tx, { provider: providerId, teamId: connection.teamId }, options);
        return secret ? { connection, client, secret } : null;
    });
    if (!opened) return { ok: false as const, code: 'inventory_connection_unavailable' as const };
    const scope = { homeId, connectionId: providerId };
    let refusal: 'inventory_resource_missing' | 'inventory_resource_recorded' | undefined;
    try {
        const readStartedAt = new Date();
        const native = await openInventoryClient(opened.client, opened.secret, providerId, options.fetch, options.signal)
            .inspect(scope, { nativeId, managedId });
        if (native.kind === 'mismatch') return { ok: false as const, code: 'inventory_ownership_mismatch' as const };
        if (native.kind === 'missing') {
            refusal = 'inventory_resource_missing';
        } else if (!(await filterUnrecordedPage(providerId, [{ nativeId, managedId }], readStartedAt)).length) {
            refusal = 'inventory_resource_recorded';
        } else {
            await native.remove();
        }
    } catch {
        return { ok: false as const, code: 'provider_unavailable' as const };
    }
    await inTx(async tx => {
        await removeCachedInventoryItemInTx(tx, cacheKey(homeId, opened.connection), nativeId);
        if (!refusal) await recordManagedInfrastructureActionInTx(tx, managedId, 'delete', options.actorAccountId);
    }, { isolationLevel: 'Serializable' }).catch(() => {
        warn({ module: 'home-compute-inventory' }, 'Could not save provider inventory Delete changes');
    });
    if (refusal) return { ok: false as const, code: refusal };
    return { ok: true as const, kind: 'provider-inventory-deleted' as const };
}

type Pass = Readonly<{ homeId: string; now: number; fetch: typeof fetch; signal: AbortSignal }>;

export async function runHomeComputeInventoryPass(input: Pass): Promise<number> {
    const { homeId, now } = input;
    const nextAt = now + HOME_COMPUTE_INVENTORY_PERIOD_MS;
    const { env, connections } = await inReadSnapshot(async tx => {
        const env = await readHomeEffectiveEnv({ tx });
        const teams = await readTeamComputeProviderSlotsInTx(tx);
        return { env, connections: [...activeConnections(readHomeComputeProviderSlots(env), null),
            ...[...teams].flatMap(([teamId, slots]) => activeConnections(slots, teamId))] };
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
            let inventory: HomeComputeConnectionInventoryV1 | undefined;
            try {
                const secret = await inReadSnapshot(tx => openHomeComputeConnectionKeyInTx(tx, { provider: providerId, teamId: connection.teamId }, { env }));
                if (!secret) throw new Error('credential_unavailable');
                const inventoryClient = openInventoryClient(client, secret, providerId, input.fetch, signal);
                const found = new Map<string, Item>();
                let readStartedAt = new Date();
                for await (const page of inventoryClient.pages({ homeId, connectionId: providerId })) {
                    signal.throwIfAborted();
                    for (const item of await filterUnrecordedPage(providerId, page, readStartedAt)) found.set(item.nativeId, item);
                    readStartedAt = new Date();
                }
                inventory = { providerId, status: 'checked', lastCheckedAt: Date.now(), items: [...found.values()] };
            } catch {
                if (signal.aborted) break;
            }
            await inTx(async tx => {
                if (signal.aborted || !await claim.isHeldInTx(tx)) return;
                const previous = inventory ? null : parseInventory((await tx.simpleCache.findUnique({ where: { key }, select: { value: true } }))?.value);
                const value = JSON.stringify(inventory ?? { providerId, status: 'unavailable',
                    lastCheckedAt: previous?.lastCheckedAt ?? null, items: previous?.items ?? [] });
                await tx.simpleCache.upsert({ where: { key }, create: { key, value }, update: { value } });
            });
        }
    } finally {
        disarm();
    }
    return claim.expiresAtMs;
}
