import { SavedDatabaseQueryReadResultV1Schema } from './savedDatabaseQuery.js';
import { createDatabaseEngineCapabilityV1Schema } from '@happier-dev/protocol/plugins/contributions/databaseEngines';
import { z } from 'zod/mini';
import type { PluginJsonValueV2 } from '@happier-dev/protocol/plugins/contributions/jsonSchema';
import { DeploymentEnvironmentRefV1Schema } from '@happier-dev/protocol/deployments/deploymentEnvironmentRefV1';
import { AutomationDatabaseSubjectReadV1Schema } from '@happier-dev/protocol/automations/automationSubjectV1';
import { DatabaseConnectionTargetV1Schema, DatabaseEngineIdV1Schema, DatabaseTargetV1Schema, DatabaseWorktreeTargetV1Schema } from './databaseTargets.js';
import { DatabaseAccessSummaryV1Schema, DatabaseOperationClassV1Schema } from './databaseAccess.js';
import { DatabaseStatsObservationV1Schema, DatabaseStatsSizeV1Schema } from './databaseStats.js';
import {
    DatabaseRelationV1Schema,
    type DatabaseRelationV1,
    DatabaseOrderV1Schema,
    type DatabaseOrderV1,
    type DatabaseFilterV1,
    DatabaseFilterV1Schema,
    DatabaseRowsBindingV1Schema,
    type DatabaseRowsBindingV1,
    DatabaseRowsContinuationV1Schema,
    type DatabaseRowsContinuationV1,
    DatabasePageDemandV1Schema,
    type DatabasePageDemandV1,
    DatabaseStatementV1Schema,
    type DatabaseStatementV1,
    DatabaseReadStatementInputV1Schema,
    type DatabaseReadStatementInputV1,
    DatabaseWriteStatementInputV1Schema,
    type DatabaseWriteStatementInputV1,
    type DatabaseStatementRunInputV1,
    DatabaseCellReadOperandV1Schema,
    DatabaseStatsOperationInputV1Schema,
    type DatabaseStatsOperationInputV1,
    databaseOperationContextV1 as operationContext
} from './databaseOperands.js';
import { DatabaseContinuationV1Schema, type DatabaseContinuationV1, DatabaseCompletenessV1Schema, type DatabaseCompletenessV1, relationCatalogueCursorSchema, relationCatalogueFilters } from './databaseContinuations.js';

import {
    DatabaseCellV1Schema, DatabaseColumnV1Schema, DatabaseNamedCellV1Schema, DatabaseRowV1Schema,
    DatabaseValueV1Schema, DatabaseValueRangeV1Schema, DatabaseWriteValueV1Schema,
    type DatabaseValueV1,
} from './databaseValues.js';

import { SavedDatabaseQueryProvenanceV1Schema } from './savedDatabaseQuery.js';

const name = z.string().check(z.minLength(1));
const nonnegativeInteger = z.number().check(z.int(), z.nonnegative());
const positiveInteger = z.number().check(z.int(), z.positive());
const count = z.string().check(z.regex(/^\d+$/u));

export const DATABASE_OPERATION_NAMES_V1 = [
    'describe', 'schemas.list', 'relations.list', 'relation.structure', 'rows.read',
    'cell.read', 'statement.run', 'statement.explain', 'edits.apply', 'stats.read', 'activity.cancel', 'stats.enable',
] as const;
export const DatabaseOperationNameV1Schema = z.enum(DATABASE_OPERATION_NAMES_V1);
export type DatabaseOperationNameV1 = z.infer<typeof DatabaseOperationNameV1Schema>;
export const DatabaseCapabilityV1Schema = createDatabaseEngineCapabilityV1Schema(DatabaseOperationNameV1Schema);
export type DatabaseCapabilityV1 = z.infer<typeof DatabaseCapabilityV1Schema>;

export const DatabaseDescribeInputV1Schema = z.strictObject({
    operation: z.literal('describe'), ...operationContext,
    // Initial Connect verifies the supplied address. A mounted Describe reuses the admitted connection.
});
export type DatabaseDescribeInputV1 = z.infer<typeof DatabaseDescribeInputV1Schema>;
export const DatabaseSchemasListInputV1Schema = z.strictObject({
    operation: z.literal('schemas.list'), ...operationContext, database: z.optional(name),
    search: z.optional(z.string()), page: z.strictObject({ rows: positiveInteger, after: z.optional(name) }),
});
export type DatabaseSchemasListInputV1 = z.infer<typeof DatabaseSchemasListInputV1Schema>;
export const DatabaseRelationsListInputV1Schema = z.strictObject({
    operation: z.literal('relations.list'), ...operationContext, database: z.optional(name), ...relationCatalogueFilters,
    page: z.strictObject({ rows: positiveInteger, after: z.optional(relationCatalogueCursorSchema) }),
});
export type DatabaseRelationsListInputV1 = z.infer<typeof DatabaseRelationsListInputV1Schema>;
export const DatabaseRelationStructureInputV1Schema = z.strictObject({
    operation: z.literal('relation.structure'), ...operationContext, relation: DatabaseRelationV1Schema,
});
export type DatabaseRelationStructureInputV1 = z.infer<typeof DatabaseRelationStructureInputV1Schema>;
export const DatabaseRowsReadInputV1Schema = z.strictObject({
    operation: z.literal('rows.read'), ...operationContext, relation: DatabaseRelationV1Schema, columns: z.array(name),
    filter: z.optional(DatabaseFilterV1Schema), order: z.array(DatabaseOrderV1Schema),
    page: z.strictObject({ rows: positiveInteger, continuation: z.optional(DatabaseRowsContinuationV1Schema) }),
});
export type DatabaseRowsReadInputV1 = z.infer<typeof DatabaseRowsReadInputV1Schema>;
export const DatabaseCellReadInputV1Schema = z.strictObject({
    operation: z.literal('cell.read'), ...DatabaseCellReadOperandV1Schema.shape, range: DatabaseValueRangeV1Schema,
});
export type DatabaseCellReadInputV1 = z.infer<typeof DatabaseCellReadInputV1Schema>;
export const DatabaseStatementExplainInputV1Schema = z.strictObject({
    operation: z.literal('statement.explain'), ...operationContext,
    statement: DatabaseStatementV1Schema, mode: z.enum(['plan', 'analyze']), accessMode: DatabaseOperationClassV1Schema,
});
export type DatabaseStatementExplainInputV1 = z.infer<typeof DatabaseStatementExplainInputV1Schema>;

const key = z.array(DatabaseNamedCellV1Schema).check(z.minLength(1));
const writes = z.array(z.strictObject({ column: name, value: DatabaseWriteValueV1Schema }));
export const DatabaseEditV1Schema = z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('insert'), values: writes }),
    z.strictObject({ kind: z.literal('update'), key, values: writes.check(z.minLength(1)), original: z.array(DatabaseNamedCellV1Schema).check(z.minLength(1)) }),
    z.strictObject({ kind: z.literal('delete'), key }),
]);
export type DatabaseEditV1 = z.infer<typeof DatabaseEditV1Schema>;
export const DatabaseEditsApplyInputV1Schema = z.strictObject({
    operation: z.literal('edits.apply'), ...operationContext, relation: DatabaseRelationV1Schema,
    changes: z.array(DatabaseEditV1Schema).check(z.minLength(1)),
});
export type DatabaseEditsApplyInputV1 = z.infer<typeof DatabaseEditsApplyInputV1Schema>;
export const DatabaseActivityCancelInputV1Schema = z.strictObject({
    operation: z.literal('activity.cancel'), ...operationContext, activityKey: name, queryStartedAt: name,
});
export const DatabaseStatsEnableInputV1Schema = z.strictObject({
    operation: z.literal('stats.enable'), ...operationContext,
});
export const DatabaseOperationInputV1Schema = z.union([
    DatabaseDescribeInputV1Schema, DatabaseSchemasListInputV1Schema, DatabaseRelationsListInputV1Schema,
    DatabaseRelationStructureInputV1Schema, DatabaseRowsReadInputV1Schema, DatabaseCellReadInputV1Schema,
    DatabaseReadStatementInputV1Schema, DatabaseWriteStatementInputV1Schema, DatabaseStatementExplainInputV1Schema, DatabaseEditsApplyInputV1Schema,
    DatabaseStatsOperationInputV1Schema, DatabaseActivityCancelInputV1Schema, DatabaseStatsEnableInputV1Schema,
]);
export type DatabaseOperationInputV1 = z.infer<typeof DatabaseOperationInputV1Schema>;

export const DatabaseDescriptorV1Schema = z.strictObject({
    target: DatabaseTargetV1Schema, label: z.string(), engine: DatabaseEngineIdV1Schema,
    /** Connection owner projects only the public host and explicit port, never credentials or URL options. */
    endpointLabel: z.optional(z.string().check(z.minLength(1))),
    databaseName: z.optional(name),
    engineVersion: z.optional(name),
    /** The managed connection owner reports when TLS cannot verify the server's identity. */
    endpointTrust: z.optional(z.literal('encrypted_unverified')),
    origin: z.strictObject({
        label: z.string(),
        environment: z.optional(z.enum(['development', 'preview', 'production'])),
        /** The admitted Environment name when the origin label names the managed provider. */
        environmentName: z.optional(z.string()),
        /** The Project name disclosed to the catalogue requester. */
        projectName: z.optional(z.string()),
    }),
    capabilities: z.array(DatabaseCapabilityV1Schema),
    access: z.optional(DatabaseAccessSummaryV1Schema),
    /** Authored identity projected by the public Database read producer. */
    automationSubject: z.optional(AutomationDatabaseSubjectReadV1Schema),
    placement: z.strictObject({ serverId: name, accountId: name, machineId: name, installationId: name }),
});
export type DatabaseDescriptorV1 = z.infer<typeof DatabaseDescriptorV1Schema>;
export const DatabaseWorktreeScopeV1Schema = z.omit(DatabaseWorktreeTargetV1Schema, { source: true });

/** Connect selects a concrete worktree or Environment, or the executing Machine alone; Project listing spans worktrees. */
const databaseTargetsConnectScopes = [
        DatabaseWorktreeScopeV1Schema,
        z.strictObject({ kind: z.literal('environment'), environment: DeploymentEnvironmentRefV1Schema }),
        z.strictObject({ kind: z.literal('machine'), serverId: name, accountId: name }),
] as const;
export const DatabaseTargetsConnectScopeV1Schema = z.discriminatedUnion('kind', databaseTargetsConnectScopes);
export const DatabaseTargetsListInputV1Schema = z.strictObject({
    scope: z.discriminatedUnion('kind', [
        DatabaseConnectionTargetV1Schema,
        DatabaseWorktreeScopeV1Schema,
        z.extend(databaseTargetsConnectScopes[1], {
            selection: z.optional(z.discriminatedUnion('kind', [
                z.strictObject({ kind: z.literal('native_service'), service: name }),
                z.strictObject({ kind: z.literal('managed_link'), targetLinkId: name }),
            ])),
        }),
        z.strictObject({ kind: z.literal('project'), accountId: name, installationId: name, projectKey: name }),
        // The calling Session's own checkout. An Agent has no other way to name its Project.
        z.strictObject({ kind: z.literal('session') }),
        z.strictObject({ kind: z.literal('catalog'), content: z.optional(z.literal('savedQueries')), teamId: z.optional(name), projectKey: z.optional(name), cursor: z.optional(name) }),
    ]),
    /**
     * Asks a worktree list to add `dotenvDiscovery`. Earlier 0.3 readers refuse a list that carries it, and earlier
     * daemons refuse this field, so only a separate read of those details sends it, never the list a page needs.
     */
    include: z.optional(z.literal('dotenvDiscovery')),
});
export type DatabaseTargetsListInputV1 = z.infer<typeof DatabaseTargetsListInputV1Schema>;
export const DatabaseTargetsListResultV1Schema = z.strictObject({
    targets: z.array(DatabaseDescriptorV1Schema), completeness: DatabaseCompletenessV1Schema,
    dotenvFilesRead: z.optional(z.array(name)),
    /** Present only when the request's `include` names it. */
    dotenvDiscovery: z.optional(z.discriminatedUnion('kind', [
        z.strictObject({ kind: z.literal('checked'), missingFiles: z.array(name) }),
        z.strictObject({ kind: z.literal('skipped'), reason: z.enum(['no_declared_config', 'workspace_missing']) }),
    ])),
    dotenvUnavailable: z.optional(z.array(z.strictObject({
        code: z.literal('project_environment_binding_unavailable'),
        details: z.strictObject({ file: name, name: z.optional(name), code: name }),
    }))),
    nextCursor: z.optional(name),
    savedQueries: z.optional(z.array(SavedDatabaseQueryReadResultV1Schema)),
});
export type DatabaseTargetsListResultV1 = z.infer<typeof DatabaseTargetsListResultV1Schema>;

export const DatabaseRelationSummaryV1Schema = z.strictObject({
    relation: DatabaseRelationV1Schema, kind: z.enum(['table', 'view', 'materialized_view']), estimatedRows: z.optional(count),
    size: z.optional(DatabaseStatsSizeV1Schema),
});
export type DatabaseRelationSummaryV1 = z.infer<typeof DatabaseRelationSummaryV1Schema>;
export const DatabaseIndexV1Schema = z.strictObject({
    name, unique: z.boolean(), primary: z.boolean(),
    columns: z.array(z.union([
        z.strictObject({ kind: z.literal('column'), column: name, direction: z.optional(z.enum(['asc', 'desc'])) }),
        z.strictObject({ kind: z.literal('expression'), expression: z.string(), direction: z.optional(z.enum(['asc', 'desc'])) }),
    ])), predicate: z.optional(z.string()),
});
export type DatabaseIndexV1 = z.infer<typeof DatabaseIndexV1Schema>;
export const DatabaseForeignKeyV1Schema = z.strictObject({
    name, columns: z.array(name).check(z.minLength(1)), target: DatabaseRelationV1Schema,
    targetColumns: z.array(name).check(z.minLength(1)),
}).check(z.refine(value => value.columns.length === value.targetColumns.length, { message: 'Foreign key columns must align.' }));
export type DatabaseForeignKeyV1 = z.infer<typeof DatabaseForeignKeyV1Schema>;
export const DatabaseIncomingForeignKeyV1Schema = z.strictObject({
    name, source: DatabaseRelationV1Schema,
    sourceColumns: z.array(name).check(z.minLength(1)),
    targetColumns: z.array(name).check(z.minLength(1)),
}).check(z.refine(value => value.sourceColumns.length === value.targetColumns.length, { message: 'Foreign key columns must align.' }));
export type DatabaseIncomingForeignKeyV1 = z.infer<typeof DatabaseIncomingForeignKeyV1Schema>;
export const DatabaseRelationStructureV1Schema = z.strictObject({
    relation: DatabaseRelationV1Schema, kind: z.enum(['table', 'view', 'materialized_view']),
    columns: z.array(z.extend(DatabaseColumnV1Schema, { nullable: z.boolean(), generated: z.boolean() })),
    primaryKey: z.array(name), indexes: z.array(DatabaseIndexV1Schema), foreignKeys: z.array(DatabaseForeignKeyV1Schema),
    incomingForeignKeys: z.optional(z.array(DatabaseIncomingForeignKeyV1Schema)),
    viewDefinition: z.optional(z.string()), capabilities: z.array(DatabaseCapabilityV1Schema),
});
export type DatabaseRelationStructureV1 = z.infer<typeof DatabaseRelationStructureV1Schema>;

export const DatabaseRowsResultV1Schema = z.strictObject({
    columns: z.array(DatabaseColumnV1Schema), rows: z.array(DatabaseRowV1Schema),
    estimate: z.optional(count), completeness: DatabaseCompletenessV1Schema,
}).check(z.refine(value => value.rows.every(row => row.cells.length === value.columns.length)
    && (!value.completeness.complete || value.rows.every(row => row.cells.every(cell => cell.type !== 'partial'))),
{ message: 'Rows must align with columns and partial cells require incomplete results.' }));
export type DatabaseRowsResultV1 = z.infer<typeof DatabaseRowsResultV1Schema>;
export const DatabaseStatementResultV1Schema = z.safeExtend(DatabaseRowsResultV1Schema, {
    command: z.optional(z.string()), affectedRows: z.optional(count), durationMs: z.optional(z.number().check(z.nonnegative())),
});
export type DatabaseStatementResultV1 = z.infer<typeof DatabaseStatementResultV1Schema>;
export const DatabaseCellResultV1Schema = z.strictObject({
    value: DatabaseCellV1Schema, completeness: DatabaseCompletenessV1Schema,
}).check(z.refine(value => !value.completeness.complete || value.value.type !== 'partial',
{ message: 'A partial cell requires an incomplete result.' }));
export type DatabaseCellResultV1 = z.infer<typeof DatabaseCellResultV1Schema>;

export const DatabaseFailureCauseV1Schema = z.strictObject({
    source: z.enum(['engine', 'platform', 'transport']), code: name, message: z.string(),
    position: z.optional(positiveInteger), statementIndex: z.optional(nonnegativeInteger),
    constraint: z.optional(name), hint: z.optional(z.string()),
});
export type DatabaseFailureCauseV1 = z.infer<typeof DatabaseFailureCauseV1Schema>;
export const DatabaseStatementCostV1Schema = z.strictObject({
    estimatedBytes: z.optional(count),
    estimatedBytesAccuracy: z.optional(z.enum(['precise', 'upper_bound'])),
    maximumBytesBilled: z.optional(count),
    billedBytes: z.optional(count),
    preview: z.optional(name),
    estimatedUsd: z.optional(z.number().check(z.nonnegative())),
    billedUsd: z.optional(z.number().check(z.nonnegative())),
    billingObservation: z.optional(z.strictObject({ id: name, observedAt: z.number().check(z.int(), z.nonnegative()) })),
    /** Only a metadata read of this accepted provider job can establish Usage. */
    billingPending: z.optional(z.strictObject({ id: name, observedAt: z.number().check(z.int(), z.nonnegative()), cursor: name })),
});
export type DatabaseStatementCostV1 = z.infer<typeof DatabaseStatementCostV1Schema>;

export const DatabaseFailureV1Schema = z.discriminatedUnion('status', [
    z.strictObject({ ok: z.literal(false), status: z.literal('failed'), cost: z.optional(DatabaseStatementCostV1Schema), code: name, reason: z.optional(z.string()), cause: z.optional(DatabaseFailureCauseV1Schema) }),
    z.strictObject({ ok: z.literal(false), status: z.literal('unavailable'), cost: z.optional(DatabaseStatementCostV1Schema), code: name, reason: z.string() }),
    z.strictObject({ ok: z.literal(false), status: z.literal('cancelled'), cost: z.optional(DatabaseStatementCostV1Schema), code: z.literal('database_cancelled'), reason: z.optional(z.string()) }),
    z.strictObject({ ok: z.literal(false), status: z.literal('outcome_unknown'), code: z.literal('database_outcome_unknown'), cause: z.optional(DatabaseFailureCauseV1Schema) }),
    z.strictObject({ ok: z.literal(false), status: z.literal('conflict'), code: z.literal('database_edit_conflict'), changeIndex: nonnegativeInteger, reason: z.enum(['row_changed', 'row_missing', 'relation_changed']) }),
]);
export type DatabaseFailureV1 = z.infer<typeof DatabaseFailureV1Schema>;
const explainPlanJson: z.ZodMiniType<PluginJsonValueV2, PluginJsonValueV2> = z.json();

export const DatabaseOperationResultV1Schema = z.union([
    DatabaseFailureV1Schema,
    z.strictObject({ ok: z.literal(true), operation: z.literal('describe'), descriptor: DatabaseDescriptorV1Schema }),
    z.strictObject({ ok: z.literal(true), operation: z.literal('schemas.list'), schemas: z.array(z.strictObject({ name })), completeness: DatabaseCompletenessV1Schema }),
    z.strictObject({ ok: z.literal(true), operation: z.literal('relations.list'), relations: z.array(DatabaseRelationSummaryV1Schema), completeness: DatabaseCompletenessV1Schema }),
    z.strictObject({ ok: z.literal(true), operation: z.literal('relation.structure'), structure: DatabaseRelationStructureV1Schema }),
    z.strictObject({ ok: z.literal(true), operation: z.literal('rows.read'), result: DatabaseRowsResultV1Schema }),
    z.safeExtend(DatabaseCellResultV1Schema, { ok: z.literal(true), operation: z.literal('cell.read') }),
    z.strictObject({ ok: z.literal(true), operation: z.literal('statement.run'), results: z.array(DatabaseStatementResultV1Schema),
        provenance: z.optional(SavedDatabaseQueryProvenanceV1Schema),
        cost: z.optional(DatabaseStatementCostV1Schema),
        // This scopes completeness to the ordered entry list. Absence means all
        // native entries are present; each entry separately describes its rows.
        completeness: z.optional(DatabaseCompletenessV1Schema) }),
    z.strictObject({ ok: z.literal(true), operation: z.literal('statement.explain'), format: z.enum(['text', 'json']), plan: z.union([z.string(), explainPlanJson]), completeness: DatabaseCompletenessV1Schema }),
    z.strictObject({ ok: z.literal(true), operation: z.literal('edits.apply'), status: z.literal('committed'), inserted: count, updated: count, deleted: count }),
    z.strictObject({ ok: z.literal(true), operation: z.literal('stats.read'), observation: DatabaseStatsObservationV1Schema }),
    z.strictObject({ ok: z.literal(true), operation: z.literal('activity.cancel'), status: z.enum(['signal_sent', 'activity_ended', 'signal_failed']) }),
    z.strictObject({ ok: z.literal(true), operation: z.literal('stats.enable'), status: z.enum(['enabled', 'restart_required']) }),
]);
export type DatabaseOperationResultV1 = z.infer<typeof DatabaseOperationResultV1Schema>;
