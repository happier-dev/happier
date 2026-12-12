import type { Pool } from 'pg';

import type {
    MachineRepairBrokerPublicEnrollmentV1,
    MachineRepairBrokerRepairTargetV1,
} from '@happier-dev/protocol/machines/managed/repairBrokerV1';

const install = `
    CREATE TABLE IF NOT EXISTS broker_repair_binding (
        binding_id uuid PRIMARY KEY,
        broker_id text NOT NULL,
        home_id text NOT NULL,
        account_id text NOT NULL,
        machine_id text NOT NULL,
        installation_id text NOT NULL,
        credential_revision bigint NOT NULL CHECK (credential_revision > 0),
        account_signing_public_key text NOT NULL,
        installation_public_key text NOT NULL,
        repair_private_key text NOT NULL,
        public_enrollment jsonb NOT NULL,
        target jsonb NOT NULL,
        activated boolean NOT NULL DEFAULT false,
        withdrawn boolean NOT NULL DEFAULT false,
        cleanup_result jsonb,
        cleanup_check_id uuid,
        updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS broker_repair_operation (
        binding_id uuid NOT NULL REFERENCES broker_repair_binding(binding_id),
        occurrence_start_date text NOT NULL,
        operation_id uuid NOT NULL UNIQUE,
        digest text NOT NULL,
        result jsonb,
        PRIMARY KEY (binding_id, occurrence_start_date)
    );`;

/* Older experiment rows lack independently pinned material and remain ineligible. */
const compatibility = `
    ALTER TABLE broker_repair_binding ADD COLUMN IF NOT EXISTS account_signing_public_key text;
    ALTER TABLE broker_repair_binding ADD COLUMN IF NOT EXISTS installation_public_key text;
    ALTER TABLE broker_repair_binding ADD COLUMN IF NOT EXISTS repair_private_key text;
    ALTER TABLE broker_repair_binding ADD COLUMN IF NOT EXISTS public_enrollment jsonb;
    ALTER TABLE broker_repair_binding ADD COLUMN IF NOT EXISTS activated boolean NOT NULL DEFAULT false;
    ALTER TABLE broker_repair_binding ADD COLUMN IF NOT EXISTS cleanup_check_id uuid;
    ALTER TABLE broker_repair_binding ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();`;

const indexes = `
    CREATE UNIQUE INDEX IF NOT EXISTS broker_repair_active_target
        ON broker_repair_binding (broker_id, home_id, account_id, machine_id)
        WHERE NOT withdrawn;
    /* A withdrawal does not create a new occurrence namespace. */
    CREATE UNIQUE INDEX IF NOT EXISTS broker_repair_scope_binding
        ON broker_repair_binding (broker_id, home_id, account_id, machine_id);`;

export type PrivateRepairBrokerTarget = MachineRepairBrokerRepairTargetV1;

/** Broker-private record. `repairPrivateKey` must never leave the broker family. */
export type PrivateRepairBrokerBinding = Readonly<{
    bindingId: string;
    brokerId: string;
    homeId: string;
    accountId: string;
    machineId: string;
    installationId: string;
    credentialRevision: number;
    accountSigningPublicKey: string;
    installationPublicKey: string;
    repairPrivateKey: string;
    enrollment: MachineRepairBrokerPublicEnrollmentV1;
    target: PrivateRepairBrokerTarget;
}>;

export type PrivateRepairBrokerStoredBinding = PrivateRepairBrokerBinding & Readonly<{
    activated: boolean;
    withdrawn: boolean;
    cleanupResult: unknown;
    /** The only signed withdrawal whose absence receipt may settle pending cleanup. */
    cleanupCheckId: string | null;
}>;

type BindingRow = Readonly<{
    binding_id: string;
    broker_id: string;
    home_id: string;
    account_id: string;
    machine_id: string;
    installation_id: string;
    credential_revision: string;
    account_signing_public_key: string;
    installation_public_key: string;
    repair_private_key: string;
    public_enrollment: MachineRepairBrokerPublicEnrollmentV1;
    target: PrivateRepairBrokerTarget;
    activated: boolean;
    withdrawn: boolean;
    cleanup_result: unknown;
    cleanup_check_id: string | null;
}>;

type OperationRow = Readonly<{
    operation_id: string;
    digest: string;
    result: unknown;
}>;

const bindingColumns = `binding_id, broker_id, home_id, account_id, machine_id, installation_id,
    credential_revision, account_signing_public_key, installation_public_key, repair_private_key,
    public_enrollment, target, activated, withdrawn, cleanup_result, cleanup_check_id`;

function fromBindingRow(row: BindingRow): PrivateRepairBrokerStoredBinding {
    return {
        bindingId: row.binding_id,
        brokerId: row.broker_id,
        homeId: row.home_id,
        accountId: row.account_id,
        machineId: row.machine_id,
        installationId: row.installation_id,
        credentialRevision: Number(row.credential_revision),
        accountSigningPublicKey: row.account_signing_public_key,
        installationPublicKey: row.installation_public_key,
        repairPrivateKey: row.repair_private_key,
        enrollment: row.public_enrollment,
        target: row.target,
        activated: row.activated,
        withdrawn: row.withdrawn,
        cleanupResult: row.cleanup_result,
        cleanupCheckId: row.cleanup_check_id,
    };
}

function bindingValues(binding: PrivateRepairBrokerBinding): readonly unknown[] {
    return [
        binding.bindingId, binding.brokerId, binding.homeId, binding.accountId, binding.machineId,
        binding.installationId, binding.credentialRevision, binding.accountSigningPublicKey,
        binding.installationPublicKey, binding.repairPrivateKey, binding.enrollment, binding.target,
    ];
}

function isUniqueViolation(error: unknown): boolean {
    return typeof error === 'object' && error !== null && 'code' in error && error.code === '23505';
}

export type PrivateRepairBrokerConsumeInput = Readonly<{
    bindingId: string;
    credentialRevision: number;
    occurrenceStartDate: string;
    operationId: string;
    digest: string;
}>;

export type PrivateRepairBrokerConsumeResult =
    | Readonly<{ kind: 'consumed'; binding: PrivateRepairBrokerStoredBinding; operationId: string; digest: string }>
    | Readonly<{ kind: 'settled'; result: unknown }>
    | Readonly<{ kind: 'uncertain' }>
    | Readonly<{ kind: 'conflict' }>
    | Readonly<{ kind: 'unavailable' }>;

/**
 * Protected occurrence owner for one repair binding. Its composite primary key
 * is the maintenance occurrence identity, not a caller-selected request id.
 */
export async function connectPrivateRepairBrokerStore(pool: Pool) {
    await pool.query(install);
    await pool.query(compatibility);
    await pool.query(indexes);

    async function read(bindingId: string): Promise<PrivateRepairBrokerStoredBinding | undefined> {
        const { rows } = await pool.query<BindingRow>(`SELECT ${bindingColumns}
            FROM broker_repair_binding WHERE binding_id = $1`, [bindingId]);
        return rows[0] ? fromBindingRow(rows[0]) : undefined;
    }

    async function exactReplay(binding: PrivateRepairBrokerBinding): Promise<boolean> {
        const replay = await pool.query(`SELECT 1 FROM broker_repair_binding
            WHERE binding_id = $1 AND broker_id = $2 AND home_id = $3 AND account_id = $4
                AND machine_id = $5 AND installation_id = $6 AND credential_revision = $7
                AND account_signing_public_key = $8 AND installation_public_key = $9
                AND repair_private_key = $10 AND public_enrollment = $11::jsonb AND target = $12::jsonb
                AND NOT withdrawn`, bindingValues(binding));
        return replay.rowCount === 1;
    }

    async function pin(binding: PrivateRepairBrokerBinding): Promise<'pinned' | 'replayed' | 'conflict'> {
        try {
            await pool.query(`INSERT INTO broker_repair_binding
                (binding_id, broker_id, home_id, account_id, machine_id, installation_id, credential_revision,
                    account_signing_public_key, installation_public_key, repair_private_key, public_enrollment, target)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`, bindingValues(binding));
            return 'pinned';
        } catch (error) {
            if (!isUniqueViolation(error)) throw error;
            return await exactReplay(binding) ? 'replayed' : 'conflict';
        }
    }

    async function rotateAfterVerifiedRemoval(binding: PrivateRepairBrokerBinding): Promise<boolean> {
        const previousRevision = binding.credentialRevision - 1;
        const changed = await pool.query(`UPDATE broker_repair_binding
            SET credential_revision = $7, account_signing_public_key = $8, installation_public_key = $9,
                repair_private_key = $10, public_enrollment = $11, target = $12, activated = false,
                withdrawn = false, cleanup_result = NULL, cleanup_check_id = NULL, updated_at = now()
            WHERE binding_id = $1 AND broker_id = $2 AND home_id = $3 AND account_id = $4 AND machine_id = $5
                AND installation_id = $6 AND credential_revision = $13 AND withdrawn
                AND cleanup_result ->> 'kind' = 'removed'`, [
            ...bindingValues(binding), previousRevision,
        ]);
        return changed.rowCount === 1 || await exactReplay(binding);
    }

    return {
        pin,
        /**
         * Operator retries can replay. A new revision reuses the one immutable
         * binding only after the preceding enrolled key has a signed removal result.
         */
        async enroll(binding: PrivateRepairBrokerBinding): Promise<'pinned' | 'replayed' | 'rotated' | 'conflict'> {
            const result = await pin(binding);
            if (result !== 'conflict') return result;
            return await rotateAfterVerifiedRemoval(binding) ? 'rotated' : 'conflict';
        },
        read,
        async readForMachine(input: Readonly<{ brokerId: string; homeId: string; accountId: string; machineId: string }>) {
            const { rows } = await pool.query<BindingRow>(`SELECT ${bindingColumns}
                FROM broker_repair_binding WHERE broker_id = $1 AND home_id = $2 AND account_id = $3 AND machine_id = $4
                ORDER BY withdrawn ASC, updated_at DESC LIMIT 1`, [
                input.brokerId, input.homeId, input.accountId, input.machineId,
            ]);
            return rows[0] ? fromBindingRow(rows[0]) : undefined;
        },
        async activate(input: Readonly<{ bindingId: string; credentialRevision: number }>): Promise<boolean> {
            const activated = await pool.query(`UPDATE broker_repair_binding SET activated = true, updated_at = now()
                WHERE binding_id = $1 AND credential_revision = $2 AND NOT withdrawn
                    AND account_signing_public_key IS NOT NULL AND installation_public_key IS NOT NULL
                    AND repair_private_key IS NOT NULL AND public_enrollment IS NOT NULL`,
            [input.bindingId, input.credentialRevision]);
            return activated.rowCount === 1;
        },
        async beginWithdrawal(input: Readonly<{ bindingId: string; keyRemovalCheckId: string }>): Promise<Readonly<{
            binding: PrivateRepairBrokerStoredBinding;
            began: boolean;
        }> | undefined> {
            const { rows } = await pool.query<BindingRow>(`UPDATE broker_repair_binding
                SET withdrawn = true, cleanup_result = '{"kind":"pending"}'::jsonb, cleanup_check_id = $2, updated_at = now()
                WHERE binding_id = $1 AND NOT withdrawn
                RETURNING ${bindingColumns}`, [input.bindingId, input.keyRemovalCheckId]);
            if (rows[0]) return { binding: fromBindingRow(rows[0]), began: true };
            // A fresh owner-signed retry replaces only a still-pending check. A
            // delayed receipt for the prior check then cannot settle this binding.
            const retried = await pool.query<BindingRow>(`UPDATE broker_repair_binding
                SET cleanup_check_id = $2, updated_at = now()
                WHERE binding_id = $1 AND withdrawn AND cleanup_result ->> 'kind' = 'pending'
                    AND cleanup_check_id IS DISTINCT FROM $2
                RETURNING ${bindingColumns}`, [input.bindingId, input.keyRemovalCheckId]);
            if (retried.rows[0]) return { binding: fromBindingRow(retried.rows[0]), began: false };
            const binding = await read(input.bindingId);
            return binding ? { binding, began: false } : undefined;
        },
        async setCleanupResult(input: Readonly<{
            bindingId: string;
            keyRemovalCheckId: string;
            result: object;
        }>): Promise<PrivateRepairBrokerStoredBinding | undefined> {
            const { rows } = await pool.query<BindingRow>(`UPDATE broker_repair_binding
                SET cleanup_result = $3, updated_at = now()
                WHERE binding_id = $1 AND withdrawn AND cleanup_check_id = $2
                    AND cleanup_result ->> 'kind' = 'pending'
                RETURNING ${bindingColumns}`, [input.bindingId, input.keyRemovalCheckId, input.result]);
            return rows[0] ? fromBindingRow(rows[0]) : undefined;
        },
        async consume(input: PrivateRepairBrokerConsumeInput): Promise<PrivateRepairBrokerConsumeResult> {
            // The unique occurrence insert is the pre-effect claim. A withdrawal that
            // commits first makes the SELECT empty; one that commits after this statement
            // leaves this already admitted operation able to finish at its natural boundary.
            const { rows } = await pool.query<BindingRow>(`
                WITH claimed AS (
                    INSERT INTO broker_repair_operation (binding_id, occurrence_start_date, operation_id, digest)
                    SELECT binding_id, $3, $4, $5 FROM broker_repair_binding
                    WHERE binding_id = $1 AND credential_revision = $2 AND activated AND NOT withdrawn
                        AND account_signing_public_key IS NOT NULL AND installation_public_key IS NOT NULL
                        AND repair_private_key IS NOT NULL AND public_enrollment IS NOT NULL
                    ON CONFLICT (binding_id, occurrence_start_date) DO NOTHING
                    RETURNING binding_id
                )
                SELECT binding.* FROM broker_repair_binding binding JOIN claimed USING (binding_id)`, [
                input.bindingId, input.credentialRevision, input.occurrenceStartDate, input.operationId, input.digest,
            ]);
            const row = rows[0];
            if (row) return { kind: 'consumed', binding: fromBindingRow(row), operationId: input.operationId, digest: input.digest };

            const operation = await pool.query<OperationRow>(`SELECT operation_id, digest, result
                FROM broker_repair_operation WHERE binding_id = $1 AND occurrence_start_date = $2`,
            [input.bindingId, input.occurrenceStartDate]);
            const prior = operation.rows[0];
            if (prior) {
                if (prior.operation_id !== input.operationId || prior.digest !== input.digest) return { kind: 'conflict' };
                return prior.result === null ? { kind: 'uncertain' } : { kind: 'settled', result: prior.result };
            }

            return { kind: 'unavailable' };
        },
        async settle(input: Readonly<{ bindingId: string; occurrenceStartDate: string; result: object }>): Promise<void> {
            await pool.query(`UPDATE broker_repair_operation SET result = $3
                WHERE binding_id = $1 AND occurrence_start_date = $2 AND result IS NULL`,
            [input.bindingId, input.occurrenceStartDate, input.result]);
        },
    };
}
