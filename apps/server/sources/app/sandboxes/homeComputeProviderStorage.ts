import { z } from 'zod/mini';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { computeBrokerEntryDigestV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { BrokerHomeComputeTermsV1Schema, HomeComputeProviderV1Schema, type HomeComputeProviderV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';

import { decryptString, encryptString } from '@/modules/encrypt';
import type { Tx } from '@/storage/inTx';
import { storageSql } from '@/storage/storageSql';

import { isHappierCloudCredentialDeployment } from '@/app/serverUrls/effectiveServerUrls';
import { readHomeComputeProviderKeys, readHomeComputeProviders } from './homeComputeSettings';

export const STANDING_COMPUTE_LEASE_STATUSES = ['reserved', 'running', 'hibernated'] as const;

export type ComputeProviderOwner = Readonly<{ kind: 'home'; env: NodeJS.ProcessEnv }> | Readonly<{ kind: 'team'; teamId: string }>;
type ProviderLease = Readonly<{ provider: string; teamId: string | null }>;

export const BROKER_RENTAL_LEASE_KIND = 'broker-rental';
export const HostedComputeRenewalRefusalSchema = z.strictObject({
    code: z.enum(['insufficient_credits', 'spend_limit_reached']),
    heldUntil: z.int().check(z.nonnegative()),
});

const brokerRentalLeaseResource = z.object({
    kind: z.literal(BROKER_RENTAL_LEASE_KIND), homeId: z.string(), entryDigest: z.optional(z.string()),
    start: z.optional(z.object({ operationId: z.uuid(), entryIndex: z.int().check(z.nonnegative()) })),
    wakeOperationId: z.optional(z.uuid()),
    renewalRefusal: z.optional(HostedComputeRenewalRefusalSchema),
});

export function readBrokerRentalLeaseResource(resource: unknown) {
    return brokerRentalLeaseResource.safeParse(resource).data;
}

export function readTerminalRentalRefusal(resource: unknown) {
    if (!resource || typeof resource !== 'object' || !('terminalRefusal' in resource)) return;
    return ActionExecuteFailureSchema.safeParse(resource.terminalRefusal).data;
}

/** The live state can pause or drain a provider. The signed version owns the economic and machine terms. */
export function matchesSignedBrokerRentalTerms(entry: HomeComputeProviderV1, entryDigest: string): boolean {
    const { broker, state: _state, ...current } = entry;
    if (!broker || broker.withdrawn || broker.entryDigest !== entryDigest) return false;
    const terms = BrokerHomeComputeTermsV1Schema.safeParse(broker.signedEntry.entry.settings.rental);
    if (!terms.success || computeBrokerEntryDigestV1(broker.signedEntry.entry) !== entryDigest) return false;
    const { state: _signedState, ...signed } = terms.data.provider;
    return sameStrictJsonValue(current, signed);
}

export function readHomeComputeProviderSlots(env: NodeJS.ProcessEnv): readonly ProviderSlot[] {
    const entries = readHomeComputeProviders(env);
    const keys = entries.some(entry => !entry.broker) ? readHomeComputeProviderKeys(env) : {};
    return entries.map(entry => ({ id: entry.id, entry,
        hasKey: entry.broker ? !entry.broker.withdrawn : Object.hasOwn(keys, entry.id), revision: 0 }));
}

type ProviderSlot = Readonly<{ id: string; entry: HomeComputeProviderV1 | null; hasKey: boolean; revision: number }>;
const teamEntrySelect = { id: true, teamId: true, entry: true, revision: true } as const;

function parseTeamEntry(id: string, value: unknown): HomeComputeProviderV1 | null {
    const result = HomeComputeProviderV1Schema.safeParse(value);
    return result.success && result.data.id === id ? result.data : null;
}

export async function readTeamComputeProviderSlotsInTx(tx: Tx, teamIds?: readonly string[]) {
    const byTeam = new Map<string, ProviderSlot[]>();
    if (teamIds?.length === 0) return byTeam;
    const rows = await tx.teamComputeProvider.findMany({
        where: teamIds ? { teamId: { in: [...teamIds] } } : undefined, orderBy: [{ position: 'asc' }, { id: 'asc' }], select: teamEntrySelect,
    });
    for (const row of rows) {
        const slots = byTeam.get(row.teamId) ?? [];
        const entry = parseTeamEntry(row.id, row.entry);
        slots.push({ id: row.id, entry, hasKey: !entry?.broker?.withdrawn, revision: row.revision });
        byTeam.set(row.teamId, slots);
    }
    return byTeam;
}

export async function readComputeProviderSlotsInTx(tx: Tx, owner: ComputeProviderOwner): Promise<readonly ProviderSlot[]> {
    if (owner.kind === 'team') return (await readTeamComputeProviderSlotsInTx(tx, [owner.teamId])).get(owner.teamId) ?? [];
    return readHomeComputeProviderSlots(owner.env);
}

/** Resolves only an extant provider for a standing lease. History uses the lease and ledger's recorded Team. */
export async function readComputeLeaseEntryInTx(tx: Tx, lease: ProviderLease, env: NodeJS.ProcessEnv | (() => Promise<NodeJS.ProcessEnv>)) {
    const teamEntry = lease.teamId === null ? null : await tx.teamComputeProvider.findFirst({
        where: { id: lease.provider, teamId: lease.teamId }, select: { id: true, entry: true },
    });
    if (teamEntry) return { kind: 'team' as const, entry: parseTeamEntry(teamEntry.id, teamEntry.entry) };
    return resolveComputeLeaseEntry(lease, typeof env === 'function' ? await env() : env, undefined);
}

function resolveComputeLeaseEntry(lease: ProviderLease, env: NodeJS.ProcessEnv, teamEntry: HomeComputeProviderV1 | null | undefined) {
    if (teamEntry !== undefined) return { kind: 'team' as const, entry: teamEntry };
    const entries = readHomeComputeProviders(env);
    return { kind: 'home' as const, entries, entry: entries.find(entry => entry.id === lease.provider) ?? null };
}

export async function readComputeLeaseProvidersInTx(tx: Tx, leases: ReadonlyMap<string, ProviderLease>, env: NodeJS.ProcessEnv) {
    const teamIds = [...new Set([...leases.values()].flatMap(lease => lease.teamId === null ? [] : [lease.teamId]))];
    const slots = await readTeamComputeProviderSlotsInTx(tx, teamIds);
    return new Map([...leases].map(([id, lease]) => {
        const teamEntry = lease.teamId === null ? undefined : slots.get(lease.teamId)?.find(slot => slot.id === lease.provider)?.entry;
        return [id, resolveComputeLeaseEntry(lease, env, teamEntry).entry?.provider];
    }));
}

function teamSecretPath(teamId: string, id: string): string[] {
    return ['storage', 'team_compute_provider', teamId, id, 'secrets', 'v1'];
}

export function sealTeamComputeProviderKey(teamId: string, id: string, key: string): Uint8Array<ArrayBuffer> {
    return encryptString(teamSecretPath(teamId, id), key);
}

export async function openComputeLeaseKeyInTx(tx: Tx, lease: ProviderLease, readHomeEnv: () => Promise<NodeJS.ProcessEnv>, requireTeam = false): Promise<string | null> {
    if (isHappierCloudCredentialDeployment()) return null;
    const row = lease.teamId === null ? null : await tx.teamComputeProvider.findFirst({
        where: { id: lease.provider, teamId: lease.teamId }, select: { teamId: true, entry: true, encryptedSecrets: true },
    });
    if (row) {
        if (parseTeamEntry(lease.provider, row.entry)?.broker) return null;
        try {
            return decryptString(teamSecretPath(row.teamId, lease.provider), row.encryptedSecrets);
        } catch {
            return null;
        }
    }
    if (requireTeam && lease.teamId !== null) return null;
    const env = await readHomeEnv();
    if (readHomeComputeProviders(env).some(entry => entry.id === lease.provider && entry.broker)) return null;
    const keys = readHomeComputeProviderKeys(env);
    return Object.hasOwn(keys, lease.provider) ? keys[lease.provider]! : null;
}

type SqlExpression = string | ReturnType<ReturnType<typeof storageSql>['sql']['sql']>;

export function teamProviderExistsSql(teamId: SqlExpression, provider: SqlExpression) {
    const { sql, identifier } = storageSql();
    return sql.sql`EXISTS (SELECT 1 FROM ${identifier('TeamComputeProvider')} AS provider
        WHERE provider.${identifier('id')} = ${provider} AND provider.${identifier('teamId')} = ${teamId})`;
}

export async function teamOwnsStandingComputeProviderInTx(tx: Tx, lease: ProviderLease & { status: string }): Promise<boolean> {
    return STANDING_COMPUTE_LEASE_STATUSES.some(status => status === lease.status)
        && await teamOwnsComputeProviderInTx(tx, lease);
}

export async function teamOwnsComputeProviderInTx(tx: Tx, lease: ProviderLease): Promise<boolean> {
    if (lease.teamId === null) return false;
    const { sql } = storageSql();
    const [row] = await tx.$queryRaw<Array<{ owned: boolean | number | bigint }>>(
        sql.sql`SELECT ${teamProviderExistsSql(lease.teamId, lease.provider)} AS owned`);
    return Boolean(row?.owned);
}

export async function countActiveHomeProviderLeasesInTx(tx: Tx, accountId: string): Promise<number> {
    const { sql, identifier } = storageSql();
    const teamProvider = teamProviderExistsSql(sql.sql`lease.${identifier('teamId')}`, sql.sql`lease.${identifier('provider')}`);
    const [row] = await tx.$queryRaw<Array<{ count: number | bigint }>>(sql.sql`
        SELECT COUNT(*) AS count FROM ${identifier('HostedSandboxLease')} AS lease
        WHERE lease.${identifier('accountId')} = ${accountId} AND lease.${identifier('status')} IN ('reserved', 'running')
            AND NOT ${teamProvider}
    `);
    return Number(row!.count);
}

function standingTeamProviderLeaseSql() {
    const { sql, identifier } = storageSql();
    return sql.sql`lease.${identifier('status')} IN (${sql.join(STANDING_COMPUTE_LEASE_STATUSES)})
        AND ${teamProviderExistsSql(sql.sql`lease.${identifier('teamId')}`, sql.sql`lease.${identifier('provider')}`)}`;
}

export async function listTeamIdsWithIdleComputeProvidersInTx(tx: Tx): Promise<string[]> {
    const { sql, identifier } = storageSql();
    const rows = await tx.$queryRaw<Array<{ teamId: string }>>(sql.sql`
        SELECT DISTINCT candidate.${identifier('teamId')}
        FROM ${identifier('TeamComputeProvider')} AS candidate
        WHERE candidate.${identifier('teamId')} NOT IN (
            SELECT lease.${identifier('teamId')} FROM ${identifier('HostedSandboxLease')} AS lease
            WHERE lease.${identifier('teamId')} IS NOT NULL AND ${standingTeamProviderLeaseSql()}
        )
    `);
    return rows.map(({ teamId }) => teamId);
}

export async function teamHasStandingProviderComputersInTx(tx: Tx, teamIds: readonly string[]): Promise<boolean> {
    if (teamIds.length === 0) return false;
    const { sql, identifier } = storageSql();
    const [row] = await tx.$queryRaw<Array<{ standing: boolean | number | bigint }>>(sql.sql`
        SELECT EXISTS (
            SELECT 1 FROM ${identifier('HostedSandboxLease')} AS lease
            WHERE lease.${identifier('teamId')} IN (${sql.join(teamIds)}) AND ${standingTeamProviderLeaseSql()}
        ) AS standing
    `);
    return Boolean(row?.standing);
}
