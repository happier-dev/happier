import { Pool } from 'pg';

import { isDeploymentBrokerGrantResourceIdV1, type DeploymentBrokerGrantV1 } from '@happier-dev/protocol/deployments/deploymentBrokerGrantV1';

import { log } from '@/utils/logging/log';

import type { PrivateBrokerCredentialBindingV1, PrivateBrokerCredentialEnvelopeV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import type { PrivateBrokerDataViewArmV1, PrivateBrokerDataViewPinV1, PrivateBrokerDataViewRequestV1 } from '@happier-dev/protocol/dataViews/privateBrokerDataViewV1';
import type { PrivateBrokerOperationRequestV1, PrivateBrokerTargetPinV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';

const install = `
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
    CREATE TABLE IF NOT EXISTS broker_operation (
        operation_id uuid PRIMARY KEY,
        resource_id text NOT NULL REFERENCES broker_credential_binding(resource_id),
        credential_revision bigint NOT NULL,
        digest text NOT NULL,
        result jsonb
    );
    CREATE TABLE IF NOT EXISTS broker_data_view_arm (
        home_id text NOT NULL,
        account_id text NOT NULL,
        trigger_id text NOT NULL,
        automation_id text NOT NULL,
        revision bigint NOT NULL,
        digest text NOT NULL,
        arm jsonb,
        PRIMARY KEY (home_id, account_id, trigger_id)
    );`;

export type BrokerTargetPin = PrivateBrokerTargetPinV1 | PrivateBrokerDataViewPinV1;

type BindingRow = {
    scope: Omit<PrivateBrokerCredentialBindingV1, 'resourceRevision'>;
    target: BrokerTargetPin;
    signing_public_key: string;
    proof_lifetime_ms: string;
};

type GrantBinding = Omit<BindingRow, 'target' | 'proof_lifetime_ms'> & {
    target: { kind: 'deploymentGrant'; grant: DeploymentBrokerGrantV1 };
};

type CredentialMutation = Extract<PrivateBrokerOperationRequestV1, { operation: 'enroll' | 'rotate' | 'withdraw' }>;
type StandingMutation = Extract<PrivateBrokerDataViewRequestV1, { operation: 'dataView.arm' | 'dataView.disarm' }>;
type StandingAddress = Pick<StandingMutation, 'homeId' | 'accountId' | 'triggerId'>;

export async function connectPrivateBrokerStore(databaseUrl: string) {
    const pool = new Pool({ connectionString: databaseUrl });
    pool.on('error', () => log({ module: 'private-deployment-broker', level: 'error' }, 'Broker database connection was lost'));
    try {
        await pool.query(install);
    } catch (error) {
        await pool.end();
        throw error;
    }
    return {
        pool,
        close: () => pool.end(),
        async pin(binding: PrivateBrokerCredentialBindingV1, target: BrokerTargetPin, publicKey: string, proofLifetimeMs: number) {
            const { resourceRevision, ...scope } = binding;
            if (isDeploymentBrokerGrantResourceIdV1(scope.resourceId)) throw new Error('Grant binding requires authenticated enrollment');
            await pool.query(`INSERT INTO broker_credential_binding (resource_id, revision, scope, target, signing_public_key, proof_lifetime_ms)
                VALUES ($1, $2, $3, $4, $5, $6)`, [scope.resourceId, resourceRevision, scope, target, publicKey, proofLifetimeMs]);
        },
        async read(resourceId: string): Promise<BindingRow | undefined> {
            if (isDeploymentBrokerGrantResourceIdV1(resourceId)) return undefined;
            const { rows } = await pool.query<BindingRow>(`SELECT scope, target, signing_public_key, proof_lifetime_ms
                FROM broker_credential_binding WHERE resource_id = $1`, [resourceId]);
            return rows[0];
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
            const changed = enroll
                ? await pool.query(`INSERT INTO broker_credential_binding
                    (resource_id, revision, scope, target, signing_public_key, envelope, withdrawn)
                    VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (resource_id) DO NOTHING`, args)
                : await pool.query(`UPDATE broker_credential_binding
                    SET revision = $2, target = $4, envelope = $6, withdrawn = $7
                    WHERE resource_id = $1 AND revision = $2::bigint - 1 AND NOT withdrawn
                        AND scope = $3 AND signing_public_key = $5 AND target->>'kind' = 'deploymentGrant'`, args);
            if (changed.rowCount === 1) return true;
            const replay = await pool.query(`SELECT 1 FROM broker_credential_binding WHERE resource_id = $1
                AND revision = $2 AND scope = $3 AND target = $4 AND signing_public_key = $5
                AND envelope IS NOT DISTINCT FROM $6::jsonb AND withdrawn = $7`, args);
            return replay.rowCount === 1;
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
        async writeStandingDataView(request: StandingMutation, digest: string): Promise<boolean> {
            const address = [request.homeId, request.accountId, request.triggerId, request.automationId, request.triggerRevision, digest];
            if (request.operation === 'dataView.disarm') {
                // A disarm applies only to the exact standing authority. Keep its digest for retries.
                const result = await pool.query(`
                    UPDATE broker_data_view_arm SET digest = $6, arm = NULL
                    WHERE home_id = $1 AND account_id = $2 AND trigger_id = $3 AND automation_id = $4 AND revision = $5
                    AND ((arm->>'resourceId' = $7 AND arm->'resourceRevision' = to_jsonb($8::bigint))
                        OR (arm IS NULL AND digest = $6))`,
                [...address, request.resourceId, request.resourceRevision]);
                return result.rowCount === 1;
            }
            const result = await pool.query(`
                INSERT INTO broker_data_view_arm (home_id, account_id, trigger_id, automation_id, revision, digest, arm)
                VALUES ($1, $2, $3, $4, $5, $6, $7)
                ON CONFLICT (home_id, account_id, trigger_id) DO UPDATE
                SET revision = EXCLUDED.revision, digest = EXCLUDED.digest, arm = EXCLUDED.arm
                WHERE broker_data_view_arm.automation_id = EXCLUDED.automation_id AND (
                    broker_data_view_arm.revision < EXCLUDED.revision
                    OR (broker_data_view_arm.revision = EXCLUDED.revision AND broker_data_view_arm.digest = EXCLUDED.digest)
                )`, [...address, request]);
            return result.rowCount === 1;
        },
        async readStandingDataView({ homeId, accountId, triggerId }: StandingAddress) {
            const { rows } = await pool.query<{
                automation_id: string; revision: string; arm: PrivateBrokerDataViewArmV1 | null; digest: string; binding: BindingRow | null;
            }>(
                `SELECT a.automation_id, a.revision, a.arm, a.digest,
                    CASE WHEN b.resource_id IS NOT NULL THEN json_build_object(
                        'scope', b.scope, 'target', b.target, 'signing_public_key', b.signing_public_key,
                        'proof_lifetime_ms', b.proof_lifetime_ms::text
                    ) END AS binding
                FROM broker_data_view_arm a
                LEFT JOIN broker_credential_binding b ON b.resource_id = a.arm->>'resourceId'
                WHERE a.home_id = $1 AND a.account_id = $2 AND a.trigger_id = $3`,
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
            const { rows } = await pool.query<{ digest: string; result: unknown; resource_id: string }>(
                `SELECT o.digest, o.result, o.resource_id FROM broker_operation o WHERE o.operation_id = $1
                    ${activeGrant ? `AND o.resource_id = $2 AND o.credential_revision = $3 AND EXISTS (
                        SELECT 1 FROM broker_credential_binding b WHERE b.resource_id = o.resource_id
                            AND b.revision = o.credential_revision AND NOT b.withdrawn
                    )` : ''}`, [operationId, ...(activeGrant ? [activeGrant.resourceId, activeGrant.resourceRevision] : [])]);
            return rows[0];
        },
        async settle(operationId: string, result: object) {
            await pool.query('UPDATE broker_operation SET result = $2 WHERE operation_id = $1 AND result IS NULL', [operationId, result]);
        },
    };
}
