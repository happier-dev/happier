import type { Pool, PoolClient } from 'pg';

import type { AcquireResultV1, ManagedNativeOperationReferenceV1 } from '@happier-dev/protocol/machines/managed/providerFactsV1';
import type { BrokerRentalRoutingV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import type { MachineInstallationPublicFactsV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';

import { admitBrokerAccount, inBrokerTransaction } from './privateBrokerAccountStore';
import type { connectPrivateBrokerStore } from './privateBrokerStore';
import { deriveHomeBrokerRentalManagedIdV1, type BrokerRentalRetentionV1, type BrokerRentalStartV1 } from '@happier-dev/protocol/broker/brokerRentalStartV1';
import { derivePrivateBrokerOccurrenceIdV1 } from '@happier-dev/protocol/deployments/privateBrokerOccurrenceIdV1';

type Store = Awaited<ReturnType<typeof connectPrivateBrokerStore>>;

export const brokerRentalSchema = `
    CREATE TABLE IF NOT EXISTS broker_rental (
        managed_id uuid PRIMARY KEY,
        start_operation_id uuid NOT NULL UNIQUE REFERENCES broker_operation(operation_id),
        home_id text NOT NULL,
        account_id text NOT NULL,
        renter_signing_public_key text NOT NULL,
        withdrawal_public_key text,
        entry_digest text NOT NULL,
        provider jsonb NOT NULL,
        funding jsonb NOT NULL,
        choices jsonb NOT NULL,
        retention jsonb NOT NULL,
        lease_id text NOT NULL,
        ends_at bigint NOT NULL,
        native_result jsonb,
        deletion_operation jsonb,
        paused_at bigint,
        storage_refreshed_at bigint,
        gone boolean NOT NULL DEFAULT false,
        abandoned boolean NOT NULL DEFAULT false
    );
    ALTER TABLE broker_rental ADD COLUMN IF NOT EXISTS storage_refreshed_at bigint;
    ALTER TABLE broker_rental ADD COLUMN IF NOT EXISTS wake_confirmation jsonb;
    ALTER TABLE broker_rental ADD COLUMN IF NOT EXISTS press_operation_id uuid;
    ALTER TABLE broker_rental ADD COLUMN IF NOT EXISTS entry_index int NOT NULL DEFAULT 0;
    ALTER TABLE broker_rental ADD COLUMN IF NOT EXISTS hold_id text;
    ALTER TABLE broker_rental ADD COLUMN IF NOT EXISTS home_descriptor jsonb;
    ALTER TABLE broker_rental ADD COLUMN IF NOT EXISTS installation jsonb;
    ALTER TABLE broker_rental ADD COLUMN IF NOT EXISTS renter_encryption_public_key text;
    CREATE INDEX IF NOT EXISTS broker_rental_press_operation_idx ON broker_rental (press_operation_id);
`;

/** The credential binding row is already locked by consume or updated by withdrawal. */
export const retainRentalEnvelope = `CASE WHEN EXISTS (
    SELECT 1 FROM broker_rental AS rental WHERE rental.entry_digest = broker_credential_binding.entry_digest
        AND NOT rental.gone AND NOT rental.abandoned
) THEN envelope ELSE NULL END`;

export function deriveBrokerRentalAttemptId(homeId: string, accountId: string, operationId: string, entryIndex: number) {
    return derivePrivateBrokerOccurrenceIdV1('happier:broker:rental-attempt:v1', homeId, accountId, operationId, entryIndex);
}

/** Consumption and this negative proof serialize on the same press. Expired holds can no longer be consumed. */
export async function confirmBrokerRentalNeverOrdered(database: Pool, homeId: string, managedId: string, start: Readonly<{
    accountId: string; operationId: string; entryIndex: number; expiresAt: number;
}>) {
    const { accountId, operationId, entryIndex, expiresAt } = start;
    if (managedId !== deriveHomeBrokerRentalManagedIdV1(homeId, accountId, operationId, entryIndex)) return false;
    return inBrokerTransaction(database, async client => {
        await lockRentalPress(client, operationId);
        if (Date.now() < expiresAt) return false;
        const { rows } = await client.query(
            'SELECT 1 FROM broker_operation WHERE operation_id = $1 UNION ALL SELECT 1 FROM broker_rental WHERE managed_id = $2',
            [deriveBrokerRentalAttemptId(homeId, accountId, operationId, entryIndex), managedId],
        );
        return rows.length === 0;
    });
}

function lockRentalPress(client: PoolClient, operationId: string) {
    return client.query("SELECT pg_advisory_xact_lock(hashtextextended('broker-rental:' || $1::text, 0))", [operationId]);
}

export function consumeBrokerRentalStart(store: Store, input: Readonly<{
    body: Omit<BrokerRentalStartV1, 'retention'> & { retention: BrokerRentalRetentionV1 }; choices: Record<string, unknown>; provider: { pluginId: string; localId: string }; entryDigest: string;
    homeId: string; accountId: string; pressOperationId: string; operationId: string; digest: string;
    routing: BrokerRentalRoutingV1; entryIndex: number; permissionResourceId?: string;
}>) {
    const { body, choices, provider, entryDigest, homeId, accountId, operationId, digest, routing, pressOperationId, entryIndex } = input;
    return admitBrokerAccount(store.pool, { homeId, accountId }, async client => {
        await lockRentalPress(client, pressOperationId);
        if (routing.lease.endsAt <= Date.now()) return undefined;
        const attempts = await readBrokerRentalAttempts(client, pressOperationId);
        if (decideBrokerRentalRouting(attempts, input).kind !== 'new') return undefined;
        const [entry] = await store.consumeEntries([entryDigest], operationId, digest, { database: client, permissionResourceId: input.permissionResourceId }) ?? [];
        if (!entry) return undefined;
        await client.query(`INSERT INTO broker_rental
            (managed_id, start_operation_id, home_id, account_id, renter_signing_public_key, withdrawal_public_key,
             entry_digest, provider, funding, lease_id, ends_at, choices, retention, press_operation_id, entry_index, hold_id, home_descriptor, renter_encryption_public_key)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
        [routing.managedId, operationId, homeId, accountId, body.renterSigningPublicKey, body.withdrawalPublicKey ?? null, entryDigest,
            provider, body.funding, routing.lease.id, routing.lease.endsAt, choices, body.retention, pressOperationId, entryIndex, routing.holdId, body.home, body.renterEncryptionPublicKey ?? null]);
        return entry;
    }).then(consumed => consumed ?? undefined);
}

type RentalAttempt = Pick<BrokerRentalRow, 'managed_id' | 'lease_id' | 'ends_at' | 'native_result' | 'gone'>
    & { hold_id: string | null; entry_index: number; digest: string; result: unknown };

export async function readBrokerRentalAttempts(database: Pool | PoolClient, operationId: string) {
    const { rows } = await database.query<RentalAttempt>(`SELECT r.managed_id, r.lease_id, r.ends_at,
        r.native_result, r.gone, r.hold_id, r.entry_index, o.digest, o.result FROM broker_rental r
        JOIN broker_operation o ON o.operation_id = r.start_operation_id
        WHERE r.press_operation_id = $1 OR (r.press_operation_id IS NULL AND r.start_operation_id = $1)
        ORDER BY r.entry_index`, [operationId]);
    return rows;
}

export function decideBrokerRentalRouting(attempts: readonly RentalAttempt[], input: Readonly<{
    routing: BrokerRentalRoutingV1; digest: string; entryIndex: number;
}>) {
    const first = attempts[0];
    if (!first) return { kind: 'new' } as const;
    if (first.digest !== input.digest) return { kind: 'different-proof' } as const;
    const { routing, entryIndex } = input;
    // The verified digest identifies the signed order, whose pin positions survive key replacement.
    const pinned = attempts.find(attempt => attempt.entry_index === entryIndex);
    if (pinned && pinned.managed_id === routing.managedId && pinned.lease_id === routing.lease.id
        && pinned.hold_id === routing.holdId
        && (pinned.result !== null || Number(pinned.ends_at) === routing.lease.endsAt)) {
        // After settlement the same hold can be extended. Its replay only returns the admitted answer.
        return { kind: 'replay', result: pinned.result } as const;
    }
    if (attempts.length === 1 && entryIndex > first.entry_index && first.native_result?.kind === 'rejected' && first.gone && first.result) {
        return { kind: 'new' } as const;
    }
    return { kind: 'routing-mismatch', firstResult: first.result } as const;
}

export async function recordBrokerRentalNative(database: Pool | PoolClient, managedId: string, result: AcquireResultV1) {
    await database.query(`UPDATE broker_rental SET native_result = $2 WHERE managed_id = $1 AND NOT gone AND NOT abandoned`,
        [managedId, result]);
}

export async function recordManualBrokerRentalInstallation(database: Pool, managedId: string, operationId: string,
    installation: MachineInstallationPublicFactsV1) {
    const { rowCount } = await database.query(`UPDATE broker_rental SET installation = $3
        WHERE managed_id = $1 AND start_operation_id = $2 AND (installation IS NULL OR installation = $3::jsonb) AND NOT gone AND NOT abandoned`,
    [managedId, operationId, installation]);
    return rowCount === 1;
}

export type BrokerRentalRow = Readonly<{
    managed_id: string;
    start_operation_id: string;
    press_operation_id: string | null;
    home_id: string;
    account_id: string;
    renter_signing_public_key: string;
    renter_encryption_public_key: string | null;
    withdrawal_public_key: string | null;
    entry_digest: string;
    provider: { pluginId: string; localId: string };
    funding: BrokerRentalStartV1['funding'];
    choices: Record<string, unknown>;
    retention: BrokerRentalRetentionV1;
    home_descriptor: BrokerRentalStartV1['home'] | null;
    installation: MachineInstallationPublicFactsV1 | null;
    lease_id: string;
    ends_at: string;
    native_result: AcquireResultV1 | null;
    deletion_operation: ManagedNativeOperationReferenceV1 | null;
    paused_at: string | null;
    storage_refreshed_at: string | null;
    wake_confirmation: { fenceToken: string; startedAt: number } | null;
    gone: boolean;
    abandoned: boolean;
}>;

/** The right to inspect, wake and delete goes to the renter's next signing key. */
export async function moveBrokerRentalSigner(client: PoolClient, { homeId, accountId }: { homeId: string; accountId: string }, from: string, to: string) {
    await client.query(`UPDATE broker_rental SET renter_signing_public_key = $4
        WHERE home_id = $1 AND account_id = $2 AND renter_signing_public_key = $3`, [homeId, accountId, from, to]);
}

export async function readBrokerRentals(database: Pool | PoolClient, homeId: string, managedIds: readonly string[]) {
    const { rows } = await database.query<BrokerRentalRow>(`SELECT * FROM broker_rental
        WHERE home_id = $1 AND managed_id = ANY($2::uuid[]) ORDER BY managed_id`, [homeId, managedIds]);
    return rows;
}

/** Last confirmed absence and concurrent withdrawal serialize only their database settlement. */
export async function confirmBrokerRentalGone(pool: Pool, rental: BrokerRentalRow, confirmedDestroyAt?: number) {
    await inBrokerTransaction(pool, async tx => {
        await tx.query('SELECT 1 FROM broker_credential_binding WHERE entry_digest = $1 FOR UPDATE', [rental.entry_digest]);
        await tx.query(`WITH gone AS (
            UPDATE broker_rental SET gone = true, paused_at = COALESCE(paused_at, $2::bigint)
            WHERE managed_id = $1 RETURNING entry_digest
        ) UPDATE broker_credential_binding AS binding SET envelope = NULL
          FROM gone WHERE binding.entry_digest = gone.entry_digest AND binding.withdrawn
            AND NOT EXISTS (SELECT 1 FROM broker_rental AS remaining WHERE remaining.entry_digest = gone.entry_digest
                AND remaining.managed_id <> $1 AND NOT remaining.gone AND NOT remaining.abandoned)`,
            [rental.managed_id, confirmedDestroyAt ?? null]);
    });
}

export async function listBrokerRentalEntryVersions(database: Pool | PoolClient, scope: Readonly<{
    brokerId: string; homeId: string; accountId: string; entryId: string; ownerSigningPublicKey: string;
}>) {
    const { rows } = await database.query<{ entry_digest: string; withdrawn: boolean }>(`SELECT entry_digest, withdrawn
        FROM broker_credential_binding WHERE scope @> $1::jsonb AND entry_digest IS NOT NULL ORDER BY revision DESC, entry_digest
        ${'release' in database ? 'FOR UPDATE' : ''}`, [JSON.stringify({
        brokerId: scope.brokerId, homeId: scope.homeId, accountId: scope.accountId, entryId: scope.entryId,
        ownerSigningPublicKey: scope.ownerSigningPublicKey,
    })]);
    return rows;
}

export async function abandonBrokerRentalEntry(client: PoolClient, entryDigests: readonly string[]) {
    await client.query(`WITH ended AS (
        UPDATE broker_credential_binding SET withdrawn = true, envelope = NULL WHERE entry_digest = ANY($1::text[]) RETURNING entry_digest
    ) UPDATE broker_rental AS rental SET abandoned = true FROM ended
      WHERE rental.entry_digest = ended.entry_digest AND NOT rental.gone`, [entryDigests]);
}

/** `start_result` is the settled answer of the Start, or null while it has none. */
export type StandingRentalEntry = BrokerRentalRow & Readonly<{ start_result: unknown }>;
type StandingRentalId = Pick<BrokerRentalRow, 'managed_id'>;

export function listStandingBrokerRentals(database: Pool, scope: { entryDigests: readonly string[] }): Promise<StandingRentalEntry[]>;
export function listStandingBrokerRentals(database: Pool, scope: { homeId: string }): Promise<StandingRentalId[]>;
export async function listStandingBrokerRentals(database: Pool, scope: { entryDigests: readonly string[] } | { homeId: string }) {
    const byHome = 'homeId' in scope;
    const source = byHome ? 'managed_id FROM broker_rental'
        : `rental.*, operation.result AS start_result FROM broker_rental rental
            JOIN broker_operation operation ON operation.operation_id = rental.start_operation_id`;
    const match = byHome ? 'home_id = $1' : 'entry_digest = ANY($1::text[])';
    const { rows } = await database.query<StandingRentalEntry | StandingRentalId>(
        `SELECT ${source} WHERE ${match} AND NOT gone AND NOT abandoned`,
        [byHome ? scope.homeId : scope.entryDigests],
    );
    return rows;
}

export async function listUnconfirmedBrokerRentalEntry(database: Pool | PoolClient, entryDigests: readonly string[]) {
    const { rows } = await database.query<{ managed_id: string }>(`SELECT managed_id FROM broker_rental
        WHERE entry_digest = ANY($1::text[]) AND NOT gone AND NOT abandoned ORDER BY managed_id`, [entryDigests]);
    return rows.map(({ managed_id }) => managed_id);
}

export async function readAccountBrokerRentals(database: Pool, homeId: string, accountId: string) {
    const { rows } = await database.query<Pick<BrokerRentalRow, 'managed_id' | 'entry_digest' | 'retention' | 'paused_at' | 'ends_at'>>(
        `SELECT managed_id, entry_digest, retention, paused_at, ends_at FROM broker_rental
        WHERE home_id = $1 AND account_id = $2 AND NOT gone AND NOT abandoned ORDER BY managed_id`, [homeId, accountId]);
    return rows;
}
