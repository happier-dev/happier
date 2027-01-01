import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

import { readCanonicalPaddedBase64DecodedLength } from '../crypto/base64.js';
import { asProtocolZod } from './actions/internalProtocolZodAdapter.js';
import { SessionIdSchema } from '../sessions/idsV1.js';
import { WorkspaceManifestRelativePathSchema } from '../workspaces/manifestSchema.js';
import {
  OpenableContentClassV1Schema,
  normalizeOpenableContentExactMimeTypeV1 as normalizedExactMimeType,
  normalizeOpenableContentExtensionV1 as normalizedExtension,
} from './openableContentViewerV1.js';

export {
  OpenableContentClassV1Schema,
  OpenableContentPreferenceSelectorV1Schema,
  OpenableContentViewerIdentityV1Schema,
  OpenableContentViewerSelectorV1Schema,
  PluginOpenableContentViewerContributionV1Schema,
  compareOpenableContentViewerMatchesV1,
  matchOpenableContentViewerV1,
  normalizeOpenableContentPreferenceSelectorV1,
  normalizeOpenableContentPreferenceSelectorsV1,
  normalizeOpenableContentViewerSelectorV1,
  parseOpenableContentPreferenceSelectorV1,
  parseOpenableContentViewerIdentityV1,
  serializeOpenableContentPreferenceSelectorV1,
} from './openableContentViewerV1.js';
export type {
  OpenableContentClassV1,
  OpenableContentMetadataV1,
  OpenableContentPreferenceSelectorV1,
  OpenableContentViewerIdentityV1,
  OpenableContentViewerMatchV1,
  OpenableContentViewerSelectorV1,
  PluginOpenableContentViewerContributionV1,
  QualifiedOpenableContentViewerMatchV1,
} from './openableContentViewerV1.js';

export const DEFAULT_OPENABLE_CONTENT_MAX_BYTES_V1 = 256 * 1024;
export const HARD_OPENABLE_CONTENT_MAX_BYTES_V1 = 10_000_000;

/**
 * One revision that answers for bytes, not just for metadata.
 *
 * Size and modification time alone were not a content identity: a rewrite that
 * preserves length and restores mtime — a formatter, a checkout, an rsync with
 * `--times` — and any filesystem whose mtime granularity is coarser than the
 * edit both produced the same revision for different bytes, so a viewer holding
 * it saw no change and kept presenting stale content as current.
 *
 * The daemon's content hash closes that: it names the bytes themselves, even
 * when a rewrite preserves size and every filesystem timestamp. An older
 * daemon does not report it, so this owner refuses a revision-backed binding
 * rather than presenting metadata as byte currentness.
 */
export function revisionFromWorkspaceStat(
    sizeBytes: number,
    contentHash: string,
): string {
    return `workspace-file:${sizeBytes}:${contentHash}`;
}

export function parseWorkspaceFileRevision(revision: string): Readonly<{ sizeBytes: number; sha256: string }> | undefined {
    const match = /^workspace-file:(0|[1-9]\d*):([0-9a-f]{64})$/u.exec(revision);
    if (!match || match[0] !== revision) return undefined;
    const sizeBytes = Number(match[1]);
    return Number.isSafeInteger(sizeBytes) ? { sizeBytes, sha256: match[2] } : undefined;
}

export function artifactOpenableContentRevision(bodyVersion: number, hash: string): string {
    return `artifact:${bodyVersion}:${hash}`;
}

export function readArtifactOpenableContentBodyVersion(revision: string): string | undefined {
    return /^artifact:([1-9][0-9]*):[0-9a-f]{64}$/.exec(revision)?.[1];
}

const OPAQUE_OPENABLE_CONTENT_HANDLE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/u;
const OpenableContentHandleV1Schema = lazyZodSchema(() => z.string().check(
  z.minLength(1), z.maxLength(256), z.regex(OPAQUE_OPENABLE_CONTENT_HANDLE, 'Openable content handles must be opaque URL-safe tokens.'),
));
const MAX_OPENABLE_CONTENT_REVISION_LENGTH_V1 = 256;
const MAX_OPENABLE_CONTENT_BASE64_CHARS_V1 = Math.ceil(HARD_OPENABLE_CONTENT_MAX_BYTES_V1 / 3) * 4;

function normalizeWithSchemaError(
  value: string,
  context: z.core.ParsePayload,
  normalize: (value: string) => string,
  message: string,
): string | typeof z.NEVER {
  try {
    return normalize(value);
  } catch {
    context.issues.push({ code: 'custom', message, input: context.value });
    return z.NEVER;
  }
}

function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function isCanonicalBase64WithinOpenableContentHardLimit(value: string): boolean {
  const decodedLength = readCanonicalPaddedBase64DecodedLength(value);
  return decodedLength !== null && decodedLength <= HARD_OPENABLE_CONTENT_MAX_BYTES_V1;
}

export const OpenableContentRefV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('workspaceFile'),
    handle: OpenableContentHandleV1Schema,
  }),
  z.strictObject({
    kind: z.literal('artifact'),
    handle: OpenableContentHandleV1Schema,
  }),
]));
export type OpenableContentRefV1 = z.infer<typeof OpenableContentRefV1Schema>;

/** Public stat input for one exact openable-content reference. */
export const OpenableContentStatRequestV1Schema = lazyZodSchema(() => z.strictObject({
  ref: OpenableContentRefV1Schema,
}));
export type OpenableContentStatRequestV1 = z.infer<typeof OpenableContentStatRequestV1Schema>;

/** Canonical host-observed revision, never a filesystem path or editor hash. */
export const OpenableContentRevisionV1Schema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1), z.maxLength(MAX_OPENABLE_CONTENT_REVISION_LENGTH_V1)));
export type OpenableContentRevisionV1 = z.infer<typeof OpenableContentRevisionV1Schema>;

/** Normalized, exact MIME metadata returned by the host content owner. */
export const OpenableContentMimeTypeV1Schema = lazyZodSchema(() => z.pipe(z.string().check(z.minLength(1), z.maxLength(256)), z.transform((value, context) => (
  normalizeWithSchemaError(
    value,
    context,
    normalizedExactMimeType,
    'Openable content MIME metadata must be a normalized exact MIME type.',
  )
))));
export type OpenableContentMimeTypeV1 = z.output<typeof OpenableContentMimeTypeV1Schema>;

/** Normalized filename extension metadata; it is never a path segment. */
export const OpenableContentExtensionV1Schema = lazyZodSchema(() => z.pipe(z.string().check(z.minLength(1), z.maxLength(256)), z.transform((value, context) => (
  normalizeWithSchemaError(
    value,
    context,
    normalizedExtension,
    'Openable content extension metadata must be a normalized extension.',
  )
))));
export type OpenableContentExtensionV1 = z.output<typeof OpenableContentExtensionV1Schema>;

const OpenableContentBase64V1Schema = lazyZodSchema(() => z.string().check(z.maxLength(MAX_OPENABLE_CONTENT_BASE64_CHARS_V1), z.refine(isCanonicalBase64WithinOpenableContentHardLimit, 'Openable binary content must be canonical base64 within the hard byte limit.')));

/**
 * The only JSON-safe content representations. Byte arrays intentionally never
 * cross this public UI host boundary.
 */
export const OpenableContentBodyV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('utf8'),
    text: z.string().check(z.superRefine((value, context) => {
      if (utf8ByteLength(value) > HARD_OPENABLE_CONTENT_MAX_BYTES_V1) {
        context.addIssue({
          code: 'custom',
          message: 'Openable UTF-8 content exceeds the hard byte limit.',
        });
      }
    })),
  }),
  z.strictObject({
    kind: z.literal('base64'),
    base64: OpenableContentBase64V1Schema,
  }),
]));
export type OpenableContentBodyV1 = z.infer<typeof OpenableContentBodyV1Schema>;

/**
 * Public read input. `maxBytes` defaults at the canonical owner, then remains
 * bounded by the immutable hard ceiling; mounted viewers cannot increase it.
 */
export const OpenableContentReadRequestV1Schema = lazyZodSchema(() => z.strictObject({
  ref: OpenableContentRefV1Schema,
  expectedRevision: OpenableContentRevisionV1Schema,
  maxBytes: z._default(z.number().check(z.int(), z.minimum(1), z.maximum(HARD_OPENABLE_CONTENT_MAX_BYTES_V1)), DEFAULT_OPENABLE_CONTENT_MAX_BYTES_V1),
}));
export type OpenableContentReadRequestV1 = z.output<typeof OpenableContentReadRequestV1Schema>;
export type OpenableContentReadRequestInputV1 = z.input<typeof OpenableContentReadRequestV1Schema>;

const OpenableContentTooLargeResultV1Schema = lazyZodSchema(() => z.strictObject({
  status: z.literal('tooLarge'),
  sizeBytes: z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)),
}));

const OpenableContentUnavailableResultV1Schema = lazyZodSchema(() => z.strictObject({
  status: z.literal('unavailable'),
  errorCode: z.optional(z.string()),
}));

export const OpenableContentStatResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('ready'),
    mimeType: OpenableContentMimeTypeV1Schema,
    contentClass: OpenableContentClassV1Schema,
    extension: z.optional(OpenableContentExtensionV1Schema),
    sizeBytes: z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)),
    revision: OpenableContentRevisionV1Schema,
  }),
  OpenableContentTooLargeResultV1Schema,
  OpenableContentUnavailableResultV1Schema,
  z.strictObject({ status: z.enum(['unsupported', 'cancelled']) }),
]));
export type OpenableContentStatResultV1 = z.infer<typeof OpenableContentStatResultV1Schema>;
export type OpenableContentStatReadyV1 = Extract<OpenableContentStatResultV1, { status: 'ready' }>;

export const OpenableContentReadResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('ready'),
    content: OpenableContentBodyV1Schema,
    revision: OpenableContentRevisionV1Schema,
  }),
  OpenableContentTooLargeResultV1Schema,
  OpenableContentUnavailableResultV1Schema,
  z.strictObject({ status: z.enum(['changed', 'unsupported', 'cancelled']) }),
]));
export type OpenableContentReadResultV1 = z.infer<typeof OpenableContentReadResultV1Schema>;
export type OpenableContentReadReadyV1 = Extract<OpenableContentReadResultV1, { status: 'ready' }>;

/** Save bytes through the owner of the file bound to this mount. */
export const OpenableContentSaveRequestV1Schema = lazyZodSchema(() => {
  const fields = {
    ref: OpenableContentRefV1Schema,
    expectedRevision: OpenableContentRevisionV1Schema,
    base64: OpenableContentBase64V1Schema,
  };
  return z.discriminatedUnion('as', [
    z.strictObject({ ...fields, as: z.literal('replace') }),
    z.strictObject({ ...fields, as: z.literal('copy'), copyNameSuffix: z.optional(z.literal(', with changes')) }),
  ]);
});
export type OpenableContentSaveRequestV1 = z.infer<typeof OpenableContentSaveRequestV1Schema>;

export const OpenableContentSaveResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('saved'),
    revision: OpenableContentRevisionV1Schema,
    name: z.optional(z.string()),
    /** The copy lies in the workspace's top folder: the folder of the original can't be written. */
    topFolder: z.optional(z.literal(true)),
    latest: z.optional(OpenableContentRefV1Schema),
  }),
  z.strictObject({ status: z.literal('changed'), latest: z.optional(OpenableContentRefV1Schema), by: z.optional(z.string()) }),
  z.strictObject({
    status: z.literal('unconfirmed'),
    current: z.enum(['original', 'unknown']),
    canApplyAgain: z.boolean(),
  }),
  z.strictObject({ status: z.enum(['unavailable', 'unsupported', 'cancelled']) }),
  z.strictObject({
    status: z.literal('refused'),
    errorCode: z.optional(z.string()),
    approvalArtifactId: z.optional(z.string()),
  }),
]));
export type OpenableContentSaveResultV1 = z.infer<typeof OpenableContentSaveResultV1Schema>;

const OpenableContentSha256V1Schema = lazyZodSchema(() => z.string().check(z.regex(/^[0-9a-f]{64}$/u)));

/** Upload the mounted Artifact's exact opened edition as an ordinary attachment for this Session. Without a Session the host answers whether one has to be chosen. */
export const AttachOpenableContentToSessionRequestV1Schema = lazyZodSchema(() => z.strictObject({
  ref: OpenableContentRefV1Schema,
  expectedRevision: OpenableContentRevisionV1Schema,
  sha256: OpenableContentSha256V1Schema,
  name: z.string().check(z.minLength(1)),
  sessionId: z.optional(asProtocolZod(SessionIdSchema)),
}));
export type AttachOpenableContentToSessionRequestV1 = z.infer<typeof AttachOpenableContentToSessionRequestV1Schema>;

export const AttachOpenableContentToSessionResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('attached'), workspaceId: z.string().check(z.minLength(1)),
    machineId: z.string().check(z.minLength(1)), path: WorkspaceManifestRelativePathSchema,
    sha256: OpenableContentSha256V1Schema }),
  z.strictObject({ status: z.enum(['ownComputer', 'chooseSession', 'changed', 'cancelled']) }),
  OpenableContentUnavailableResultV1Schema,
]));
export type AttachOpenableContentToSessionResultV1 = z.infer<typeof AttachOpenableContentToSessionResultV1Schema>;
