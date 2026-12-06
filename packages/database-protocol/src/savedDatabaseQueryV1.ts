import { DatabaseValueV1Schema } from '@happier-dev/plugin-sdk/database';
import {
    defineProtocolArray,
    defineProtocolLiteral,
    defineProtocolNumber,
    defineProtocolObject,
    defineProtocolString,
    defineProtocolUnion,
    type ProtocolSchemaOutput,
} from '@happier-dev/plugin-sdk/protocol';

const id = defineProtocolString({ minLength: 1 });
const revision = defineProtocolNumber({ integer: true, minimum: 1 });
const closed = { policy: 'closed' } as const;

const referenceFields = { ownerAccountId: id, rowId: id, revision } as const;

/** Address one immutable revision in its owning Account. */
export const SavedDatabaseQueryRefV1Schema = defineProtocolObject(referenceFields, closed);
export type SavedDatabaseQueryRefV1 = ProtocolSchemaOutput<typeof SavedDatabaseQueryRefV1Schema>;

/** Revision provenance for Workbench execution. Hosted execution can apply its own policy. */
export const SavedDatabaseQueryTrustStatusV1Schema = defineProtocolUnion([
    defineProtocolLiteral('draft'),
    defineProtocolLiteral('verified'),
    defineProtocolLiteral('deprecated'),
]);
export type SavedDatabaseQueryTrustStatusV1 = ProtocolSchemaOutput<typeof SavedDatabaseQueryTrustStatusV1Schema>;

const definitionMetadata = {
    ...referenceFields,
    queryId: id,
    label: id,
    connectionRef: defineProtocolObject({ ownerAccountId: id, connectionId: id }, closed),
    parameters: defineProtocolArray(defineProtocolObject({
        name: id,
        defaultValue: DatabaseValueV1Schema.optional(),
    }, closed)),
    visibility: defineProtocolUnion([defineProtocolLiteral('private'), defineProtocolLiteral('shared')]),
} as const;

/** Full definition as assembled by Workbench, including its exact-revision certification when present. */
export const SavedDatabaseQueryV1Schema = defineProtocolObject({
    ...definitionMetadata,
    sql: id,
    certification: defineProtocolObject({
        revision,
        certifierAccountId: id,
        certifiedAtMs: defineProtocolNumber({ integer: true, minimum: 0 }),
    }, closed).optional(),
    deprecatedAtMs: defineProtocolNumber({ integer: true, minimum: 0 }).optional(),
}, closed);
export type SavedDatabaseQueryV1 = ProtocolSchemaOutput<typeof SavedDatabaseQueryV1Schema>;

/** Metadata for the addressed revision, with SQL only for an authorized definition reader. */
export const SavedDatabaseQueryReadResultV1Schema = defineProtocolObject({
    ...definitionMetadata,
    status: SavedDatabaseQueryTrustStatusV1Schema,
    sql: id.optional(),
}, closed);
export type SavedDatabaseQueryReadResultV1 = ProtocolSchemaOutput<typeof SavedDatabaseQueryReadResultV1Schema>;

/** Reference any existing revision in database.statement.run. P3 decides access. Values follow definition order. */
export const SavedDatabaseQueryStatementOperandV1Schema = defineProtocolObject({
    savedQuery: SavedDatabaseQueryRefV1Schema,
    parameters: defineProtocolArray(DatabaseValueV1Schema),
}, closed);
export type SavedDatabaseQueryStatementOperandV1 = ProtocolSchemaOutput<typeof SavedDatabaseQueryStatementOperandV1Schema>;
