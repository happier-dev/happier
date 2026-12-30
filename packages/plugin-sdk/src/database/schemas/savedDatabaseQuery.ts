import { z } from 'zod/mini';
import { DatabaseConnectionRefV1Schema, SavedDatabaseQueryRefV1Schema } from '@happier-dev/protocol/databases/databaseTargetIdentityV1';
import { DatabaseValueV1Schema } from './databaseValues.js';

const id = z.string().check(z.minLength(1));
const revision = z.number().check(z.int(), z.positive());
const time = z.number().check(z.int(), z.nonnegative());

export { SavedDatabaseQueryRefV1Schema };
export const SavedDatabaseQueryTrustStatusV1Schema = z.enum(['draft', 'verified', 'deprecated']);
export const DatabaseMaximumBytesBilledV1Schema = z.string().check(
    z.regex(/^[1-9][0-9]{0,18}$/u),
    z.refine(value => value.length < 19 || value <= '9223372036854775807'),
);
const definitionMetadata = z.extend(SavedDatabaseQueryRefV1Schema, {
    queryId: id,
    label: id,
    connectionRef: DatabaseConnectionRefV1Schema,
    parameters: z.array(z.strictObject({ name: id, defaultValue: z.optional(DatabaseValueV1Schema) })),
});
const visibility = z.enum(['private', 'shared']);
export const SavedDatabaseQueryRevisionContentV1Schema = z.extend(definitionMetadata, { visibility, sql: id });
export const SavedDatabaseQueryV1Schema = z.extend(SavedDatabaseQueryRevisionContentV1Schema, {
    certification: z.optional(z.strictObject({ revision, certifierAccountId: id, certifiedAtMs: time })),
    deprecatedAtMs: z.optional(time),
});
export const SavedDatabaseQueryReadResultV1Schema = z.extend(definitionMetadata, {
    chartParameterSources: z.optional(z.array(z.nullable(z.number().check(z.int(), z.nonnegative())))),
    visibility: z.optional(visibility),
    status: SavedDatabaseQueryTrustStatusV1Schema, sql: z.optional(id),
    access: z.enum(['owner', 'edit', 'view']),
    verifiedByAccountId: z.optional(id),
    contentDigest: z.string().check(z.regex(/^[0-9a-f]{64}$/u)),
});
export const SavedDatabaseQueryStatementOperandV1Schema = z.strictObject({
    savedQuery: SavedDatabaseQueryRefV1Schema, parameters: z.array(DatabaseValueV1Schema),
});
export const SavedDatabaseQueryProvenanceV1Schema = z.strictObject({
    savedQuery: SavedDatabaseQueryRefV1Schema, status: SavedDatabaseQueryTrustStatusV1Schema,
});
