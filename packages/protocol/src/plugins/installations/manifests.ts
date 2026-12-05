import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

export const PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1 = 'x-happier-plugin-installation-manifest-publisher' as const;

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

/**
 * Emits the same canonical bytes, yielding between items of a single-array batch envelope.
 * The optional internal observer is for a decoded JSON Collection claim envelope.
 */
export async function writePluginInstallationManifestCanonicalJsonV1(
  value: unknown,
  write: (chunk: string) => void,
  betweenItems: () => Promise<void>,
  onClaimManifest?: (manifest: object, normalizedManifest: unknown, canonicalJson: string) => void,
): Promise<void> {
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
          const manifest = onClaimManifest && key === 'claims' && isJsonRecord(item) ? item.manifest : undefined;
          if (!isJsonRecord(manifest)) {
            write(stringifyPluginInstallationManifestCanonicalJsonV1(item));
            continue;
          }
          // Emit the manifest from the very same normalization and serialization
          // as its enclosing body so Home can hash both signing inputs.
          const record = normalizeCanonicalJsonValue(item) as Record<string, unknown>;
          write('{');
          for (const [memberIndex, member] of Object.keys(record).entries()) {
            if (memberIndex !== 0) write(',');
            write(`${JSON.stringify(member)}:`);
            const value = record[member];
            const canonicalJson = JSON.stringify(value);
            write(canonicalJson);
            if (member === 'manifest') onClaimManifest?.(manifest, value, canonicalJson);
          }
          write('}');
        }
        write(']}');
        return;
      }
    }
  }
  write(stringifyPluginInstallationManifestCanonicalJsonV1(value));
}

export function createPluginInstallationManifestPublisherSigningInputV1(params: Readonly<{
  proof: Omit<PluginInstallationManifestPublisherProofV1, 'signatureBase64Url'>;
}>): Uint8Array {
  return new TextEncoder().encode(`happier.pluginInstallationManifestPublisher.v1\u0000${stringifyPluginInstallationManifestCanonicalJsonV1({
    proof: params.proof,
  })}`);
}
