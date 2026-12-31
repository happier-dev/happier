import {
    type BrokerEntryHeaderV1, type BrokerSealedSecretV1, type BrokerWithdrawalV1, type BrokerWithdrawalReplacementV1,
    type BrokerEntryKeyPinV1, type BrokerScopedAddressV1, type BrokerScopedEntryHeaderV1, type BrokerScopedEntryWithdrawalV1,
} from '@happier-dev/protocol/broker/brokerJobV1';
import type { BrokerSignInReadV1, BrokerSignInStartV1 } from '@happier-dev/protocol/broker/brokerOAuthV1';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { computeCanonicalDomainSeparatedDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import type { BrokerPermissionRefV1, BrokerScopedPermissionV1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { Pool, type PoolClient } from 'pg';

import { isDeploymentBrokerGrantResourceIdV1, type DeploymentBrokerGrantV1 } from '@happier-dev/protocol/deployments/deploymentBrokerGrantV1';

import { log } from '@/utils/logging/log';

import type { PrivateBrokerCredentialBindingV1, PrivateBrokerCredentialEnvelopeV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import type { PrivateBrokerDataViewArmV1, PrivateBrokerDataViewPinV1, PrivateBrokerDataViewRequestV1 } from '@happier-dev/protocol/dataViews/privateBrokerDataViewV1';
import { BROKER_WEBHOOK_VERIFIER_AUTHENTICATION_MODE_V1, BrokerWebhookVerifierSettingsV1Schema, type PrivateWebhookBrokerPin } from '@happier-dev/protocol/plugins/webhooks/privateWebhookBrokerV1';
import type { PrivateBrokerOperationRequestV1, PrivateBrokerTargetPinV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';

import { admitBrokerAccount, brokerAccountClosureSchema, inBrokerTransaction, lockBrokerAccount } from './privateBrokerAccountStore';
import { brokerRentalSchema, retainRentalEnvelope } from './privateBrokerRentalStore';

const install = `${brokerAccountClosureSchema}
    CREATE TABLE IF NOT EXISTS broker_credential_binding (
        resource_id text PRIMARY KEY,
        revision bigint NOT NULL CHECK (revision > 0),
        scope jsonb NOT NULL,
        target jsonb NOT NULL,
        signing_public_key text NOT NULL,
        proof_lifetime_ms bigint NOT NULL CHECK (proof_lifetime_ms > 0),
        envelope jsonb,
        withdrawn boolean NOT NULL DEFAULT false
    );
    ALTER TABLE broker_credential_binding ALTER COLUMN proof_lifetime_ms DROP NOT NULL;
    ALTER TABLE broker_credential_binding ADD COLUMN IF NOT EXISTS entry_digest text;
    ALTER TABLE broker_credential_binding ADD COLUMN IF NOT EXISTS replaced_by_digest text;
    CREATE UNIQUE INDEX IF NOT EXISTS broker_credential_binding_entry_digest ON broker_credential_binding (entry_digest)
        WHERE entry_digest IS NOT NULL;
    CREATE INDEX IF NOT EXISTS broker_credential_binding_replaced_by ON broker_credential_binding (replaced_by_digest)
        WHERE replaced_by_digest IS NOT NULL;
    ALTER TABLE broker_credential_binding ADD COLUMN IF NOT EXISTS storage_version bigint;
    ALTER TABLE broker_credential_binding ADD COLUMN IF NOT EXISTS renewal_owner text;
    ALTER TABLE broker_credential_binding ADD COLUMN IF NOT EXISTS renewal_ends_at bigint;
    ALTER TABLE broker_credential_binding ADD COLUMN IF NOT EXISTS reauth_required boolean NOT NULL DEFAULT false;
    CREATE TABLE IF NOT EXISTS broker_operation (
        operation_id uuid PRIMARY KEY,
        resource_id text NOT NULL REFERENCES broker_credential_binding(resource_id),
        credential_revision bigint NOT NULL,
        digest text NOT NULL,
        result jsonb
    );
    ALTER TABLE broker_operation ADD COLUMN IF NOT EXISTS cloud_start jsonb;
    ${brokerRentalSchema}
    CREATE TABLE IF NOT EXISTS broker_data_view_arm (
        home_id text NOT NULL,
        account_id text NOT NULL,
        trigger_id text NOT NULL,
        automation_id text NOT NULL,
        revision bigint NOT NULL,
        digest text NOT NULL,
        arm jsonb,
        PRIMARY KEY (home_id, account_id, trigger_id)
    );
    CREATE TABLE IF NOT EXISTS broker_gsc_oauth_attempt (
        resource_id text PRIMARY KEY REFERENCES broker_credential_binding(resource_id),
        state_digest text NOT NULL UNIQUE,
        verifier text NOT NULL,
        expires_at bigint NOT NULL
    )`;

export type BrokerTargetPin = PrivateBrokerTargetPinV1 | PrivateBrokerDataViewPinV1 | PrivateWebhookBrokerPin;

type BindingRow = {
    scope: Omit<PrivateBrokerCredentialBindingV1, 'resourceRevision'>;
    target: BrokerTargetPin;
    signing_public_key: string;
    proof_lifetime_ms: string;
};

export type BrokerSignInAttempt = Readonly<{
    attemptDigest: string;
    admission: Omit<BrokerSignInStartV1, 'kind' | 'binding'>;
    returnUrl: string;
    returnDigest: string;
}>;

function signInAttemptResourceId(attemptDigest: string): string {
    return 'sign-in:' + attemptDigest;
}

type EntryOAuthTarget =
    | { oauth: 'pending' }
    | { oauth: 'waiting'; sealedAnswer: string; returnDigest: string; providerIdentity?: string; installation?: JsonValue;
        replacement?: Pick<BrokerScopedEntryHeaderV1, 'authenticationModeId' | 'settings'> }
    | { oauth: 'connected'; sealedAnswer: string; installation?: JsonValue; returnDigest?: string }
    | { oauth: 'denied'; code: string };

export type BrokerEntryCredentialFailure = 'broker_credential_withdrawn' | 'broker_credential_replaced';
export type BrokerEntryConsumeRefusal = Readonly<{ errorCode: BrokerEntryCredentialFailure }>;

export type BrokerEntryRow = Readonly<{
    scope: (BrokerEntryHeaderV1 & { owner?: never }) | (BrokerScopedEntryHeaderV1 & { accountId?: never });
    active_scope_keys?: string[];
    envelope: BrokerSealedSecretV1 | null;
    entry_digest: string;
    withdrawn: boolean;
    account_close_withdrawal?: boolean;
    storage_version: string | null;
    reauth_required: boolean;
    credential_failure?: BrokerEntryCredentialFailure | null;
    oauth_completed?: boolean;
    installation?: JsonValue;
}>;

export type BrokerPinnedEntryRow = BrokerEntryRow & Readonly<{ pinned_digest: string }>;
export type BrokerEntryConsumeResult = BrokerPinnedEntryRow[] | BrokerEntryConsumeRefusal | undefined;

export type BrokerCloudStartScope = Readonly<{
    homeId: string; accountId: string; sessionId: string; localId: string; entryDigest: string; launchDigest: string;
}>;

type BrokerCloudStart = BrokerCloudStartScope & Readonly<{ retryOf?: string; retriedBy?: string }>;

// OAuth and webhook standing pins follow activation. Rental control opts in separately.
const followsReplacementPin = `(pin.target->>'oauth' IS NOT DISTINCT FROM 'replaced'
    OR pin.scope->>'authenticationModeId' IS NOT DISTINCT FROM '${BROKER_WEBHOOK_VERIFIER_AUTHENTICATION_MODE_V1}')`;
const resolvedBrokerEntry = (standingRental = false) => `FROM broker_credential_binding AS pin
    JOIN broker_credential_binding AS live ON live.entry_digest = ${standingRental
        ? 'COALESCE(pin.replaced_by_digest, pin.entry_digest)'
        : `CASE WHEN ${followsReplacementPin} THEN COALESCE(pin.replaced_by_digest, pin.entry_digest) ELSE pin.entry_digest END`}`;

const credentialFailure = `CASE
    WHEN live.withdrawn AND live.scope->'ref' ? 'savedSecret' AND live.replaced_by_digest IS NOT NULL THEN 'broker_credential_replaced'
    WHEN live.withdrawn THEN 'broker_credential_withdrawn'
    WHEN live.target->>'oauth' = 'replaced' AND live.replaced_by_digest IS NULL THEN 'broker_credential_replaced'
    END AS credential_failure`;

type GrantBinding = Omit<BindingRow, 'target' | 'proof_lifetime_ms'> & {
    target: { kind: 'deploymentGrant'; grant: DeploymentBrokerGrantV1 };
};

type CredentialMutation = Extract<PrivateBrokerOperationRequestV1, { operation: 'enroll' | 'rotate' | 'withdraw' }>;
type StandingMutation = Pick<Extract<PrivateBrokerDataViewRequestV1, { operation: 'dataView.arm' }>,
    'homeId' | 'accountId' | 'resourceId' | 'resourceRevision' | 'automationId' | 'triggerId' | 'triggerRevision'>
    & { operation: 'dataView.arm' | 'dataView.disarm' };
type StandingAddress = Pick<StandingMutation, 'homeId' | 'accountId' | 'triggerId'>;

export function isRentalEntrySuccessor(previous: BrokerEntryHeaderV1, next: BrokerEntryHeaderV1): boolean {
    return previous.entryId === next.entryId && previous.entryVersion + 1 === next.entryVersion
        && previous.brokerId === next.brokerId && previous.homeId === next.homeId && previous.accountId === next.accountId
        && previous.ownerSigningPublicKey === next.ownerSigningPublicKey
        && previous.settings.rentalTeamId === next.settings.rentalTeamId;
}

// All Team enrollments share their Home lock so ending the Home and creating an entry cannot race.
const lockScopedBrokerHome = (client: PoolClient, { brokerId, homeId }: BrokerScopedAddressV1) =>
    client.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', ['broker-entry-owner', JSON.stringify([brokerId, homeId])]);

// The entry header is authenticated by the sealed envelope. A null value in the pins
// map permanently retires a key without rewriting the header or standing permissions.
const activeScopedPin = (candidate: string, target = 'target') => `${target}->'pins'->>(${candidate})::text IS NOT NULL`;

type ScopedEntryReplacement =
    | { ok: false; code: 'broker_credential_withdrawn' | 'broker_signer_unavailable' | 'revision_conflict' }
    | { ok: true; entryDigest: string; pins: Record<string, JsonValue>; providerIdentity: string | null };

async function admitScopedReplacement(database: Pool | PoolClient, header: BrokerScopedEntryHeaderV1): Promise<ScopedEntryReplacement> {
    const { rows: [incumbent] } = await database.query<{
        entry_digest: string; available: boolean; pinned: boolean; same_configuration: boolean;
        pins: Record<string, JsonValue>; provider_identity: string | null;
    }>(`SELECT live.entry_digest, NOT live.withdrawn AND live.envelope IS NOT NULL AS available,
            live.target->'pins'->>$5::text IS NOT NULL AS pinned,
            ROW(live.scope->'ref', COALESCE(live.target#>'{replacement,authenticationModeId}', live.scope->'authenticationModeId'),
                live.scope->'destination', COALESCE(live.target#>'{replacement,settings}', live.scope->'settings'))
                IS NOT DISTINCT FROM ROW($6::jsonb, to_jsonb($7::text), $8::jsonb, $9::jsonb) AS same_configuration,
            live.target->'pins' AS pins, live.target->>'providerIdentity' AS provider_identity
        ${resolvedBrokerEntry()}
        WHERE pin.entry_digest = $1 AND live.scope->>'homeId' = $2 AND live.scope->>'brokerId' = $3
            AND live.scope->'owner' = $4::jsonb`,
    [header.replaces, header.homeId, header.brokerId, header.owner, header.ownerSigningPublicKey, header.ref,
        header.authenticationModeId, JSON.stringify(header.destination), header.settings]);
    if (!incumbent?.available) return { ok: false, code: 'broker_credential_withdrawn' };
    if (!incumbent.pinned) return { ok: false, code: 'broker_signer_unavailable' };
    if (header.replaces !== incumbent.entry_digest || !incumbent.same_configuration) return { ok: false, code: 'revision_conflict' };
    return { ok: true, entryDigest: incumbent.entry_digest, pins: incumbent.pins, providerIdentity: incumbent.provider_identity };
}

// Like Account OAuth activation, keep every alias one hop from the live envelope.
async function retireScopedReplacement(client: PoolClient, incumbent: string, successor: string): Promise<void> {
    await client.query(`UPDATE broker_credential_binding SET envelope = NULL, renewal_owner = NULL, renewal_ends_at = NULL,
        target = '{"kind":"entry","oauth":"replaced"}', replaced_by_digest = $2
        WHERE entry_digest = $1 OR replaced_by_digest = $1`, [incumbent, successor]);
}

function scopeEndId({ brokerId, homeId }: BrokerScopedAddressV1, owner: BrokerScopedAddressV1['owner']): string {
    return computeCanonicalDomainSeparatedDigest('happier:broker:entry-owner-end:v1', [
        brokerId, homeId, owner.kind, owner.kind === 'team' ? owner.teamId : '',
    ]);
}

function admitEntry<T>(pool: Pool, header: BrokerEntryHeaderV1 | BrokerScopedEntryHeaderV1, insert: (client: PoolClient) => Promise<T>): Promise<T | null> {
    if (!('owner' in header)) return admitBrokerAccount(pool, header, insert);
    return inBrokerTransaction(pool, async client => {
        await lockScopedBrokerHome(client, header);
        const ended = await client.query('SELECT 1 FROM broker_credential_binding WHERE resource_id = ANY($1::text[])',
            [[scopeEndId(header, { kind: 'home' }), scopeEndId(header, header.owner)]]);
        return ended.rowCount ? null : await insert(client);
    });
}

function entryTarget(header: BrokerEntryHeaderV1 | BrokerScopedEntryHeaderV1, signature?: string) {
    return 'owner' in header
        ? { kind: 'entry', signature, pins: { [header.ownerSigningPublicKey]: {} } }
        : { kind: 'entry', signature };
}

export async function connectPrivateBrokerStore(databaseUrl: string) {
    const pool = new Pool({ connectionString: databaseUrl });
    pool.on('error', () => log({ module: 'private-deployment-broker', level: 'error' }, 'Broker database connection was lost'));
    try {
        await pool.query(install);
    } catch (error) {
        await pool.end();
        throw error;
    }
    async function consumeJobEntries(
        digests: readonly string[], operationId: string, digest: string,
        { database = pool, initialResult, permissionResourceId, allowWithdrawn = false, standingRental = false, cloudStart }: {
            database?: Pool | PoolClient;
            initialResult?: object;
            permissionResourceId?: string;
            allowWithdrawn?: boolean;
            standingRental?: boolean;
            cloudStart?: BrokerCloudStart;
        } = {},
    ): Promise<BrokerEntryConsumeResult> {
        const entry = standingRental ? 'pin' : 'live';
        const { rows } = await database.query<BrokerPinnedEntryRow & { consumed: boolean }>(`WITH pinned AS (
            SELECT ${entry}.resource_id, ${entry}.revision, ${entry}.scope, ${entry}.entry_digest, ${entry}.envelope,
                live.withdrawn, ${entry}.storage_version, ${entry}.reauth_required, ${entry}.target->'installation' AS installation,
                pin.entry_digest AS pinned_digest, ${entry}.target->>'oauth' = 'connected' AS oauth_completed, ${credentialFailure}
            ${resolvedBrokerEntry(standingRental)}
            WHERE pin.entry_digest = ANY($1::text[]) AND ($5::text IS NULL OR EXISTS (
                SELECT 1 FROM broker_credential_binding AS permission
                WHERE permission.resource_id = $5 AND NOT permission.withdrawn FOR UPDATE
            ))
            ORDER BY live.entry_digest COLLATE "C" FOR UPDATE OF live
        ), consumed AS (
            INSERT INTO broker_operation (operation_id, resource_id, credential_revision, digest, result, cloud_start)
            SELECT $2, resource_id, revision, $3, $4::jsonb, $7::jsonb FROM pinned
            WHERE (SELECT COUNT(*) FROM pinned) = cardinality($1::text[])
                AND ($6::boolean OR NOT EXISTS (
                    SELECT 1 FROM pinned WHERE withdrawn OR envelope IS NULL OR credential_failure IS NOT NULL
                ))
            ORDER BY pinned_digest COLLATE "C" LIMIT 1
            ON CONFLICT (operation_id) DO NOTHING RETURNING operation_id
        ) SELECT scope, entry_digest, pinned_digest, envelope, withdrawn, storage_version, reauth_required, installation,
            oauth_completed, credential_failure, EXISTS (SELECT 1 FROM consumed) AS consumed FROM pinned
            WHERE EXISTS (SELECT 1 FROM consumed) OR credential_failure IS NOT NULL ORDER BY pinned_digest COLLATE "C"`, [
            digests, operationId, digest, initialResult ?? null, permissionResourceId ?? null, allowWithdrawn, cloudStart ?? null,
        ]);
        if (rows[0]?.consumed) return rows;
        const failure = rows.find(row => row.credential_failure)?.credential_failure;
        return failure ? { errorCode: failure } : undefined;
    }

    return {
        pool,
        close: () => pool.end(),
        async pin(binding: PrivateBrokerCredentialBindingV1, target: BrokerTargetPin, publicKey: string, proofLifetimeMs: number) {
            const { resourceRevision, ...scope } = binding;
            if (isDeploymentBrokerGrantResourceIdV1(scope.resourceId)) throw new Error('Grant binding requires authenticated enrollment');
            const pinned = await admitBrokerAccount(pool, scope, client =>
                client.query(`INSERT INTO broker_credential_binding (resource_id, revision, scope, target, signing_public_key, proof_lifetime_ms)
                    VALUES ($1, $2, $3, $4, $5, $6)`, [scope.resourceId, resourceRevision, scope, target, publicKey, proofLifetimeMs]));
            if (!pinned) throw new Error('Broker Account is closed');
        },
        async enrollEntry(header: BrokerEntryHeaderV1 | BrokerScopedEntryHeaderV1, envelope: BrokerSealedSecretV1, digest: string, signature?: string): Promise<boolean | { entryDigest: string }> {
            const replaces = 'owner' in header ? null : header.replaces ?? null;
            const webhook = replaces && header.authenticationModeId === BROKER_WEBHOOK_VERIFIER_AUTHENTICATION_MODE_V1
                ? BrokerWebhookVerifierSettingsV1Schema.safeParse(header.settings.webhookVerifier).data : undefined;
            const target = entryTarget(header, signature);
            const insert = async (client: PoolClient) => {
                const { rows } = await client.query<{ enrolled: true; successor: null } | { enrolled: false; successor: string }>(`WITH incumbent AS (
                    SELECT pin.resource_id, pin.withdrawn, pin.replaced_by_digest FROM broker_credential_binding AS pin
                    WHERE pin.entry_digest = $7 AND pin.target = '{"kind":"entry"}'::jsonb
                      AND pin.scope->>'homeId' = $3::jsonb->>'homeId' AND pin.scope->>'accountId' = $3::jsonb->>'accountId'
                      AND pin.scope->>'brokerId' = $3::jsonb->>'brokerId' AND pin.scope->'ref' = $3::jsonb->'ref'
                      AND pin.scope->>'authenticationModeId' = $3::jsonb->>'authenticationModeId' AND pin.signing_public_key = $4
                      AND pin.scope->'destination' IS NOT DISTINCT FROM $3::jsonb->'destination'
                      AND ($9::text IS NULL OR EXISTS (
                          SELECT 1 FROM broker_credential_binding AS home_pin WHERE home_pin.entry_digest = $9
                              AND home_pin.replaced_by_digest = COALESCE(pin.replaced_by_digest, pin.entry_digest)
                      ))
                    FOR UPDATE OF pin
                ), saved AS (
                    INSERT INTO broker_credential_binding
                        (resource_id, revision, scope, target, signing_public_key, envelope, entry_digest, storage_version)
                    SELECT $1, $2, $3::jsonb, $8, $4, $5, $6, 1
                    WHERE $7::text IS NULL OR EXISTS (
                        SELECT 1 FROM incumbent WHERE NOT withdrawn AND replaced_by_digest IS NULL
                    )
                    ON CONFLICT (resource_id) DO NOTHING RETURNING resource_id
                ), retired AS (
                    UPDATE broker_credential_binding AS binding
                    SET envelope = NULL, withdrawn = true, renewal_owner = NULL, renewal_ends_at = NULL, replaced_by_digest = $6
                    FROM incumbent WHERE EXISTS (SELECT 1 FROM saved)
                      AND (binding.resource_id = incumbent.resource_id OR binding.replaced_by_digest = $7)
                ) SELECT true AS enrolled, NULL::text AS successor FROM saved
                    UNION ALL SELECT false AS enrolled, replaced_by_digest AS successor FROM incumbent WHERE replaced_by_digest IS NOT NULL`,
                [header.entryId, header.entryVersion, header, header.ownerSigningPublicKey, envelope, digest, replaces, target,
                    webhook?.homeEntryDigest ?? null]);
                const outcome = rows[0];
                if (outcome?.enrolled) return true;
                const current = await client.query(`SELECT 1 FROM broker_credential_binding
                    WHERE entry_digest = $1 AND NOT withdrawn`, [digest]);
                if (current.rowCount === 1) return true;
                return outcome ? { entryDigest: outcome.successor } : false;
            };
            return (await admitEntry(pool, header, insert)) ?? false;
        },
        checkScopedReplacement: (header: BrokerScopedEntryHeaderV1) => admitScopedReplacement(pool, header),
        async readScopedEntryDigest(scope: BrokerScopedEntryWithdrawalV1): Promise<string | undefined> {
            const { rows: [entry] } = await pool.query<{ entry_digest: string }>(`SELECT live.entry_digest ${resolvedBrokerEntry()}
                WHERE pin.entry_digest = $1 AND live.scope->>'homeId' = $2 AND live.scope->>'brokerId' = $3
                    AND live.scope->'owner' = $4::jsonb AND NOT live.withdrawn AND live.envelope IS NOT NULL`,
            [scope.entryDigest, scope.homeId, scope.brokerId, scope.owner]);
            return entry?.entry_digest;
        },
        async replaceScopedEntry(header: BrokerScopedEntryHeaderV1, envelope: BrokerSealedSecretV1, digest: string, signature: string) {
            return inBrokerTransaction(pool, async client => {
                await lockScopedBrokerHome(client, header);
                const incumbent = await admitScopedReplacement(client, header);
                if (!incumbent.ok) return incumbent;
                const target = { ...entryTarget(header, signature), pins: incumbent.pins };
                const inserted = await client.query(`INSERT INTO broker_credential_binding
                    (resource_id, revision, scope, target, signing_public_key, envelope, entry_digest, storage_version)
                    VALUES ($1, $2, $3, $4, $5, $6, $7, 1) ON CONFLICT DO NOTHING`,
                [header.entryId, header.entryVersion, header, target, header.ownerSigningPublicKey, envelope, digest]);
                if (!inserted.rowCount) return { ok: false as const, code: 'revision_conflict' as const };
                await retireScopedReplacement(client, incumbent.entryDigest, digest);
                return { ok: true as const };
            });
        },
        async pinScopedEntryKey(pin: BrokerEntryKeyPinV1, signature: string): Promise<boolean> {
            return inBrokerTransaction(pool, async client => {
                await lockScopedBrokerHome(client, pin);
                const { rowCount } = await client.query(`WITH entry AS (
                    SELECT live.resource_id ${resolvedBrokerEntry()}
                    WHERE pin.entry_digest = $1 AND live.scope->>'homeId' = $2 AND live.scope->>'brokerId' = $3
                        AND live.scope->'owner' = $4::jsonb AND NOT live.withdrawn
                ) UPDATE broker_credential_binding AS binding
                    SET target = jsonb_set(target, '{pins}', (target->'pins') || $7::jsonb
                        || CASE WHEN $8::boolean THEN jsonb_build_object($5::text, NULL) ELSE '{}'::jsonb END)
                    FROM entry WHERE binding.resource_id = entry.resource_id
                    AND ${activeScopedPin('$5')} AND $5 <> $6
                    AND (target->'pins'->$6::text) IS DISTINCT FROM 'null'::jsonb`,
                [pin.entryDigest, pin.homeId, pin.brokerId, pin.owner, pin.signingPublicKey, pin.addedSigningPublicKey,
                    { [pin.addedSigningPublicKey]: { pin, signature } }, pin.replacesSigningKey === true]);
                return rowCount === 1;
            });
        },
        async enrollScopedPermission(permission: BrokerScopedPermissionV1, digest: string, signature: string): Promise<boolean> {
            const { v, brokerId, homeId, owner, permissionId, entryDigest, signingPublicKey } = permission;
            const scope = { v, brokerId, homeId, owner };
            return inBrokerTransaction(pool, async client => {
            await lockScopedBrokerHome(client, scope);
                const { rowCount } = await client.query(`WITH entry AS (
                SELECT 1 ${resolvedBrokerEntry()} WHERE pin.entry_digest = $5 AND NOT live.withdrawn
                    AND live.scope->>'homeId' = $6 AND live.scope->>'brokerId' = $7 AND live.scope->'owner' = $8::jsonb
                    AND ${activeScopedPin('$4', 'live.target')} FOR UPDATE OF live
            ) INSERT INTO broker_credential_binding (resource_id, revision, scope, target, signing_public_key)
                SELECT $1, 1, $2::jsonb, $3::jsonb, $4 FROM entry
                ON CONFLICT (resource_id) DO UPDATE SET target = broker_credential_binding.target
                    WHERE NOT broker_credential_binding.withdrawn AND broker_credential_binding.target->>'digest' = excluded.target->>'digest'`,
            [`permission:${permissionId}`, scope, { kind: 'scopedPermission', permission, digest, signature },
                signingPublicKey, entryDigest, homeId, brokerId, owner]);
            return rowCount === 1;
            });
        },
        async readScopedPermission(scope: Pick<BrokerScopedPermissionV1, 'homeId' | 'brokerId' | 'owner' | 'entryDigest'> & BrokerPermissionRefV1) {
            const { rows } = await pool.query<BrokerPinnedEntryRow & { permission: BrokerScopedPermissionV1 }>(`
                SELECT permission.target->'permission' AS permission, live.scope, live.envelope,
                    live.entry_digest, pin.entry_digest AS pinned_digest, live.withdrawn,
                    live.storage_version, live.reauth_required, live.target->>'oauth' = 'connected' AS oauth_completed,
                    live.target->'installation' AS installation
                ${resolvedBrokerEntry()}
                JOIN broker_credential_binding AS permission ON permission.resource_id = $1
                WHERE pin.entry_digest = $6 AND NOT permission.withdrawn AND NOT live.withdrawn
                    AND permission.scope->>'homeId' = $2 AND permission.scope->>'brokerId' = $3
                    AND permission.scope->'owner' = $4::jsonb AND permission.target->>'digest' = $5
                    AND live.scope->>'homeId' = $2 AND live.scope->>'brokerId' = $3 AND live.scope->'owner' = $4::jsonb
                    AND permission.target->'permission'->>'entryDigest' = pin.entry_digest`,
            [`permission:${scope.permissionId}`, scope.homeId, scope.brokerId, scope.owner, scope.permissionDigest, scope.entryDigest]);
            return rows[0];
        },
        async withdrawScopedEntry(scope: BrokerScopedEntryWithdrawalV1): Promise<boolean> {
            return inBrokerTransaction(pool, async client => {
                await lockScopedBrokerHome(client, scope);
                const result = await client.query(`WITH entry AS (
                    SELECT live.entry_digest ${resolvedBrokerEntry()} WHERE pin.entry_digest = $4
                        AND live.scope->>'homeId' = $1 AND live.scope->>'brokerId' = $2 AND live.scope->'owner' = $3::jsonb
                ), aliases AS (
                    SELECT binding.entry_digest FROM broker_credential_binding AS binding, entry
                    WHERE binding.entry_digest = entry.entry_digest OR binding.replaced_by_digest = entry.entry_digest
                ), withdrawn AS (
                    UPDATE broker_credential_binding AS binding SET withdrawn = true, envelope = NULL,
                        scope = $5::jsonb, target = '{"kind":"entryEnded"}', signing_public_key = '',
                        renewal_owner = NULL, renewal_ends_at = NULL
                    WHERE NOT binding.withdrawn AND (binding.entry_digest IN (SELECT entry_digest FROM aliases)
                        OR (binding.target->>'kind' = 'scopedPermission'
                            AND binding.target->'permission'->>'entryDigest' IN (SELECT entry_digest FROM aliases)))
                    RETURNING binding.resource_id
                ), cleared AS (
                    DELETE FROM broker_gsc_oauth_attempt AS attempt USING withdrawn WHERE attempt.resource_id = withdrawn.resource_id
                ) SELECT 1 FROM entry`,
                [scope.homeId, scope.brokerId, scope.owner, scope.entryDigest,
                    { homeId: scope.homeId, brokerId: scope.brokerId, owner: scope.owner }]);
                return result.rowCount === 1;
            });
        },
        async endScopedEntries(scope: BrokerScopedAddressV1): Promise<void> {
            await inBrokerTransaction(pool, async client => {
                await lockScopedBrokerHome(client, scope);
                await client.query(`INSERT INTO broker_credential_binding
                    (resource_id, revision, scope, target, signing_public_key, withdrawn)
                    VALUES ($1, 1, $2, '{"kind":"ownerEnd"}', '', true) ON CONFLICT (resource_id) DO NOTHING`,
                [scopeEndId(scope, scope.owner), scope]);
                // Retain only the withdrawn row needed by already-admitted operation history.
                await client.query(`WITH withdrawn AS (
                    UPDATE broker_credential_binding SET withdrawn = true, envelope = NULL,
                        scope = $4::jsonb, target = '{"kind":"ownerEnded"}', signing_public_key = ''
                    WHERE scope->>'homeId' = $1 AND scope->>'brokerId' = $2 AND scope ? 'owner'
                    AND ($3::jsonb->>'kind' = 'home' OR scope->'owner' = $3::jsonb)
                    AND target->>'kind' IN ('entry', 'scopedPermission', 'entryEnded') RETURNING resource_id
                ) DELETE FROM broker_gsc_oauth_attempt AS attempt USING withdrawn WHERE attempt.resource_id = withdrawn.resource_id`,
                [scope.homeId, scope.brokerId, scope.owner, { homeId: scope.homeId, brokerId: scope.brokerId }]);
            });
        },
        async saveRentalEntry(header: BrokerEntryHeaderV1, envelope: BrokerSealedSecretV1, digest: string,
            previousDigest?: string, admittedClient?: PoolClient): Promise<boolean> {
            const save = async (client: PoolClient) => {
                const current = await client.query(`SELECT 1 FROM broker_credential_binding WHERE entry_digest = $1 AND NOT withdrawn`, [digest]);
                if (current.rowCount === 1) return true;
                if (previousDigest) {
                    const previous = await client.query<{ scope: BrokerEntryHeaderV1; withdrawn: boolean }>(
                        'SELECT scope, withdrawn FROM broker_credential_binding WHERE entry_digest = $1 FOR UPDATE', [previousDigest]);
                    const old = previous.rows[0];
                    if (!old || old.withdrawn || !isRentalEntrySuccessor(old.scope, header)) return false;
                } else if (header.entryVersion !== 1) {
                    return false;
                }
                const inserted = await client.query(`INSERT INTO broker_credential_binding
                    (resource_id, revision, scope, target, signing_public_key, envelope, entry_digest, storage_version)
                    VALUES ($1, $2, $3, '{"kind":"entry"}'::jsonb, $4, $5, $6, 1) ON CONFLICT (resource_id) DO NOTHING`,
                    [previousDigest ? digest : header.entryId, header.entryVersion, header, header.ownerSigningPublicKey, envelope, digest]);
                if (inserted.rowCount !== 1) return false;
                if (previousDigest) await client.query(`UPDATE broker_credential_binding
                    SET envelope = CASE WHEN entry_digest = $1 THEN ${retainRentalEnvelope} ELSE envelope END,
                        withdrawn = true, replaced_by_digest = $2
                    WHERE entry_digest = $1 OR replaced_by_digest = $1`, [previousDigest, digest]);
                return true;
            };
            return (admittedClient ? await save(admittedClient) : await admitBrokerAccount(pool, header, save)) === true;
        },
        async beginEntryOAuth(header: BrokerEntryHeaderV1 | BrokerScopedEntryHeaderV1, entryDigest: string, attempt: Readonly<{
            stateDigest: string; sealed: string; expiresAt: number;
        }>, signature: string) {
            const target = { ...entryTarget(header, 'owner' in header ? signature : undefined), oauth: 'pending' };
            return admitEntry(pool, header, async client => {
                if ('owner' in header && header.replaces) {
                    const incumbent = await admitScopedReplacement(client, header);
                    if (!incumbent.ok) return incumbent;
                }
                const inserted = await client.query(`WITH expired AS (
                DELETE FROM broker_gsc_oauth_attempt AS attempt USING broker_credential_binding AS binding
                WHERE attempt.resource_id = binding.resource_id AND binding.entry_digest IS NOT NULL AND attempt.expires_at <= $9
            ), pending AS (
                INSERT INTO broker_credential_binding (resource_id, revision, scope, target, signing_public_key, entry_digest)
                VALUES ($1, $2, $3, $10::jsonb, $4, $5) ON CONFLICT (resource_id) DO NOTHING RETURNING resource_id
            ) INSERT INTO broker_gsc_oauth_attempt (resource_id, state_digest, verifier, expires_at)
              SELECT resource_id, $6, $7, $8 FROM pending ON CONFLICT (resource_id) DO NOTHING`,
            [header.entryId, header.entryVersion, header, header.ownerSigningPublicKey, entryDigest,
                attempt.stateDigest, attempt.sealed, attempt.expiresAt, Date.now(), target]);
                return inserted.rowCount === 1 ? { ok: true as const } : null;
            });
        },
        async beginSignInOAuth(signIn: BrokerSignInAttempt, attempt: Readonly<{ stateDigest: string; sealed: string; expiresAt: number }>, now: number) {
            const { homeId, brokerId } = signIn.admission;
            await pool.query(`WITH expired AS (
                DELETE FROM broker_gsc_oauth_attempt AS attempt USING broker_credential_binding AS binding
                WHERE attempt.resource_id = binding.resource_id AND binding.target->>'kind' = 'signIn' AND attempt.expires_at <= $7
                RETURNING attempt.resource_id
            ), purged AS (
                DELETE FROM broker_credential_binding AS binding USING expired WHERE binding.resource_id = expired.resource_id
            ), pending AS (
                INSERT INTO broker_credential_binding (resource_id, revision, scope, target, signing_public_key)
                VALUES ($1, 1, $2, $3, '') RETURNING resource_id
            ) INSERT INTO broker_gsc_oauth_attempt (resource_id, state_digest, verifier, expires_at)
                SELECT resource_id, $4, $5, $6 FROM pending`,
            [signInAttemptResourceId(signIn.attemptDigest), { homeId, brokerId }, { kind: 'signIn', signIn },
                attempt.stateDigest, attempt.sealed, attempt.expiresAt, now]);
        },
        async settleSignInOAuth(attemptDigest: string, envelope: BrokerSealedSecretV1, now: number) {
            await pool.query(`UPDATE broker_credential_binding AS binding SET envelope = $2
                FROM broker_gsc_oauth_attempt AS attempt
                WHERE binding.resource_id = $1 AND attempt.resource_id = binding.resource_id
                    AND binding.target->>'kind' = 'signIn' AND binding.envelope IS NULL
                    AND attempt.verifier = '' AND attempt.expires_at > $3`,
            [signInAttemptResourceId(attemptDigest), envelope, now]);
        },
        async takeSignInOAuth(input: Pick<BrokerSignInReadV1, 'homeId' | 'brokerId' | 'attemptDigest'>, returnDigest: string, now: number) {
            const { rows } = await pool.query<{ envelope: BrokerSealedSecretV1 }>(`WITH spent AS (
                DELETE FROM broker_gsc_oauth_attempt AS attempt USING broker_credential_binding AS binding
                WHERE binding.resource_id = $1 AND attempt.resource_id = binding.resource_id
                    AND binding.target->>'kind' = 'signIn' AND binding.envelope IS NOT NULL AND attempt.expires_at > $2
                    AND binding.scope->>'homeId' = $3 AND binding.scope->>'brokerId' = $4
                    AND binding.target->'signIn'->>'returnDigest' = $5
                RETURNING binding.resource_id, binding.envelope
            ) DELETE FROM broker_credential_binding AS binding USING spent
                WHERE binding.resource_id = spent.resource_id RETURNING spent.envelope`,
            [signInAttemptResourceId(input.attemptDigest), now, input.homeId, input.brokerId, returnDigest]);
            return rows[0]?.envelope;
        },
        async consumeEntryOAuth(stateDigest: string, now: number) {
            const { rows } = await pool.query<{
                scope: BrokerEntryHeaderV1 | BrokerScopedEntryHeaderV1; entry_digest: string | null;
                verifier: string; sign_in: BrokerSignInAttempt | null;
            }>(`
                WITH pending AS (
                    SELECT binding.scope, binding.entry_digest, attempt.resource_id, attempt.verifier, binding.target->'signIn' AS sign_in
                    FROM broker_gsc_oauth_attempt AS attempt JOIN broker_credential_binding AS binding USING (resource_id)
                    WHERE attempt.state_digest = $1 AND attempt.expires_at > $2 AND attempt.verifier <> ''
                        AND (binding.target->>'oauth' = 'pending' OR binding.target->>'kind' = 'signIn') AND NOT binding.withdrawn
                    FOR UPDATE OF attempt
                )
                UPDATE broker_gsc_oauth_attempt AS attempt SET verifier = ''
                FROM pending WHERE attempt.resource_id = pending.resource_id AND attempt.verifier <> ''
                RETURNING pending.scope, pending.entry_digest, pending.verifier, pending.sign_in`, [stateDigest, now]);
            return rows[0];
        },
        async stageEntryOAuth(entryDigest: string, target: Extract<EntryOAuthTarget, { oauth: 'waiting' }>,
            envelope: BrokerSealedSecretV1, now: number,
        ): Promise<boolean> {
            const result = await pool.query(`WITH waiting AS (
                UPDATE broker_credential_binding AS binding SET target = target || $2::jsonb
                FROM broker_gsc_oauth_attempt AS attempt
                WHERE binding.entry_digest = $1 AND NOT binding.withdrawn AND binding.target->>'oauth' = 'pending'
                  AND attempt.resource_id = binding.resource_id AND attempt.expires_at > $4 AND attempt.verifier = ''
                RETURNING binding.resource_id
            )
            UPDATE broker_gsc_oauth_attempt AS attempt SET verifier = $3
            FROM waiting WHERE attempt.resource_id = waiting.resource_id`,
            [entryDigest, target, JSON.stringify(envelope), now]);
            return result.rowCount === 1;
        },
        async denyEntryOAuth(entryDigest: string, code: string): Promise<void> {
            const target = { oauth: 'denied', code } satisfies EntryOAuthTarget;
            await pool.query(`WITH denied AS (
                UPDATE broker_credential_binding SET target = target || $2::jsonb
                WHERE entry_digest = $1 AND NOT withdrawn AND target->>'oauth' = 'pending' RETURNING resource_id
            )
            DELETE FROM broker_gsc_oauth_attempt AS attempt USING denied WHERE attempt.resource_id = denied.resource_id`,
            [entryDigest, target]);
        },
        async activateEntryOAuth(scope: BrokerEntryHeaderV1 | BrokerScopedEntryHeaderV1, entryDigest: string, returnDigest: string, now: number) {
            return inBrokerTransaction(pool, async client => {
                // Serialize activation with withdrawal by the same owner.
                if ('owner' in scope) await lockScopedBrokerHome(client, scope);
                else await lockBrokerAccount(client, scope);
                if ('owner' in scope && scope.replaces) {
                    const { rows: [waiting] } = await client.query<{
                        resource_id: string; target: Record<string, JsonValue>; verifier: string;
                    }>(`SELECT binding.resource_id, binding.target, attempt.verifier
                        FROM broker_credential_binding AS binding JOIN broker_gsc_oauth_attempt AS attempt USING (resource_id)
                        WHERE binding.entry_digest = $1 AND NOT binding.withdrawn AND binding.target->>'oauth' = 'waiting'
                            AND binding.target->>'returnDigest' = $2 AND attempt.expires_at > $3`, [entryDigest, returnDigest, now]);
                    if (!waiting) return false;
                    const incumbent = await admitScopedReplacement(client, scope);
                    await client.query('DELETE FROM broker_gsc_oauth_attempt WHERE resource_id = $1', [waiting.resource_id]);
                    if (!incumbent.ok || incumbent.providerIdentity !== (waiting.target.providerIdentity ?? null)) {
                        await client.query('DELETE FROM broker_credential_binding WHERE resource_id = $1', [waiting.resource_id]);
                        return incumbent.ok ? { ok: false as const, code: 'revision_conflict' as const } : incumbent;
                    }
                    const target = { ...waiting.target, oauth: 'connected', pins: incumbent.pins };
                    await client.query(`UPDATE broker_credential_binding SET envelope = $2::jsonb, storage_version = 1, target = $3
                        WHERE resource_id = $1`, [waiting.resource_id, waiting.verifier, target]);
                    await retireScopedReplacement(client, incumbent.entryDigest, entryDigest);
                    return true;
                }
                const result = await client.query<{ connected: boolean }>(`WITH waiting AS (
                    SELECT binding.resource_id, binding.scope, binding.target, attempt.verifier
                    FROM broker_credential_binding AS binding JOIN broker_gsc_oauth_attempt AS attempt USING (resource_id)
                    WHERE binding.entry_digest = $1 AND NOT binding.withdrawn AND binding.target->>'oauth' = 'waiting'
                      AND binding.target->>'returnDigest' = $2 AND attempt.expires_at > $3
                ), incumbent AS (
                    SELECT live.resource_id, live.entry_digest, live.withdrawn,
                        live.target->>'oauth' IS DISTINCT FROM 'replaced' AS can_retire,
                        live.target->>'providerIdentity' = waiting.target->>'providerIdentity' AS same_identity
                    ${resolvedBrokerEntry()}
                    JOIN waiting ON NOT (waiting.scope ? 'owner') AND pin.entry_digest = waiting.scope->>'replaces'
                    WHERE ROW(live.scope->'brokerId', live.scope->'homeId', live.scope->'accountId', live.scope->'ownerSigningPublicKey',
                              live.scope->'ref', live.scope->'authenticationModeId', live.scope->'destination')
                        = ROW(waiting.scope->'brokerId', waiting.scope->'homeId', waiting.scope->'accountId', waiting.scope->'ownerSigningPublicKey',
                              waiting.scope->'ref', waiting.scope->'authenticationModeId', waiting.scope->'destination')
                ), activated AS (
                    UPDATE broker_credential_binding AS binding SET
                        envelope = CASE WHEN incumbent.withdrawn THEN NULL ELSE waiting.verifier::jsonb END,
                        storage_version = 1, withdrawn = COALESCE(incumbent.withdrawn, false),
                        target = (CASE WHEN waiting.scope ? 'owner' THEN waiting.target ELSE waiting.target - 'returnDigest' END)
                            || '{"oauth":"connected"}'::jsonb
                    FROM waiting LEFT JOIN incumbent ON true WHERE binding.resource_id = waiting.resource_id
                    RETURNING binding.resource_id, NOT binding.withdrawn AS connected
                ), retired AS (
                    UPDATE broker_credential_binding SET envelope = NULL, renewal_owner = NULL, renewal_ends_at = NULL,
                        target = CASE WHEN broker_credential_binding.resource_id = incumbent.resource_id THEN '{"kind":"entry","oauth":"replaced"}'::jsonb ELSE broker_credential_binding.target END,
                        replaced_by_digest = CASE WHEN incumbent.same_identity THEN $1 ELSE broker_credential_binding.replaced_by_digest END
                    FROM incumbent, activated
                    WHERE activated.connected AND incumbent.can_retire
                      AND (broker_credential_binding.resource_id = incumbent.resource_id
                           OR (incumbent.same_identity AND broker_credential_binding.replaced_by_digest = incumbent.entry_digest))
                    RETURNING broker_credential_binding.resource_id
                ), cleared AS (
                    DELETE FROM broker_gsc_oauth_attempt AS attempt
                    WHERE attempt.resource_id IN (SELECT resource_id FROM activated UNION ALL SELECT resource_id FROM retired)
                ) SELECT connected FROM activated`, [entryDigest, returnDigest, now]);
                return result.rows[0]?.connected === true;
            });
        },
        async readEntryOAuth(entryDigest: string) {
            const { rows } = await pool.query<{ target: EntryOAuthTarget; expires_at: string | null }>(`
                SELECT broker_credential_binding.target, attempt.expires_at FROM broker_credential_binding
                LEFT JOIN broker_gsc_oauth_attempt AS attempt USING (resource_id)
                WHERE broker_credential_binding.entry_digest = $1 AND NOT broker_credential_binding.withdrawn AND broker_credential_binding.target ? 'oauth'
                  AND broker_credential_binding.target->>'oauth' <> 'replaced'`, [entryDigest]);
            return rows[0];
        },
        async acquireEntryRenewal(digest: string, version: string, owner: string, now: number, endsAt: number): Promise<boolean> {
            const result = await pool.query(`UPDATE broker_credential_binding SET renewal_owner = $3, renewal_ends_at = $5
                WHERE entry_digest = $1 AND storage_version = $2 AND NOT withdrawn AND envelope IS NOT NULL AND NOT reauth_required
                    AND (renewal_ends_at IS NULL OR renewal_ends_at <= $4)`, [digest, version, owner, now, endsAt]);
            return result.rowCount === 1;
        },
        async releaseEntryRenewal(digest: string, version: string, owner: string): Promise<void> {
            await pool.query(`UPDATE broker_credential_binding SET renewal_owner = NULL, renewal_ends_at = NULL
                WHERE entry_digest = $1 AND storage_version = $2 AND renewal_owner = $3`, [digest, version, owner]);
        },
        async settleEntryRenewal(digest: string, version: string, owner: string,
            replacement: { envelope: BrokerSealedSecretV1 } | { reauthRequired: true },
        ): Promise<string | null> {
            const { rows } = await pool.query<{ storage_version: string }>(`UPDATE broker_credential_binding
                SET storage_version = storage_version + 1, renewal_owner = NULL, renewal_ends_at = NULL,
                    envelope = COALESCE($4, envelope), reauth_required = $5
                WHERE entry_digest = $1 AND storage_version = $2 AND renewal_owner = $3 AND NOT withdrawn
                RETURNING storage_version`, [digest, version, owner, 'envelope' in replacement ? replacement.envelope : null,
                'reauthRequired' in replacement]);
            return rows[0]?.storage_version ?? null;
        },
        async readEntries(digests: readonly string[], { standingRental = false, client = pool }:
            { standingRental?: boolean; client?: Pick<PoolClient, 'query'> } = {}) {
            // A running rental keeps the signed provider terms and envelope it was admitted with.
            // Only withdrawal follows the signed successor.
            const entry = standingRental ? 'pin' : 'live';
            const { rows } = await client.query<BrokerPinnedEntryRow & { resource_id: string }>(`SELECT
                ${entry}.resource_id, ${entry}.scope, ${entry}.entry_digest, pin.entry_digest AS pinned_digest, ${entry}.envelope,
                live.withdrawn OR live.target->>'oauth' IS NOT DISTINCT FROM 'replaced' AS withdrawn,
                live.target ? 'accountCloseWithdrawal' AS account_close_withdrawal,
                ${entry}.storage_version, ${entry}.reauth_required, ${entry}.target->>'oauth' = 'connected' AS oauth_completed, ${entry}.target->'installation' AS installation, ${credentialFailure},
                ARRAY(SELECT key FROM jsonb_each(live.target->'pins') WHERE value <> 'null'::jsonb) AS active_scope_keys
                ${resolvedBrokerEntry(standingRental)} WHERE pin.entry_digest = ANY($1::text[]) ORDER BY pin.entry_digest COLLATE "C"`, [digests]);
            return rows;
        },
        async readAccountEntryScope(entryDigest: string): Promise<BrokerEntryHeaderV1 | undefined> {
            const { rows } = await pool.query<{ scope: BrokerEntryHeaderV1 }>(
                "SELECT scope FROM broker_credential_binding WHERE entry_digest = $1 AND scope ? 'accountId'", [entryDigest]);
            return rows[0]?.scope;
        },
        async withdrawEntry(withdrawal: Pick<BrokerWithdrawalV1, 'homeId' | 'accountId' | 'entryDigest' | 'entryVersion' | 'replacementEntryDigest'>) {
            return inBrokerTransaction(pool, async client => {
                await lockBrokerAccount(client, withdrawal);
                const { rows } = await client.query<
                    { status: 'withdrawn' | 'alreadyWithdrawn'; replacement: null }
                    | { status: 'replaced'; replacement: BrokerWithdrawalReplacementV1 }
                >(`WITH current AS (
                    SELECT live.resource_id,
                        live.withdrawn AND NOT ($3::text IS NULL AND (live.target ? 'accountCloseWithdrawal')) AS withdrawn,
                        pin.replaced_by_digest,
                        CASE WHEN $3::text IS NULL AND NOT (${followsReplacementPin}) AND pin.replaced_by_digest IS NOT NULL
                            THEN json_build_object('entryId', live.scope->>'entryId', 'entryDigest', live.entry_digest,
                                'entryVersion', live.scope->'entryVersion') END AS replacement,
                        ($3::text IS NULL OR EXISTS (
                            SELECT 1 FROM broker_credential_binding AS successor
                            WHERE successor.entry_digest = $3 AND NOT successor.withdrawn AND successor.envelope IS NOT NULL
                                AND successor.signing_public_key = pin.signing_public_key
                                AND ROW(successor.scope->'brokerId', successor.scope->'homeId', successor.scope->'accountId',
                                        successor.scope->'authenticationModeId', (successor.scope->'ref') - 'revision')
                                    = ROW(pin.scope->'brokerId', pin.scope->'homeId', pin.scope->'accountId',
                                        pin.scope->'authenticationModeId', (pin.scope->'ref') - 'revision')
                                AND (successor.scope->'ref'->>'revision')::bigint > (pin.scope->'ref'->>'revision')::bigint
                        )) AS can_end
                    FROM broker_credential_binding AS pin JOIN broker_credential_binding AS live ON live.entry_digest =
                        CASE WHEN $3::text IS NULL THEN COALESCE(pin.replaced_by_digest, pin.entry_digest) ELSE pin.entry_digest END
                    WHERE pin.entry_digest = $1 AND pin.revision = $2
                ), removed AS (
                    UPDATE broker_credential_binding SET envelope = ${retainRentalEnvelope}, withdrawn = true,
                        target = broker_credential_binding.target - 'accountCloseWithdrawal',
                        replaced_by_digest = COALESCE($3::text, broker_credential_binding.replaced_by_digest)
                    FROM current WHERE broker_credential_binding.resource_id = current.resource_id AND current.replacement IS NULL
                      AND NOT current.withdrawn AND current.can_end RETURNING broker_credential_binding.resource_id
                ), cancelled AS (
                    DELETE FROM broker_gsc_oauth_attempt USING removed WHERE broker_gsc_oauth_attempt.resource_id = removed.resource_id
                ) SELECT 'withdrawn' AS status, NULL::json AS replacement FROM removed
                    UNION ALL SELECT 'alreadyWithdrawn', NULL::json FROM current WHERE withdrawn AND replacement IS NULL
                        AND ($3::text IS NULL OR replaced_by_digest = $3)
                    UNION ALL SELECT 'replaced', replacement FROM current WHERE replacement IS NOT NULL`,
                [withdrawal.entryDigest, withdrawal.entryVersion, withdrawal.replacementEntryDigest ?? null]);
                return rows[0];
            });
        },
        consumeJobEntries,
        async consumeEntries(...args: Parameters<typeof consumeJobEntries>): Promise<BrokerPinnedEntryRow[] | undefined> {
            const result = await consumeJobEntries(...args);
            return Array.isArray(result) ? result : undefined;
        },
        async consumeCloudStartRetry({ scope, operationId, digest, initialResult, previousOperationId, expiredPrevious }: {
            scope: BrokerCloudStartScope;
            operationId: string;
            digest: string;
            initialResult: object;
            previousOperationId: string;
            expiredPrevious?: Readonly<{ digest: string; result: object }>;
        }): Promise<'admitted' | 'unavailable' | 'uncertain'> {
            const refused = Symbol();
            const uncertain = Symbol();
            try {
                return await inBrokerTransaction(pool, async database => {
                    // Hold the existing credential consumption lock until the prior Start is linked or closed.
                    const consumed = await this.consumeEntries([scope.entryDigest], operationId, digest, {
                        database, initialResult, cloudStart: { ...scope, retryOf: previousOperationId },
                    });
                    if (!consumed) return 'unavailable';
                    const linked = await database.query(`UPDATE broker_operation
                        SET cloud_start = cloud_start || jsonb_build_object('retriedBy', $3::uuid)
                        WHERE operation_id = $1 AND cloud_start @> $2::jsonb AND NOT (cloud_start ? 'retriedBy')
                          AND result->'ok' = 'false'::jsonb AND result->'effectAttempted' = 'false'::jsonb`,
                    [previousOperationId, scope, operationId]);
                    if (linked.rowCount === 1) return 'admitted';

                    if (expiredPrevious) {
                        // Only a verified expired press can supply missing history. An existing row always wins.
                        const closed = await database.query(`INSERT INTO broker_operation
                            (operation_id, resource_id, credential_revision, digest, result, cloud_start)
                            SELECT $1, resource_id, credential_revision, $4, $5::jsonb, $2::jsonb || jsonb_build_object('retriedBy', $3::uuid)
                            FROM broker_operation WHERE operation_id = $3
                            ON CONFLICT (operation_id) DO NOTHING`,
                        [previousOperationId, scope, operationId, expiredPrevious.digest, expiredPrevious.result]);
                        if (closed.rowCount === 1) return 'admitted';
                    }

                    const unresolved = await database.query(`SELECT 1 FROM broker_operation
                        WHERE operation_id = $1 AND cloud_start @> $2::jsonb
                          AND result->'ok' IS DISTINCT FROM 'true'::jsonb
                          AND result->'effectAttempted' IS DISTINCT FROM 'false'::jsonb`, [previousOperationId, scope]);
                    // A refusal rolls back the replacement consumption as well.
                    throw unresolved.rowCount === 1 ? uncertain : refused;
                });
            } catch (error) {
                if (error === refused) return 'unavailable';
                if (error === uncertain) return 'uncertain';
                throw error;
            }
        },
        async read(resourceId: string): Promise<BindingRow | undefined> {
            if (isDeploymentBrokerGrantResourceIdV1(resourceId)) return undefined;
            const { rows } = await pool.query<BindingRow>(`SELECT scope, target, signing_public_key, proof_lifetime_ms
                FROM broker_credential_binding WHERE resource_id = $1 AND entry_digest IS NULL
                    AND target->>'kind' IS DISTINCT FROM 'permission' AND target->>'kind' IS DISTINCT FROM 'machine-repair'`, [resourceId]);
            return rows[0];
        },
        async readActiveCredentialEnvelope(binding: PrivateBrokerCredentialBindingV1, pin: BrokerTargetPin) {
            const { resourceRevision, ...scope } = binding;
            const { rows } = await pool.query<{ envelope: PrivateBrokerCredentialEnvelopeV1 }>(
                `SELECT envelope FROM broker_credential_binding WHERE resource_id = $1 AND revision = $2
                    AND NOT withdrawn AND envelope IS NOT NULL AND scope = $3::jsonb AND target = $4::jsonb`,
                [scope.resourceId, resourceRevision, scope, pin],
            );
            return rows[0]?.envelope;
        },
        async mutate(request: Pick<CredentialMutation, 'resourceId' | 'resourceRevision'> & (
            { operation: 'enroll' | 'rotate'; envelope: PrivateBrokerCredentialEnvelopeV1 } | { operation: 'withdraw' }
        )): Promise<boolean> {
            const isEnrollment = request.operation === 'enroll';
            const previousRevision = isEnrollment ? request.resourceRevision : request.resourceRevision - 1;
            const envelope = request.operation === 'withdraw' ? null : request.envelope;
            const withdrawn = request.operation === 'withdraw';
            const result = await pool.query(`UPDATE broker_credential_binding SET revision = $2, envelope = $3, withdrawn = $4
                WHERE resource_id = $1 AND revision = $5 AND NOT withdrawn AND (envelope IS NULL) = $6`,
            [request.resourceId, request.resourceRevision, envelope, withdrawn, previousRevision, isEnrollment]);
            if (result.rowCount === 1) return true;

            // A lost acknowledgement can be recovered from the committed binding. A different
            // envelope at the same revision is a competing mutation, not a replay.
            const committed = await pool.query(`SELECT 1 FROM broker_credential_binding WHERE resource_id = $1
                AND revision = $2 AND withdrawn = $3 AND envelope IS NOT DISTINCT FROM $4::jsonb`,
            [request.resourceId, request.resourceRevision, withdrawn, envelope]);
            return committed.rowCount === 1;
        },
        async readGrant(resourceId: string): Promise<GrantBinding | undefined> {
            const { rows } = await pool.query<GrantBinding>(`SELECT scope, target, signing_public_key
                FROM broker_credential_binding WHERE resource_id = $1 AND target->>'kind' = 'deploymentGrant'`, [resourceId]);
            return rows[0];
        },
        async writeGrant(input: PrivateBrokerCredentialBindingV1, target: GrantBinding['target'], publicKey: string,
            envelope: PrivateBrokerCredentialEnvelopeV1 | null, enroll: boolean): Promise<boolean> {
            const { resourceRevision, ...scope } = input;
            const args = [scope.resourceId, resourceRevision, scope, target, publicKey, envelope, envelope === null];
            const write = async (database: Pick<Pool, 'query'>) => {
                const changed = enroll
                    ? await database.query(`INSERT INTO broker_credential_binding
                    (resource_id, revision, scope, target, signing_public_key, envelope, withdrawn)
                    VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (resource_id) DO NOTHING`, args)
                    : await database.query(`UPDATE broker_credential_binding
                    SET revision = $2, target = $4, envelope = $6, withdrawn = $7
                    WHERE resource_id = $1 AND revision = $2::bigint - 1 AND NOT withdrawn
                        AND scope = $3 AND signing_public_key = $5 AND target->>'kind' = 'deploymentGrant'`, args);
                if (changed.rowCount === 1) return true;
                const replay = await database.query(`SELECT 1 FROM broker_credential_binding WHERE resource_id = $1
                    AND revision = $2 AND scope = $3 AND target = $4 AND signing_public_key = $5
                    AND envelope IS NOT DISTINCT FROM $6::jsonb AND withdrawn = $7`, args);
                return replay.rowCount === 1;
            };
            return enroll ? (await admitBrokerAccount(pool, scope, write)) === true : await write(pool);
        },
        /** Closing only lowers authority: drop the sealed credential at the next revision, or report the already-closed one. */
        async closeGrant(resourceId: string, scope: GrantBinding['scope']): Promise<number | undefined> {
            const closed = await pool.query<{ revision: string }>(`UPDATE broker_credential_binding
                SET revision = revision + 1, envelope = NULL, withdrawn = true
                WHERE resource_id = $1 AND scope = $2 AND NOT withdrawn AND target->>'kind' = 'deploymentGrant'
                RETURNING revision`, [resourceId, scope]);
            const settled = closed.rows[0] ?? (await pool.query<{ revision: string }>(`SELECT revision FROM broker_credential_binding
                WHERE resource_id = $1 AND scope = $2 AND withdrawn AND target->>'kind' = 'deploymentGrant'`, [resourceId, scope])).rows[0];
            return settled ? Number(settled.revision) : undefined;
        },
        /** Account erasure drops every sealed credential, pending enrollment and Data View arm this Home placed for the Account. */
        async eraseAccountCredentials(client: PoolClient, homeId: string, accountId: string): Promise<void> {
            // Occurrence admission locks the schedule before the binding.
            await client.query(`UPDATE broker_data_view_arm SET arm = NULL
                WHERE home_id = $1 AND account_id = $2 AND arm IS NOT NULL`, [homeId, accountId]);
            await client.query(`DELETE FROM broker_gsc_oauth_attempt AS attempt USING broker_credential_binding AS binding
                WHERE binding.resource_id = attempt.resource_id AND binding.scope->>'homeId' = $1 AND binding.scope->>'accountId' = $2`,
            [homeId, accountId]);
            await client.query(`SELECT 1 FROM broker_credential_binding
                WHERE scope->>'homeId' = $1 AND scope->>'accountId' = $2 AND (NOT withdrawn OR envelope IS NOT NULL)
                ORDER BY entry_digest COLLATE "C" FOR UPDATE`, [homeId, accountId]);
            // A standing rental keeps its pinned envelope and takes the withdrawal reason from the live entry.
            await client.query(`UPDATE broker_credential_binding SET envelope = ${retainRentalEnvelope}, withdrawn = true,
                target = CASE WHEN NOT withdrawn AND EXISTS (
                    SELECT 1 ${resolvedBrokerEntry(true)}
                    JOIN broker_rental AS rental ON rental.entry_digest = pin.entry_digest
                    WHERE live.resource_id = broker_credential_binding.resource_id AND NOT rental.gone AND NOT rental.abandoned
                ) THEN target || '{"accountCloseWithdrawal":true}'::jsonb ELSE target END
                WHERE scope->>'homeId' = $1 AND scope->>'accountId' = $2 AND (NOT withdrawn OR envelope IS NOT NULL)`, [homeId, accountId]);
        },
        async writeStandingSchedule<T extends StandingMutation>(request: T, digest: string): Promise<{ startsAt?: number } | null> {
            const address = [request.homeId, request.accountId, request.triggerId, request.automationId, request.triggerRevision, digest];
            if (request.operation === 'dataView.disarm') {
                // A disarm applies only to the exact standing authority. Keep its digest for retries.
                const result = await pool.query(`
                    UPDATE broker_data_view_arm SET digest = $6, arm = NULL
                    WHERE home_id = $1 AND account_id = $2 AND trigger_id = $3 AND automation_id = $4 AND revision = $5
                    AND ((arm->>'resourceId' = $7 AND arm->'resourceRevision' = to_jsonb($8::bigint) AND arm->>'operation' = 'dataView.arm')
                        OR (arm IS NULL AND digest = $6))`,
                [...address, request.resourceId, request.resourceRevision]);
                return result.rowCount === 1 ? {} : null;
            }
            const applied = await admitBrokerAccount(pool, request, client => client.query<{ startsAt: number }>(`
                INSERT INTO broker_data_view_arm (home_id, account_id, trigger_id, automation_id, revision, digest, arm)
                VALUES ($1, $2, $3, $4, $5, $6, $7)
                ON CONFLICT (home_id, account_id, trigger_id) DO UPDATE
                SET revision = EXCLUDED.revision,
                    digest = CASE WHEN broker_data_view_arm.revision = EXCLUDED.revision THEN broker_data_view_arm.digest ELSE EXCLUDED.digest END,
                    arm = CASE WHEN broker_data_view_arm.revision = EXCLUDED.revision THEN broker_data_view_arm.arm ELSE EXCLUDED.arm END
                WHERE broker_data_view_arm.automation_id = EXCLUDED.automation_id
                AND (broker_data_view_arm.arm IS NULL OR broker_data_view_arm.arm->>'operation' = EXCLUDED.arm->>'operation') AND (
                    broker_data_view_arm.revision < EXCLUDED.revision
                    OR (broker_data_view_arm.revision = EXCLUDED.revision AND broker_data_view_arm.digest = EXCLUDED.digest)
                )
                RETURNING arm->'startsAt' AS "startsAt"`, [...address, request]));
            return applied?.rows[0] ?? null;
        },
        async readStandingSchedule({ homeId, accountId, triggerId }: StandingAddress,
            { includeActiveCredential = false }: { includeActiveCredential?: boolean } = {}) {
            const { rows } = await pool.query<{
                automation_id: string; revision: string; arm: PrivateBrokerDataViewArmV1 | null; digest: string; binding: BindingRow | null; active_envelope?: PrivateBrokerCredentialEnvelopeV1 | null;
            }>(
                `SELECT a.automation_id, a.revision, a.arm, a.digest,
                    CASE WHEN b.resource_id IS NOT NULL THEN json_build_object(
                        'scope', b.scope, 'target', b.target, 'signing_public_key', b.signing_public_key,
                        'proof_lifetime_ms', b.proof_lifetime_ms::text
                    ) END AS binding${includeActiveCredential ? `, CASE
                        WHEN NOT b.withdrawn AND b.revision::text = a.arm->>'resourceRevision'
                            AND b.scope->>'brokerId' = a.arm->>'brokerId'
                            AND b.scope->>'homeId' = a.home_id
                            AND b.scope->>'accountId' = a.account_id
                            AND b.scope->>'tenantId' = a.arm->>'tenantId'
                            AND b.scope->>'projectId' = a.arm->>'projectId'
                        THEN b.envelope END AS active_envelope` : ''}
                FROM broker_data_view_arm a
                LEFT JOIN broker_credential_binding b ON b.resource_id = a.arm->>'resourceId'
                WHERE a.home_id = $1 AND a.account_id = $2 AND a.trigger_id = $3
                    AND (a.arm IS NULL OR a.arm->>'operation' = 'dataView.arm')`,
                [homeId, accountId, triggerId]);
            return rows[0];
        },
        async consume(request: Pick<PrivateBrokerCredentialBindingV1, 'resourceId' | 'resourceRevision'> & { operationId: string }, digest: string,
            standing?: StandingAddress & { digest: string; needsCredential: boolean }) {
            // Serialize acquisition against credential rotation and withdrawal. Release the database lock
            // before starting provider I/O. Only the successful insert permits an effect.
            const { rows } = await pool.query<{ envelope: PrivateBrokerCredentialEnvelopeV1 | null }>(`
                WITH ${standing ? `armed AS (
                    SELECT 1 FROM broker_data_view_arm
                    WHERE home_id = $5 AND account_id = $6 AND trigger_id = $7 AND digest = $8 AND arm IS NOT NULL FOR UPDATE
                ),` : ''} active AS (
                    SELECT resource_id, revision, envelope FROM broker_credential_binding
                    WHERE resource_id = $1 AND revision = $2 AND NOT withdrawn
                        ${!standing || standing.needsCredential ? 'AND envelope IS NOT NULL' : ''}
                        ${standing ? 'AND EXISTS (SELECT 1 FROM armed)' : ''} FOR UPDATE
                ), consumed AS (
                    INSERT INTO broker_operation (operation_id, resource_id, credential_revision, digest)
                    SELECT $3, resource_id, revision, $4 FROM active
                    ON CONFLICT (operation_id) DO NOTHING RETURNING resource_id
                )
                SELECT envelope FROM active JOIN consumed USING (resource_id)`,
            [request.resourceId, request.resourceRevision, request.operationId, digest,
                ...(standing ? [standing.homeId, standing.accountId, standing.triggerId, standing.digest] : [])]);
            return rows[0];
        },
        /** Read the same custody pin at the next provider access, scoped to a consumed effect. */
        async readConsumedEffectCustody(request: Pick<PrivateBrokerCredentialBindingV1, 'resourceId' | 'resourceRevision'> & { operationId: string },
            digest: string) {
            const { rows } = await pool.query<{ result: unknown; withdrawn: boolean;
                envelope: PrivateBrokerCredentialEnvelopeV1 | null; grant_binding: GrantBinding | null }>(`
                SELECT o.result, b.withdrawn,
                    CASE WHEN NOT b.withdrawn AND b.revision = o.credential_revision THEN b.envelope END AS envelope,
                    CASE WHEN b.target->>'kind' = 'deploymentGrant' THEN json_build_object(
                        'scope', b.scope, 'target', b.target, 'signing_public_key', b.signing_public_key
                    ) END AS grant_binding
                FROM broker_operation o JOIN broker_credential_binding b USING (resource_id)
                WHERE o.operation_id = $1 AND o.resource_id = $2 AND o.credential_revision = $3 AND o.digest = $4`,
            [request.operationId, request.resourceId, request.resourceRevision, digest]);
            return rows[0];
        },
        async readOutcome(operationId: string, activeGrant?: Pick<PrivateBrokerCredentialBindingV1, 'resourceId' | 'resourceRevision'>) {
            const { rows } = await pool.query<{ digest: string; result: unknown; resource_id: string; cloud_start: BrokerCloudStart | null }>(
                `SELECT o.digest, o.result, o.resource_id, o.cloud_start FROM broker_operation o WHERE o.operation_id = $1
                    ${activeGrant ? `AND o.resource_id = $2 AND o.credential_revision = $3 AND EXISTS (
                        SELECT 1 FROM broker_credential_binding b WHERE b.resource_id = o.resource_id
                            AND b.revision = o.credential_revision AND NOT b.withdrawn
                    )` : ''}`, [operationId, ...(activeGrant ? [activeGrant.resourceId, activeGrant.resourceRevision] : [])]);
            return rows.at(0);
        },
        async claimAdmittedOperation(operationId: string, digest: string, admission: object) {
            const { rows } = await pool.query<{ resource_id: string }>(
                'UPDATE broker_operation SET result = NULL WHERE operation_id = $1 AND digest = $2 AND result = $3 RETURNING resource_id',
                [operationId, digest, admission],
            );
            return rows[0];
        },
        async settle(operationId: string, result: object) {
            await pool.query('UPDATE broker_operation SET result = $2 WHERE operation_id = $1 AND result IS NULL', [operationId, result]);
        },
    };
}
