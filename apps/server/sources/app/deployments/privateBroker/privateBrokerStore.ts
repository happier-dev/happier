import { Pool } from 'pg';

import { log } from '@/utils/logging/log';

import type { PrivateBrokerCredentialBindingV1, PrivateBrokerCredentialEnvelopeV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import type { PrivateBrokerInspectionRequestV1, PrivateBrokerOperationRequestV1, PrivateBrokerTargetPinV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';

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
    CREATE TABLE IF NOT EXISTS broker_operation (
        operation_id uuid PRIMARY KEY,
        resource_id text NOT NULL REFERENCES broker_credential_binding(resource_id),
        credential_revision bigint NOT NULL,
        digest text NOT NULL,
        result jsonb
    );`;

type BindingRow = {
    scope: Omit<PrivateBrokerCredentialBindingV1, 'resourceRevision'>;
    target: PrivateBrokerTargetPinV1;
    signing_public_key: string;
    proof_lifetime_ms: string;
};

type CredentialMutation = Exclude<PrivateBrokerOperationRequestV1, PrivateBrokerInspectionRequestV1>;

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
        close: () => pool.end(),
        async pin(binding: PrivateBrokerCredentialBindingV1, target: PrivateBrokerTargetPinV1, publicKey: string, proofLifetimeMs: number) {
            const { resourceRevision, ...scope } = binding;
            await pool.query(`INSERT INTO broker_credential_binding (resource_id, revision, scope, target, signing_public_key, proof_lifetime_ms)
                VALUES ($1, $2, $3, $4, $5, $6)`, [scope.resourceId, resourceRevision, scope, target, publicKey, proofLifetimeMs]);
        },
        async read(resourceId: string): Promise<BindingRow | undefined> {
            const { rows } = await pool.query<BindingRow>(`SELECT scope, target, signing_public_key, proof_lifetime_ms
                FROM broker_credential_binding WHERE resource_id = $1`, [resourceId]);
            return rows[0];
        },
        async mutate(request: CredentialMutation): Promise<boolean> {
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
        async consume(request: PrivateBrokerInspectionRequestV1, digest: string) {
            // Serialize acquisition against credential rotation and withdrawal. Release the database lock
            // before starting provider I/O. Only the successful insert permits an effect.
            const { rows } = await pool.query<{ envelope: PrivateBrokerCredentialEnvelopeV1 }>(`
                WITH active AS (
                    SELECT resource_id, revision, envelope FROM broker_credential_binding
                    WHERE resource_id = $1 AND revision = $2 AND NOT withdrawn AND envelope IS NOT NULL FOR UPDATE
                ), consumed AS (
                    INSERT INTO broker_operation (operation_id, resource_id, credential_revision, digest)
                    SELECT $3, resource_id, revision, $4 FROM active
                    ON CONFLICT (operation_id) DO NOTHING RETURNING resource_id
                )
                SELECT envelope FROM active JOIN consumed USING (resource_id)`,
            [request.resourceId, request.resourceRevision, request.operationId, digest]);
            return rows[0]?.envelope;
        },
        async readOutcome(operationId: string) {
            const { rows } = await pool.query<{ digest: string; result: unknown }>(
                'SELECT digest, result FROM broker_operation WHERE operation_id = $1', [operationId]);
            return rows[0];
        },
        async settle(operationId: string, result: object) {
            await pool.query('UPDATE broker_operation SET result = $2 WHERE operation_id = $1 AND result IS NULL', [operationId, result]);
        },
    };
}
