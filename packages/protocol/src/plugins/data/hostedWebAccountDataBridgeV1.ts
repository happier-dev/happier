import { DesignCoverAddressV1Schema, DesignCoverPictureV1Schema } from '../../artifacts/artifactBinaryV1.js';
import * as zMini from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

import {
  PluginCollectionRowIdV1Schema,
  PluginCollectionUiQueryErrorV1Schema,
  PluginCollectionUiQueryRequestV1Schema,
  PluginCollectionUiRowV1Schema,
} from './collectionUiQueryWireV1.js';
import {
  PluginAccountCollectionContributionV1Schema,
  PluginCollectionMemberNameV1Schema,
} from './collectionContributionV1.js';
import {
  PluginAccountStorageJsonValueV1Schema,
  PluginAccountStorageLogicalKeyV1Schema,
} from './accountKvValueV1.js';
import { TaskResourceAddressV1Schema } from '../../todos/taskResourceV1.js';
import { ArtifactRevisionV1Schema } from '../../artifacts/artifactRevisionV1.js';
import { PluginUiJsonValueV1Schema } from '../contributions/ui/json.js';
import { AccountDataCollectionValueV1Schema } from './collectionLogicalValueV1.js';
import { PluginCollectionBatchAssertV1Schema } from './collectionRowV1.js';
import { PluginCollectionLogicalQueryV1Schema } from './collectionQueryWireV1.js';
import { PluginCollectionSharingSetGrantRequestV1Schema, PluginCollectionSharingRevokeGrantRequestV1Schema, PluginCollectionSharingRevokeTeamGrantsRequestV1Schema,
  PluginCollectionSharingAddressV1Schema, PluginCollectionSharingListRequestV1Schema } from './collectionSharingV1.js';
export { PLUGIN_HOSTED_WEB_ACCOUNT_DATA_BRIDGE_KIND_V1 } from './hostedWebAccountDataBridgeKindV1.js';

export const OpaqueHostedWebAccountDataQueryIdV1Schema = lazyZodSchema(() => z.string().check(z.minLength(1), z.maxLength(128), z.regex(/^[A-Za-z0-9_-]+$/u)));

const PluginHostedWebAccountDataDefinitionV1Schema = PluginAccountCollectionContributionV1Schema;

const AccountDataExpectedRevisionV1Schema = lazyZodSchema(() => z.union([z.number().check(z.int(), z.nonnegative()), z.literal('absent')]));
const AccountDataExpectedVersionV1Schema = lazyZodSchema(() => z.union([z.number().check(z.int(), z.nonnegative()), z.literal('absent')]));
const AccountDataCollectionMutationV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('put'),
    value: AccountDataCollectionValueV1Schema,
    expectedRevision: AccountDataExpectedRevisionV1Schema,
  }),
  z.strictObject({
    kind: z.literal('delete'),
    rowId: z.string().check(z.minLength(1)),
    expectedRevision: z.number().check(z.int(), z.positive()),
  }),
  PluginCollectionBatchAssertV1Schema,
]));
const AccountDataCollectionMutationListV1Schema = lazyZodSchema(() => z.array(AccountDataCollectionMutationV1Schema).check(z.minLength(1), z.maxLength(100)));
const AccountDataExpectedRevisionOptionsV1Schema = lazyZodSchema(() => z.strictObject({ expectedRevision: AccountDataExpectedRevisionV1Schema }));
const AccountDataExpectedVersionOptionsV1Schema = lazyZodSchema(() => z.strictObject({ expectedVersion: AccountDataExpectedVersionV1Schema }));
const AccountDataExpectedDeleteVersionOptionsV1Schema = lazyZodSchema(() => z.strictObject({ expectedVersion: z.number().check(z.int(), z.nonnegative()) }));
const AccountDataListOptionsV1Schema = lazyZodSchema(() => z.strictObject({ cursor: z.optional(z.string().check(z.minLength(1))), limit: z.optional(z.number().check(z.int(), z.minimum(1), z.maximum(1000))), prefix: z.optional(z.string()) }));
const AccountDataIdentityTagV1Schema = lazyZodSchema(() => z.strictObject({ field: PluginCollectionMemberNameV1Schema, components: z.array(z.string()).check(z.minLength(1), z.maxLength(16)) }));

const PluginHostedWebAccountDataCollectionOperationV1Schema = lazyZodSchema(() => z.discriminatedUnion('operation', [
  z.strictObject({ kind: z.literal('data'), operation: z.literal('collection.sharing.setGrant'),
    definition: PluginHostedWebAccountDataDefinitionV1Schema,
    arguments: z.tuple([PluginCollectionRowIdV1Schema, z.pick(PluginCollectionSharingSetGrantRequestV1Schema,
      { principal: true, accessLevel: true, expectedRevision: true })]) }),
  z.strictObject({ kind: z.literal('data'), operation: z.literal('collection.sharing.listGrants'),
    definition: PluginHostedWebAccountDataDefinitionV1Schema, arguments: z.tuple([PluginCollectionRowIdV1Schema]) }),
  z.strictObject({ kind: z.literal('data'), operation: z.literal('collection.sharing.revokeGrant'),
    definition: PluginHostedWebAccountDataDefinitionV1Schema,
    arguments: z.tuple([PluginCollectionRowIdV1Schema, z.pick(PluginCollectionSharingRevokeGrantRequestV1Schema, { principal: true })]) }),
  z.strictObject({ kind: z.literal('data'), operation: z.literal('collection.sharing.revokeTeamGrants'),
    definition: PluginHostedWebAccountDataDefinitionV1Schema,
    arguments: z.tuple([PluginCollectionSharingRevokeTeamGrantsRequestV1Schema.shape.rowIds]) }),
  z.strictObject({ kind: z.literal('data'), operation: z.literal('collection.sharing.sharedWithMe'),
    definition: PluginHostedWebAccountDataDefinitionV1Schema,
    arguments: z.tuple([z.pick(PluginCollectionSharingListRequestV1Schema, { cursor: true, limit: true, sharedWithTeamId: true, query: true })]) }),
  z.strictObject({ kind: z.literal('data'), operation: z.literal('collection.sharing.get'),
    definition: PluginHostedWebAccountDataDefinitionV1Schema,
    arguments: z.tuple([z.pick(PluginCollectionSharingAddressV1Schema, { ownerAccountId: true, rowId: true })]) }),
  z.strictObject({ kind: z.literal('data'), operation: z.literal('collection.sharing.put'),
    definition: PluginHostedWebAccountDataDefinitionV1Schema,
    arguments: z.tuple([z.strictObject({ ownerAccountId: PluginCollectionSharingAddressV1Schema.shape.ownerAccountId,
      value: AccountDataCollectionValueV1Schema, expectedRevision: PluginCollectionSharingSetGrantRequestV1Schema.shape.expectedRevision })]) }),
  z.strictObject({
    kind: z.literal('data'),
    operation: z.literal('collection.identityTag'),
    definition: PluginHostedWebAccountDataDefinitionV1Schema,
    arguments: z.tuple([AccountDataIdentityTagV1Schema]),
  }),
  z.strictObject({
    kind: z.literal('data'),
    operation: z.literal('collection.get'),
    definition: PluginHostedWebAccountDataDefinitionV1Schema,
    arguments: z.tuple([PluginCollectionRowIdV1Schema]),
  }),
  z.strictObject({
    kind: z.literal('data'),
    operation: z.literal('collection.put'),
    definition: PluginHostedWebAccountDataDefinitionV1Schema,
    arguments: z.tuple([AccountDataCollectionValueV1Schema, AccountDataExpectedRevisionOptionsV1Schema]),
  }),
  z.strictObject({
    kind: z.literal('data'),
    operation: z.literal('collection.delete'),
    definition: PluginHostedWebAccountDataDefinitionV1Schema,
    arguments: z.tuple([PluginCollectionRowIdV1Schema, z.strictObject({ expectedRevision: z.number().check(z.int(), z.positive()) })]),
  }),
  z.strictObject({
    kind: z.literal('data'),
    operation: z.literal('collection.forget'),
    definition: PluginHostedWebAccountDataDefinitionV1Schema,
    arguments: z.tuple([PluginCollectionRowIdV1Schema, z.strictObject({ expectedRevision: z.number().check(z.int(), z.positive()) })]),
  }),
  z.strictObject({
    kind: z.literal('data'),
    operation: z.literal('collection.query'),
    definition: PluginHostedWebAccountDataDefinitionV1Schema,
    arguments: z.tuple([PluginCollectionLogicalQueryV1Schema]),
  }),
  z.strictObject({
    kind: z.literal('data'),
    operation: z.literal('collection.batch'),
    definition: PluginHostedWebAccountDataDefinitionV1Schema,
    arguments: z.tuple([AccountDataCollectionMutationListV1Schema]),
  }),
  z.strictObject({
    kind: z.literal('data'),
    operation: z.literal('collection.limits'),
    definition: PluginHostedWebAccountDataDefinitionV1Schema,
    arguments: z.tuple([]),
  }),
  z.strictObject({
    kind: z.literal('data'),
    operation: z.literal('collection.measureBatch'),
    definition: PluginHostedWebAccountDataDefinitionV1Schema,
    arguments: z.tuple([AccountDataCollectionMutationListV1Schema]),
  }),
]));

/** Content-free observations over the incumbent AccountChange dispatcher. */
export const PluginAccountDataObservationV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('kv'), key: PluginAccountStorageLogicalKeyV1Schema }),
  z.strictObject({ kind: z.literal('collection'), collectionId: PluginCollectionMemberNameV1Schema }),
  z.strictObject({ kind: z.literal('internalTasks') }),
]));
export type PluginAccountDataObservationV1 = z.infer<typeof PluginAccountDataObservationV1Schema>;

/** Qualified changed identities, never Task content. Undefined notifications mean structural recovery. */
export const PluginAccountDataChangeV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('internalTasks'), accountId: z.string().check(z.minLength(1)), tasks: z.array(TaskResourceAddressV1Schema),
}));
export type PluginAccountDataChangeV1 = z.infer<typeof PluginAccountDataChangeV1Schema>;

const PluginHostedWebAccountDataStorageOperationV1Schema = lazyZodSchema(() => z.discriminatedUnion('operation', [
  z.strictObject({ kind: z.literal('data'), operation: z.literal('accountData.watch'), arguments: z.tuple([PluginAccountDataObservationV1Schema]) }),
  z.strictObject({ kind: z.literal('data'), operation: z.literal('accountData.unwatch'), arguments: z.tuple([OpaqueHostedWebAccountDataQueryIdV1Schema]) }),
  z.strictObject({ kind: z.literal('data'), operation: z.literal('accountKv.get'), arguments: z.tuple([PluginAccountStorageLogicalKeyV1Schema]), fresh: z.optional(z.literal(true)) }),
  z.strictObject({ kind: z.literal('data'), operation: z.literal('accountKv.set'), arguments: z.tuple([PluginAccountStorageLogicalKeyV1Schema, PluginAccountStorageJsonValueV1Schema, AccountDataExpectedVersionOptionsV1Schema]) }),
  z.strictObject({ kind: z.literal('data'), operation: z.literal('accountKv.delete'), arguments: z.tuple([PluginAccountStorageLogicalKeyV1Schema, AccountDataExpectedDeleteVersionOptionsV1Schema]) }),
  z.strictObject({ kind: z.literal('data'), operation: z.literal('accountKv.list'), arguments: z.tuple([AccountDataListOptionsV1Schema]), fresh: z.optional(z.literal(true)) }),
  z.strictObject({ kind: z.literal('data'), operation: z.literal('accountKv.transaction.begin'), arguments: z.tuple([]) }),
  z.strictObject({ kind: z.literal('data'), operation: z.literal('accountKv.transaction.get'), arguments: z.tuple([z.string().check(z.minLength(1)), PluginAccountStorageLogicalKeyV1Schema]) }),
  z.strictObject({ kind: z.literal('data'), operation: z.literal('accountKv.transaction.set'), arguments: z.tuple([z.string().check(z.minLength(1)), PluginAccountStorageLogicalKeyV1Schema, z.strictObject({ value: PluginAccountStorageJsonValueV1Schema, expectedVersion: AccountDataExpectedVersionV1Schema })]) }),
  z.strictObject({ kind: z.literal('data'), operation: z.literal('accountKv.transaction.delete'), arguments: z.tuple([z.string().check(z.minLength(1)), PluginAccountStorageLogicalKeyV1Schema, AccountDataExpectedDeleteVersionOptionsV1Schema]) }),
  z.strictObject({ kind: z.literal('data'), operation: z.literal('accountKv.transaction.commit'), arguments: z.tuple([z.string().check(z.minLength(1))]) }),
  z.strictObject({ kind: z.literal('data'), operation: z.literal('accountKv.transaction.rollback'), arguments: z.tuple([z.string().check(z.minLength(1))]) }),
]));

const ArtifactBinaryReadAddressV1Schema = lazyZodSchema(() => z.strictObject({
  artifactId: z.string().check(z.minLength(1)),
  revision: ArtifactRevisionV1Schema,
}));

export const PluginHostedWebArtifactBinaryOperationV1Schema = lazyZodSchema(() => z.discriminatedUnion('operation', [
  z.strictObject({
    kind: z.literal('data'), operation: z.literal('artifact.designCover.read'),
    arguments: z.tuple([DesignCoverAddressV1Schema]),
  }),
  z.strictObject({
    kind: z.literal('data'), operation: z.literal('artifact.designCover.save'),
    arguments: z.tuple([DesignCoverPictureV1Schema]),
  }),
  z.strictObject({
    kind: z.literal('data'), operation: z.literal('artifact.blob.read'),
    arguments: z.tuple([ArtifactBinaryReadAddressV1Schema]),
  }),
  z.strictObject({
    kind: z.literal('data'), operation: z.literal('artifact.blob.stage'),
    arguments: z.tuple([z.strictObject({
      artifactId: z.string().check(z.minLength(1)),
      expectedRevision: z.optional(ArtifactRevisionV1Schema),
      uploadHandle: z.uuid(),
      mime: z.string().check(z.minLength(1)),
      base64: z.base64(),
    })]),
  }),
  z.strictObject({
    kind: z.literal('data'), operation: z.literal('artifact.blob.release'),
    arguments: z.tuple([z.union([z.uuid(), ArtifactBinaryReadAddressV1Schema])]),
  }),
]));
export type PluginHostedWebArtifactBinaryOperationV1 = z.infer<typeof PluginHostedWebArtifactBinaryOperationV1Schema>;

/**
 * The complete Account Data operation grammar. Each method has one named,
 * strict tuple schema, so scalar and option values are checked before either
 * realm adapter can cast them into a direct Data service call. Collection
 * definitions remain present only on Collection arms; Account KV and Settings
 * cannot smuggle a definition across their ownership boundary.
 */
const PluginHostedWebAccountDataOperationV1Schema = lazyZodSchema(() => z.union([
  PluginHostedWebAccountDataCollectionOperationV1Schema,
  PluginHostedWebAccountDataStorageOperationV1Schema,
  PluginHostedWebArtifactBinaryOperationV1Schema,
]));

export const PluginHostedWebAccountDataBridgeOperationV1Schema = lazyZodSchema(() => z.union([
  (<T extends zMini.ZodMiniObject>(schema: T) => zMini.core.clone(schema, { ...schema._zod.def, catchall: zMini.never() }) as zMini.ZodMiniObject<T['shape'], zMini.core.$strict>)(zMini.extend(zMini.pick(PluginCollectionUiQueryRequestV1Schema, {
    collectionId: true,
    uiQueryId: true,
    parameters: true,
  }), { kind: z.literal('open') })),
  z.strictObject({
    kind: z.literal('page'),
    queryId: OpaqueHostedWebAccountDataQueryIdV1Schema,
  }),
  z.strictObject({
    kind: z.literal('close'),
    queryId: OpaqueHostedWebAccountDataQueryIdV1Schema,
  }),
  PluginHostedWebAccountDataOperationV1Schema,
]));
export type PluginHostedWebAccountDataBridgeOperationV1 = z.infer<
  typeof PluginHostedWebAccountDataBridgeOperationV1Schema
>;

/**
 * Outer request control is separate from Data operation semantics. The bridge
 * transport owns the outer sequence and therefore owns cancellation; no guest
 * request id becomes a second correlation authority.
 */
export const PluginHostedWebAccountDataBridgeRequestV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('request'),
    operation: PluginHostedWebAccountDataBridgeOperationV1Schema,
  }),
  z.strictObject({
    kind: z.literal('cancel'),
    requestSequence: z.number().check(z.int(), z.nonnegative()),
  }),
]));
export type PluginHostedWebAccountDataBridgeRequestV1 = z.infer<
  typeof PluginHostedWebAccountDataBridgeRequestV1Schema
>;

const PluginHostedWebAccountDataBridgeRowsV1Schema = lazyZodSchema(() => z.array(
  PluginCollectionUiRowV1Schema,
).check(z.maxLength(200)));

/**
 * A bounded public pager snapshot. The Data owner never exposes its opaque
 * continuation, Account scope, credentials, contract ref, or raw envelope.
 */
export const PluginHostedWebAccountDataBridgeSnapshotV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('idle'),
    rows: PluginHostedWebAccountDataBridgeRowsV1Schema,
    hasMore: z.boolean(),
  }),
  z.strictObject({
    status: z.literal('loading'),
    rows: PluginHostedWebAccountDataBridgeRowsV1Schema,
    hasMore: z.boolean(),
  }),
  z.strictObject({
    status: z.literal('ready'),
    rows: PluginHostedWebAccountDataBridgeRowsV1Schema,
    hasMore: z.boolean(),
  }),
  z.strictObject({
    status: z.literal('unavailable'),
    rows: PluginHostedWebAccountDataBridgeRowsV1Schema.check(z.length(0)),
    hasMore: z.literal(false),
  }),
  z.strictObject({
    status: z.literal('error'),
    rows: PluginHostedWebAccountDataBridgeRowsV1Schema,
    hasMore: z.boolean(),
    error: zMini.optional(PluginCollectionUiQueryErrorV1Schema),
  }),
]));
export type PluginHostedWebAccountDataBridgeSnapshotV1 = z.infer<
  typeof PluginHostedWebAccountDataBridgeSnapshotV1Schema
>;

/** Responses remain on the bridge's existing request-sequence correlation path. */
export const PluginHostedWebAccountDataBridgeResponseV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('snapshot'),
    queryId: OpaqueHostedWebAccountDataQueryIdV1Schema,
    snapshot: PluginHostedWebAccountDataBridgeSnapshotV1Schema,
  }),
  z.strictObject({
    kind: z.literal('closed'),
    queryId: OpaqueHostedWebAccountDataQueryIdV1Schema,
  }),
  z.strictObject({
    kind: z.literal('data'),
    value: PluginUiJsonValueV1Schema,
  }),
  z.strictObject({
    kind: z.literal('error'),
    error: z.strictObject({
      code: z.string().check(z.minLength(1)),
      message: z.optional(z.string()),
      retryable: z.optional(z.boolean()),
      details: zMini.optional(PluginUiJsonValueV1Schema),
    }),
  }),
]));
export type PluginHostedWebAccountDataBridgeResponseV1 = z.infer<
  typeof PluginHostedWebAccountDataBridgeResponseV1Schema
>;

/**
 * AccountChange reaches the Data pager as a content-free invalidation. The
 * bridge preserves that boundary: a guest receives only its opaque query
 * correlation and reopens through the Data-owned static query operation.
 */
export const PluginHostedWebAccountDataBridgeChangeV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('change'),
  queryId: OpaqueHostedWebAccountDataQueryIdV1Schema,
  accountDataChange: z.optional(PluginAccountDataChangeV1Schema),
}));
export type PluginHostedWebAccountDataBridgeChangeV1 = z.infer<
  typeof PluginHostedWebAccountDataBridgeChangeV1Schema
>;
