import * as zMini from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { computeCanonicalDomainSeparatedDigest } from '../../crypto/canonicalDigest.js';
import { PluginContributionLocalIdSchema } from '../contributionIdentity.js';
import { PluginIdSchema } from '../pluginId.js';
import type { PluginJsonSchemaV2 } from '../contributions/publicTypes.js';
import {
  PluginAccountCollectionContributionV1Schema,
  PluginCollectionIndexV1Schema,
  PluginCollectionMigrationDeclarationV1Schema,
  PluginCollectionMemberNameV1Schema,
  PluginCollectionQuotaRequestV1Schema,
  PluginCollectionSchemaV1Schema,
  PluginCollectionSchemaVersionV1Schema,
  PluginCollectionRelationV1Schema,
  type PluginAccountCollectionContributionV1,
  type PluginCollectionIndexV1,
  type PluginCollectionIndexPrefixQuotaV1,
  type PluginCollectionMigrationDeclarationV1,
  type PluginCollectionQuotaRequestV1,
  type PluginCollectionRelationV1,
  type PluginCollectionScalarKindV1,
  type PluginCollectionUiQueryDescriptorV1,
  type PluginCollectionUiQueryParameterV1,
  type PluginCollectionUiQueryValueV1,
} from './collectionContributionV1.js';
import {
  PluginCollectionRowIdV1Schema,
  NormalizedPluginCollectionUiQueryDescriptorV1Schema,
  isCanonicalPluginCollectionIndexedInstantV1,
  type NormalizedPluginCollectionUiQueryDescriptorV1,
} from './collectionUiQueryWireV1.js';
import { PluginCollectionContractDigestV1Schema } from './collectionContractRefV1.js';
import { PLUGIN_COLLECTION_INDEX_SORT_KEY_MAX_BYTES_V1 } from './collectionLimitsV1.js';
import { asProtocolZod } from '../actions/internalProtocolZodAdapter.js';
import { type PluginCollectionIndexScalarValueV1 } from './collectionQueryWireV1.js';

const MAX_COLLECTION_INDEXED_STRING_UTF8_BYTES = 256;
const MAX_COLLECTION_INDEX_TUPLE_PREFIX_BYTES = 2_060;

/** Stable UTF-16 code-unit order; unlike localeCompare, this cannot vary with process locale. */
function compareCanonicalText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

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

type ScalarKind = PluginCollectionScalarKindV1;

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (!value || typeof value !== 'object') throw new TypeError('Expected canonical JSON value.');
  return `{${Object.entries(value as Record<string, unknown>)
    .sort(([left], [right]) => compareCanonicalText(left, right))
    .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
    .join(',')}}`;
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
  if (expectedKind === 'instant' && typeof value.value === 'string'
    && isCanonicalPluginCollectionIndexedInstantV1(value.value)) return;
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
    if (relation.kind === 'collection' && relation.onDelete === 'nullify' && schema.required?.includes(relation.field)) {
      throw new Error(`Relation "${relation.id}" cannot nullify schema-required field "${relation.field}".`);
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
