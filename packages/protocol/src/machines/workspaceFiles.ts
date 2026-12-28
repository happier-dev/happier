import { maxCodeUnits } from '../strings/maxCodeUnits.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { EXTERNAL_ACTION_RESULT_MAX_SERIALIZED_BYTES, EXTERNAL_ACTION_SOCKET_MIN_BUFFER_BYTES_V2, SOCKET_HEARTBEAT_PACKET_MAX_BYTES } from '../actions/externalActionLimits.js';
import { ACCOUNT_SCOPED_SECRETBOX_NONCE_BYTES, ACCOUNT_SCOPED_SECRETBOX_OVERHEAD_BYTES } from '../crypto/accountScopedCipherEnvelope.js';
import { stringifySerializedJsonValue } from '../crypto/serializedJsonValue.js';
import { SESSION_DATA_KEY_NONCE_BYTES, SESSION_DATA_KEY_TAG_BYTES } from '../crypto/sessionDataKeyBundleV0.js';
import { FilesystemEffectFailureDetailsV1Schema } from './filesystemFailure.js';
import { ManagedWorkspaceAddressV2Schema } from '../workspaces/workspaceRefV1.js';

/** Never trims: a folder name may end in a space, and the trimmed name can be another folder. */
const notBlank = z.refine((value: string) => value.trim().length > 0);

// Native root-namespace ACK: Engine.IO message (4), Socket.IO ACK (3), its
// incrementing numeric id, and the JSON argument array. Socket.IO's Number
// counter stops increasing at 2^53; the optional v1 RPC response carrier adds
// {v:1,result:...}. Base64 contains no JSON-escaped characters.
const workspaceReplySocketFramingBytes = `43${Number.MAX_SAFE_INTEGER + 1}${JSON.stringify([{ v: 1, result: '' }])}`.length;
// The cipher serializes this authenticated v2 response through the canonical
// serialized-value envelope; subtract only the placeholder response itself.
const workspaceReplyEncryptedFramingBytes = new TextEncoder().encode(stringifySerializedJsonValue({
  v: 2, k: 'res', c: '0'.repeat(32), r: null,
})).byteLength - 'null'.length;
const workspaceReplyCipherOverheadBytes = Math.max(
  ACCOUNT_SCOPED_SECRETBOX_NONCE_BYTES + ACCOUNT_SCOPED_SECRETBOX_OVERHEAD_BYTES,
  1 + SESSION_DATA_KEY_NONCE_BYTES + SESSION_DATA_KEY_TAG_BYTES,
);
/**
 * JSON UTF-8 budget for one reply packet after RPC, E2EE and base64 framing. The packet must fit
 * the relay's buffer floor and finish uploading before its heartbeat drops the daemon's socket.
 */
const workspaceReplySocketBudgetBytes = Math.floor(
  (Math.min(EXTERNAL_ACTION_SOCKET_MIN_BUFFER_BYTES_V2, SOCKET_HEARTBEAT_PACKET_MAX_BYTES) - workspaceReplySocketFramingBytes) / 4,
) * 3 - workspaceReplyCipherOverheadBytes - workspaceReplyEncryptedFramingBytes;
/** The successful Action result envelope is the tighter carrier for this response. */
export const WORKSPACE_FILE_RPC_MAX_RESPONSE_UTF8_BYTES = Math.min(
  workspaceReplySocketBudgetBytes,
  EXTERNAL_ACTION_RESULT_MAX_SERIALIZED_BYTES,
);
export const WORKSPACE_FILE_LIST_MAX_RESPONSE_UTF8_BYTES = WORKSPACE_FILE_RPC_MAX_RESPONSE_UTF8_BYTES;
export const WORKSPACE_FILE_LIST_MAX_QUERY_CODE_UNITS = 1_024;

export const DaemonWorkspaceFileExecRequestSchema = lazyZodSchema(() => z.strictObject({
  /** First, so an approval leads with what will run. */
  command: z.string().check(z.minLength(1), z.refine(value => !value.includes('\0'))),
  rootPath: z.string().check(z.minLength(1), notBlank),
  workspace: ManagedWorkspaceAddressV2Schema,
  cwd: z.optional(z.string().check(z.minLength(1))),
}));

export const DaemonWorkspaceFileExecResultSchema = lazyZodSchema(() => z.strictObject({
  exitCode: z.number().check(z.int()),
  stdout: z.string(),
  stderr: z.string(),
  stdoutTruncated: z.boolean(),
  stderrTruncated: z.boolean(),
}));
export type DaemonWorkspaceFileExecResult = z.infer<typeof DaemonWorkspaceFileExecResultSchema>;

export const DaemonWorkspaceFileListRequestSchema = lazyZodSchema(() => z.strictObject({
  rootPath: z.string().check(z.minLength(1), z.maxLength(10_000), notBlank),
  workspace: z.optional(ManagedWorkspaceAddressV2Schema),
  query: z.optional(z.string().check(maxCodeUnits(WORKSPACE_FILE_LIST_MAX_QUERY_CODE_UNITS))),
  glob: z.optional(z.string().check(z.minLength(1), maxCodeUnits(WORKSPACE_FILE_LIST_MAX_QUERY_CODE_UNITS))),
  includeHidden: z.optional(z.boolean()),
  limit: z.optional(z.number().check(z.int(), z.positive())),
  /**
   * `folder` matches folder names breadth-first and returns folder records (`name/`), empty folders
   * included; the page ends after the shallowest level that matched. Otherwise filenames are listed.
   */
  resultType: z.optional(z.enum(['file', 'folder'])),
  /** Levels below `rootPath` to search; `1` is its direct children. */
  maxDepth: z.optional(z.number().check(z.int(), z.positive())),
  /** Remaining caller operation budget at dispatch; expiry returns an incomplete page. */
  budgetMs: z.optional(z.number().check(z.int(), z.nonnegative(), z.int())),
}).check(z.refine((request) => request.glob === undefined || (request.query === undefined && request.resultType !== 'folder'), {
  path: ['glob'],
  message: 'A file glob cannot be combined with a name query or folder search',
})));
export type DaemonWorkspaceFileListRequest = z.infer<typeof DaemonWorkspaceFileListRequestSchema>;

export const DaemonWorkspaceFileListErrorCodeSchema = lazyZodSchema(() => z.enum([
  'invalid_request',
  'path_not_allowed',
  'root_not_found',
  'method_unavailable',
  'ripgrep_unavailable',
  'ripgrep_failed',
  'filesystem_identity_custody_unavailable',
]));
export type DaemonWorkspaceFileListErrorCode = z.infer<typeof DaemonWorkspaceFileListErrorCodeSchema>;

const DaemonWorkspaceFileListSuccessSchema = lazyZodSchema(() => z.strictObject({
  ok: z.literal(true),
  paths: z.array(z.string().check(z.minLength(1))),
  truncated: z.boolean(),
}).check(z.superRefine((value, context) => {
  if (new TextEncoder().encode(JSON.stringify(value)).byteLength > WORKSPACE_FILE_LIST_MAX_RESPONSE_UTF8_BYTES) {
    context.addIssue({
      code: "custom",
      message: `Workspace file-list response exceeds ${WORKSPACE_FILE_LIST_MAX_RESPONSE_UTF8_BYTES} UTF-8 bytes`,
    });
  }
})));

const DaemonWorkspaceFileListFailureSchema = lazyZodSchema(() => z.strictObject({
  ok: z.literal(false),
  errorCode: DaemonWorkspaceFileListErrorCodeSchema,
  exitCode: z.optional(z.number().check(z.int())),
  details: z.optional(FilesystemEffectFailureDetailsV1Schema),
}));

export const DaemonWorkspaceFileListResponseSchema = lazyZodSchema(() => z.discriminatedUnion('ok', [
  DaemonWorkspaceFileListSuccessSchema,
  DaemonWorkspaceFileListFailureSchema,
]));
export type DaemonWorkspaceFileListResponse = z.infer<typeof DaemonWorkspaceFileListResponseSchema>;

export const WORKSPACE_FILE_SEARCH_MAX_RESPONSE_UTF8_BYTES = WORKSPACE_FILE_RPC_MAX_RESPONSE_UTF8_BYTES;

export const DaemonWorkspaceFileSearchRequestSchema = lazyZodSchema(() => z.strictObject({
  rootPath: z.string().check(z.minLength(1), z.maxLength(10_000), notBlank),
  workspace: z.optional(ManagedWorkspaceAddressV2Schema),
  query: z.string().check(z.minLength(1)),
  matchCase: z.optional(z.boolean()),
  regex: z.optional(z.boolean()),
  includeHidden: z.optional(z.boolean()),
  contextLines: z.optional(z.number().check(z.int(), z.minimum(0), z.maximum(2))),
}));
export type DaemonWorkspaceFileSearchRequest = z.infer<typeof DaemonWorkspaceFileSearchRequestSchema>;

export const WorkspaceFileSearchMatchV1Schema = lazyZodSchema(() => z.strictObject({
  line: z.number().check(z.int(), z.positive()),
  /** One-based UTF-16 column, compatible with editor and file-anchor positions. */
  column16: z.number().check(z.int(), z.positive()),
  length16: z.number().check(z.int(), z.nonnegative()),
  text: z.string(),
  before: z.array(z.string()).check(z.maxLength(2)),
  after: z.array(z.string()).check(z.maxLength(2)),
}));
export const WorkspaceFileSearchFileV1Schema = lazyZodSchema(() => z.strictObject({
  path: z.string().check(z.minLength(1)),
  matches: z.array(WorkspaceFileSearchMatchV1Schema),
}));
export const DaemonWorkspaceFileSearchErrorCodeSchema = lazyZodSchema(() => z.enum([
  'invalid_pattern', 'root_not_allowed', 'root_too_broad', 'root_not_found', 'ripgrep_unavailable', 'ripgrep_failed', 'filesystem_identity_custody_unavailable',
]));
const WorkspaceFileSearchFailureSchema = lazyZodSchema(() => z.strictObject({
  ok: z.literal(false), code: DaemonWorkspaceFileSearchErrorCodeSchema,
  message: z.optional(z.string()), details: z.optional(FilesystemEffectFailureDetailsV1Schema),
}));
export const DaemonWorkspaceFileSearchResponseSchema = lazyZodSchema(() => z.discriminatedUnion('ok', [
  z.strictObject({
    ok: z.literal(true),
    files: z.array(WorkspaceFileSearchFileV1Schema),
    hasMore: z.boolean(),
    coverage: z.enum(['complete', 'partial']),
    binaryFilesSkipped: z.optional(z.boolean()),
  }),
  WorkspaceFileSearchFailureSchema,
]).check(z.superRefine((value, context) => {
  if (value.ok && new TextEncoder().encode(JSON.stringify(value)).byteLength > WORKSPACE_FILE_SEARCH_MAX_RESPONSE_UTF8_BYTES) {
    context.addIssue({ code: "custom", message: 'Workspace content-search response exceeds the machine transport ceiling' });
  }
  if (value.ok && value.hasMore && value.coverage === 'complete') {
    context.addIssue({ code: "custom", message: 'An early-stopped search has partial coverage' });
  }
})));
export type DaemonWorkspaceFileSearchResponse = z.infer<typeof DaemonWorkspaceFileSearchResponseSchema>;
export type WorkspaceFileSearchFileV1 = z.infer<typeof WorkspaceFileSearchFileV1Schema>;

export const WorkspaceFileReplaceMatcherSchema = lazyZodSchema(() => z.strictObject({
  query: z.string().check(z.minLength(1), z.regex(/^[^\r\n]*$/u)),
  replacement: z.string().check(z.regex(/^[^\r\n]*$/u)),
  matchCase: z.optional(z.boolean()),
  regex: z.optional(z.boolean()),
}));
export const WorkspaceFileReplacePositionSchema = lazyZodSchema(() => z.strictObject({
  line: z.number().check(z.int(), z.positive()),
  column16: z.number().check(z.int(), z.positive()),
}));
export const WorkspaceFileReplaceInverseEditSchema = lazyZodSchema(() => z.strictObject({
  startUtf16: z.number().check(z.int(), z.nonnegative()),
  deleteLength: z.number().check(z.int(), z.nonnegative()),
  insertText: z.string(),
  originalText: z.string(),
}));
export const WorkspaceFileReplaceSelectionSchema = lazyZodSchema(() => z.strictObject({
  path: z.string().check(z.minLength(1)),
  expectedHash: z.string().check(z.regex(/^[a-f0-9]{64}$/u)),
  excludedMatches: z.optional(z.array(WorkspaceFileReplacePositionSchema)),
}));
export const WorkspaceFileReplaceCursorSchema = lazyZodSchema(() => z.strictObject({
  path: z.string().check(z.minLength(1)),
  /** An earlier page left out files, so the last page is not the whole answer either. */
  omitted: z.optional(z.literal(true)),
}));
export const DaemonWorkspaceFileReplacePreviewRequestSchema = lazyZodSchema(() => z.strictObject({
  ...WorkspaceFileReplaceMatcherSchema.shape,
  rootPath: z.string().check(z.minLength(1), notBlank),
  workspace: z.optional(ManagedWorkspaceAddressV2Schema),
  includeHidden: z.optional(z.boolean()),
  contextLines: z.optional(z.number().check(z.int(), z.minimum(0), z.maximum(2))),
  cursor: z.optional(WorkspaceFileReplaceCursorSchema),
}));
export const DaemonWorkspaceFileReplacePreviewResponseSchema = lazyZodSchema(() => z.discriminatedUnion('ok', [
  z.strictObject({
    ok: z.literal(true),
    files: z.array(z.strictObject({
      path: z.string(), hash: z.string(), matchCount: z.number().check(z.int(), z.nonnegative()),
      matches: z.array(z.strictObject({ ...WorkspaceFileSearchMatchV1Schema.shape, replacedText: z.string() })),
    })),
    skipped: z.strictObject({ notText: z.number().check(z.int(), z.nonnegative()) }),
    hasMore: z.boolean(), coverage: z.enum(['complete', 'partial']),
    binaryFilesSkipped: z.optional(z.boolean()),
    cursor: z.optional(WorkspaceFileReplaceCursorSchema),
  }),
  WorkspaceFileSearchFailureSchema,
]).check(z.superRefine((value, context) => {
  if (value.ok && new TextEncoder().encode(JSON.stringify(value)).byteLength > WORKSPACE_FILE_SEARCH_MAX_RESPONSE_UTF8_BYTES) {
    context.addIssue({ code: 'custom', message: 'Replace preview exceeds the machine transport ceiling' });
  }
  if (value.ok && value.hasMore !== Boolean(value.cursor)) {
    context.addIssue({ code: 'custom', message: 'Replace preview continuation must accompany hasMore' });
  }
  if (value.ok && value.hasMore && value.coverage === 'complete') {
    context.addIssue({ code: 'custom', message: 'A paged replace preview has partial coverage' });
  }
})));
/** Semantic edits use LSP's zero-based UTF-16 positions in the original text. */
export const WorkspaceFileEditPositionSchema = lazyZodSchema(() => z.strictObject({
  line: z.number().check(z.int(), z.nonnegative()), character: z.number().check(z.int(), z.nonnegative()),
}));
export const WorkspaceFileEditRangeSchema = lazyZodSchema(() => z.strictObject({
  start: WorkspaceFileEditPositionSchema, end: WorkspaceFileEditPositionSchema,
}).check(z.refine(({ start, end }) => end.line > start.line || end.line === start.line && end.character >= start.character,
  'Range ends before its start')));
export const WorkspaceFileTextEditSchema = lazyZodSchema(() => z.strictObject({ range: WorkspaceFileEditRangeSchema, text: z.string() }));
export const WorkspaceFileEditSetFileSchema = lazyZodSchema(() => z.strictObject({
  path: z.string().check(z.minLength(1)), expectedHash: z.string().check(z.regex(/^[a-f0-9]{64}$/u)),
  edits: z.array(WorkspaceFileTextEditSchema), renameTo: z.optional(z.string().check(z.minLength(1))),
}));
export type WorkspaceFileEditSetFile = z.infer<typeof WorkspaceFileEditSetFileSchema>;
export const WorkspaceFileReplaceOperationSchema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('replace'), matcher: WorkspaceFileReplaceMatcherSchema, files: z.array(WorkspaceFileReplaceSelectionSchema),
}));
export const WorkspaceFileRestoreOperationSchema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('restore'), files: z.array(z.strictObject({
    path: z.string().check(z.minLength(1)), expectedHash: z.string().check(z.regex(/^[a-f0-9]{64}$/u)),
    edits: z.array(WorkspaceFileReplaceInverseEditSchema), renameTo: z.optional(z.string().check(z.minLength(1))),
  })),
}));
export const DaemonWorkspaceFileReplaceApplyRequestSchema = lazyZodSchema(() => z.strictObject({
  rootPath: z.string().check(z.minLength(1), notBlank),
  workspace: z.optional(ManagedWorkspaceAddressV2Schema),
  operation: z.discriminatedUnion('kind', [
    WorkspaceFileReplaceOperationSchema,
    WorkspaceFileRestoreOperationSchema,
    z.strictObject({ kind: z.literal('editSet'), files: z.array(WorkspaceFileEditSetFileSchema) }),
  ]),
}));
export const DaemonWorkspaceFileReplaceApplyResponseSchema = lazyZodSchema(() => z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), results: z.array(z.strictObject({
    path: z.string(), status: z.enum(['replaced', 'restored', 'changed', 'skipped', 'failed']),
    hash: z.optional(z.string()), matchCount: z.optional(z.number().check(z.int(), z.nonnegative())),
    edits: z.optional(z.array(WorkspaceFileReplaceInverseEditSchema)), reason: z.optional(z.string()), renameTo: z.optional(z.string()),
  })), cancelled: z.optional(z.array(z.string())), truncated: z.optional(z.boolean()) }),
  z.strictObject({ ok: z.literal(false), code: z.enum(['invalid_request', 'invalid_pattern', 'root_not_allowed', 'filesystem_identity_custody_unavailable']),
    details: z.optional(FilesystemEffectFailureDetailsV1Schema) }),
]).check(z.superRefine((value, context) => {
  if (value.ok && new TextEncoder().encode(JSON.stringify(value)).byteLength > WORKSPACE_FILE_RPC_MAX_RESPONSE_UTF8_BYTES) {
    context.addIssue({ code: 'custom', message: 'Replace receipt exceeds the machine transport ceiling' });
  }
})));
export type DaemonWorkspaceFileReplacePreviewRequest = z.infer<typeof DaemonWorkspaceFileReplacePreviewRequestSchema>;
export type DaemonWorkspaceFileReplacePreviewResponse = z.infer<typeof DaemonWorkspaceFileReplacePreviewResponseSchema>;
export type DaemonWorkspaceFileReplaceApplyRequest = z.infer<typeof DaemonWorkspaceFileReplaceApplyRequestSchema>;
export type DaemonWorkspaceFileReplaceApplyResponse = z.infer<typeof DaemonWorkspaceFileReplaceApplyResponseSchema>;
