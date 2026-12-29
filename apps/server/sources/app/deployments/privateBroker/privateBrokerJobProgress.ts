import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { connectPrivateBrokerStore } from './privateBrokerStore';

type Store = Awaited<ReturnType<typeof connectPrivateBrokerStore>>;

export function createPrivateBrokerJobProgress(store: Store, operationId: string, manualScheduleResourceId?: string) {
    let last: { ok: true; result: JsonValue } | undefined;
    return {
        async publish(result: JsonValue, entryDigest?: string) {
            const success = { ok: true as const, result };
            const written = await store.pool.query(
                `WITH written AS (
                    UPDATE broker_operation SET result = $2::jsonb
                    WHERE operation_id = $1 AND (result IS NULL OR result ? 'progress') RETURNING operation_id
                ), remembered AS (
                    UPDATE broker_credential_binding SET target = jsonb_set(target, '{manualOperations}',
                        COALESCE(target->'manualOperations', '{}'::jsonb) || jsonb_build_object($4::text, $1::text))
                    WHERE resource_id = $3 AND $4::text IS NOT NULL AND EXISTS (SELECT 1 FROM written)
                ) SELECT operation_id FROM written`,
                [operationId, { progress: success }, manualScheduleResourceId ?? null, entryDigest ?? null],
            );
            if (!written.rowCount) throw new Error('Broker operation progress could not be recorded');
            last = success;
        },
        last: () => last,
        async readOutcome() {
            const row = await store.readOutcome(operationId);
            if (row && typeof row.result === 'object' && row.result !== null && 'progress' in row.result) {
                return { ...row, result: row.result.progress };
            }
            return row;
        },
        async releaseUnsent(digest: string) {
            await store.pool.query("DELETE FROM broker_operation WHERE operation_id = $1 AND digest = $2 AND (result IS NULL OR result ? 'progress')",
                [operationId, digest]);
        },
        async settle(result: object) {
            if (!last) return store.settle(operationId, result);
            await store.pool.query("UPDATE broker_operation SET result = $2 WHERE operation_id = $1 AND result ? 'progress'",
                [operationId, result]);
        },
    };
}
