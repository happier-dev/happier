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

function normalizeCanonicalJsonValue(value: unknown): unknown {
  if (value === null) return null;
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (Array.isArray(value)) {
    return value.map((item) => {
      const normalized = normalizeCanonicalJsonValue(item);
      return typeof normalized === 'undefined' ? null : normalized;
    });
  }
  if (isJsonRecord(value)) {
    const output: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const normalized = normalizeCanonicalJsonValue(value[key]);
      if (typeof normalized !== 'undefined') output[key] = normalized;
    }
    return output;
  }
  return undefined;
}

export function stringifyPluginInstallationManifestCanonicalJsonV1(value: unknown): string {
  return JSON.stringify(normalizeCanonicalJsonValue(value) ?? null);
}

type ClaimManifestObserver = (manifest: object) => Readonly<{
  write: (chunk: string) => void;
  finish: (normalizedManifest: unknown) => void;
}>;

function decodedCanonicalRecordKeys(value: Record<string, unknown>): string[] {
  // Enumeration puts array-index keys first, just as on the normalized object.
  return Object.keys(Object.fromEntries(Object.keys(value).sort()
    .filter(key => key !== '__proto__').map(key => [key, null])));
}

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
      function writeValue(value: unknown) {
        const normalized = normalizeCanonicalJsonValue(value) ?? null;
        emit(JSON.stringify(normalized));
        return normalized;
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
