import { createHash } from 'node:crypto';
import { PROJECT_SOURCE_ROW_CHANGE_ENTITY_PREFIX_V1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { z } from 'zod/mini';

const common = {
    sourceId: z.string().check(z.minLength(1)),
    revision: z.number().check(z.int(), z.nonnegative()),
};
const storedRowChangeSchema = z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('metadata'), ...common }),
    z.strictObject({ kind: z.literal('catalog'), ...common, teamIds: z.array(z.string().check(z.minLength(1))) }),
]);
export type StoredProjectSourceRowChange = z.infer<typeof storedRowChangeSchema>;

/** A per-kind address keeps a later metadata edit from replacing an audience change. */
export function projectSourceRowChangeEntityId(change: StoredProjectSourceRowChange): string {
    return PROJECT_SOURCE_ROW_CHANGE_ENTITY_PREFIX_V1
        + createHash('sha256').update(change.kind).update(':').update(change.sourceId).digest('hex');
}

export function isProjectSourceRowChange(row: Readonly<{ kind: string; entityId: string }>): boolean {
    return row.kind === 'account' && row.entityId.startsWith(PROJECT_SOURCE_ROW_CHANGE_ENTITY_PREFIX_V1);
}

export function readStoredProjectSourceRowChange(
    row: Readonly<{ kind: string; entityId: string; hint: unknown }>,
): StoredProjectSourceRowChange | undefined {
    if (!isProjectSourceRowChange(row)) return undefined;
    const parsed = storedRowChangeSchema.safeParse(row.hint);
    return parsed.success && projectSourceRowChangeEntityId(parsed.data) === row.entityId ? parsed.data : undefined;
}
