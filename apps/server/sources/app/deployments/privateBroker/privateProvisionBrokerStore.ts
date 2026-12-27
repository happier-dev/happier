import type { Pool } from 'pg';
import { z } from 'zod/mini';

import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { AcquireResultV1Schema, type AcquireResultV1 } from '@happier-dev/protocol/machines/managed/providerFactsV1';

import type { HomeComputerLaunch } from '@/app/sandboxes/homeComputeProviders';

const install = `
    CREATE TABLE IF NOT EXISTS broker_computer_form (
        broker_id text NOT NULL,
        arm_id text NOT NULL,
        home_id text NOT NULL,
        account_id text NOT NULL,
        serialized_arm text NOT NULL,
        withdrawn boolean NOT NULL DEFAULT false,
        PRIMARY KEY (broker_id, arm_id)
    );
    ALTER TABLE broker_computer_form ADD COLUMN IF NOT EXISTS withdrawal_receipt jsonb;
    CREATE TABLE IF NOT EXISTS broker_computer_operation (
        operation_id text PRIMARY KEY,
        broker_id text NOT NULL,
        arm_id text NOT NULL,
        scheduled_for bigint NOT NULL,
        provider_id text,
        launch jsonb,
        lease_expires_at bigint,
        expires_at bigint,
        result jsonb,
        completion jsonb,
        UNIQUE (broker_id, arm_id, scheduled_for),
        FOREIGN KEY (broker_id, arm_id) REFERENCES broker_computer_form (broker_id, arm_id)
    );`;

/** What a person signed in their App, kept as it arrived. */
export type PrivateProvisionForm = Readonly<{
    brokerId: string;
    armId: string;
    homeId: string;
    accountId: string;
    /** Empty once the form is off, or its Account erased, and no computer needs it any more. */
    serializedArm: string;
}>;
/** One due time of a form, with the one computer it may have. */
export type PrivateProvisionOperation = Readonly<{
    operationId: string;
    scheduledFor: number;
    /** The entry this computer is at, whatever the operator's list says now. */
    provider: string;
    launch: HomeComputerLaunch;
    expiresAt: number;
    result: unknown;
    completion: unknown;
}>;

/** No computer exists for this due time, and none can be made for it any more. */
export const privateProvisionCleanedSchema = z.strictObject({
    state: z.literal('cleaned'),
    providerResource: z.optional(StrictJsonValueSchema),
});
type PrivateProvisionCleaned = z.output<typeof privateProvisionCleanedSchema>;

type FormRow = { broker_id: string; arm_id: string; home_id: string; account_id: string; serialized_arm: string; withdrawn: boolean; withdrawal_receipt: unknown };
type OperationRow = {
    operation_id: string; broker_id: string; arm_id: string; scheduled_for: string; provider_id: string | null;
    launch: HomeComputerLaunch | null; lease_expires_at: string | null; expires_at: string | null; result: unknown; completion: unknown;
};

/** An operation keeps the sealed form while a computer may exist for it. A provider that refused the create never made one. */
const operationKeepsForm = `EXISTS (SELECT 1 FROM broker_computer_operation operation
    WHERE operation.broker_id = form.broker_id AND operation.arm_id = form.arm_id
        AND operation.result ->> 'state' IS DISTINCT FROM 'cleaned'
        AND operation.result ->> 'kind' IS DISTINCT FROM 'rejected')`;
const eraseForm = `UPDATE broker_computer_form form SET withdrawn = true,
    serialized_arm = CASE WHEN ${operationKeepsForm} THEN form.serialized_arm ELSE '' END`;
/** One due time is closed: unless a computer still needs it, the form goes when its Account is erased, or when it is off and the receipt is signed. */
const eraseUnneededForm = `${eraseForm} WHERE form.broker_id = $1 AND form.arm_id = $2 AND ($3 OR form.withdrawal_receipt IS NOT NULL)`;
/** The form that may still start something, locked against a withdrawal in between. */
const activeForm = `SELECT broker_id, arm_id FROM broker_computer_form
    WHERE broker_id = $1 AND arm_id = $2 AND NOT withdrawn FOR UPDATE`;

function json(value: unknown): string {
    const text = JSON.stringify(value);
    if (text === undefined) throw new TypeError('Broker result must be JSON serializable');
    return text;
}
function formFromRow(row: FormRow): PrivateProvisionForm {
    return { brokerId: row.broker_id, armId: row.arm_id, homeId: row.home_id, accountId: row.account_id, serializedArm: row.serialized_arm };
}
/** A due time closed or refused before a launch was recorded has no computer to operate on. */
function operationFromRow(row: OperationRow | undefined): PrivateProvisionOperation | undefined {
    return !row || row.provider_id === null || row.launch === null || row.expires_at === null ? undefined : {
        operationId: row.operation_id, scheduledFor: Number(row.scheduled_for), provider: row.provider_id, launch: row.launch,
        expiresAt: Number(row.expires_at), result: row.result, completion: row.completion };
}

/** The Broker's own record of signed forms, and of the one computer each of their due times may have. */
export async function connectPrivateProvisionBrokerStore(pool: Pool, input: Readonly<{ now?: () => number }> = {}) {
    await pool.query(install);
    const now = input.now ?? (() => Date.now());
    const readRow = async (operationId: string): Promise<OperationRow | undefined> =>
        (await pool.query<OperationRow>('SELECT * FROM broker_computer_operation WHERE operation_id = $1', [operationId])).rows[0];
    const readForm = async (brokerId: string, armId: string) => {
        const { rows: [row] } = await pool.query<FormRow>(
            'SELECT * FROM broker_computer_form WHERE broker_id = $1 AND arm_id = $2', [brokerId, armId]);
        return row && { form: formFromRow(row), withdrawn: row.withdrawn, withdrawalReceipt: row.withdrawal_receipt };
    };
    const inTransaction = async <T>(run: (query: (text: string, values: unknown[]) => Promise<{ rowCount: number | null }>) => Promise<T>): Promise<T> => {
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            const done = await run((text, values) => client.query(text, values));
            await client.query('COMMIT');
            return done;
        } catch (error) {
            await client.query('ROLLBACK').catch(() => undefined);
            throw error;
        } finally {
            client.release();
        }
    };
    return {
        readForm,
        /** False when another form has this name, or when this one was turned off. */
        async pinForm(form: PrivateProvisionForm): Promise<boolean> {
            const inserted = await pool.query(`INSERT INTO broker_computer_form (broker_id, arm_id, home_id, account_id, serialized_arm)
                VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
            [form.brokerId, form.armId, form.homeId, form.accountId, form.serializedArm]);
            if (inserted.rowCount === 1) return true;
            const current = await readForm(form.brokerId, form.armId);
            return current !== undefined && !current.withdrawn && current.form.serializedArm === form.serializedArm;
        },
        /**
         * From here on no due time of this form is admitted. Its receipt is kept in place of the form, which stays only while
         * a computer needs it, or while there is no receipt (null) because the Broker no longer has the key to sign one.
         */
        async withdrawForm(brokerId: string, armId: string, receipt: unknown): Promise<void> {
            await inTransaction(async query => {
                await query('SELECT 1 FROM broker_computer_form WHERE broker_id = $1 AND arm_id = $2 FOR UPDATE', [brokerId, armId]);
                await query('UPDATE broker_computer_form SET withdrawn = true, withdrawal_receipt = $3::jsonb WHERE broker_id = $1 AND arm_id = $2',
                    [brokerId, armId, receipt === null ? null : json(receipt)]);
                await query(eraseUnneededForm, [brokerId, armId, false]);
            });
        },
        /**
         * Account erasure clears the forms no computer needs. It takes the lock an operation takes before its first
         * request to a provider; one whose computer may exist keeps the form for its exact cleanup.
         */
        async closeAccountForms(homeId: string, accountId: string): Promise<void> {
            await inTransaction(async query => {
                await query('SELECT 1 FROM broker_computer_form WHERE home_id = $1 AND account_id = $2 FOR UPDATE', [homeId, accountId]);
                await query(`${eraseForm} WHERE form.home_id = $1 AND form.account_id = $2`, [homeId, accountId]);
            });
        },
        async readOperation(operationId: string): Promise<PrivateProvisionOperation | undefined> {
            return operationFromRow(await readRow(operationId));
        },
        /**
         * Admits the computer of one due time, once. A repeated request gets the same operation back, also after the form
         * was turned off: what was admitted before is finished or cleaned up, never made twice.
         */
        async consumeProvision(input: Readonly<{
            brokerId: string; armId: string; operationId: string; scheduledFor: number; leaseExpiresAt: number; maxLeaseSeconds: number;
            occurrenceExpiresAt?: number;
            /** The provider entry the Home named, and what the Broker's own list makes with it; null when it makes nothing new there. */
            provider: string; launch: HomeComputerLaunch | null;
        }>): Promise<Readonly<{ kind: 'admitted'; operation: PrivateProvisionOperation; nativeResult?: AcquireResultV1 }>
            | Readonly<{ kind: 'refused'; code: string }> | Readonly<{ kind: 'replay'; result: unknown }> | null> {
            const { brokerId, armId, operationId, scheduledFor, leaseExpiresAt, provider, launch } = input;
            const admittedAt = now();
            const expiresAt = Math.min(leaseExpiresAt, admittedAt + input.maxLeaseSeconds * 1_000, input.occurrenceExpiresAt ?? Infinity);
            if (expiresAt > admittedAt) {
                // Only the fresh admission can record that an unavailable entry never reached a provider.
                const refusal = launch === null ? { kind: 'rejected', code: 'provider_unavailable' } satisfies AcquireResultV1 : null;
                const { rows } = await pool.query<OperationRow>(`WITH active AS (${activeForm})
                    INSERT INTO broker_computer_operation
                        (operation_id, broker_id, arm_id, scheduled_for, provider_id, launch, lease_expires_at, expires_at, result)
                    SELECT $3, broker_id, arm_id, $4::bigint, $5, $6::jsonb, $7::bigint, $8::bigint, $9::jsonb FROM active
                    ON CONFLICT DO NOTHING RETURNING *`,
                [brokerId, armId, operationId, scheduledFor, provider, launch && json(launch), leaseExpiresAt, expiresAt,
                    refusal && json(refusal)]);
                if (rows[0] && refusal) return { kind: 'refused', code: refusal.code };
                const admitted = operationFromRow(rows[0]);
                if (admitted) return { kind: 'admitted', operation: admitted };
            }
            let row = await readRow(operationId);
            if (!row || Number(row.lease_expires_at) !== leaseExpiresAt) return null;
            // Only a recorded refusal frees the due time for another entry: that provider certainly made nothing.
            const moved = row.provider_id !== provider && launch !== null
                && (await pool.query(`WITH active AS (${activeForm})
                    UPDATE broker_computer_operation operation SET provider_id = $4, launch = $5::jsonb, result = NULL
                    FROM active WHERE operation.operation_id = $3 AND operation.broker_id = active.broker_id AND operation.arm_id = active.arm_id
                        AND operation.result ->> 'kind' = 'rejected' AND operation.expires_at > $6`,
                [brokerId, armId, operationId, provider, json(launch), admittedAt])).rowCount === 1;
            if (row.provider_id !== provider) row = await readRow(operationId);
            if (row?.provider_id !== provider) return null;
            if (!moved && row.result == null) {
                // An earlier request got no answer, so from now on a refusal no longer says that nothing was made.
                await pool.query(`UPDATE broker_computer_operation SET result = $3::jsonb
                    WHERE operation_id = $1 AND provider_id = $2 AND result IS NULL`, [operationId, provider,
                    json({ kind: 'unknown', recovery: { reference: operationId, reason: 'unanswered_request' } } satisfies AcquireResultV1)]);
                row = await readRow(operationId);
            }
            if (row?.provider_id !== provider) return null;
            const native = row.result == null ? undefined : AcquireResultV1Schema.safeParse(row.result);
            if (native?.success && native.data.kind === 'rejected') return { kind: 'refused', code: native.data.code };
            const operation = operationFromRow(row);
            if (!operation) return null;
            if (operation.result == null) return { kind: 'admitted', operation };
            if (native?.success) return { kind: 'admitted', operation, nativeResult: native.data };
            return privateProvisionCleanedSchema.safeParse(operation.result).success ? null : { kind: 'replay', result: operation.result };
        },
        /**
         * Closes a due time nothing was made for, so that no later request can still make it. It meets an admission at the
         * same row: either that one came first and there may be a computer (false), or none can follow.
         */
        async closeUnmade(input: Readonly<{ brokerId: string; armId: string; operationId: string; scheduledFor: number; erasure: boolean }>): Promise<boolean> {
            return await inTransaction(async query => {
                const closed = await query(`INSERT INTO broker_computer_operation (operation_id, broker_id, arm_id, scheduled_for, result)
                    VALUES ($1, $2, $3, $4, '{"state":"cleaned"}'::jsonb)
                    ON CONFLICT (operation_id) DO UPDATE SET result = excluded.result
                        WHERE broker_computer_operation.result ->> 'kind' = 'rejected'`,
                [input.operationId, input.brokerId, input.armId, input.scheduledFor]);
                if (closed.rowCount !== 1) return false;
                await query(eraseUnneededForm, [input.brokerId, input.armId, input.erasure]);
                return true;
            });
        },
        /** What `closeUnmade` or `settleCleanup` recorded for this due time. */
        async readCleaned(operationId: string): Promise<PrivateProvisionCleaned | undefined> {
            const cleaned = privateProvisionCleanedSchema.safeParse((await readRow(operationId))?.result);
            return cleaned.success ? cleaned.data : undefined;
        },
        /** Keeps only that the computer is gone. */
        async settleCleanup(input: Readonly<{
            brokerId: string; armId: string; operationId: string; outcome: PrivateProvisionCleaned; erasure: boolean;
        }>): Promise<void> {
            const form = [input.brokerId, input.armId];
            await inTransaction(async query => {
                await query('SELECT 1 FROM broker_computer_form WHERE broker_id = $1 AND arm_id = $2 FOR UPDATE', form);
                const recorded = await query('UPDATE broker_computer_operation SET result = $2::jsonb WHERE operation_id = $1',
                    [input.operationId, json(input.erasure ? { state: 'cleaned' } : input.outcome)]);
                if (recorded.rowCount !== 1) throw new Error('Private provision operation is not recorded');
                await query(eraseUnneededForm, [...form, input.erasure]);
            });
        },
        async recordNativeProvisionResult(operationId: string, provider: string, result: AcquireResultV1): Promise<void> {
            // A refusal counts only as the first answer: after an open one the provider may have made the computer.
            // Before guest enrollment this column carries the native acquisition result. Once sealed, it carries the receipt.
            const updated = await pool.query(`UPDATE broker_computer_operation SET result = $2::jsonb
                WHERE operation_id = $1 AND provider_id = $3 AND (result IS NULL OR result = $2::jsonb
                    OR (result ->> 'kind' IN ('unknown', 'pending') AND $2::jsonb ->> 'kind' <> 'rejected'))`,
            [operationId, json(result), provider]);
            if (updated.rowCount !== 1) throw new Error('Private provision operation already has a different result');
        },
        async settleProvision(operationId: string, result: unknown): Promise<boolean> {
            const updated = await pool.query(`UPDATE broker_computer_operation SET result = $2::jsonb
                WHERE operation_id = $1 AND (result IS NULL OR result = ($2::jsonb -> 'nativeResult')) RETURNING operation_id`,
            [operationId, json(result)]);
            return updated.rowCount === 1;
        },
        /** Moves the deadline of the receipt it was made from. False when that one was replaced or cleaned up meanwhile. */
        async renewReceipt(operationId: string, previous: unknown, renewed: Readonly<{ expiresAt: number }>): Promise<boolean> {
            return (await pool.query(`UPDATE broker_computer_operation SET result = $3::jsonb, expires_at = $4::bigint
                WHERE operation_id = $1 AND result = $2::jsonb`, [operationId, json(previous), json(renewed), renewed.expiresAt])).rowCount === 1;
        },
        async settleCompletion(operationId: string, result: unknown): Promise<unknown | undefined> {
            await pool.query(`UPDATE broker_computer_operation SET completion = $2::jsonb
                WHERE operation_id = $1 AND completion IS NULL`, [operationId, json(result)]);
            return (await readRow(operationId))?.completion;
        },
    };
}
