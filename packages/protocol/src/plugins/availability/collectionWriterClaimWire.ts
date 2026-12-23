import type { ParsedPluginManifestV2 } from '../manifest/v2.js';

export const COLLECTION_WRITER_CLAIM_FORMAT_HEADER = 'happier-collection-writer-claim-format';
export const COLLECTION_WRITER_SHARED_ACTION_SCHEMAS_V1 = 'shared-action-schemas-v1';

const REFERENCE = '$happierSharedActionSchema';
const SCHEMA_FIELDS = ['inputSchema', 'resultSchema'] as const;
type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Carry the already shared Action schema objects across JSON. The bundled
 * declaration loader owns structural sharing; this transport preserves that
 * identity without interpreting the Action's JSON Schema keywords or refs.
 */
export function packCollectionWriterManifestClaimV1(
  claim: Readonly<{ manifest: ParsedPluginManifestV2; prepare?: true }>,
): unknown | null {
  const { manifest } = claim;
  const actions = manifest.contributes.actions;
  if (!actions?.length) return null;
  const uses = new Map<object, number>();
  let reservedKey = false;
  const visit = (value: unknown) => {
    if (value === null || typeof value !== 'object') return;
    const seen = uses.get(value);
    uses.set(value, (seen ?? 0) + 1);
    if (seen) return;
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i += 1) visit(value[i]);
      return;
    }
    if (Object.hasOwn(value, REFERENCE)) reservedKey = true;
    for (const key in value) {
      if (Object.hasOwn(value, key)) visit((value as JsonRecord)[key]);
    }
  };
  for (const action of actions) {
    for (const field of SCHEMA_FIELDS) visit(action[field]);
  }
  if (reservedKey) return null;

  // Exact JSON.stringify length for primitives and bottom-up containers, avoiding O(N^2) subtree stringification.
  const REF_PREFIX_LEN = REFERENCE.length + 5; // {"<REFERENCE>":}
  const primitiveJsonLength = (value: unknown): number => {
    if (value === null) return 4;
    const kind = typeof value;
    if (kind === 'string') return JSON.stringify(value).length;
    if (kind === 'boolean') return value ? 4 : 5;
    if (kind === 'number') return Number.isFinite(value as number) ? String(value).length : 4;
    return 4;
  };
  const isSerializablePropertyValue = (value: unknown): boolean => {
    if (value === null) return true;
    const kind = typeof value;
    return kind === 'string' || kind === 'boolean' || kind === 'number' || kind === 'object';
  };

  const definitions: unknown[] = [];
  const packedByObject = new Map<object, Readonly<{ value: unknown; jsonLength: number }>>();
  const packEntry = (value: unknown): Readonly<{ value: unknown; jsonLength: number }> => {
    if (value === null || typeof value !== 'object') {
      return { value, jsonLength: primitiveJsonLength(value) };
    }
    const existing = packedByObject.get(value);
    if (existing) return existing;
    let packed: unknown;
    let packedLen: number;
    if (Array.isArray(value)) {
      const len = value.length;
      const arr = new Array<unknown>(len);
      let bytes = 2; // []
      for (let i = 0; i < len; i += 1) {
        if (i > 0) bytes += 1;
        const item = value[i];
        const entry = packEntry(item);
        arr[i] = entry.value;
        bytes += isSerializablePropertyValue(item) ? entry.jsonLength : 4;
      }
      packed = arr;
      packedLen = bytes;
    } else {
      const record = value as JsonRecord;
      const out: JsonRecord = {};
      let bytes = 2; // {}
      let first = true;
      for (const key in record) {
        if (!Object.hasOwn(record, key)) continue;
        const child = record[key];
        const entry = packEntry(child);
        out[key] = entry.value;
        if (isSerializablePropertyValue(child)) {
          if (!first) bytes += 1;
          first = false;
          bytes += JSON.stringify(key).length + 1 + entry.jsonLength;
        }
      }
      packed = out;
      packedLen = bytes;
    }
    const count = uses.get(value) ?? 1;
    let result: unknown = packed;
    let resultLen = packedLen;
    if (count > 1) {
      const refIdx = definitions.length;
      const refLen = REF_PREFIX_LEN + String(refIdx).length;
      if ((count - 1) * packedLen > count * refLen + 1) {
        definitions.push(packed);
        result = { [REFERENCE]: refIdx };
        resultLen = refLen;
      }
    }
    const settled = { value: result, jsonLength: resultLen };
    packedByObject.set(value, settled);
    return settled;
  };
  const pack = (value: unknown): unknown => packEntry(value).value;
  const packedActions = actions.map(action => {
    const result: JsonRecord = { ...action };
    for (const field of SCHEMA_FIELDS) {
      if (Object.hasOwn(action, field)) result[field] = pack(result[field]);
    }
    return result;
  });
  return definitions.length ? {
    ...claim,
    manifest: { ...manifest, contributes: { ...manifest.contributes, actions: packedActions } },
    sharedActionSchemas: definitions,
  } : null;
}

class InvalidSharedActionSchemas extends Error {}

function unpackClaim(value: unknown): unknown {
  if (!isRecord(value) || !Object.hasOwn(value, 'sharedActionSchemas')) return value;
  const { manifest, sharedActionSchemas, ...claim } = value;
  if (!isRecord(manifest) || !isRecord(manifest.contributes) || !Array.isArray(manifest.contributes.actions)
    || !Array.isArray(sharedActionSchemas) || sharedActionSchemas.length === 0) {
    throw new InvalidSharedActionSchemas();
  }
  const definitions: unknown[] = [];
  const resolve = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(resolve);
    if (!isRecord(node)) return node;
    if (Object.hasOwn(node, REFERENCE)) {
      const index = node[REFERENCE];
      // The writer emits children before their parents. Forward references
      // (including cycles) have no representation in the decoded declaration.
      if (Object.keys(node).length !== 1 || typeof index !== 'number'
        || !Number.isSafeInteger(index) || index < 0 || index >= definitions.length) {
        throw new InvalidSharedActionSchemas();
      }
      return definitions[index];
    }
    return Object.fromEntries(Object.entries(node).map(([key, child]) => [key, resolve(child)]));
  };
  for (const definition of sharedActionSchemas) {
    if (!Array.isArray(definition) && !isRecord(definition)) throw new InvalidSharedActionSchemas();
    definitions.push(resolve(definition));
  }
  const actions = manifest.contributes.actions.map(action => {
    if (!isRecord(action)) return action;
    const decoded = { ...action };
    for (const field of SCHEMA_FIELDS) {
      if (Object.hasOwn(action, field)) decoded[field] = resolve(action[field]);
    }
    return decoded;
  });
  return { ...claim, manifest: { ...manifest, contributes: { ...manifest.contributes, actions } } };
}

/** Check logical JSON bytes without expanding repeated references into a string. */
function exceedsDecodedBodyLimit(body: unknown, limit: number, utf8Bytes: (text: string) => number): boolean {
  const sizes = new Map<object, number>();
  const measure = (value: unknown): number => {
    if (value === null || typeof value !== 'object') return utf8Bytes(JSON.stringify(value));
    const cached = sizes.get(value);
    if (cached !== undefined) return cached;
    let bytes = 2;
    if (Array.isArray(value)) {
      for (let index = 0; index < value.length && bytes <= limit; index += 1) {
        bytes += (index === 0 ? 0 : 1) + measure(value[index]);
      }
    } else {
      let first = true;
      for (const [key, child] of Object.entries(value)) {
        bytes += (first ? 1 : 2) + utf8Bytes(JSON.stringify(key)) + measure(child);
        if (bytes > limit) break;
        first = false;
      }
    }
    sizes.set(value, bytes);
    return bytes;
  };
  return measure(body) > limit;
}

export function unpackCollectionWriterClaimBodyV1(
  body: unknown,
  options: Readonly<{ batch: boolean; bodyLimit: number; utf8Bytes: (text: string) => number }>,
): { body: unknown } | { error: 'invalid' | 'body_too_large' } {
  const isPacked = (claim: unknown) => isRecord(claim) && Object.hasOwn(claim, 'sharedActionSchemas');
  try {
    let decoded: unknown;
    if (options.batch) {
      if (!isRecord(body) || !Array.isArray(body.claims) || !body.claims.some(isPacked)) return { body };
      decoded = { ...body, claims: body.claims.map(unpackClaim) };
    } else {
      if (!isPacked(body)) return { body };
      decoded = unpackClaim(body);
    }
    return exceedsDecodedBodyLimit(decoded, options.bodyLimit, options.utf8Bytes)
      ? { error: 'body_too_large' }
      : { body: decoded };
  } catch (error) {
    if (error instanceof InvalidSharedActionSchemas || error instanceof RangeError) return { error: 'invalid' };
    throw error;
  }
}
