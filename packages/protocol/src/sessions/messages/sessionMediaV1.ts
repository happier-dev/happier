import { lazyZodSchema } from '../../lazyZodSchema.js';
import { isWindowsReservedPathSegment } from '../../filesystem/portablePathSegment.js';
import { z } from '../../zodRuntimePolicy.js';
import { BrowserRecordingActionChapterV1Schema, BrowserRecordingOutcomeReasonV1Schema } from '../../browser/recording/v1.js';

import { decodeBase64, encodeBase64 } from '../../crypto/base64.js';

export const SESSION_MEDIA_WORKSPACE_UPLOAD_ROOT = '.happier/uploads';

export type SessionMediaTransferCategory = 'messages' | 'generated' | 'artifacts';

export function normalizeSessionMediaPathId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const id = value.trim();
  return id && id !== '.' && id !== '..' && !/[/\\\0]/.test(id) ? id : null;
}

function encodeSessionMediaPathId(id: string): string {
  const encoded = encodeURIComponent(id).replace(/\*/g, '%2A').replace(/\.$/, '%2E');
  // Windows reserves these names even when they have a file extension.
  return isWindowsReservedPathSegment(encoded)
    ? `%${encoded.charCodeAt(0).toString(16)}${encoded.slice(1)}`
    : encoded;
}

export function readSessionMediaMessageDirectoryId(directory: string): string | null {
  try {
    const id = normalizeSessionMediaPathId(decodeURIComponent(directory));
    return id && encodeSessionMediaPathId(id) === directory ? id : null;
  } catch {
    return null;
  }
}

/**
 * A stored media file is named `<prefix>-<name>`: the prefix keeps two files of the same name apart in one
 * message folder (8 random hex digits for an attachment, the first 12 of the content hash for generated media).
 * The person's own name is the part after it.
 */
export function buildSessionMediaStoredFileName(prefix: string, name: string): string {
  return `${prefix}-${name}`;
}

const STORED_FILE_NAME = /^(?:[0-9a-f]{8}|[0-9a-f]{12})-(.+)$/;

/** The name to show for a stored media file; a name without the stored prefix is shown as it is. */
export function readSessionMediaDisplayName(storedFileName: string): string {
  return STORED_FILE_NAME.exec(storedFileName)?.[1] ?? storedFileName;
}

export function buildSessionMediaCategoryDirectory(category: SessionMediaTransferCategory, uploadRoot = SESSION_MEDIA_WORKSPACE_UPLOAD_ROOT): string {
  return `${uploadRoot.replace(/\\+/g, '/').replace(/\/+$/, '')}/${category}`;
}

export function buildSessionMediaSessionDirectory(categoryDirectory: string, sessionId: string): string {
  return `${categoryDirectory}/${encodeSessionMediaPathId(sessionId)}`;
}

export function buildSessionMediaFilePath(input: Readonly<{
  categoryDirectory: string;
  sessionId: string;
  messageLocalId: string;
  relativeFilePath: string;
}>): string {
  return `${buildSessionMediaSessionDirectory(input.categoryDirectory, input.sessionId)}/${encodeSessionMediaPathId(input.messageLocalId)}/${input.relativeFilePath}`;
}

export const SESSION_MEDIA_MESSAGE_META_KIND_V1 = 'session_media.v1' as const;

export const SESSION_MEDIA_IMAGE_MIME_TYPES_V1 = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
] as const;

// WebP's bytes 8–11 are the longest signature inspected.
export const SESSION_MEDIA_IMAGE_SIGNATURE_BYTES_V1 = 12;

function matchesImageSignature(bytes: Uint8Array, offset: number, signature: readonly number[]): boolean {
  return signature.every((value, index) => bytes[offset + index] === value);
}

/** Identify the supported image container from its signature at the input boundary. */
export function sniffSessionMediaImageMimeTypeV1(bytes: Uint8Array): typeof SESSION_MEDIA_IMAGE_MIME_TYPES_V1[number] | null {
  if (matchesImageSignature(bytes, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (matchesImageSignature(bytes, 0, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (matchesImageSignature(bytes, 0, [0x47, 0x49, 0x46, 0x38])
    && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) return 'image/gif';
  if (matchesImageSignature(bytes, 0, [0x52, 0x49, 0x46, 0x46])
    && matchesImageSignature(bytes, 8, [0x57, 0x45, 0x42, 0x50])) return 'image/webp';
  return null;
}

export const SESSION_MEDIA_VIDEO_MIME_TYPES_V1 = [
  'video/webm',
  'video/mp4',
] as const;

export const SESSION_MEDIA_MIME_TYPES_V1 = [
  ...SESSION_MEDIA_IMAGE_MIME_TYPES_V1,
  ...SESSION_MEDIA_VIDEO_MIME_TYPES_V1,
] as const;

const FORBIDDEN_SESSION_MEDIA_ITEM_KEYS = new Set([
  'data',
  'base64',
  'b64',
  'b64_json',
  'inlineData',
  'url',
  'uri',
  'fileUrl',
  'sourcePath',
  'sourceUri',
  'sourceUrl',
  'filePath',
  'localPath',
  'provider',
  'providerId',
  'backendId',
  'summary',
  'summaryPreview',
  'providerSummary',
]);

const FORBIDDEN_SESSION_MEDIA_PASSTHROUGH_KEYS = new Set([
  ...FORBIDDEN_SESSION_MEDIA_ITEM_KEYS,
  'path',
]);

const SESSION_MEDIA_ORIGIN_ROOT_KEYS = new Set([
  'source',
  'agentId',
  'toolCallId',
  'generationId',
  'agentEventId',
  'providerFileId',
]);

const SESSION_MEDIA_FAILURE_ROOT_KEYS = new Set([
  'index',
  'code',
  'role',
  'category',
  'mediaKind',
  'name',
  'mimeType',
  'origin',
  'createdAtMs',
]);

const SESSION_MEDIA_ITEM_ROOT_KEYS = new Set([
  'id',
  'role',
  'category',
  'mediaKind',
  'mimeType',
  'name',
  'path',
  'sizeBytes',
  'sha256',
  'width',
  'height',
  'createdAtMs',
  'origin',
  'browserRecording',
]);

const SESSION_MEDIA_PAYLOAD_ROOT_KEYS = new Set([
  'media',
  'failures',
]);

const SESSION_MEDIA_ENVELOPE_ROOT_KEYS = new Set([
  'kind',
  'payload',
]);

function rejectForbiddenSessionMediaKeys(
  value: Readonly<Record<string, unknown>>,
  ctx: z.core.$RefinementCtx,
  path: Array<string | number> = [],
  forbiddenKeys: ReadonlySet<string> = FORBIDDEN_SESSION_MEDIA_ITEM_KEYS,
  allowedRootKeys: ReadonlySet<string> = new Set(),
): void {
  for (const [key, child] of Object.entries(value)) {
    const childPath = [...path, key];
    const isAllowedRootKey = path.length === 0 && allowedRootKeys.has(key);
    if (isAllowedRootKey) continue;
    if (!isAllowedRootKey && forbiddenKeys.has(key)) {
      ctx.addIssue({
        code: 'custom',
        path: childPath,
        message: `Session media metadata must not persist ${key}`,
      });
    }
    if (Array.isArray(child)) {
      child.forEach((item, index) => {
        if (item && typeof item === 'object' && !Array.isArray(item)) {
          rejectForbiddenSessionMediaKeys(
            item as Record<string, unknown>,
            ctx,
            [...childPath, index],
            forbiddenKeys,
            allowedRootKeys,
          );
        }
      });
      continue;
    }
    if (child && typeof child === 'object') {
      rejectForbiddenSessionMediaKeys(
        child as Record<string, unknown>,
        ctx,
        childPath,
        forbiddenKeys,
        allowedRootKeys,
      );
    }
  }
}

export function isUnsafeSessionMediaMetadataString(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (isForbiddenSessionMediaEnvPathReference(trimmed)) return true;
  if (trimmed.startsWith('/') || trimmed.startsWith('\\') || /^[a-z]:[\\/]/i.test(trimmed)) return true;
  if (/^(?:data|file|https?|blob):/iu.test(trimmed)) return true;
  if (/;base64,/iu.test(trimmed)) return true;
  if (isBase64LikeSessionMediaString(trimmed)) return true;
  return false;
}

function isForbiddenSessionMediaEnvPathReference(value: string): boolean {
  return /^\$(?:HOME|CODEX_HOME)(?:$|[\\/])/u.test(value)
    || /^\$\{(?:HOME|CODEX_HOME)\}(?:$|[\\/])/u.test(value);
}

function isBase64LikeSessionMediaString(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length < 11) return false;
  if (trimmed.includes('.') || /\s/u.test(trimmed)) return false;
  if (!/[A-Z]/u.test(trimmed) || !/[a-z]/u.test(trimmed) || !/[0-9+/_=-]/u.test(trimmed)) return false;
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/u.test(trimmed)) return false;
  const unpadded = trimmed.replace(/=+$/u, '');
  const normalized = unpadded.replace(/-/gu, '+').replace(/_/gu, '/');
  if (normalized.length % 4 === 1) return false;
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
  try {
    const decoded = decodeBase64(padded, 'base64');
    if (decoded.byteLength < 8) return false;
    return encodeBase64(decoded, 'base64').replace(/=+$/u, '') === normalized;
  } catch {
    return false;
  }
}

function rejectUnsafePassthroughStringValues(
  value: Readonly<Record<string, unknown>>,
  ctx: z.core.$RefinementCtx,
  path: Array<string | number> = [],
  allowedRootKeys: ReadonlySet<string> = new Set(),
): void {
  for (const [key, child] of Object.entries(value)) {
    const childPath = [...path, key];
    if (path.length === 0 && allowedRootKeys.has(key)) continue;

    if (typeof child === 'string') {
      if (isUnsafeSessionMediaMetadataString(child)) {
        ctx.addIssue({
          code: 'custom',
          path: childPath,
          message: `Session media metadata must not persist unsafe string value for ${key}`,
        });
      }
      continue;
    }

    if (Array.isArray(child)) {
      child.forEach((item, index) => {
        if (typeof item === 'string') {
          if (isUnsafeSessionMediaMetadataString(item)) {
            ctx.addIssue({
              code: 'custom',
              path: [...childPath, index],
              message: `Session media metadata must not persist unsafe string value for ${key}`,
            });
          }
          return;
        }
        if (item && typeof item === 'object' && !Array.isArray(item)) {
          rejectUnsafePassthroughStringValues(item as Record<string, unknown>, ctx, [...childPath, index]);
        }
      });
      continue;
    }

    if (child && typeof child === 'object') {
      rejectUnsafePassthroughStringValues(child as Record<string, unknown>, ctx, childPath);
    }
  }
}

function createSafeStringSchema(zod: typeof z) {
  return zod.string().check(zod.trim(), zod.minLength(1));
}

function createSessionMediaFailureNameSchema(zod: typeof z) {
  return createSafeStringSchema(zod).check(zod.superRefine((name, ctx) => {
    if (isUnsafeSessionMediaMetadataString(name)) {
      ctx.addIssue({
        code: 'custom',
        message: 'Session media failure name must not persist unsafe source data',
      });
    }
  }));
}

function createSessionMediaTrustedStringSchema(zod: typeof z, label: string) {
  return createSafeStringSchema(zod).check(zod.superRefine((value, ctx) => {
    if (isUnsafeSessionMediaMetadataString(value)) {
      ctx.addIssue({
        code: 'custom',
        message: `Session media ${label} must not persist unsafe source data`,
      });
    }
  }));
}

function createSessionMediaPathSchema(zod: typeof z) {
  return zod
    .string().check(zod.trim(), zod.minLength(1), zod.superRefine((path, ctx) => {
      const lowerPath = path.toLowerCase();
      if (
        path.startsWith('/')
        || path.startsWith('\\')
        || /^[a-z]:[\\/]/i.test(path)
        || isForbiddenSessionMediaEnvPathReference(path)
        || /^[a-z][a-z0-9+.-]*:/i.test(path)
        || lowerPath.startsWith('file://')
        || lowerPath.startsWith('data:')
        || lowerPath.startsWith('http://')
        || lowerPath.startsWith('https://')
        || path.includes('\\')
      ) {
        ctx.addIssue({ code: 'custom', message: 'Session media path must be a relative session file path' });
        return;
      }

      const segments = path.split('/');
      if (segments.some((segment) => segment.length === 0 || segment === '.' || segment === '..')) {
        ctx.addIssue({ code: 'custom', message: 'Session media path must not contain empty or traversal segments' });
      }
    }));
}

function isInlineSessionMediaImageMimeType(value: string): boolean {
  return (SESSION_MEDIA_IMAGE_MIME_TYPES_V1 as readonly string[]).includes(value);
}

export function isReferenceSessionMediaVideoMimeType(value: string): value is typeof SESSION_MEDIA_VIDEO_MIME_TYPES_V1[number] {
  return (SESSION_MEDIA_VIDEO_MIME_TYPES_V1 as readonly string[]).includes(value);
}

export function createSessionMediaFailureV1Schema(zod: typeof z) {
  const safeString = createSafeStringSchema(zod);
  return zod.strictObject({
      index: zod.number().check(zod.int(), zod.nonnegative()),
      code: safeString,
      role: zod.enum(['input', 'output']),
      category: zod.enum(['attachment', 'generated', 'tool-artifact']),
      mediaKind: zod.literal('image'),
      name: createSessionMediaFailureNameSchema(zod),
      mimeType: zod.optional(zod.enum(SESSION_MEDIA_IMAGE_MIME_TYPES_V1)),
      origin: createSessionMediaOriginV1Schema(zod),
      createdAtMs: zod.optional(zod.number().check(zod.int(), zod.nonnegative())),
    }).check(zod.superRefine((value, ctx) => {
      rejectForbiddenSessionMediaKeys(value, ctx, [], FORBIDDEN_SESSION_MEDIA_PASSTHROUGH_KEYS, SESSION_MEDIA_FAILURE_ROOT_KEYS);
      rejectUnsafePassthroughStringValues(value, ctx, [], SESSION_MEDIA_FAILURE_ROOT_KEYS);
    }));
}

export function createSessionMediaOriginV1Schema(zod: typeof z) {
  const safeIdentifier = createSessionMediaTrustedStringSchema(zod, 'origin identifier');
  return zod.looseObject({
      source: zod.enum(['user-upload', 'provider-generated', 'tool-output', 'acp-content', 'mcp-content', 'local-file']),
      agentId: zod.optional(safeIdentifier),
      toolCallId: zod.optional(safeIdentifier),
      generationId: zod.optional(safeIdentifier),
      agentEventId: zod.optional(safeIdentifier),
      providerFileId: zod.optional(safeIdentifier),
    }).check(zod.superRefine((value, ctx) => {
      rejectForbiddenSessionMediaKeys(value, ctx, [], FORBIDDEN_SESSION_MEDIA_PASSTHROUGH_KEYS, SESSION_MEDIA_ORIGIN_ROOT_KEYS);
      rejectUnsafePassthroughStringValues(value, ctx, [], SESSION_MEDIA_ORIGIN_ROOT_KEYS);
    }));
}

export function createSessionMediaItemV1Schema(zod: typeof z) {
  const safeTrustedString = createSessionMediaTrustedStringSchema(zod, 'item identity');
  return zod.looseObject({
      id: safeTrustedString,
      role: zod.enum(['input', 'output']),
      category: zod.enum(['attachment', 'generated', 'tool-artifact']),
      mediaKind: zod.enum(['image', 'video']),
      mimeType: zod.enum(SESSION_MEDIA_MIME_TYPES_V1),
      name: safeTrustedString,
      path: createSessionMediaPathSchema(zod),
      sizeBytes: zod.number().check(zod.int(), zod.positive()),
      sha256: zod.optional(zod.string().check(zod.regex(/^[a-f0-9]{64}$/i))),
      width: zod.optional(zod.number().check(zod.int(), zod.positive())),
      height: zod.optional(zod.number().check(zod.int(), zod.positive())),
      createdAtMs: zod.optional(zod.number().check(zod.int(), zod.nonnegative())),
      origin: createSessionMediaOriginV1Schema(zod),
      browserRecording: zod.optional(zod.strictObject({
        outcomeReason: BrowserRecordingOutcomeReasonV1Schema,
        actionChapters: zod.optional(zod.array(BrowserRecordingActionChapterV1Schema)),
      })),
    }).check(zod.superRefine((value, ctx) => {
      if (value.mediaKind === 'image' && !isInlineSessionMediaImageMimeType(value.mimeType)) {
        ctx.addIssue({
          code: 'custom',
          path: ['mimeType'],
          message: 'Session media image MIME type is unsupported',
        });
      }
      if (value.mediaKind === 'video') {
        if (!isReferenceSessionMediaVideoMimeType(value.mimeType)) {
          ctx.addIssue({
            code: 'custom',
            path: ['mimeType'],
            message: 'Session media video MIME type is unsupported',
          });
        }
        if (value.width !== undefined) {
          ctx.addIssue({
            code: 'custom',
            path: ['width'],
            message: 'Session media video metadata must not persist image dimensions',
          });
        }
        if (value.height !== undefined) {
          ctx.addIssue({
            code: 'custom',
            path: ['height'],
            message: 'Session media video metadata must not persist image dimensions',
          });
        }
      }
      rejectForbiddenSessionMediaKeys(value, ctx, [], FORBIDDEN_SESSION_MEDIA_PASSTHROUGH_KEYS, SESSION_MEDIA_ITEM_ROOT_KEYS);
      rejectUnsafePassthroughStringValues(value, ctx, [], SESSION_MEDIA_ITEM_ROOT_KEYS);
    }));
}

export function createSessionMediaMessagePayloadV1Schema(zod: typeof z) {
  return zod.looseObject({
      media: zod.array(createSessionMediaItemV1Schema(zod)),
      failures: zod.optional(zod.array(createSessionMediaFailureV1Schema(zod))),
    }).check(zod.superRefine((value, ctx) => {
      if (value.media.length === 0 && (!value.failures || value.failures.length === 0)) {
        ctx.addIssue({
          code: 'custom',
          path: ['media'],
          message: 'Session media metadata must contain media or failures',
        });
      }
      rejectForbiddenSessionMediaKeys(value, ctx, [], FORBIDDEN_SESSION_MEDIA_PASSTHROUGH_KEYS, SESSION_MEDIA_PAYLOAD_ROOT_KEYS);
      rejectUnsafePassthroughStringValues(value, ctx, [], SESSION_MEDIA_PAYLOAD_ROOT_KEYS);
    }));
}

export function createSessionMediaMessageMetaV1Schema(zod: typeof z) {
  return zod.looseObject({
      kind: zod.literal(SESSION_MEDIA_MESSAGE_META_KIND_V1),
      payload: createSessionMediaMessagePayloadV1Schema(zod),
    }).check(zod.superRefine((value, ctx) => {
      rejectForbiddenSessionMediaKeys(value, ctx, [], FORBIDDEN_SESSION_MEDIA_PASSTHROUGH_KEYS, SESSION_MEDIA_ENVELOPE_ROOT_KEYS);
      rejectUnsafePassthroughStringValues(value, ctx, [], SESSION_MEDIA_ENVELOPE_ROOT_KEYS);
    }));
}

export const SessionMediaOriginV1Schema = lazyZodSchema(() => createSessionMediaOriginV1Schema(z));
export const SessionMediaFailureV1Schema = lazyZodSchema(() => createSessionMediaFailureV1Schema(z));
export const SessionMediaItemV1Schema = lazyZodSchema(() => createSessionMediaItemV1Schema(z));
export const SessionMediaMessagePayloadV1Schema = lazyZodSchema(() => createSessionMediaMessagePayloadV1Schema(z));
export const SessionMediaMessageMetaV1Schema = lazyZodSchema(() => createSessionMediaMessageMetaV1Schema(z));

export type SessionMediaOriginV1 = z.infer<typeof SessionMediaOriginV1Schema>;
export type SessionMediaFailureV1 = z.infer<typeof SessionMediaFailureV1Schema>;
export type SessionMediaItemV1 = z.infer<typeof SessionMediaItemV1Schema>;
export type SessionMediaMessagePayloadV1 = z.infer<typeof SessionMediaMessagePayloadV1Schema>;
export type SessionMediaMessageMetaV1 = z.infer<typeof SessionMediaMessageMetaV1Schema>;
