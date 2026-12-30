import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';

const SHA256_HEX_DIGEST_PATTERN = /^sha256:[a-f0-9]{64}$/u;

export type PluginUiArtifactDigestV1 = `sha256:${string}`;

export function isPluginUiArtifactDigestV1(value: string): value is PluginUiArtifactDigestV1 {
  return SHA256_HEX_DIGEST_PATTERN.test(value);
}

export const PluginUiArtifactDigestV1Schema = lazyZodSchema(() => z.string().apply((base) => base.check(z.trim(), z.refine<z.output<typeof base>>(isPluginUiArtifactDigestV1)) as typeof base & z.ZodMiniType<PluginUiArtifactDigestV1, z.input<typeof base>>));

type TypeEqual<Left, Right> = (
  <Value>() => Value extends Left ? 1 : 2
) extends (
  <Value>() => Value extends Right ? 1 : 2
) ? true : false;
type AssertType<Condition extends true> = Condition;
type PluginUiArtifactDigestV1SchemaOutputContract = AssertType<
  TypeEqual<z.output<typeof PluginUiArtifactDigestV1Schema>, PluginUiArtifactDigestV1>
>;

export const PluginUiArtifactIntegrityBindingV1Schema = lazyZodSchema(() => z.strictObject({
  digest: PluginUiArtifactDigestV1Schema,
  pluginId: z.string().check(z.trim(), z.minLength(1)),
  contributionId: z.string().check(z.trim(), z.minLength(1)),
  artifactKind: z.string().check(z.trim(), z.minLength(1)),
}));
export type PluginUiArtifactIntegrityBindingV1 =
  z.infer<typeof PluginUiArtifactIntegrityBindingV1Schema>;

export type VerifyPluginUiArtifactBytesIntegrityV1Result =
  | Readonly<{ ok: true; digest: PluginUiArtifactDigestV1 }>
  | Readonly<{
      ok: false;
      reasonCode: 'digest_mismatch';
      actualDigest: PluginUiArtifactDigestV1;
    }>
  | Readonly<{ ok: false; reasonCode: 'unsupported_digest' }>;

export function computePluginUiArtifactSha256DigestV1(bytes: Uint8Array): PluginUiArtifactDigestV1;
export function computePluginUiArtifactSha256DigestV1(
  bytes: Uint8Array,
  sha256Bytes: (bytes: Uint8Array) => Promise<Uint8Array>,
): Promise<PluginUiArtifactDigestV1>;
export function computePluginUiArtifactSha256DigestV1(
  bytes: Uint8Array,
  sha256Bytes?: (bytes: Uint8Array) => Promise<Uint8Array>,
): PluginUiArtifactDigestV1 | Promise<PluginUiArtifactDigestV1> {
  if (sha256Bytes) return sha256Bytes(bytes).then((hashed): PluginUiArtifactDigestV1 => `sha256:${bytesToHex(hashed)}`);
  return `sha256:${bytesToHex(sha256(bytes))}`;
}

/**
 * Hermes bytecode files open with the 64-bit magic `0x1F1903C103BC1FC6`,
 * serialized little-endian. Such an artifact is Hermes VM machine code, not
 * loadable JavaScript, so every host boundary that turns artifact bytes into an
 * executable module refuses it here rather than handing it to a JS evaluator.
 *
 * The check is byte-based because entry-path suffixes do not reliably identify
 * Hermes bytecode produced by external tooling.
 */
const HERMES_BYTECODE_MAGIC_LITTLE_ENDIAN_V1 = Object.freeze([
  0xc6, 0x1f, 0xbc, 0x03, 0xc1, 0x03, 0x19, 0x1f,
] as const);

export function isPluginUiHermesBytecodeArtifactV1(bytes: Uint8Array): boolean {
  if (bytes.byteLength < HERMES_BYTECODE_MAGIC_LITTLE_ENDIAN_V1.length) return false;
  return HERMES_BYTECODE_MAGIC_LITTLE_ENDIAN_V1
    .every((byte, index) => bytes[index] === byte);
}

export type PluginUiArtifactFileSetEntryV1 = Readonly<{
  relativePath: string;
  bytes: Uint8Array;
}>;

export function comparePluginUiArtifactFileSetEntriesV1(
  left: Pick<PluginUiArtifactFileSetEntryV1, 'relativePath'>,
  right: Pick<PluginUiArtifactFileSetEntryV1, 'relativePath'>,
): number {
  const a = left.relativePath;
  const b = right.relativePath;
  return a < b ? -1 : a > b ? 1 : 0;
}

function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  const size = chunks.reduce((total, chunk) => total + chunk.byteLength, 0);
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function canonicalPluginUiArtifactFileSetBytesV1(
  files: readonly PluginUiArtifactFileSetEntryV1[],
): Uint8Array {
  const chunks: Uint8Array[] = [utf8ToBytes('happier.pluginUi.fileSet.v1\n')];
  const sorted = [...files].sort(comparePluginUiArtifactFileSetEntriesV1);
  for (const file of sorted) {
    const relativePath = file.relativePath.trim();
    const pathBytes = utf8ToBytes(relativePath);
    chunks.push(
      utf8ToBytes(`path:${pathBytes.byteLength}\n`),
      pathBytes,
      utf8ToBytes(`\nbytes:${file.bytes.byteLength}\n`),
      file.bytes,
      utf8ToBytes('\n'),
    );
  }
  return concatBytes(chunks);
}

export function computePluginUiArtifactFileSetSha256DigestV1(
  files: readonly PluginUiArtifactFileSetEntryV1[],
): PluginUiArtifactDigestV1;
export function computePluginUiArtifactFileSetSha256DigestV1(
  files: readonly PluginUiArtifactFileSetEntryV1[],
  sha256Bytes: (bytes: Uint8Array) => Promise<Uint8Array>,
): Promise<PluginUiArtifactDigestV1>;
export function computePluginUiArtifactFileSetSha256DigestV1(
  files: readonly PluginUiArtifactFileSetEntryV1[],
  sha256Bytes?: (bytes: Uint8Array) => Promise<Uint8Array>,
): PluginUiArtifactDigestV1 | Promise<PluginUiArtifactDigestV1> {
  const bytes = canonicalPluginUiArtifactFileSetBytesV1(files);
  return sha256Bytes
    ? computePluginUiArtifactSha256DigestV1(bytes, sha256Bytes)
    : computePluginUiArtifactSha256DigestV1(bytes);
}

export function verifyPluginUiArtifactBytesIntegrityV1(input: Readonly<{
  bytes: Uint8Array;
  integrity: PluginUiArtifactIntegrityBindingV1;
}>): VerifyPluginUiArtifactBytesIntegrityV1Result {
  const expectedDigest = input.integrity.digest.trim().toLowerCase();
  if (!SHA256_HEX_DIGEST_PATTERN.test(expectedDigest)) {
    return { ok: false, reasonCode: 'unsupported_digest' };
  }

  const actualDigest = computePluginUiArtifactSha256DigestV1(input.bytes);
  if (actualDigest !== expectedDigest) {
    return {
      ok: false,
      reasonCode: 'digest_mismatch',
      actualDigest,
    };
  }

  return {
    ok: true,
    digest: actualDigest,
  };
}

type VerifyPluginUiArtifactFileSetIntegrityV1Input = Readonly<{
  files: readonly PluginUiArtifactFileSetEntryV1[];
  integrity: PluginUiArtifactIntegrityBindingV1;
}>;

export function verifyPluginUiArtifactFileSetIntegrityV1(
  input: VerifyPluginUiArtifactFileSetIntegrityV1Input,
): VerifyPluginUiArtifactBytesIntegrityV1Result;
export function verifyPluginUiArtifactFileSetIntegrityV1(
  input: VerifyPluginUiArtifactFileSetIntegrityV1Input,
  sha256Bytes: (bytes: Uint8Array) => Promise<Uint8Array>,
): Promise<VerifyPluginUiArtifactBytesIntegrityV1Result>;
export function verifyPluginUiArtifactFileSetIntegrityV1(
  input: VerifyPluginUiArtifactFileSetIntegrityV1Input,
  sha256Bytes?: (bytes: Uint8Array) => Promise<Uint8Array>,
): VerifyPluginUiArtifactBytesIntegrityV1Result | Promise<VerifyPluginUiArtifactBytesIntegrityV1Result> {
  const expectedDigest = input.integrity.digest.trim().toLowerCase();
  if (!SHA256_HEX_DIGEST_PATTERN.test(expectedDigest)) {
    const unsupported = { ok: false, reasonCode: 'unsupported_digest' } as const;
    return sha256Bytes ? Promise.resolve(unsupported) : unsupported;
  }

  const compare = (actualDigest: PluginUiArtifactDigestV1): VerifyPluginUiArtifactBytesIntegrityV1Result =>
    actualDigest === expectedDigest
      ? { ok: true, digest: actualDigest }
      : { ok: false, reasonCode: 'digest_mismatch', actualDigest };
  return sha256Bytes
    ? computePluginUiArtifactFileSetSha256DigestV1(input.files, sha256Bytes).then(compare)
    : compare(computePluginUiArtifactFileSetSha256DigestV1(input.files));
}
