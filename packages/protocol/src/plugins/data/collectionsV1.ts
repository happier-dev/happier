import {
  PLUGIN_COLLECTION_SEALED_FOR_KEY_V1,
  PluginCollectionSealedForV1Schema,
  type PluginCollectionSealedForV1,
  PluginCollectionPrivatePayloadV1Schema,
  PluginCollectionContentEnvelopeV1Schema,
  PluginCollectionProjectionV1Schema,
  PluginCollectionRevisionV1Schema,
  PluginCollectionQuotaIncompatibleErrorV1Schema,
  PluginCollectionRowV1Schema,
  measurePluginCollectionValueEncodedBytesV1 as encodedJsonUtf8ByteLength,
  type PluginCollectionPrivatePayloadV1,
  type PluginCollectionContentEnvelopeV1,
} from './collectionRowV1.js';
export {
  PluginCollectionPrivatePayloadV1Schema,
  PluginCollectionContentEnvelopeV1Schema,
  PluginCollectionProjectionV1Schema,
  PluginCollectionRevisionV1Schema,
  PluginCollectionMutationErrorCodeV1Schema,
  PluginCollectionQuotaDimensionV1Schema,
  PluginCollectionQuotaIncompatibleErrorV1Schema,
  PluginCollectionRelationRestrictionQueryV1Schema,
  PluginCollectionRelationRestrictionContinuationV1Schema,
  PluginCollectionMutationErrorV1Schema,
  PluginCollectionRowV1Schema,
  type PluginCollectionPrivatePayloadV1,
  type PluginCollectionContentEnvelopeV1,
  type PluginCollectionProjectionV1,
  type PluginCollectionMutationErrorCodeV1,
  type PluginCollectionQuotaDimensionV1,
  type PluginCollectionQuotaIncompatibleErrorV1,
  type PluginCollectionRelationRestrictionQueryV1,
  type PluginCollectionRelationRestrictionContinuationV1,
  type PluginCollectionMutationErrorV1,
  type PluginCollectionRowV1
} from './collectionRowV1.js';
import * as zMini from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

import { computeCanonicalDomainSeparatedDigest } from '../../crypto/canonicalDigest.js';
import { areCollectionSchemaLayoutsEquivalent, resolveCollectionSchemaPointer } from './collectionSchemaEquivalence.js';
import {
  derivePluginCollectionIdentityTagV1,
  isAccountScopedBlobCiphertextForKind,
  openAccountScopedBlobCiphertext,
  createAccountScopedBlobHistoryReader,
  type AccountScopedPredecessorHistorySource,
  sealAccountScopedBlobCiphertext,
  sealCollectionResourceKeyCiphertext,
  type AccountScopedContentCryptoMaterial,
  type AccountScopedCryptoMaterial,
  type AdmittedAccountWritePolicy,
} from '../../crypto/accountScopedCipher.js';
import { PluginContributionLocalIdSchema } from '../contributionIdentity.js';
import { PluginIdSchema } from '../pluginId.js';
import { PluginUiArtifactDigestV1Schema } from '../ui/artifactIntegrity.js';
import { PluginManifestV2Schema } from '../manifest/v2.js';
import type {
  PluginJsonSchemaV2,
  PluginJsonValueV2,
} from '../contributions/publicTypes.js';
import {
  PluginAccountCollectionContributionV1Schema,
  PluginCollectionIndexPrefixQuotaV1Schema,
  PluginCollectionIndexV1Schema,
  PluginCollectionMigrationArtifactReferenceV1Schema,
  PluginCollectionMigrationDeclarationV1Schema,
  PluginCollectionMemberNameV1Schema,
  PluginCollectionQuotaRequestV1Schema,
  PluginCollectionSchemaV1Schema,
  PluginCollectionSchemaVersionV1Schema,
  resolvePluginCollectionMigrationArtifactOwnerV1,
  resolvePluginCollectionMigrationChainV1,
  PluginCollectionRelationV1Schema,
  type PluginAccountCollectionContributionV1,
  type PluginCollectionIndexV1,
  type PluginCollectionIndexPrefixQuotaV1,
  type PluginCollectionMigrationDeclarationV1,
  type PluginCollectionMigrationArtifactReferenceV1,
  type PluginCollectionMigrationArtifactOwnerV1,
  type PluginCollectionQuotaRequestV1,
  type PluginCollectionRelationV1,
  type PluginCollectionScalarKindV1,
  type PluginCollectionUiQueryDescriptorV1,
  type PluginCollectionUiQueryParameterV1,
  type PluginCollectionUiQueryValueV1,
} from './collectionContributionV1.js';
import {
  PluginCollectionOpaqueCursorV1Schema,
  PluginCollectionRowIdV1Schema,
  PluginCollectionUiQueryErrorCodeV1Schema,
  PluginCollectionUiQueryErrorV1Schema,
  PluginCollectionUiQueryInputV1Schema,
  PluginCollectionUiQueryRequestV1Schema,
  PluginCollectionUiQueryResultV1Schema,
  PluginCollectionUiRowContextV1Schema,
  PluginCollectionUiRowV1Schema,
  NormalizedPluginCollectionUiQueryDescriptorV1Schema,
  isCanonicalPluginCollectionIndexedInstantV1,
  validatePluginCollectionUiQueryParametersV1,
  type NormalizedPluginCollectionUiQueryDescriptorV1,
  type PluginCollectionRowIdV1,
  type PluginCollectionUiQueryErrorCodeV1,
  type PluginCollectionUiQueryErrorV1,
  type PluginCollectionUiQueryInputV1,
  type PluginCollectionUiQueryRequestV1,
  type PluginCollectionUiQueryResultV1,
  type PluginCollectionUiRowContextV1,
  type PluginCollectionUiRowV1,
} from './collectionUiQueryWireV1.js';
import {
  PluginCollectionContractDigestV1Schema,
  PluginCollectionContractRefV1Schema,
  type PluginCollectionContractDigestV1,
  type PluginCollectionContractRefV1,
} from './collectionContractRefV1.js';
import {
  PLUGIN_COLLECTION_DEFAULT_DEPLOYMENT_LIMITS_V1,
  PLUGIN_COLLECTION_INDEX_SORT_KEY_MAX_BYTES_V1,
  PLUGIN_COLLECTION_LIMITS_V1,
  PLUGIN_COLLECTION_MUTATION_BATCH_MAX_ROWS_V1,
  PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1,
  PLUGIN_COLLECTION_REVISION_MAX,
} from './collectionLimitsV1.js';
import type {
  PluginDataCollectionsCapabilities,
} from '../../features/payload/capabilities/pluginDataCollectionsCapabilities.js';
import { asProtocolZod } from "../actions/internalProtocolZodAdapter.js";
import { PluginCollectionIndexScalarValueV1Schema, PluginCollectionQueryIndexV1Schema, isPluginCollectionQuerySelectionV1,
  pluginCollectionQueryShapeV1, type PluginCollectionIndexScalarValueV1 } from './collectionQueryWireV1.js';
export { PluginCollectionIndexScalarValueV1Schema, PluginCollectionQueryRangeV1Schema,
  type PluginCollectionIndexScalarValueV1, type PluginCollectionQueryRangeV1 } from './collectionQueryWireV1.js';

export {
  PluginAccountCollectionContributionV1Schema,
  PluginCollectionIndexFieldV1Schema,
  PluginCollectionIndexPrefixQuotaV1Schema,
  PluginCollectionIndexV1Schema,
  PluginCollectionMigrationArtifactReferenceV1Schema,
  PluginCollectionMigrationDeclarationV1Schema,
  PluginCollectionMemberNameV1Schema,
  PluginCollectionProjectedScalarFieldRefV1Schema,
  PluginCollectionQuotaRequestV1Schema,
  PluginCollectionRelationV1Schema,
  PluginCollectionScalarKindV1Schema,
  PluginCollectionSchemaVersionV1Schema,
  resolvePluginCollectionMigrationArtifactOwnerV1,
  resolvePluginCollectionMigrationChainV1,
  PluginCollectionUiQueryDescriptorV1Schema,
  PluginCollectionUiQueryParameterV1Schema,
  type PluginAccountCollectionContributionV1,
  type PluginCollectionSchemaVersionV1,
  type PluginCollectionIndexFieldV1,
  type PluginCollectionIndexPrefixQuotaV1,
  type PluginCollectionIndexV1,
  type PluginCollectionMigrationArtifactOwnerV1,
  type PluginCollectionMigrationArtifactReferenceV1,
  type PluginCollectionMigrationDeclarationV1,
  type PluginCollectionMemberNameV1,
  type PluginCollectionProjectedScalarFieldRefV1,
  type PluginCollectionQuotaRequestV1,
  type PluginCollectionRelationV1,
  type PluginCollectionScalarKindV1,
  type PluginCollectionUiQueryDescriptorV1,
  type PluginCollectionUiQueryParameterV1,
  type PluginCollectionUiQueryValueV1,
} from './collectionContributionV1.js';
export {
  PluginCollectionOpaqueCursorV1Schema,
  PluginCollectionRowIdV1Schema,
  PluginCollectionUiQueryErrorCodeV1Schema,
  PluginCollectionUiQueryErrorV1Schema,
  PluginCollectionUiQueryInputV1Schema,
  PluginCollectionUiQueryRequestV1Schema,
  PluginCollectionUiQueryResultV1Schema,
  PluginCollectionUiRowContextV1Schema,
  PluginCollectionUiRowV1Schema,
  NormalizedPluginCollectionUiQueryDescriptorV1Schema,
  isCanonicalPluginCollectionIndexedInstantV1,
  validatePluginCollectionUiQueryParametersV1,
  type PluginCollectionRowIdV1,
  type PluginCollectionUiQueryErrorCodeV1,
  type PluginCollectionUiQueryErrorV1,
  type PluginCollectionUiQueryInputV1,
  type PluginCollectionUiQueryRequestV1,
  type PluginCollectionUiQueryResultV1,
  type PluginCollectionUiRowContextV1,
  type PluginCollectionUiRowV1,
  type NormalizedPluginCollectionUiQueryDescriptorV1,
} from './collectionUiQueryWireV1.js';
export {
  PluginCollectionContractDigestV1Schema,
  PluginCollectionContractRefV1Schema,
  type PluginCollectionContractDigestV1,
  type PluginCollectionContractRefV1,
} from './collectionContractRefV1.js';

const MAX_COLLECTION_INDEXED_STRING_UTF8_BYTES = 256;
const MAX_COLLECTION_INDEX_TUPLE_PREFIX_BYTES = 2_060;
export { PLUGIN_COLLECTION_INDEX_SORT_KEY_MAX_BYTES_V1 };

export {
  PLUGIN_COLLECTION_DEFAULT_DEPLOYMENT_LIMITS_V1,
  PLUGIN_COLLECTION_LIMITS_V1,
  PLUGIN_COLLECTION_MUTATION_BATCH_MAX_ROWS_V1,
  PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1,
  PLUGIN_COLLECTION_REVISION_MAX,
  PLUGIN_COLLECTION_SCHEMA_VERSION_MAX,
} from './collectionLimitsV1.js';



/**
 * The canonical encoded size of a parsed mutation request. Server enforcement
 * and the CLI advisory preflight share this exact parsed-wire metric rather
 * than estimating individual operation payloads.
 */
export function measurePluginCollectionMutationRequestEncodedBytesV1(
  request: PluginCollectionMutationRequestV1,
): number {
  return encodedJsonUtf8ByteLength(request);
}

/**
 * The canonical mutation-request metric decomposed into the parts a batch
 * planner recombines: the request shell every batch pays once, and each
 * operation's marginal cost including the separator that joins it to a
 * preceding operation. Costs are additive, so the shell plus any subset of the
 * operation costs, less the one separator the first operation does not pay,
 * is exactly `measurePluginCollectionMutationRequestEncodedBytesV1` of that
 * subset sent as one request.
 */
export type PluginCollectionMutationRequestMeasurementV1 = Readonly<{
  /** Encoded bytes one mutation request costs before any operation. */
  overheadEncodedBytes: number;
  /** Encoded bytes each operation adds, in the order supplied. */
  operationEncodedBytes: readonly number[];
}>;

/**
 * The single decomposition owner for the metric above. Every planner — daemon
 * plugin, plugin UI, or host — reads its batch sizing from here so no surface
 * re-models the private envelope, the projection, or the request shell.
 */
export function measurePluginCollectionMutationRequestDecompositionV1(
  request: PluginCollectionMutationRequestV1,
): PluginCollectionMutationRequestMeasurementV1 {
  return Object.freeze({
    // Spreading keeps the request's own key order, so this is the exact shell
    // the wire would carry with no operations in it.
    overheadEncodedBytes: encodedJsonUtf8ByteLength({ ...request, operations: [] }),
    operationEncodedBytes: Object.freeze(
      request.operations.map((operation) => encodedJsonUtf8ByteLength(operation) + 1),
    ),
  });
}

/**
 * The Account Collection limits actually in force for one bound collection:
 * the connected deployment's published policy narrowed by that collection's
 * admitted quota. The server composes its enforced maximum the same way, so a
 * planner reading this plans against the value that will be enforced rather
 * than a compatibility ceiling.
 *
 * Batch and Account-aggregate dimensions are deployment-owned. A collection
 * quota narrows only that collection's stored rows, encoded bytes, and row
 * size; it never changes aggregate Account ceilings or one atomic batch.
 */
export type PluginCollectionEffectiveLimitsV1 = Readonly<{
  maxRowEncodedBytes: number;
  /** Effective live-row ceiling for this collection. */
  maxRows: number;
  /** Effective encoded-byte ceiling for this collection. */
  maxCollectionEncodedBytes: number;
  maxBatchBytes: number;
  maxBatchRows: number;
  /** Deployment-wide aggregate ceiling retained independently of `maxRows`. */
  maxAccountRows: number;
  /** Deployment-wide aggregate ceiling retained independently of `maxCollectionEncodedBytes`. */
  maxAccountBytes: number;
  /**
   * `deployment` when the connected deployment published its effective policy.
   * `default` when it has not yet and these are the platform's shipped
   * deployment defaults; an operator may have lowered a dimension the client
   * cannot see, so a batch planned on a `default` basis can still be rejected.
   */
  basis: 'deployment' | 'default';
}>;

/**
 * The single composition owner for the limits a Collection writer plans
 * against. Both the daemon plugin runtime and the plugin-UI Data client
 * resolve through this function so the two surfaces cannot report different
 * effective ceilings for the same bound collection.
 */
export function resolveEffectivePluginCollectionLimitsV1(input: Readonly<{
  deployment: PluginDataCollectionsCapabilities | undefined;
  quota: PluginCollectionQuotaRequestV1 | undefined;
}>): PluginCollectionEffectiveLimitsV1 {
  const deployment = input.deployment ?? PLUGIN_COLLECTION_DEFAULT_DEPLOYMENT_LIMITS_V1;
  const narrowed = (deploymentMaximum: number, requested: number | undefined): number => (
    requested === undefined ? deploymentMaximum : Math.min(deploymentMaximum, requested)
  );
  return Object.freeze({
    maxRowEncodedBytes: narrowed(deployment.maxRowEncodedBytes, input.quota?.maxRowEncodedBytes),
    maxRows: narrowed(deployment.maxAccountRows, input.quota?.maxRows),
    maxCollectionEncodedBytes: narrowed(
      deployment.maxAccountBytes,
      input.quota?.maxCollectionEncodedBytes,
    ),
    maxBatchBytes: deployment.maxBatchBytes,
    maxBatchRows: deployment.maxBatchRows,
    maxAccountRows: deployment.maxAccountRows,
    maxAccountBytes: deployment.maxAccountBytes,
    basis: input.deployment ? 'deployment' : 'default',
  });
}

/** Stable UTF-16 code-unit order; unlike localeCompare, this cannot vary with process locale. */
function compareCanonicalText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

const OpaqueCollectionCursorSchema = asProtocolZod(PluginCollectionOpaqueCursorV1Schema);

export const PluginCollectionWriterContextV1Schema = lazyZodSchema(() => z.strictObject({
  schemaVersion: PluginCollectionSchemaVersionV1Schema,
  contractDigest: PluginCollectionContractDigestV1Schema,
}));
export type PluginCollectionWriterContextV1 = z.infer<typeof PluginCollectionWriterContextV1Schema>;

/**
 * Collection rows store server-readable fields separately from the private
 * payload. Plain payloads are object-shaped so the server can reconstruct and
 * validate the logical row without persisting a second copy of a projection.
 */
/**
 * The encrypted Collection payload is a data-local Account-scoped ciphertext
 * over this private object only. Server-readable fields remain in the
 * separately admitted projection and are never copied into another envelope.
 */
export const PLUGIN_COLLECTION_PRIVATE_PAYLOAD_ACCOUNT_SCOPED_BLOB_KIND_V1 =
  'plugin_collection_private_payload' as const;



/** The exact generic Account cipher domain allocated to Collection private row payloads. */
export function sealPluginCollectionPrivatePayloadV1(params: Readonly<{
  payload: PluginCollectionPrivatePayloadV1;
  randomBytes: (length: number) => Uint8Array;
}> & (
  | Readonly<{ writePolicy: AdmittedAccountWritePolicy; material: AccountScopedContentCryptoMaterial }>
  | Readonly<{ resourceDataKey: Uint8Array; sealedFor: PluginCollectionSealedForV1 }>
)): string {
  const payload = PluginCollectionPrivatePayloadV1Schema.parse(params.payload);
  if ('resourceDataKey' in params) {
    return sealCollectionResourceKeyCiphertext({
      dataKey: params.resourceDataKey, randomBytes: params.randomBytes,
      payload: { ...payload, [PLUGIN_COLLECTION_SEALED_FOR_KEY_V1]: PluginCollectionSealedForV1Schema.parse(params.sealedFor) },
    });
  }
  return sealAccountScopedBlobCiphertext({
    writePolicy: params.writePolicy,
    kind: PLUGIN_COLLECTION_PRIVATE_PAYLOAD_ACCOUNT_SCOPED_BLOB_KIND_V1,
    material: params.material,
    payload,
    randomBytes: params.randomBytes,
  });
}

/**
 * Opens only the exact Collection payload domain and validates the decrypted
 * private object before it reaches SDK split/merge logic. A different
 * Account-scoped domain is never interpreted as a Collection row.
 */
export function openPluginCollectionPrivatePayloadV1(params: Readonly<{
  material: AccountScopedContentCryptoMaterial;
  ciphertext: string;
}>): PluginCollectionPrivatePayloadV1 | null {
  return parseOpenedPluginCollectionPrivatePayload(openPluginCollectionPrivateBlob(params));
}

const openPluginCollectionPrivateBlob = (params: Readonly<{ material: AccountScopedContentCryptoMaterial; ciphertext: string }>) =>
  openAccountScopedBlobCiphertext({
    kind: PLUGIN_COLLECTION_PRIVATE_PAYLOAD_ACCOUNT_SCOPED_BLOB_KIND_V1,
    material: params.material,
    ciphertext: params.ciphertext,
  });

/** Opens a row with its own key, and tells which row that key and content were sealed for. */
export function openPluginCollectionResourcePayloadV1(params: Readonly<{ resourceDataKey: Uint8Array; ciphertext: string }>) {
  return parseOpenedPluginCollectionContent(openPluginCollectionPrivateBlob({
    material: { type: 'dataKey', machineKey: params.resourceDataKey }, ciphertext: params.ciphertext }));
}

/** One Account-private read can open several retained rows with the same admitted history. */
export function createPluginCollectionPrivatePayloadReaderV1(readPredecessorHistory: AccountScopedPredecessorHistorySource) {
  const reader = createAccountScopedBlobHistoryReader(readPredecessorHistory);
  return {
    async open(params: Parameters<typeof openPluginCollectionPrivatePayloadV1>[0]) {
      return parseOpenedPluginCollectionPrivatePayload(await reader.open({
        ...params, kind: PLUGIN_COLLECTION_PRIVATE_PAYLOAD_ACCOUNT_SCOPED_BLOB_KIND_V1,
      }));
    },
    dispose: reader.dispose,
  };
}

function parseOpenedPluginCollectionPrivatePayload(opened: ReturnType<typeof openAccountScopedBlobCiphertext>): PluginCollectionPrivatePayloadV1 | null {
  return parseOpenedPluginCollectionContent(opened)?.payload ?? null;
}

function parseOpenedPluginCollectionContent(opened: ReturnType<typeof openAccountScopedBlobCiphertext>,
): Readonly<{ payload: PluginCollectionPrivatePayloadV1; sealedFor: PluginCollectionSealedForV1 | null }> | null {
  if (!opened?.value || typeof opened.value !== 'object') return null;
  const { [PLUGIN_COLLECTION_SEALED_FOR_KEY_V1]: named, ...members } = opened.value as Readonly<Record<string, unknown>>;
  // An array has no members to split; the schema refuses it as it is.
  const parsed = PluginCollectionPrivatePayloadV1Schema.safeParse(Array.isArray(opened.value) ? opened.value : members);
  const sealedFor = named === undefined ? null : PluginCollectionSealedForV1Schema.safeParse(named);
  if (!parsed.success || sealedFor?.success === false) return null;
  return { payload: parsed.data, sealedFor: sealedFor?.data ?? null };
}

export class PluginCollectionContentEnvelopeModeMismatchError extends Error {
  constructor() {
    super('Plugin Collection content envelope does not match the Account encryption mode');
    this.name = 'PluginCollectionContentEnvelopeModeMismatchError';
  }
}

export function assertPluginCollectionContentEnvelopeForModeV1(
  input: unknown,
  mode: 'plain' | 'e2ee',
): PluginCollectionContentEnvelopeV1 {
  const envelope = PluginCollectionContentEnvelopeV1Schema.parse(input);
  if (
    (mode === 'plain' && envelope.t !== 'plain')
    || (
      mode === 'e2ee'
      && (
        envelope.t !== 'encrypted'
        || !isAccountScopedBlobCiphertextForKind({
          kind: PLUGIN_COLLECTION_PRIVATE_PAYLOAD_ACCOUNT_SCOPED_BLOB_KIND_V1,
          ciphertext: envelope.c,
        })
      )
    )
  ) {
    throw new PluginCollectionContentEnvelopeModeMismatchError();
  }
  return envelope;
}


/**
 * One compact currentness floor per Account/plugin/Collection. It shares the
 * revision's monotone space and therefore its persisted ceiling.
 */
export const PluginCollectionAbsenceEpochV1Schema = lazyZodSchema(() => z.number().check(z.int(), z.nonnegative(), z.maximum(PLUGIN_COLLECTION_REVISION_MAX)));
const PluginCollectionPutMutationBaseV1Schema = {
  kind: z.literal('put'),
  rowId: PluginCollectionRowIdV1Schema,
  content: PluginCollectionContentEnvelopeV1Schema,
  projection: PluginCollectionProjectionV1Schema,
} as const;

const PluginCollectionAbsentPutMutationV1Schema = lazyZodSchema(() => z.strictObject({
  ...PluginCollectionPutMutationBaseV1Schema,
  expectedRevision: z.literal('absent'),
  expectedAbsenceEpoch: PluginCollectionAbsenceEpochV1Schema,
}));

const PluginCollectionCurrentPutMutationV1Schema = lazyZodSchema(() => z.strictObject({
  ...PluginCollectionPutMutationBaseV1Schema,
  expectedRevision: PluginCollectionRevisionV1Schema,
}));

/**
 * An absent create and an exact-current put have different currentness
 * witnesses. Keep that distinction in the inferred wire type, rather than
 * recovering it with a server-side cast after schema validation.
 */
export const PluginCollectionPutMutationV1Schema = lazyZodSchema(() => z.union([
  PluginCollectionAbsentPutMutationV1Schema,
  PluginCollectionCurrentPutMutationV1Schema,
]));
export type PluginCollectionPutMutationV1 = z.infer<typeof PluginCollectionPutMutationV1Schema>;

export const PluginCollectionDeleteMutationV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('delete'),
  rowId: PluginCollectionRowIdV1Schema,
  expectedRevision: PluginCollectionRevisionV1Schema,
}));
export type PluginCollectionDeleteMutationV1 = z.infer<typeof PluginCollectionDeleteMutationV1Schema>;

/** A non-mutating exact-currentness precondition for one currently live row. */
export const PluginCollectionBatchAssertV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('assert'),
  // Omit for a row in the collection being mutated. Otherwise the Account and
  // plugin namespace still come from the mutation's admitted request.
  collectionId: z.optional(asProtocolZod(PluginContributionLocalIdSchema)),
  rowId: PluginCollectionRowIdV1Schema,
  expectedRevision: PluginCollectionRevisionV1Schema,
}));
export type PluginCollectionBatchAssertV1 = z.infer<typeof PluginCollectionBatchAssertV1Schema>;

export const PluginCollectionMutationOperationV1Schema = lazyZodSchema(() => z.union([
  PluginCollectionPutMutationV1Schema,
  PluginCollectionDeleteMutationV1Schema,
  PluginCollectionBatchAssertV1Schema,
]));
export type PluginCollectionMutationOperationV1 = z.infer<typeof PluginCollectionMutationOperationV1Schema>;

/**
 * The host, not plugin-authored row content, stamps the writer context. A
 * batch is bounded and contains each row at most once, which makes the
 * complete conflict set meaningful and keeps server execution one transaction.
 */
export const PluginCollectionMutationRequestV1Schema = lazyZodSchema(() => z.strictObject({
  pluginId: asProtocolZod(PluginIdSchema),
  collectionId: asProtocolZod(PluginContributionLocalIdSchema),
  writerContext: PluginCollectionWriterContextV1Schema,
  operations: z.array(PluginCollectionMutationOperationV1Schema).check(z.minLength(1), z.maxLength(PLUGIN_COLLECTION_LIMITS_V1.maximumMutationBatchRows)),
}).check(z.superRefine((value, context) => {
  const rowIds = new Set<string>();
  value.operations.forEach((operation, index) => {
    const collectionId = operation.kind === 'assert'
      ? operation.collectionId ?? value.collectionId
      : value.collectionId;
    const rowKey = JSON.stringify([collectionId, operation.rowId]);
    if (rowIds.has(rowKey)) {
      context.addIssue({
        code: "custom",
        path: ['operations', index, 'rowId'],
        message: 'A collection mutation batch may contain each row at most once.',
      });
    }
    rowIds.add(rowKey);
  });
  if (!value.operations.some((operation) => operation.kind !== 'assert')) {
    context.addIssue({
      code: "custom",
      path: ['operations'],
      message: 'A collection mutation batch must contain a put or delete operation.',
    });
  }
  if (encodedJsonUtf8ByteLength(value) > PLUGIN_COLLECTION_LIMITS_V1.maximumMutationBatchEncodedBytes) {
    context.addIssue({
      code: "custom",
      message: 'Collection mutation batch exceeds the 64 MiB encoded limit.',
    });
  }
})));
export type PluginCollectionMutationRequestV1 = z.infer<typeof PluginCollectionMutationRequestV1Schema>;

/**
 * Retention-only exact physical reclamation. An exact live revision first
 * receives the canonical logical-delete effects in the same transaction;
 * an exact tombstone is forgotten directly. The exact row revision is the
 * whole currentness witness: the server reads and advances the Collection
 * absence epoch in that same transaction, so no caller carries it here.
 */
export const PluginCollectionForgetRequestV1Schema = lazyZodSchema(() => z.strictObject({
  pluginId: asProtocolZod(PluginIdSchema),
  collectionId: asProtocolZod(PluginContributionLocalIdSchema),
  writerContext: PluginCollectionWriterContextV1Schema,
  rowId: PluginCollectionRowIdV1Schema,
  expectedRevision: PluginCollectionRevisionV1Schema,
}));
export type PluginCollectionForgetRequestV1 = z.infer<typeof PluginCollectionForgetRequestV1Schema>;

export const PluginCollectionForgetResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('forgotten') }),
  z.strictObject({ status: z.literal('conflict') }),
]));
export type PluginCollectionForgetResultV1 = z.infer<typeof PluginCollectionForgetResultV1Schema>;

export const PluginCollectionMutationResultEntryV1Schema = lazyZodSchema(() => z.strictObject({
  rowId: PluginCollectionRowIdV1Schema,
  revision: PluginCollectionRevisionV1Schema,
  deleted: z.boolean(),
}));
export type PluginCollectionMutationResultEntryV1 = z.infer<typeof PluginCollectionMutationResultEntryV1Schema>;

export const PluginCollectionMutationConflictV1Schema = lazyZodSchema(() => z.strictObject({
  collectionId: z.optional(asProtocolZod(PluginContributionLocalIdSchema)),
  rowId: PluginCollectionRowIdV1Schema,
  revision: z.nullable(PluginCollectionRevisionV1Schema),
  deleted: z.boolean(),
}));
export type PluginCollectionMutationConflictV1 = z.infer<typeof PluginCollectionMutationConflictV1Schema>;

export const PluginCollectionMutationResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('updated'),
    results: z.array(PluginCollectionMutationResultEntryV1Schema).check(z.minLength(1), z.maxLength(PLUGIN_COLLECTION_MUTATION_BATCH_MAX_ROWS_V1)),
    changeCursor: z.number().check(z.int(), z.nonnegative()),
  }),
  z.strictObject({
    status: z.literal('conflict'),
    conflicts: z.array(PluginCollectionMutationConflictV1Schema).check(z.minLength(1), z.maxLength(PLUGIN_COLLECTION_MUTATION_BATCH_MAX_ROWS_V1)),
  }),
]));
export type PluginCollectionMutationResultV1 = z.infer<typeof PluginCollectionMutationResultV1Schema>;


/**
 * Internal authenticated transport for static UI queries. `logicalRow` is
 * present only when the app must open private projected fields; the app strips
 * it before exposing the declared scalar result to a plugin renderer.
 */
export const PluginCollectionUiQueryTransportRowV1Schema = lazyZodSchema(() => (<T extends zMini.ZodMiniObject>(schema: T) => zMini.core.clone(schema, { ...schema._zod.def, catchall: zMini.never() }) as zMini.ZodMiniObject<T['shape'], zMini.core.$strict>)(zMini.extend(PluginCollectionUiRowV1Schema, {
  logicalRow: z.optional(z.strictObject({
    content: PluginCollectionContentEnvelopeV1Schema,
    projection: PluginCollectionProjectionV1Schema,
    encryptedDataKey: z.optional(z.nullable(z.string())),
  })),
})));
export type PluginCollectionUiQueryTransportRowV1 = z.infer<
  typeof PluginCollectionUiQueryTransportRowV1Schema
>;

export const PluginCollectionUiQueryTransportResultV1Schema = lazyZodSchema(() => z.strictObject({
  rows: z.array(PluginCollectionUiQueryTransportRowV1Schema).check(z.maxLength(200)),
  nextCursor: zMini.optional(asProtocolZod(PluginCollectionOpaqueCursorV1Schema)),
  changeCursor: z.number().check(z.int(), z.nonnegative()),
}));
export type PluginCollectionUiQueryTransportResultV1 = z.infer<
  typeof PluginCollectionUiQueryTransportResultV1Schema
>;

/**
 * The authenticated Collection transport is one shared contract for daemon
 * and native clients. The SDK host stamps qualified identity and writer
 * context; plugin code never discovers or probes these endpoints.
 */
export const PLUGIN_COLLECTION_GET_HTTP_PATH_V1 = '/v1/plugins/data/get';
export const PLUGIN_COLLECTION_MUTATION_HTTP_PATH_V1 = '/v1/plugins/data/mutate';
export const PLUGIN_COLLECTION_FORGET_HTTP_PATH_V1 = '/v1/plugins/data/forget';
export const PLUGIN_COLLECTION_QUERY_HTTP_PATH_V1 = '/v1/plugins/data/query';

/**
 * Candidate preparation stays host-owned: authenticated transport resolves the
 * Account, while these opaque facts bind one selected candidate rather than
 * granting callers any release or activation authority.
 */
const PluginCollectionCandidatePreparationOpaqueIdentityV1Schema = lazyZodSchema(() => z.string().check(z.minLength(1), z.maxLength(256), z.refine((value) => value.trim() === value && !value.includes('\u0000'), 'Candidate preparation identities must be non-empty, unpadded, and NUL-free.')));

/**
 * One immutable source/target/candidate binding for a host-owned Collection
 * migration attempt. The server verifies this host-stamped binding against
 * current Account, Availability, and contract state before admitting any read
 * or target stage; it does not select a candidate or activate a contract.
 */
export const PluginCollectionCandidatePreparationBindingV1Schema = lazyZodSchema(() => z.strictObject({
  source: PluginCollectionContractRefV1Schema,
  target: PluginCollectionContractRefV1Schema,
  candidate: z.strictObject({
    releaseVersion: PluginCollectionCandidatePreparationOpaqueIdentityV1Schema,
    /**
     * Exact public target artifact/graph digest. This is a Data-stage
     * identity, never the daemon's private immutable generation id.
     */
    artifactDigest: PluginUiArtifactDigestV1Schema,
    /** Release-less candidates bind the declaring module, not an Account release. */
    releaseLessManifest: zMini.optional(PluginManifestV2Schema),
  }),
}).check(z.superRefine((value, context) => {
  if (value.source.pluginId !== value.target.pluginId) {
    context.addIssue({
      code: "custom",
      path: ['target', 'pluginId'],
      message: 'Candidate preparation source and target must belong to one plugin.',
    });
  }
  if (value.source.collectionId !== value.target.collectionId) {
    context.addIssue({
      code: "custom",
      path: ['target', 'collectionId'],
      message: 'Candidate preparation source and target must name one collection.',
    });
  }
})));
export type PluginCollectionCandidatePreparationBindingV1 = z.infer<
  typeof PluginCollectionCandidatePreparationBindingV1Schema
>;

export const PLUGIN_COLLECTION_CANDIDATE_PREPARATION_SOURCE_PAGE_HTTP_PATH_V1 =
  '/v1/plugins/data/candidate-preparation/source-page';
export const PLUGIN_COLLECTION_CANDIDATE_PREPARATION_STAGE_HTTP_PATH_V1 =
  '/v1/plugins/data/candidate-preparation/stage';
export const PLUGIN_COLLECTION_CANDIDATE_PREPARATION_RETIRE_HTTP_PATH_V1 =
  '/v1/plugins/data/candidate-preparation/retire';

/**
 * A bounded page of source rows for the target-artifact host. The opaque
 * cursor remains server-owned; callbacks and logical plaintext values never
 * appear as separately caller-controlled wire fields.
 */
export const PluginCollectionCandidatePreparationSourcePageRequestV1Schema = lazyZodSchema(() => z.strictObject({
  binding: PluginCollectionCandidatePreparationBindingV1Schema,
  cursor: zMini.optional(OpaqueCollectionCursorSchema),
  limit: z._default(z.number().check(z.int(), z.minimum(1), z.maximum(PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1)), 50),
}));
export type PluginCollectionCandidatePreparationSourcePageRequestV1 = z.infer<
  typeof PluginCollectionCandidatePreparationSourcePageRequestV1Schema
>;

/**
 * A server-derived rejoin fact for this exact binding and source revision.
 * It exposes no staged target material: a host skips its pure callback when
 * true and otherwise lets the exact-revision stage CAS arbitrate a race.
 */
const PluginCollectionCandidatePreparationSourcePageRowV1Schema = lazyZodSchema(() => z.extend(PluginCollectionRowV1Schema, {
  alreadyStaged: z.boolean(),
}));

export const PluginCollectionCandidatePreparationSourcePageResultV1Schema = lazyZodSchema(() => z.strictObject({
  rows: z.array(PluginCollectionCandidatePreparationSourcePageRowV1Schema).check(z.maxLength(PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1)),
  nextCursor: zMini.optional(OpaqueCollectionCursorSchema),
}));
export type PluginCollectionCandidatePreparationSourcePageResultV1 = z.infer<
  typeof PluginCollectionCandidatePreparationSourcePageResultV1Schema
>;

const PluginCollectionCandidatePreparationSourceRowRefV1Schema = lazyZodSchema(() => z.pick(PluginCollectionRowV1Schema, {
  rowId: true,
  revision: true,
}));
const PluginCollectionCandidatePreparationTargetRowV1Schema = lazyZodSchema(() => z.pick(PluginCollectionRowV1Schema, {
  content: true,
  projection: true,
}));

const PluginCollectionCandidatePreparationStageItemV1Schema = lazyZodSchema(() => z.strictObject({
  source: PluginCollectionCandidatePreparationSourceRowRefV1Schema,
  target: PluginCollectionCandidatePreparationTargetRowV1Schema,
}));

/**
 * The target-artifact host stages bounded target envelopes and projections
 * against observed source revisions. Neither this request nor its response
 * replaces the incumbent canonical row or writable contract.
 */
export const PluginCollectionCandidatePreparationStageRequestV1Schema = lazyZodSchema(() => z.strictObject({
  binding: PluginCollectionCandidatePreparationBindingV1Schema,
  items: z.array(PluginCollectionCandidatePreparationStageItemV1Schema).check(z.minLength(1), z.maxLength(PLUGIN_COLLECTION_LIMITS_V1.maximumMutationBatchRows)),
}));
export type PluginCollectionCandidatePreparationStageRequestV1 = z.infer<
  typeof PluginCollectionCandidatePreparationStageRequestV1Schema
>;

/**
 * The canonical encoded size of a parsed candidate-stage request. Server
 * admission measures this exact envelope once against the deployment batch
 * limit instead of estimating its individual target rows.
 */
export function measurePluginCollectionCandidatePreparationStageRequestEncodedBytesV1(
  request: PluginCollectionCandidatePreparationStageRequestV1,
): number {
  return encodedJsonUtf8ByteLength(request);
}

/**
 * Greedily groups target-stage items into the largest requests that fit the
 * currently advertised deployment limits. It deliberately preserves a
 * singleton that does not fit: the server remains the authoritative owner of
 * that typed refusal because no smaller valid request shape exists.
 */
export function splitPluginCollectionCandidatePreparationStageRequestsForKnownLimitsV1(input: Readonly<{
  binding: PluginCollectionCandidatePreparationBindingV1;
  items: readonly PluginCollectionCandidatePreparationStageRequestV1['items'][number][];
  limits: Readonly<{
    maxBatchRows: number;
    maxBatchBytes: number;
  }>;
}>): readonly PluginCollectionCandidatePreparationStageRequestV1[] {
  const requests: PluginCollectionCandidatePreparationStageRequestV1[] = [];
  if (input.items.length === 0) return requests;

  const binding = PluginCollectionCandidatePreparationBindingV1Schema.parse(input.binding);
  const overheadEncodedBytes = encodedJsonUtf8ByteLength({ binding, items: [] });
  let pending: PluginCollectionCandidatePreparationStageRequestV1['items'][number][] = [];
  let pendingEncodedBytes = overheadEncodedBytes;

  for (const item of input.items) {
    if (pending.length === PLUGIN_COLLECTION_LIMITS_V1.maximumMutationBatchRows) {
      // Preserve the existing protocol-ceiling refusal before advisory
      // deployment splitting. The schema remains the rejection authority.
      PluginCollectionCandidatePreparationStageRequestV1Schema.parse({ binding, items: [...pending, item] });
    }
    const parsedItem = PluginCollectionCandidatePreparationStageItemV1Schema.parse(item);
    const itemEncodedBytes = encodedJsonUtf8ByteLength(parsedItem);
    // JSON array members add only their exact spelling and, after the first,
    // one comma; the parsed binding and empty array shell are paid once.
    const candidateEncodedBytes = pendingEncodedBytes + itemEncodedBytes + (pending.length > 0 ? 1 : 0);
    const exceedsKnownLimit = pending.length + 1 > input.limits.maxBatchRows
      || candidateEncodedBytes > input.limits.maxBatchBytes;
    if (exceedsKnownLimit && pending.length > 0) {
      requests.push({ binding, items: pending });
      pending = [parsedItem];
      pendingEncodedBytes = overheadEncodedBytes + itemEncodedBytes;
    } else {
      pending.push(parsedItem);
      pendingEncodedBytes = candidateEncodedBytes;
    }
  }
  if (pending.length > 0) requests.push({ binding, items: pending });
  return requests;
}

const PluginCollectionCandidatePreparationStageItemResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('staged') }),
  z.strictObject({ status: z.literal('sourceChanged') }),
]));

export const PluginCollectionCandidatePreparationStageResultV1Schema = lazyZodSchema(() => z.strictObject({
  results: z.array(PluginCollectionCandidatePreparationStageItemResultV1Schema).check(z.minLength(1), z.maxLength(PLUGIN_COLLECTION_LIMITS_V1.maximumMutationBatchRows)),
}));
export type PluginCollectionCandidatePreparationStageResultV1 = z.infer<
  typeof PluginCollectionCandidatePreparationStageResultV1Schema
>;

/**
 * Idempotently removes only the target stages named by one exact host-stamped
 * binding. The authenticated Account and lifecycle reason stay server-owned;
 * retirement neither reports stage existence nor changes activation state.
 */
export const PluginCollectionCandidatePreparationRetireRequestV1Schema = lazyZodSchema(() => z.strictObject({
  binding: PluginCollectionCandidatePreparationBindingV1Schema,
}));
export type PluginCollectionCandidatePreparationRetireRequestV1 = z.infer<
  typeof PluginCollectionCandidatePreparationRetireRequestV1Schema
>;

export const PluginCollectionCandidatePreparationRetireResultV1Schema = lazyZodSchema(() => z.strictObject({
  status: z.literal('retired'),
}));
export type PluginCollectionCandidatePreparationRetireResultV1 = z.infer<
  typeof PluginCollectionCandidatePreparationRetireResultV1Schema
>;

const PluginCollectionCandidatePreparationSimpleErrorCodeV1Schema = lazyZodSchema(() => z.enum([
  'collection_candidate_preparation_invalid',
  'collection_candidate_preparation_unavailable',
  'collection_candidate_preparation_source_changed',
  'collection_candidate_preparation_contract_mismatch',
  'collection_candidate_preparation_content_mode_mismatch',
  'collection_candidate_preparation_cursor_invalid',
  'collection_quota_exceeded',
]));

/**
 * Typed terminal refusal for either host-owned candidate-preparation
 * operation. The detailed quota incompatibility arm is the existing Collection
 * quota owner so source-plus-stage admission cannot acquire a parallel shape.
 */
export const PluginCollectionCandidatePreparationErrorV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ error: PluginCollectionCandidatePreparationSimpleErrorCodeV1Schema }),
  PluginCollectionQuotaIncompatibleErrorV1Schema,
]));
export type PluginCollectionCandidatePreparationErrorV1 = z.infer<
  typeof PluginCollectionCandidatePreparationErrorV1Schema
>;

export const PluginCollectionGetRequestV1Schema = lazyZodSchema(() => z.strictObject({
  pluginId: asProtocolZod(PluginIdSchema),
  collectionId: asProtocolZod(PluginContributionLocalIdSchema),
  readerContext: PluginCollectionContractRefV1Schema,
  rowId: PluginCollectionRowIdV1Schema,
}));
export type PluginCollectionGetRequestV1 = z.infer<typeof PluginCollectionGetRequestV1Schema>;

export const PluginCollectionGetResultV1Schema = lazyZodSchema(() => z.strictObject({
  row: z.nullable(PluginCollectionRowV1Schema),
  absenceEpoch: PluginCollectionAbsenceEpochV1Schema,
}));
export type PluginCollectionGetResultV1 = z.infer<typeof PluginCollectionGetResultV1Schema>;

/**
 * The host stamps the qualified collection identity; plugin authors can only
 * supply bounded logical index values, order, cursor, and page size. Contract
 * and Account authority are intentionally absent from this wire shape.
 */
export const PluginCollectionQueryRequestV1Schema = lazyZodSchema(() => z.strictObject({
  pluginId: asProtocolZod(PluginIdSchema),
  collectionId: asProtocolZod(PluginContributionLocalIdSchema),
  readerContext: PluginCollectionContractRefV1Schema,
  indexId: PluginCollectionQueryIndexV1Schema,
  ...pluginCollectionQueryShapeV1(),
  includeWriterContractRef: zMini.optional(z.literal(true)),
}).check(z.refine(isPluginCollectionQuerySelectionV1,
  'A collection query supplies either prefix or prefixes.')));
export type PluginCollectionQueryRequestV1 = z.infer<typeof PluginCollectionQueryRequestV1Schema>;

export const PluginCollectionQueryResultV1Schema = lazyZodSchema(() => z.strictObject({
  rows: z.array(PluginCollectionRowV1Schema).check(z.maxLength(PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1)),
  nextCursor: zMini.optional(OpaqueCollectionCursorSchema),
  writerContractRef: zMini.optional(PluginCollectionContractRefV1Schema),
  changeCursor: z.number().check(z.int(), z.nonnegative()),
}));
export type PluginCollectionQueryResultV1 = z.infer<typeof PluginCollectionQueryResultV1Schema>;

/**
 * Direct get/query and the constrained static UI query share one terminal
 * read-error union. Their materialization/privacy contracts remain distinct;
 * aliases retain the direct wire names without giving either adapter a second
 * error-schema owner.
 */
export const PluginCollectionReadErrorCodeV1Schema = PluginCollectionUiQueryErrorCodeV1Schema;
export type PluginCollectionReadErrorCodeV1 = PluginCollectionUiQueryErrorCodeV1;

export const PluginCollectionReadErrorV1Schema = PluginCollectionUiQueryErrorV1Schema;
export type PluginCollectionReadErrorV1 = PluginCollectionUiQueryErrorV1;

export type PluginCollectionIndexScalarV1 = Readonly<{
  kind: PluginCollectionScalarKindV1;
  value: PluginCollectionIndexScalarValueV1;
  direction?: 'asc' | 'desc';
}>;

/**
 * Exact immutable UI-query descriptor emitted from a normalized collection
 * contract. This is deliberately distinct from the manifest declaration: it
 * carries the host-stamped collection identity and typed projected fields that
 * realm adapters consume without reinterpreting the author manifest.
 */
const COLLECTION_OBJECT_ROOT_SCHEMA_MESSAGE = 'Collection schemas must be object schemas with declared properties.';

function collectionObjectProperties(
  schema: PluginJsonSchemaV2,
): Readonly<Record<string, PluginJsonSchemaV2>> | null {
  return schema.type === 'object' && schema.properties !== undefined
    ? schema.properties
    : null;
}

/**
 * The immutable contract shape reconstructed by the Data owner from persisted
 * columns. Realm clients consume it only after an exact ref has been admitted;
 * this schema never accepts an author manifest as a substitute.
 */
export const NormalizedPluginAccountCollectionContractV1Schema = lazyZodSchema(() => z.strictObject({
  pluginId: asProtocolZod(PluginIdSchema),
  collectionId: asProtocolZod(PluginContributionLocalIdSchema),
  schemaVersion: PluginCollectionSchemaVersionV1Schema,
  migrations: z._default(z.array(PluginCollectionMigrationDeclarationV1Schema), []),
  contractDigest: PluginCollectionContractDigestV1Schema,
  rowIdField: PluginCollectionMemberNameV1Schema,
  schema: PluginCollectionSchemaV1Schema,
  serverReadable: z.array(PluginCollectionMemberNameV1Schema),
  indexes: z.array(PluginCollectionIndexV1Schema),
  uiQueries: z.array(NormalizedPluginCollectionUiQueryDescriptorV1Schema),
  relations: z.array(PluginCollectionRelationV1Schema),
  quota: zMini.optional(PluginCollectionQuotaRequestV1Schema),
  readableSchemaVersions: z.array(PluginCollectionSchemaVersionV1Schema),
  identityFields: z._default(z.array(PluginCollectionMemberNameV1Schema), []),
}).check(z.superRefine((value, context) => {
  if (collectionObjectProperties(value.schema) === null) {
    context.addIssue({
      code: "custom",
      path: ['schema'],
      message: COLLECTION_OBJECT_ROOT_SCHEMA_MESSAGE,
    });
  }
})));

export type NormalizedPluginAccountCollectionContractV1 = Readonly<{
  pluginId: string;
  collectionId: string;
  schemaVersion: number;
  migrations: readonly PluginCollectionMigrationDeclarationV1[];
  contractDigest: string;
  rowIdField: string;
  schema: PluginJsonSchemaV2;
  serverReadable: readonly string[];
  indexes: readonly Readonly<{
    id: string;
    fields: readonly Readonly<{ field: string; direction: 'asc' | 'desc' }>[];
  }> [];
  uiQueries: readonly NormalizedPluginCollectionUiQueryDescriptorV1[];
  relations: readonly PluginCollectionRelationV1[];
  quota?: PluginCollectionQuotaRequestV1;
  readableSchemaVersions: readonly number[];
  /**
   * Fields whose stored value is a mode-derived identity tag. Non-empty means
   * this collection's live rows cannot survive an Account encryption-mode
   * transition: the platform cannot recompute the addresses they would move to.
   */
  identityFields: readonly string[];
}>;

export type PluginCollectionIdentityTagOutcomeV1 =
  | Readonly<{ status: 'resolved'; tag: string }>
  | Readonly<{
    status: 'failed';
    /** The contract does not declare this field as a mode-derived identity. */
    reason: 'field-not-declared' | 'account-material-mismatch';
  }>;

/**
 * The contract-bound identity-tag resolution every realm uses.
 *
 * `identityFields` is the admitted contract's single declaration of which
 * fields hold a mode-derived identity, and it is what the Account
 * encryption-transition owner reads to refuse a transition it cannot relocate.
 * Admitting a wider set would let a plugin mint a mode-bound value that owner
 * cannot see, so the admit/refuse decision lives here beside the contract
 * rather than being restated by each realm adapter. The derivation itself
 * remains `derivePluginCollectionIdentityTagV1`: the mode, version, plugin,
 * collection and field are stamped from host state, and only the components
 * come from the caller.
 */
export function resolvePluginCollectionIdentityTagV1(input: Readonly<{
  contract: NormalizedPluginAccountCollectionContractV1;
  accountEncryptionMode: 'plain' | 'e2ee';
  material: AccountScopedCryptoMaterial | null;
  field: string;
  components: readonly string[];
}>): PluginCollectionIdentityTagOutcomeV1 {
  if (!input.contract.identityFields.includes(input.field)) {
    return { status: 'failed', reason: 'field-not-declared' };
  }
  try {
    return {
      status: 'resolved',
      tag: derivePluginCollectionIdentityTagV1({
        accountEncryptionMode: input.accountEncryptionMode,
        material: input.material,
        pluginId: input.contract.pluginId,
        collectionId: input.contract.collectionId,
        field: input.field,
        components: input.components,
      }),
    };
  } catch {
    return { status: 'failed', reason: 'account-material-mismatch' };
  }
}

/** Exact authenticated read of one release-admitted persisted contract. */
export const PLUGIN_COLLECTION_CONTRACT_HTTP_PATH_V1 = '/v1/plugins/data/contract';

/**
 * `omitContract: true` declares that the caller already holds the contract
 * for `ref.contractDigest` (immutable per digest). Admission is unchanged: the
 * answer is still this exact ref's current access, but carries no contract.
 */
export const PluginCollectionContractReadRequestV1Schema = lazyZodSchema(() => z.strictObject({
  ref: PluginCollectionContractRefV1Schema,
  omitContract: z.optional(z.literal(true)),
}));
export type PluginCollectionContractReadRequestV1 = z.infer<typeof PluginCollectionContractReadRequestV1Schema>;

export const PluginCollectionContractReadResultV1Schema = lazyZodSchema(() => z.strictObject({
  access: z.enum(['readOnly', 'writable']),
  contract: NormalizedPluginAccountCollectionContractV1Schema,
}));
export type PluginCollectionContractReadResultV1 = z.infer<typeof PluginCollectionContractReadResultV1Schema>;

/** The answer to an `omitContract` read: the exact ref's access, without its contract. */
export const PluginCollectionContractAccessReadResultV1Schema = lazyZodSchema(() => z.strictObject({
  access: z.enum(['readOnly', 'writable']),
}));
export type PluginCollectionContractAccessReadResultV1 = z.infer<typeof PluginCollectionContractAccessReadResultV1Schema>;

/** Every 200 answer of the contract read route: full, or access-only for `omitContract`. */
export const PluginCollectionContractReadAnswerV1Schema = lazyZodSchema(() => z.union([
  PluginCollectionContractReadResultV1Schema,
  PluginCollectionContractAccessReadResultV1Schema,
]));

export type PluginCollectionContractAccessV1 = PluginCollectionContractReadResultV1['access'];

type PluginCollectionContractReadPlanV1 = Readonly<{
  access: PluginCollectionContractAccessV1;
  absentProjectionFields?: ReadonlySet<string>;
}>;

/**
 * Data's sole compatibility decision for a retained exact Collection ref.
 * Schema compatibility grants reads only; write authority requires the exact
 * current writer ref, including its immutable contract digest.
 */
export function resolvePluginCollectionContractReadPlanV1(input: Readonly<{
  currentWriter: NormalizedPluginAccountCollectionContractV1;
  requested: NormalizedPluginAccountCollectionContractV1;
}>): PluginCollectionContractReadPlanV1 | null {
  const { currentWriter, requested } = input;
  if (currentWriter.pluginId !== requested.pluginId || currentWriter.collectionId !== requested.collectionId) return null;
  if (currentWriter.schemaVersion === requested.schemaVersion) {
    if (currentWriter.contractDigest === requested.contractDigest) return { access: 'writable' };
    return isPluginCollectionSchemaWideningV1({ source: requested, target: currentWriter })
      || isPluginCollectionSchemaWideningV1({ source: currentWriter, target: requested })
      ? { access: 'readOnly' } : null;
  }
  if (!requested.readableSchemaVersions.includes(currentWriter.schemaVersion)) return null;
  if (requested.rowIdField !== currentWriter.rowIdField) return null;

  const newerReader = requested.schemaVersion > currentWriter.schemaVersion;
  let absentProjectionFields: Set<string> | undefined;
  for (const field of requested.serverReadable) {
    if (!currentWriter.serverReadable.includes(field)) {
      // An old closed row cannot contain a field absent from its properties.
      // A field already declared by the writer might live in private custody.
      if (!newerReader || currentWriter.schema.$ref !== undefined || currentWriter.schema.additionalProperties !== false
        || Object.hasOwn(currentWriter.schema.properties ?? {}, field)
        || requested.schema.required?.includes(field)) return null;
      (absentProjectionFields ??= new Set()).add(field);
      continue;
    }
    if (
      getPluginCollectionScalarKindV1({ schema: requested.schema, field })
      !== getPluginCollectionScalarKindV1({ schema: currentWriter.schema, field })
    ) return null;
  }
  for (const requestedIndex of requested.indexes) {
    const currentIndex = currentWriter.indexes.find((candidate) => candidate.id === requestedIndex.id);
    // The physical index reader already requires readiness for the current writer.
    if (!currentIndex && newerReader) continue;
    if (!currentIndex || canonicalJson(currentIndex) !== canonicalJson(requestedIndex)) return null;
    for (const indexField of requestedIndex.fields) {
      if (
        getPluginCollectionScalarKindV1({ schema: requested.schema, field: indexField.field })
        !== getPluginCollectionScalarKindV1({ schema: currentWriter.schema, field: indexField.field })
      ) return null;
    }
  }
  for (const requestedQuery of requested.uiQueries) {
    const currentQuery = currentWriter.uiQueries.find((candidate) => candidate.id === requestedQuery.id);
    if (!currentQuery || !isPluginCollectionUiQueryReadCompatible(currentQuery, requestedQuery, newerReader)) return null;
  }
  return { access: 'readOnly', ...(absentProjectionFields && { absentProjectionFields }) };
}

function isPluginCollectionUiQueryReadCompatible(
  current: NormalizedPluginCollectionUiQueryDescriptorV1,
  requested: NormalizedPluginCollectionUiQueryDescriptorV1,
  newerReader: boolean,
): boolean {
  const requestedDescriptor = canonicalJson(requested);
  if (canonicalJson(current) === requestedDescriptor) return true;
  if (!newerReader) return false;
  // The reader validates the operand against its own bound. A wider string
  // operand uses the same index, selector, and projection on the retained data.
  const parameters = Object.fromEntries(Object.entries(current.parameters).map(([id, parameter]) => {
    const next = requested.parameters[id];
    return [id, parameter.kind === 'string' && next?.kind === 'string' && next.maxUtf8Bytes > parameter.maxUtf8Bytes
      ? { ...parameter, maxUtf8Bytes: next.maxUtf8Bytes }
      : parameter];
  }));
  return canonicalJson({ ...current, parameters }) === requestedDescriptor;
}

export function resolvePluginCollectionContractAccessV1(
  input: Parameters<typeof resolvePluginCollectionContractReadPlanV1>[0],
): PluginCollectionContractAccessV1 | null {
  return resolvePluginCollectionContractReadPlanV1(input)?.access ?? null;
}

type ScalarKind = PluginCollectionScalarKindV1;

function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (!value || typeof value !== 'object') throw new TypeError('Expected canonical JSON value.');
  return `{${Object.entries(value as Record<string, unknown>)
    .sort(([left], [right]) => compareCanonicalText(left, right))
    .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
    .join(',')}}`;
}

/**
 * Data's no-rewrite Collection evolution: the target schema accepts every
 * source value, including nested optional additions and wider value domains, while
 * every server-owned projection, index, relation, query, identity, and quota
 * semantic remains byte-equivalent. Activation may adopt the target contract
 * identity in place while preserving each row's payload bytes and revision;
 * a later write naturally emits the current logical shape.
 */
export function isPluginCollectionSchemaWideningV1(input: Readonly<{
  source: NormalizedPluginAccountCollectionContractV1;
  target: NormalizedPluginAccountCollectionContractV1;
}>): boolean {
  const { source, target } = input;
  if (
    source.pluginId !== target.pluginId
    || source.collectionId !== target.collectionId
    || target.schemaVersion < source.schemaVersion
    || !target.readableSchemaVersions.includes(source.schemaVersion)
    || source.rowIdField !== target.rowIdField
  ) return false;
  for (const field of [
    'serverReadable',
    'indexes',
    'uiQueries',
    'relations',
    'identityFields',
  ] as const) {
    if (canonicalJson(source[field]) !== canonicalJson(target[field])) return false;
  }
  for (const field of source.serverReadable) {
    if (getPluginCollectionScalarKindV1({ schema: source.schema, field })
      !== getPluginCollectionScalarKindV1({ schema: target.schema, field })) return false;
  }
  if (
    (source.quota === undefined) !== (target.quota === undefined)
    || (source.quota !== undefined
      && target.quota !== undefined
      && canonicalJson(source.quota) !== canonicalJson(target.quota))
  ) return false;

  if (canonicalJson(source.schema) === canonicalJson(target.schema)) return true;
  if (areCollectionSchemaLayoutsEquivalent(source.schema, target.schema)) return true;
  const schemas = exposeChangedCollectionDefinitions(source.schema, target.schema);
  return schemas !== null && isCollectionSchemaWidening(...schemas);
}

/** Prove changed shared definitions at their uses, including under negation and unions. */
function exposeChangedCollectionDefinitions(source: PluginJsonSchemaV2, target: PluginJsonSchemaV2):
  readonly [PluginJsonSchemaV2, PluginJsonSchemaV2] | null {
  const references = new Set([...collectSchemaReferences(source), ...collectSchemaReferences(target)]);
  const sourceDefinitions = new Map<string, PluginJsonSchemaV2>();
  const targetDefinitions = new Map<string, PluginJsonSchemaV2>();
  const referenceTargets: PluginJsonSchemaV2[] = [];
  for (const pointer of references) {
    const before = resolveCollectionSchemaPointer(source, pointer);
    const after = resolveCollectionSchemaPointer(target, pointer);
    if (!before || !after) return null;
    referenceTargets.push(before, after);
    if (canonicalJson(before) === canonicalJson(after)) continue;
    if (!/^#\/(?:\$defs|definitions)\/[^/]+$/.test(pointer)) return null;
    sourceDefinitions.set(pointer, before);
    targetDefinitions.set(pointer, after);
  }
  if (sourceDefinitions.size === 0) return [source, target];
  // An unchanged alias can still change meaning through another reference.
  // Only direct uses of the changed definitions can be substituted safely here.
  if (referenceTargets.some(schema => collectSchemaReferences(schema).some(pointer => sourceDefinitions.has(pointer)))) {
    return null;
  }
  const before = inlineChangedCollectionDefinitions(source, sourceDefinitions);
  const after = inlineChangedCollectionDefinitions(target, targetDefinitions);
  return before && after ? [before, after] : null;
}

function inlineChangedCollectionDefinitions(root: PluginJsonSchemaV2, definitions: ReadonlyMap<string, PluginJsonSchemaV2>):
  PluginJsonSchemaV2 | null {
  const { $defs: _defs, definitions: _definitions, ...body } = root;
  const copy = structuredClone(body);
  const pending: PluginJsonSchemaV2[] = [copy];
  while (pending.length > 0) {
    const schema = pending.pop()!;
    const replacement = schema.$ref === undefined ? undefined : definitions.get(schema.$ref);
    if (replacement) {
      if (Object.keys(schema).length !== 1) return null;
      Reflect.deleteProperty(schema, '$ref');
      Object.assign(schema, replacement);
    } else {
      pending.push(...schemaChildren(schema));
    }
  }
  return copy;
}

function schemaChildren(schema: PluginJsonSchemaV2): PluginJsonSchemaV2[] {
  return [
    ...Object.values(schema.properties ?? {}), ...Object.values(schema.definitions ?? {}), ...Object.values(schema.$defs ?? {}),
    ...(schema.allOf ?? []), ...(schema.anyOf ?? []), ...(schema.oneOf ?? []),
    ...(Array.isArray(schema.items) ? schema.items : [schema.items]), schema.not, schema.propertyNames,
    typeof schema.additionalItems === 'object' ? schema.additionalItems : undefined,
    typeof schema.additionalProperties === 'object' ? schema.additionalProperties : undefined,
  ].filter(child => child !== undefined);
}

function collectSchemaReferences(schema: PluginJsonSchemaV2): string[] {
  return [...(schema.$ref === undefined ? [] : [schema.$ref]), ...schemaChildren(schema).flatMap(collectSchemaReferences)];
}

/**
 * Proves inclusion for the declared structural vocabulary; unproved changes stay conflicts.
 * `objectInstance` records that an enclosing same-instance source schema
 * already requires every retained value to be an object.
 */
function isCollectionSchemaWidening(source: PluginJsonSchemaV2, target: PluginJsonSchemaV2, objectInstance = false): boolean {
  if (canonicalJson(source) === canonicalJson(target)) return true;
  if (Object.keys(target).every(key => ['title', 'description', 'default', '$schema'].includes(key))) return true;
  const object = objectInstance || source.type === 'object';
  if (source.allOf || target.allOf) {
    const { allOf: sourceMembers, ...sourceRest } = source;
    const { allOf: targetMembers, ...targetRest } = target;
    return !!sourceMembers && !!targetMembers && sourceMembers.length === targetMembers.length
      && isCollectionSchemaWidening(sourceRest, targetRest, object)
      && sourceMembers.every((member, index) => isCollectionSchemaWidening(member, targetMembers[index]!, object));
  }
  // A single schema is its own one-arm union; appending to it uses the oneOf proof.
  if (!source.oneOf && target.oneOf && Object.keys(target).length === 1) {
    return isCollectionSchemaWidening({ oneOf: [source] }, target, objectInstance);
  }
  if (source.oneOf || target.oneOf) {
    const { oneOf: sourceMembers, ...sourceRest } = source;
    const { oneOf: targetMembers, ...targetRest } = target;
    // Unlike anyOf, an overlapping append invalidates old exactly-one matches.
    // A retained arm may widen only if its new matches are excluded by every other source arm.
    // Each appended arm must exclude all source arms.
    return !!sourceMembers && !!targetMembers && targetMembers.length >= sourceMembers.length
      && isCollectionSchemaWidening(sourceRest, targetRest, object)
      && sourceMembers.every((member, index) => {
        const candidate = targetMembers[index]!;
        return canonicalJson(member) === canonicalJson(candidate) || (
          isRetainedUnionArmWidening(member, candidate)
          && isCollectionSchemaWidening(member, candidate, object)
          && sourceMembers.every((other, otherIndex) => otherIndex === index
            || areNewCollectionUnionArmValuesDisjoint(member, candidate, other, object)));
      })
      && targetMembers.slice(sourceMembers.length).every(addition => sourceMembers.every(member => (
        areCollectionSchemasDisjoint(member, addition, object)
      )));
  }
  if (source.anyOf || target.anyOf) {
    const { anyOf: sourceMembers, ...sourceRest } = source;
    const { anyOf: targetMembers, ...targetRest } = target;
    if (sourceMembers && targetMembers) {
      return isCollectionSchemaWidening(sourceRest, targetRest, object)
        && sourceMembers.every(member => targetMembers.some(candidate => isCollectionSchemaWidening(member, candidate, object)));
    }
    if (targetMembers) {
      return isCollectionSchemaWidening(source, targetRest, object)
        && targetMembers.some(member => isCollectionSchemaWidening(source, member, object));
    }
    // Either the shared constraints or every former arm must imply the target
    // constraints when dropping the union restriction.
    return isCollectionSchemaWidening(sourceRest, target, object)
      || sourceMembers!.every(member => isCollectionSchemaWidening(member, target, object));
  }
  const handled = new Set<keyof PluginJsonSchemaV2>([
    'type', 'enum', 'const', 'properties', 'required', 'additionalProperties', 'items',
    'minItems', 'maxItems', 'uniqueItems', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum',
    'minLength', 'maxLength', 'x-happier-max-utf8-bytes', 'x-happier-max-serialized-utf8-bytes',
    'title', 'description', 'default',
    'pattern', 'format', 'multipleOf',
  ]);
  // References/definitions, not and property-name constraints
  // are retained exactly rather than guessed.
  const remainder = (schema: PluginJsonSchemaV2) => Object.fromEntries(Object.entries(schema)
    .filter(([key]) => !handled.has(key as keyof PluginJsonSchemaV2)));
  if (canonicalJson(remainder(source)) !== canonicalJson(remainder(target))) return false;
  for (const key of ['pattern', 'format', 'multipleOf'] as const) {
    if (target[key] !== undefined && target[key] !== source[key]) return false;
  }
  if (target.type !== undefined && source.type !== target.type
    && !(source.type === 'integer' && target.type === 'number')) return false;
  if (Object.hasOwn(target, 'const') && (!Object.hasOwn(source, 'const')
    || canonicalJson(source.const) !== canonicalJson(target.const))) return false;
  if (target.enum) {
    const values = Object.hasOwn(source, 'const') ? [source.const] : source.enum;
    if (!values || !values.every(value => target.enum!.some(candidate => canonicalJson(value) === canonicalJson(candidate)))) return false;
  }
  for (const key of ['minItems', 'minimum', 'exclusiveMinimum', 'minLength'] as const) {
    if (target[key] !== undefined && (source[key] === undefined || target[key] > source[key])) return false;
  }
  for (const key of ['maxItems', 'maximum', 'exclusiveMaximum', 'maxLength',
    'x-happier-max-utf8-bytes', 'x-happier-max-serialized-utf8-bytes'] as const) {
    if (target[key] !== undefined && (source[key] === undefined || target[key] < source[key])) return false;
  }
  if (target.uniqueItems && !source.uniqueItems) return false;
  if (Array.isArray(target.items) || Array.isArray(source.items)) {
    const sourceItems = source.items;
    const targetItems = target.items;
    // Positional contracts evolve at the same positions; changing the tuple
    // layout is not an automatically proved widening.
    if (!Array.isArray(sourceItems) || !Array.isArray(targetItems)
      || sourceItems.length !== targetItems.length
      || !sourceItems.every((item, index) => isCollectionSchemaWidening(item, targetItems[index]!))) return false;
  } else if (target.items && (!source.items || !isCollectionSchemaWidening(source.items, target.items))) return false;
  if ((target.required ?? []).some(field => !(source.required ?? []).includes(field))) return false;
  for (const [field, schema] of Object.entries(source.properties ?? {})) {
    const candidate = Object.hasOwn(target.properties ?? {}, field) ? target.properties![field]
      : target.additionalProperties === false ? null
        : typeof target.additionalProperties === 'object' ? target.additionalProperties : {};
    if (!candidate || !isCollectionSchemaWidening(schema, candidate)) return false;
  }
  for (const [field, schema] of Object.entries(target.properties ?? {})) {
    if (Object.hasOwn(source.properties ?? {}, field)) continue;
    // An optional field is new only in a closed object. In a map, its values
    // already existed and the new declaration must not narrow that catchall.
    if (source.additionalProperties === false) continue;
    const previous = typeof source.additionalProperties === 'object' ? source.additionalProperties : {};
    if (!isCollectionSchemaWidening(previous, schema)) return false;
  }
  if (target.additionalProperties === false && source.additionalProperties !== false) return false;
  if (typeof target.additionalProperties === 'object' && source.additionalProperties !== false) {
    const previous = typeof source.additionalProperties === 'object' ? source.additionalProperties : {};
    if (!isCollectionSchemaWidening(previous, target.additionalProperties)) return false;
  }
  return true;
}

/**
 * A finite literal domain, a required object discriminator, or a field one
 * side requires and the other closed object forbids proves exclusion.
 */
function areCollectionSchemasDisjoint(left: PluginJsonSchemaV2, right: PluginJsonSchemaV2, objectInstance = false): boolean {
  const leftValues = Object.hasOwn(left, 'const') ? [left.const] : left.enum;
  const rightValues = Object.hasOwn(right, 'const') ? [right.const] : right.enum;
  if (leftValues && rightValues) {
    return leftValues.every(value => rightValues.every(candidate => canonicalJson(value) !== canonicalJson(candidate)));
  }
  const leftUnion = left.anyOf ?? left.oneOf;
  if (leftUnion?.every(member => areCollectionSchemasDisjoint(member, right, objectInstance || left.type === 'object'))) return true;
  const rightUnion = right.anyOf ?? right.oneOf;
  if (rightUnion?.every(member => areCollectionSchemasDisjoint(left, member, objectInstance || right.type === 'object'))) return true;
  // properties/required do not constrain non-objects. The value must be known
  // to be an object, and one side must require the discriminating field.
  if (!objectInstance && left.type !== 'object' && right.type !== 'object') return false;
  const forbids = (closed: PluginJsonSchemaV2, open: PluginJsonSchemaV2) => closed.additionalProperties === false
    && (open.required ?? []).some(field => !Object.hasOwn(closed.properties ?? {}, field));
  if (forbids(left, right) || forbids(right, left)) return true;
  return Object.entries(left.properties ?? {}).some(([field, schema]) => {
    const candidate = right.properties?.[field];
    return candidate !== undefined && ((left.required ?? []).includes(field) || (right.required ?? []).includes(field))
      && areCollectionSchemasDisjoint(schema, candidate);
  });
}

/** Existing oneOf overlap is safe only when the widening cannot add a match to another arm's values. */
function areNewCollectionUnionArmValuesDisjoint(source: PluginJsonSchemaV2, target: PluginJsonSchemaV2,
  other: PluginJsonSchemaV2, objectInstance: boolean): boolean {
  if (areCollectionSchemasDisjoint(target, other, objectInstance)) return true;
  const { properties: previous = {}, ...sourceConstraints } = source;
  const { properties: next = {}, ...targetConstraints } = target;
  if (canonicalJson(sourceConstraints) !== canonicalJson(targetConstraints)) return false;
  const changed = [...new Set([...Object.keys(previous), ...Object.keys(next)])].filter(field => (
    !Object.hasOwn(previous, field) || !Object.hasOwn(next, field)
    || canonicalJson(previous[field]) !== canonicalJson(next[field])
  ));
  // A change to one property cannot add a match to an instance without that property.
  if (changed.length !== 1) return false;
  return areCollectionSchemasDisjoint({ ...target, required: [...(target.required ?? []), changed[0]!] }, other, true);
}

/**
 * A retained union arm may gain branches or properties, widen a finite enum or drop required
 * fields at the same nested path. Every other keyword stays byte-identical.
 */
function isRetainedUnionArmWidening(source: PluginJsonSchemaV2, target: PluginJsonSchemaV2): boolean {
  if (canonicalJson(source) === canonicalJson(target)) return true;
  const left = source as Readonly<Record<string, unknown>>;
  const right = target as Readonly<Record<string, unknown>>;
  // A former single schema becomes the first branch of a new union.
  for (const key of ['anyOf', 'oneOf'] as const) {
    const members = target[key];
    if (!source[key] && Object.keys(target).length === 1 && members?.length && canonicalJson(members[0]) === canonicalJson(source)) return true;
  }
  return [...new Set([...Object.keys(left), ...Object.keys(right)])].every((key) => {
    const before = left[key];
    const after = right[key];
    if (key === 'required') {
      return (target.required ?? []).every(field => (source.required ?? []).includes(field));
    }
    if (before === undefined || after === undefined) return false;
    if (key === 'enum') {
      return !!source.enum && !!target.enum
        && isCollectionSchemaWidening({ enum: source.enum }, { enum: target.enum });
    }
    if (key === 'anyOf' || key === 'oneOf' || key === 'allOf') {
      const members = before as readonly PluginJsonSchemaV2[];
      const candidates = after as readonly PluginJsonSchemaV2[];
      return (key === 'allOf' ? candidates.length === members.length : candidates.length >= members.length)
        && members.every((member, index) => isRetainedUnionArmWidening(member, candidates[index]!));
    }
    if (key === 'properties') {
      const fields = before as Readonly<Record<string, PluginJsonSchemaV2>>;
      const candidates = after as Readonly<Record<string, PluginJsonSchemaV2>>;
      // Ordinary inclusion checks required fields and the source catchall for
      // additions; retained fields must still exist and satisfy this proof.
      return Object.entries(fields).every(([field, schema]) => Object.hasOwn(candidates, field)
        && isRetainedUnionArmWidening(schema, candidates[field]!));
    }
    if (key === 'items' && (Array.isArray(before) || Array.isArray(after))) {
      return Array.isArray(before) && Array.isArray(after) && before.length === after.length
        && before.every((member, index) => isRetainedUnionArmWidening(member, after[index] as PluginJsonSchemaV2));
    }
    if ((key === 'items' || key === 'additionalItems' || key === 'additionalProperties') && typeof before === 'object' && typeof after === 'object') {
      return isRetainedUnionArmWidening(before as PluginJsonSchemaV2, after as PluginJsonSchemaV2);
    }
    return canonicalJson(before) === canonicalJson(after);
  });
}

function normalizeSchema(value: PluginJsonSchemaV2): PluginJsonSchemaV2 {
  const object = value as Record<string, unknown>;
  const normalized: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(object).sort(([left], [right]) => compareCanonicalText(left, right))) {
    if ((key === 'properties' || key === 'definitions' || key === '$defs') && item && typeof item === 'object') {
      normalized[key] = Object.fromEntries(Object.entries(item as Record<string, PluginJsonSchemaV2>)
        .sort(([left], [right]) => compareCanonicalText(left, right))
        .map(([property, schema]) => [property, normalizeSchema(schema)]));
    } else if ((key === 'required' || key === 'enum') && Array.isArray(item)) {
      normalized[key] = [...item].sort((left, right) => compareCanonicalText(canonicalJson(left), canonicalJson(right)));
    } else if ((key === 'anyOf' || key === 'oneOf' || key === 'allOf' || key === 'items') && Array.isArray(item)) {
      normalized[key] = item.map((entry) => normalizeSchema(entry as PluginJsonSchemaV2));
    } else if ((key === 'propertyNames' || key === 'additionalProperties' || key === 'additionalItems' || key === 'items' || key === 'not')
      && item && typeof item === 'object') {
      normalized[key] = normalizeSchema(item as PluginJsonSchemaV2);
    } else {
      normalized[key] = item;
    }
  }
  // The contribution parser already validates and clones the complete tree.
  // Reordering schema keys/sets does not need another recursive admission;
  // const/default objects are JSON data, not schemas.
  return normalized as PluginJsonSchemaV2;
}

export function getPluginCollectionScalarKindV1(input: Readonly<{
  schema: PluginJsonSchemaV2;
  field: string;
}>): PluginCollectionScalarKindV1 {
  const { schema, field } = input;
  const properties = collectionObjectProperties(schema);
  if (properties === null) throw new Error(COLLECTION_OBJECT_ROOT_SCHEMA_MESSAGE);
  const fieldSchema = properties[field];
  if (!fieldSchema) throw new Error(`Collection field "${field}" is not declared by the schema.`);
  if (fieldSchema.type === 'string') return fieldSchema.format === 'date-time' ? 'instant' : 'string';
  if (fieldSchema.type === 'boolean') return 'boolean';
  if (fieldSchema.type === 'number' || fieldSchema.type === 'integer') return 'finiteNumber';
  const literalUnionKind = getSameKindLiteralUnionScalarKind(fieldSchema);
  if (literalUnionKind) return literalUnionKind;
  throw new Error(`Collection field "${field}" is not a supported scalar.`);
}

/**
 * `defineProtocolUnion([defineProtocolLiteral(...), ...])` projects to this
 * exact shape. Accept it at the Collection normalization boundary without
 * making arbitrary JSON Schema unions scalar-capable.
 */
function getSameKindLiteralUnionScalarKind(schema: PluginJsonSchemaV2): ScalarKind | null {
  if (Object.keys(schema).length !== 1 || !schema.anyOf || schema.anyOf.length < 2) return null;

  let kind: ScalarKind | null = null;
  for (const member of schema.anyOf) {
    if (Object.keys(member).length !== 1 || !Object.hasOwn(member, 'const')) return null;
    const literal = member.const;
    const memberKind = typeof literal === 'string'
      ? 'string'
      : typeof literal === 'boolean'
        ? 'boolean'
        : typeof literal === 'number' && Number.isFinite(literal)
          ? 'finiteNumber'
          : null;
    if (!memberKind || (kind !== null && kind !== memberKind)) return null;
    kind = memberKind;
  }
  return kind;
}

function normalizeParameter(parameter: PluginCollectionUiQueryParameterV1): PluginCollectionUiQueryParameterV1 {
  if (parameter.kind !== 'string' || !parameter.enum) return parameter;
  return { ...parameter, enum: [...parameter.enum].sort(compareCanonicalText) };
}

function validateQueryValue(value: PluginCollectionUiQueryValueV1, parameterKinds: Readonly<Record<string, ScalarKind>>, expectedKind: ScalarKind): void {
  if (value.kind === 'parameter') {
    if (parameterKinds[value.parameterId] === undefined) throw new Error(`UI query references unknown parameter "${value.parameterId}".`);
    if (parameterKinds[value.parameterId] !== expectedKind) throw new Error(`UI query parameter "${value.parameterId}" does not match its index field.`);
    return;
  }
  if (value.value === null) return;
  const actualKind = typeof value.value === 'number' ? 'finiteNumber' : typeof value.value;
  if (actualKind !== expectedKind) throw new Error('UI query literal does not match its index field.');
}

function normalizeQuery(
  query: PluginCollectionUiQueryDescriptorV1,
  index: PluginCollectionIndexV1,
  schema: PluginJsonSchemaV2,
  collection: NormalizedPluginCollectionUiQueryDescriptorV1['collection'],
): NormalizedPluginCollectionUiQueryDescriptorV1 {
  if (query.prefix.length > index.fields.length) throw new Error(`UI query "${query.id}" has an overlong prefix.`);
  const parameterKinds = Object.fromEntries(Object.entries(query.parameters)
    .map(([id, parameter]) => [id, parameter.kind] as const)) as Record<string, ScalarKind>;
  query.prefix.forEach((value, position) => validateQueryValue(
    value,
    parameterKinds,
    getPluginCollectionScalarKindV1({ schema, field: index.fields[position]!.field }),
  ));
  const rangeField = index.fields[query.prefix.length]?.field;
  if (query.range && !rangeField) throw new Error(`UI query "${query.id}" cannot range beyond its index.`);
  if (query.range && rangeField) {
    const scalarKind = getPluginCollectionScalarKindV1({ schema, field: rangeField });
    if (query.range.lower) validateQueryValue(query.range.lower, parameterKinds, scalarKind);
    if (query.range.upper) validateQueryValue(query.range.upper, parameterKinds, scalarKind);
  }
  const projectedFields = query.projectedFields.map((field) => {
    return { field, kind: getPluginCollectionScalarKindV1({ schema, field }) };
  }).sort((left, right) => compareCanonicalText(left.field, right.field));
  return NormalizedPluginCollectionUiQueryDescriptorV1Schema.parse({
    collection,
    id: query.id,
    indexId: query.indexId,
    parameters: Object.fromEntries(Object.entries(query.parameters)
      .sort(([left], [right]) => compareCanonicalText(left, right))
      .map(([id, parameter]) => [id, normalizeParameter(parameter)])),
    prefix: query.prefix,
    ...(query.range ? { range: query.range } : {}),
    order: query.order,
    pageSize: query.pageSize,
    projectedFields,
  });
}

function canonicalizeQuotaPrefixValue(value: PluginCollectionIndexScalarValueV1): PluginCollectionIndexScalarValueV1 {
  return typeof value === 'number' && Object.is(value, -0) ? 0 : value;
}

function normalizeCollectionQuota(input: Readonly<{
  quota: PluginCollectionQuotaRequestV1 | undefined;
  indexes: readonly PluginCollectionIndexV1[];
  schema: PluginJsonSchemaV2;
}>): PluginCollectionQuotaRequestV1 | undefined {
  if (!input.quota) return undefined;
  const declared = input.quota.maxRowsByIndexPrefix;
  if (!declared) return input.quota;

  const normalized = declared.map((entry) => {
    const index = input.indexes.find((candidate) => candidate.id === entry.indexId);
    if (!index) {
      throw new Error(`Collection quota names unknown index "${entry.indexId}".`);
    }
    if (entry.prefix.length > index.fields.length) {
      throw new Error(`Collection quota prefix for index "${entry.indexId}" exceeds its declared fields.`);
    }
    const fields = entry.prefix.map((value, position) => {
      const indexField = index.fields[position];
      if (!indexField) {
        throw new Error(`Collection quota prefix for index "${entry.indexId}" exceeds its declared fields.`);
      }
      return {
        kind: getPluginCollectionScalarKindV1({ schema: input.schema, field: indexField.field }),
        value: canonicalizeQuotaPrefixValue(value),
        direction: indexField.direction,
      } satisfies PluginCollectionIndexScalarV1;
    });
    let encodedPrefix: Uint8Array;
    try {
      encodedPrefix = encodePluginCollectionIndexTuplePrefixV1({ fields });
    } catch {
      throw new Error(`Collection quota prefix for index "${entry.indexId}" does not match its declared scalar fields.`);
    }
    const normalizedEntry: PluginCollectionIndexPrefixQuotaV1 = {
      indexId: entry.indexId,
      prefix: fields.map((field) => field.value),
      maxRows: entry.maxRows,
    };
    return { entry: normalizedEntry, encodedPrefix };
  }).sort((left, right) => (
    compareCanonicalText(left.entry.indexId, right.entry.indexId)
    || comparePluginCollectionIndexSortKeysV1(left.encodedPrefix, right.encodedPrefix)
  ));

  for (let index = 1; index < normalized.length; index += 1) {
    const previous = normalized[index - 1]!;
    const current = normalized[index]!;
    if (
      previous.entry.indexId === current.entry.indexId
      && comparePluginCollectionIndexSortKeysV1(previous.encodedPrefix, current.encodedPrefix) === 0
    ) {
      throw new Error('Collection quota contains a duplicate canonical index prefix.');
    }
  }

  return PluginCollectionQuotaRequestV1Schema.parse({
    ...(input.quota.maxRows !== undefined ? { maxRows: input.quota.maxRows } : {}),
    ...(input.quota.maxCollectionEncodedBytes !== undefined
      ? { maxCollectionEncodedBytes: input.quota.maxCollectionEncodedBytes }
      : {}),
    ...(input.quota.maxRowEncodedBytes !== undefined
      ? { maxRowEncodedBytes: input.quota.maxRowEncodedBytes }
      : {}),
    maxRowsByIndexPrefix: normalized.map((item) => item.entry),
  });
}

/**
 * Canonical static collection contract owner. It is deliberately pure: server persistence,
 * current writable-contract selection, and realm adapters consume this value rather than
 * reinterpreting an author declaration.
 */
export function normalizePluginAccountCollectionContractV1(input: Readonly<{
  pluginId: string;
  contribution: PluginAccountCollectionContributionV1;
}>): NormalizedPluginAccountCollectionContractV1 {
  return preparePluginAccountCollectionContractV1(input).normalized;
}

/** Admit a raw declaration once and retain it beside its canonical static contract. */
export function preparePluginAccountCollectionContractV1(input: Readonly<{
  pluginId: string;
  contribution: unknown;
}>): Readonly<{
  contribution: PluginAccountCollectionContributionV1;
  normalized: NormalizedPluginAccountCollectionContractV1;
}> {
  const pluginId = PluginIdSchema.parse(input.pluginId);
  const contribution = PluginAccountCollectionContributionV1Schema.parse(input.contribution);
  const schema = normalizeSchema(contribution.schema);
  const rowIdKind = getPluginCollectionScalarKindV1({ schema, field: contribution.rowIdField });
  if (rowIdKind !== 'string') throw new Error('Collection rowIdField must be a string field.');
  const serverReadable = [...contribution.serverReadable].sort(compareCanonicalText);
  for (const field of serverReadable) getPluginCollectionScalarKindV1({ schema, field });
  const serverReadableSet = new Set(serverReadable);
  const relations = contribution.relations.map((relation) => (
    relation.kind === 'collection'
      ? { ...relation, unique: relation.unique ?? false }
      : { ...relation }
  ))
    .sort((left, right) => compareCanonicalText(left.id, right.id));
  for (const relation of relations) {
    if (!serverReadableSet.has(relation.field)) {
      throw new Error(`Relation "${relation.id}" includes undeclared server-readable field "${relation.field}".`);
    }
    if (getPluginCollectionScalarKindV1({ schema, field: relation.field }) !== 'string') {
      throw new Error(`Relation "${relation.id}" must use a string identity field.`);
    }
  }
  const indexes = contribution.indexes
    .map((index) => ({ id: index.id, fields: index.fields.map((field) => ({ ...field })) }))
    .sort((left, right) => compareCanonicalText(left.id, right.id));
  const indexById = new Map(indexes.map((index) => [index.id, index]));
  for (const index of indexes) {
    for (const field of index.fields) {
      if (!serverReadableSet.has(field.field) && field.field !== contribution.rowIdField) {
        throw new Error(`Index "${index.id}" includes undeclared server-readable field "${field.field}".`);
      }
      getPluginCollectionScalarKindV1({ schema, field: field.field });
    }
  }
  for (const relation of relations) {
    if (
      relation.kind === 'collection'
      && relation.onDelete === 'restrict'
      && !indexes.some((index) => index.fields[0]?.field === relation.field)
    ) {
      throw new Error(
        `Relation "${relation.id}" needs an index whose leading field is "${relation.field}" for its restrict continuation.`,
      );
    }
  }
  const uiQueries = contribution.uiQueries.map((query) => {
    const index = indexById.get(query.indexId);
    if (!index) throw new Error(`UI query "${query.id}" names unknown index "${query.indexId}".`);
    return normalizeQuery(query, index, schema, {
      pluginId,
      collectionId: contribution.id,
    });
  }).sort((left, right) => compareCanonicalText(left.id, right.id));
  const quota = normalizeCollectionQuota({
    quota: contribution.quota,
    indexes,
    schema,
  });
  const readableSchemaVersions = [...new Set([
    contribution.schemaVersion,
    ...(contribution.readableSchemaVersions ?? []),
  ])].sort((left, right) => left - right);
  const migrations = contribution.migrations.map((migration) => ({ ...migration }));
  const identityFields = [...new Set(contribution.identityFields)]
    .sort((left, right) => compareCanonicalText(left, right));
  const canonical = {
    pluginId,
    collectionId: contribution.id,
    schemaVersion: contribution.schemaVersion,
    rowIdField: contribution.rowIdField,
    schema,
    serverReadable,
    indexes,
    uiQueries,
    relations,
    ...(quota ? { quota } : {}),
    readableSchemaVersions,
  };
  // Empty migration and identity declarations are semantically absent, so
  // legacy persisted contracts retain their established digest. A non-empty
  // migration chain or mode-derived identity set is part of the immutable
  // target contract and therefore changes the digest.
  const contractDigest = PluginCollectionContractDigestV1Schema.parse(
    computeCanonicalDomainSeparatedDigest('happier.plugin.collection-contract.v1', [canonicalJson({
      ...canonical,
      ...(migrations.length === 0 ? {} : { migrations }),
      ...(identityFields.length === 0 ? {} : { identityFields }),
    })]),
  );
  return { contribution, normalized: Object.freeze({ ...canonical, migrations, identityFields, contractDigest }) };
}

/**
 * The sole ordered contract-set projection consumed by Account intent and
 * realm adapters. It is release-independent and contains no readiness or
 * current-writer decision.
 */
export function normalizePluginAccountCollectionContractsV1(input: Readonly<{
  pluginId: string;
  contributions: readonly PluginAccountCollectionContributionV1[];
}>): readonly NormalizedPluginAccountCollectionContractV1[] {
  if (input.contributions.length > 32) {
    throw new Error('At most 32 account collection contributions are allowed.');
  }
  const collectionIds = new Set<string>();
  for (const contribution of input.contributions) {
    if (collectionIds.has(contribution.id)) {
      throw new Error('Duplicate account collection contribution id');
    }
    collectionIds.add(contribution.id);
  }
  const contracts = input.contributions
    .map((contribution) => normalizePluginAccountCollectionContractV1({
      pluginId: input.pluginId,
      contribution,
    }))
    .sort((left, right) => compareCanonicalText(left.collectionId, right.collectionId));
  const knownCollectionIds = new Set(contracts.map((contract) => contract.collectionId));
  for (const contract of contracts) {
    for (const relation of contract.relations) {
      if (relation.kind === 'collection' && !knownCollectionIds.has(relation.collectionId)) {
        throw new Error(`Relation "${relation.id}" targets undeclared collection "${relation.collectionId}".`);
      }
    }
  }
  return Object.freeze(contracts);
}

function encodeIndexedString(value: string): Uint8Array {
  const utf8 = new TextEncoder().encode(value);
  if (utf8.byteLength > MAX_COLLECTION_INDEXED_STRING_UTF8_BYTES) {
    throw new Error('Indexed string exceeds the 256-byte limit.');
  }
  const bytes: number[] = [];
  for (const byte of utf8) {
    if (byte === 0) {
      bytes.push(0, 0xff);
    } else {
      bytes.push(byte);
    }
  }
  bytes.push(0, 0);
  return Uint8Array.from(bytes);
}

function encodeSignedInt64Ascending(value: bigint): Uint8Array {
  const min = -(1n << 63n);
  const max = (1n << 63n) - 1n;
  if (value < min || value > max) throw new Error('Indexed instant is outside int64 range.');
  let shifted = value + (1n << 63n);
  const bytes = new Uint8Array(8);
  for (let index = 7; index >= 0; index -= 1) {
    bytes[index] = Number(shifted & 0xffn);
    shifted >>= 8n;
  }
  return bytes;
}

function encodeFiniteNumberAscending(value: number): Uint8Array {
  if (!Number.isFinite(value)) throw new Error('Indexed number must be finite.');
  const normalized = Object.is(value, -0) ? 0 : value;
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setFloat64(0, normalized, false);
  if ((bytes[0]! & 0x80) !== 0) {
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = (~bytes[index]!) & 0xff;
    }
  } else {
    bytes[0] = bytes[0]! ^ 0x80;
  }
  return bytes;
}

function encodeIndexedScalar(value: PluginCollectionIndexScalarV1): Uint8Array {
  if (value.value === null) return Uint8Array.of(0);
  const prefix = [1];
  switch (value.kind) {
    case 'boolean':
      if (typeof value.value !== 'boolean') throw new Error('Indexed boolean does not match its scalar kind.');
      return Uint8Array.from([...prefix, value.value ? 1 : 0]);
    case 'finiteNumber':
      if (typeof value.value !== 'number') throw new Error('Indexed number does not match its scalar kind.');
      return Uint8Array.from([...prefix, ...encodeFiniteNumberAscending(value.value)]);
    case 'instant': {
      if (typeof value.value !== 'string' || !isCanonicalPluginCollectionIndexedInstantV1(value.value)) {
        throw new Error('Indexed instant does not match its scalar kind.');
      }
      const epochMs = Date.parse(value.value);
      return Uint8Array.from([...prefix, ...encodeSignedInt64Ascending(BigInt(epochMs))]);
    }
    case 'string':
      if (typeof value.value !== 'string') throw new Error('Indexed string does not match its scalar kind.');
      return Uint8Array.from([...prefix, ...encodeIndexedString(value.value)]);
  }
}

function encodeIndexFields(fields: readonly PluginCollectionIndexScalarV1[]): Uint8Array {
  if (fields.length > 4) throw new Error('An index contains at most four scalar fields.');
  const chunks = fields.map((field) => {
    const encoded = encodeIndexedScalar(field);
    if (field.direction !== 'desc') return encoded;
    return Uint8Array.from(encoded, (byte) => 0xff - byte);
  });
  const length = chunks.reduce((total, chunk) => total + chunk.byteLength, 0);
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/**
 * Canonical raw-byte ascending prefix encoding for a static collection index.
 * Query adapters use it only for admitted equality/range bounds; caller input
 * never selects an index or encoding format.
 */
export function encodePluginCollectionIndexTuplePrefixV1(input: Readonly<{
  fields: readonly PluginCollectionIndexScalarV1[];
}>): Uint8Array {
  const encoded = encodeIndexFields(input.fields);
  if (encoded.byteLength > MAX_COLLECTION_INDEX_TUPLE_PREFIX_BYTES) {
    throw new Error('Encoded collection index prefix exceeds the 2,060-byte limit.');
  }
  return encoded;
}

/** The final row-ID tie-breaker makes all stored collection index entries total. */
export function encodePluginCollectionIndexSortKeyV1(input: Readonly<{
  fields: readonly PluginCollectionIndexScalarV1[];
  rowId: string;
}>): Uint8Array {
  const rowId = PluginCollectionRowIdV1Schema.parse(input.rowId);
  const fields = encodeIndexFields(input.fields);
  const tieBreaker = encodeIndexedString(rowId);
  const encoded = new Uint8Array(fields.byteLength + tieBreaker.byteLength);
  encoded.set(fields);
  encoded.set(tieBreaker, fields.byteLength);
  if (encoded.byteLength > PLUGIN_COLLECTION_INDEX_SORT_KEY_MAX_BYTES_V1) {
    throw new Error('Encoded collection index sort key exceeds the 2,318-byte limit.');
  }
  return encoded;
}

/** Compares canonical raw sort-key bytes using their portable ordinal order. */
export function comparePluginCollectionIndexSortKeysV1(left: Uint8Array, right: Uint8Array): number {
  const sharedLength = Math.min(left.byteLength, right.byteLength);
  for (let index = 0; index < sharedLength; index += 1) {
    const difference = left[index]! - right[index]!;
    if (difference !== 0) return difference;
  }
  return left.byteLength - right.byteLength;
}

/** Returns the exclusive upper bound for every key with the supplied byte prefix. */
export function nextPluginCollectionIndexPrefixV1(encodedPrefix: Uint8Array): Uint8Array | null {
  for (let index = encodedPrefix.length - 1; index >= 0; index -= 1) {
    if (encodedPrefix[index]! === 0xff) continue;
    const next = encodedPrefix.slice(0, index + 1);
    next[index] = next[index]! + 1;
    return next;
  }
  return null;
}

/**
 * Realm adapters use the admitted descriptor to ensure a response cannot add,
 * omit, or change the scalar type of its declared logical-field projection.
 * Private fields are opened by the Account client before this boundary.
 */
export function validatePluginCollectionUiQueryResultV1(
  descriptor: NormalizedPluginCollectionUiQueryDescriptorV1,
  result: PluginCollectionUiQueryResultV1,
): PluginCollectionUiQueryResultV1 {
  const parsed = PluginCollectionUiQueryResultV1Schema.parse(result);
  const expectedFields = new Map(descriptor.projectedFields.map((field) => [field.field, field.kind]));
  for (const row of parsed.rows) {
    if (
      row.context.collection.pluginId !== descriptor.collection.pluginId
      || row.context.collection.collectionId !== descriptor.collection.collectionId
    ) {
      throw new Error('UI query result contains a row for a different collection.');
    }
    for (const field of Object.keys(row.fields)) {
      if (!expectedFields.has(field)) {
        throw new Error(`UI query result contains undeclared field "${field}".`);
      }
    }
    for (const [field, kind] of expectedFields) {
      if (!(field in row.fields)) {
        throw new Error(`UI query result omits declared field "${field}".`);
      }
      const value = row.fields[field];
      if (value === null) continue;
      const valid = kind === 'string'
        ? typeof value === 'string'
        : kind === 'finiteNumber'
          ? typeof value === 'number' && Number.isFinite(value)
          : kind === 'boolean'
            ? typeof value === 'boolean'
            : typeof value === 'string' && isCanonicalPluginCollectionIndexedInstantV1(value);
      if (!valid) {
        throw new Error(`UI query result field "${field}" does not match its declared scalar kind.`);
      }
    }
  }
  return parsed;
}
