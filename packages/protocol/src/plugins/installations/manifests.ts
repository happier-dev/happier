import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { ExternalActionRequestIdV1Schema } from '../../actions/externalActionRequestId.js';

export const PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1 = 'x-happier-plugin-installation-manifest-publisher' as const;

/** The admitted requester carried in the signed installed-daemon request body. */
export const PluginInstallationPublisherRequesterOperationV1Schema = lazyZodSchema(() => z.strictObject({
  authorizationToken: z.string().check(z.minLength(1)),
  requestId: ExternalActionRequestIdV1Schema,
}));
export type PluginInstallationPublisherRequesterOperationV1 = z.infer<typeof PluginInstallationPublisherRequesterOperationV1Schema>;

export const PluginInstallationManifestPublisherProofV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  alg: z.literal('ed25519-machine-installation-v1'),
  machineId: z.string().check(z.trim(), z.minLength(1)),
  installationId: z.string().check(z.trim(), z.minLength(1)),
  issuedAt: z.number().check(z.int(), z.nonnegative()),
  nonce: z.string().check(z.trim(), z.minLength(1)),
  method: z.enum(['GET', 'POST']),
  path: z.string().check(z.trim(), z.minLength(1)),
  bodySha256Base64Url: z.string().check(z.trim(), z.minLength(1)),
  signatureBase64Url: z.string().check(z.trim(), z.minLength(1)),
}));
export type PluginInstallationManifestPublisherProofV1 = z.infer<typeof PluginInstallationManifestPublisherProofV1Schema>;

export const PluginInstallationManifestPublisherHeaderV1Schema = lazyZodSchema(() => z.strictObject({
  proof: PluginInstallationManifestPublisherProofV1Schema,
}));
export type PluginInstallationManifestPublisherHeaderV1 = z.infer<typeof PluginInstallationManifestPublisherHeaderV1Schema>;

function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isArrayIndexKey(key: string): boolean {
  const len = key.length;
  if (len === 0 || len > 10) return false;
  const first = key.charCodeAt(0);
  if (first === 48) return len === 1;
  if (first < 49 || first > 57) return false;
  for (let i = 1; i < len; i += 1) {
    const code = key.charCodeAt(i);
    if (code < 48 || code > 57) return false;
  }
  const parsed = Number(key);
  return parsed >= 0 && parsed <= 0xfffffffe;
}

function decodedCanonicalRecordKeys(value: Record<string, unknown>): string[] {
  // Enumeration puts array-index keys first (numeric ascending), then other keys
  // lexicographically, omitting __proto__ — matching V8 OrdinaryOwnPropertyKeys on
  // a lexicographically inserted plain object without allocating an intermediate copy.
  const rawKeys = Object.keys(value);
  if (rawKeys.length <= 1) {
    return rawKeys.length === 1 && rawKeys[0] !== '__proto__' ? rawKeys : [];
  }
  let hasIndexKey = false;
  let hasProto = false;
  for (let i = 0; i < rawKeys.length; i += 1) {
    const key = rawKeys[i]!;
    if (key === '__proto__') {
      hasProto = true;
    } else {
      const first = key.charCodeAt(0);
      if (first >= 48 && first <= 57 && isArrayIndexKey(key)) {
        hasIndexKey = true;
      }
    }
  }
  if (!hasIndexKey && !hasProto) {
    return rawKeys.sort();
  }
  const indexKeys: string[] = [];
  const otherKeys: string[] = [];
  for (let i = 0; i < rawKeys.length; i += 1) {
    const key = rawKeys[i]!;
    if (key === '__proto__') continue;
    if (hasIndexKey && isArrayIndexKey(key)) indexKeys.push(key);
    else otherKeys.push(key);
  }
  if (indexKeys.length > 1) indexKeys.sort((a, b) => Number(a) - Number(b));
  if (otherKeys.length > 1) otherKeys.sort();
  return indexKeys.length === 0 ? otherKeys : indexKeys.concat(otherKeys);
}

function isCanonicalJsonPresent(value: unknown): boolean {
  if (value === null) return true;
  const kind = typeof value;
  return kind === 'string' || kind === 'boolean' || kind === 'number' || kind === 'object';
}

function appendCanonicalJsonValue(
  value: unknown,
  out: string[],
  memo: Map<object, string>,
): boolean {
  if (value === null) {
    out.push('null');
    return true;
  }
  const kind = typeof value;
  if (kind === 'string') {
    out.push(JSON.stringify(value));
    return true;
  }
  if (kind === 'boolean') {
    out.push(value ? 'true' : 'false');
    return true;
  }
  if (kind === 'number') {
    out.push(Number.isFinite(value as number) ? String(value) : 'null');
    return true;
  }
  if (kind === 'object') {
    const cached = memo.get(value as object);
    if (cached !== undefined) {
      out.push(cached);
      return true;
    }
    const startIdx = out.length;
    if (Array.isArray(value)) {
      out.push('[');
      for (let i = 0; i < value.length; i += 1) {
        if (i > 0) out.push(',');
        if (!appendCanonicalJsonValue(value[i], out, memo)) {
          out.push('null');
        }
      }
      out.push(']');
    } else {
      const record = value as Record<string, unknown>;
      const keys = decodedCanonicalRecordKeys(record);
      out.push('{');
      let first = true;
      for (let i = 0; i < keys.length; i += 1) {
        const key = keys[i]!;
        const child = record[key];
        if (!isCanonicalJsonPresent(child)) continue;
        if (!first) out.push(',');
        first = false;
        out.push(`${JSON.stringify(key)}:`);
        appendCanonicalJsonValue(child, out, memo);
      }
      out.push('}');
    }
    const serialized = out.length === startIdx + 1 ? out[startIdx]! : out.slice(startIdx).join('');
    out.length = startIdx;
    out.push(serialized);
    memo.set(value as object, serialized);
    return true;
  }
  return false;
}

function normalizeAndSerializeCanonicalJsonValue(
  value: unknown,
  memo: Map<object, Readonly<{ normalized: unknown; json: string }>>,
): Readonly<{ present: boolean; normalized: unknown; json: string }> {
  if (value === null) return { present: true, normalized: null, json: 'null' };
  const kind = typeof value;
  if (kind === 'string') return { present: true, normalized: value, json: JSON.stringify(value) };
  if (kind === 'boolean') return { present: true, normalized: value, json: value ? 'true' : 'false' };
  if (kind === 'number') {
    const normalized = Number.isFinite(value as number) ? value : null;
    return { present: true, normalized, json: normalized === null ? 'null' : String(normalized) };
  }
  if (kind === 'object') {
    const cached = memo.get(value as object);
    if (cached !== undefined) return { present: true, normalized: cached.normalized, json: cached.json };
    if (Array.isArray(value)) {
      const len = value.length;
      const arr = new Array<unknown>(len);
      const parts: string[] = ['['];
      for (let i = 0; i < len; i += 1) {
        if (i > 0) parts.push(',');
        const child = normalizeAndSerializeCanonicalJsonValue(value[i], memo);
        if (child.present) {
          arr[i] = child.normalized;
          parts.push(child.json);
        } else {
          arr[i] = null;
          parts.push('null');
        }
      }
      parts.push(']');
      const settled = { normalized: arr, json: parts.join('') };
      memo.set(value as object, settled);
      return { present: true, ...settled };
    }
    const record = value as Record<string, unknown>;
    const keys = decodedCanonicalRecordKeys(record);
    const output: Record<string, unknown> = {};
    const parts: string[] = ['{'];
    let first = true;
    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i]!;
      const child = normalizeAndSerializeCanonicalJsonValue(record[key], memo);
      if (!child.present) continue;
      if (!first) parts.push(',');
      first = false;
      output[key] = child.normalized;
      parts.push(`${JSON.stringify(key)}:`, child.json);
    }
    parts.push('}');
    const settled = { normalized: output, json: parts.join('') };
    memo.set(value as object, settled);
    return { present: true, ...settled };
  }
  return { present: false, normalized: undefined, json: 'null' };
}

export function stringifyPluginInstallationManifestCanonicalJsonV1(value: unknown): string {
  const out: string[] = [];
  if (!appendCanonicalJsonValue(value, out, new Map())) return 'null';
  return out.join('');
}

type ClaimManifestObserver = (manifest: object) => Readonly<{
  write: (chunk: string) => void;
  finish: (normalizedManifest: unknown) => void;
}>;

/**
 * Emits the same canonical bytes, yielding between batch items and sections of
 * a decoded claim manifest. The observer sees the bytes fed to the body hash.
 */
export async function writePluginInstallationManifestCanonicalJsonV1(
  value: unknown,
  write: (chunk: string) => void,
  betweenItems: () => Promise<void>,
  onClaimManifest?: ClaimManifestObserver,
): Promise<void> {
  async function writeDecodedClaim(item: unknown): Promise<void> {
    const manifest = onClaimManifest && isJsonRecord(item) ? item.manifest : undefined;
    if (!isJsonRecord(item) || !isJsonRecord(manifest) || !onClaimManifest) {
      write(stringifyPluginInstallationManifestCanonicalJsonV1(item));
      return;
    }
    write('{');
    for (const [index, key] of decodedCanonicalRecordKeys(item).entries()) {
      if (index !== 0) write(',');
      write(`${JSON.stringify(key)}:`);
      if (key !== 'manifest') {
        write(stringifyPluginInstallationManifestCanonicalJsonV1(item[key]));
        continue;
      }
      const observed = onClaimManifest(manifest);
      const emit = (chunk: string) => { write(chunk); observed.write(chunk); };
      async function writeRecord(record: Record<string, unknown>, readMember: (key: string) => Promise<unknown>) {
        const snapshot: Record<string, unknown> = {};
        emit('{');
        for (const [index, key] of decodedCanonicalRecordKeys(record).entries()) {
          if (index !== 0) emit(',');
          emit(`${JSON.stringify(key)}:`);
          await betweenItems();
          snapshot[key] = await readMember(key);
        }
        emit('}');
        return snapshot;
      }
      const claimValueMemo = new Map<object, Readonly<{ normalized: unknown; json: string }>>();
      function writeValue(value: unknown) {
        const settled = normalizeAndSerializeCanonicalJsonValue(value, claimValueMemo);
        emit(settled.present ? settled.json : 'null');
        return settled.present ? settled.normalized : null;
      }
      const snapshot = await writeRecord(manifest, async key => {
        const value = manifest[key];
        if (key !== 'contributes' || !isJsonRecord(value)) return writeValue(value);
        return writeRecord(value, async family => {
          const entries = value[family];
          if (!Array.isArray(entries)) return writeValue(entries);
          const normalized: unknown[] = [];
          emit('[');
          for (const [index, entry] of entries.entries()) {
            if (index !== 0) {
              emit(',');
              await betweenItems();
            }
            normalized.push(writeValue(entry));
          }
          emit(']');
          return normalized;
        });
      });
      observed.finish(snapshot);
    }
    write('}');
  }
  await betweenItems();
  if (isJsonRecord(value)) {
    const keys = Object.keys(value);
    if (keys.length === 1 && keys[0] !== '__proto__') {
      const key = keys[0]!;
      const items = value[key];
      if (Array.isArray(items)) {
        write(`{${JSON.stringify(key)}:[`);
        for (const [index, item] of items.entries()) {
          if (index !== 0) {
            write(',');
            await betweenItems();
          }
          if (onClaimManifest && key === 'claims') await writeDecodedClaim(item);
          else write(stringifyPluginInstallationManifestCanonicalJsonV1(item));
        }
        write(']}');
        return;
      }
    }
  }
  if (onClaimManifest) await writeDecodedClaim(value);
  else write(stringifyPluginInstallationManifestCanonicalJsonV1(value));
}

export function createPluginInstallationManifestPublisherSigningInputV1(params: Readonly<{
  proof: Omit<PluginInstallationManifestPublisherProofV1, 'signatureBase64Url'>;
}>): Uint8Array {
  return new TextEncoder().encode(`happier.pluginInstallationManifestPublisher.v1\u0000${stringifyPluginInstallationManifestCanonicalJsonV1({
    proof: params.proof,
  })}`);
}
