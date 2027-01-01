import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import { FILESYSTEM_ACTION_IDS, FILESYSTEM_MUTATION_ACTION_IDS, FILESYSTEM_TRANSFER_ACTION_IDS } from './filesystemActionIdsV1.js';
export { FILESYSTEM_ACTION_IDS, FILESYSTEM_EFFECT_ACTION_IDS, FILESYSTEM_MUTATION_ACTION_IDS, FILESYSTEM_TRANSFER_ACTION_IDS, FILESYSTEM_BROWSER_ACTION_IDS_V1 } from './filesystemActionIdsV1.js';
import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { TransferEndpointCandidateSchema } from '../machines/transfer/transferStream.js';
import { WorkspaceSyncEntryExpectationV1Schema } from '../sessions/control/handoff/workspaceSyncSchemas.js';
import { projectZodProtocolSchema } from '../plugins/actions/internalProtocolZodAdapter.js';
import { FilesystemEffectFailureDetailsV1Schema, FILESYSTEM_WRITE_GUARD_ERROR_CODES } from '../machines/filesystemFailure.js';
import { ManagedWorkspaceAddressV2Schema } from '../workspaces/workspaceRefV1.js';
export { FILESYSTEM_WRITE_GUARD_ERROR_CODES, FilesystemEffectFailureDetailsV1Schema, type FilesystemEffectFailureDetailsV1 } from '../machines/filesystemFailure.js';

export type FilesystemWriteGuardErrorCode = typeof FILESYSTEM_WRITE_GUARD_ERROR_CODES[number];
export function isFilesystemWriteGuardErrorCode(value: unknown): value is FilesystemWriteGuardErrorCode {
  return typeof value === 'string' && (FILESYSTEM_WRITE_GUARD_ERROR_CODES as readonly string[]).includes(value);
}

export type FilesystemActionId = typeof FILESYSTEM_ACTION_IDS[number];
export type FilesystemMutationActionId = typeof FILESYSTEM_MUTATION_ACTION_IDS[number];
export type FilesystemTransferActionId = typeof FILESYSTEM_TRANSFER_ACTION_IDS[number];

export function isFilesystemActionId(value: string): value is FilesystemActionId {
  return (FILESYSTEM_ACTION_IDS as readonly string[]).includes(value);
}

const FilesystemFailureSchema = lazyZodSchema(() => z.strictObject({
  success: z.literal(false), error: z.string(), errorCode: z.optional(z.string()),
  details: z.optional(FilesystemEffectFailureDetailsV1Schema),
}));

const filesystemRoot = () => ({
  rootPath: z.string().check(z.minLength(1)),
  workspace: z.optional(ManagedWorkspaceAddressV2Schema),
});

export const FilesystemReadFileInputSchema = lazyZodSchema(() => z.strictObject({
  ...filesystemRoot(), path: z.string().check(z.minLength(1)),
  offset: z.optional(z.number().check(z.int(), z.nonnegative())),
  length: z.optional(z.number().check(z.int(), z.positive())),
}).check(z.refine(input => input.offset === undefined || input.length !== undefined, {
  message: 'A byte offset requires a read length', path: ['length'],
})));
export const FilesystemReadFileOutputSchema = lazyZodSchema(() => z.union([
  z.strictObject({ success: z.literal(true), content: z.string(),
    sizeBytes: z.optional(z.number().check(z.int(), z.nonnegative())), eof: z.optional(z.boolean()) }),
  FilesystemFailureSchema,
]));
export const FilesystemWriteFileInputSchema = lazyZodSchema(() => z.strictObject({
  ...filesystemRoot(), path: z.string().check(z.minLength(1)), content: z.string(),
  expectedHash: z.optional(z.nullable(z.string())),
}));
export const FilesystemWriteFileOutputSchema = lazyZodSchema(() => z.union([
  z.strictObject({ success: z.literal(true), hash: z.string().check(z.minLength(1)) }),
  FilesystemFailureSchema,
]));
const filesystemDirectoryEntryType = () => z.enum(['file', 'directory', 'other']);
const FilesystemDirectoryContinuationSchema = lazyZodSchema(() => z.strictObject({
  type: filesystemDirectoryEntryType(), name: z.string().check(z.minLength(1)),
}));
export type FilesystemDirectoryContinuation = ReturnType<typeof FilesystemDirectoryContinuationSchema.parse>;

const compareDirectoryNames = new Intl.Collator('en', { sensitivity: 'base' }).compare;

export function compareFilesystemDirectoryPositions(left: FilesystemDirectoryContinuation, right: FilesystemDirectoryContinuation): number {
  const folderFirst = Number(right.type === 'directory') - Number(left.type === 'directory');
  if (folderFirst) return folderFirst;
  const byName = compareDirectoryNames(left.name.normalize('NFKC'), right.name.normalize('NFKC'));
  // Distinct filenames can collate equally. The raw name gives the cursor a strict position.
  return byName || (left.name < right.name ? -1 : Number(left.name > right.name));
}

export const FilesystemDirectoryEntrySchema = lazyZodSchema(() => z.strictObject({
  name: z.string(), type: filesystemDirectoryEntryType(), size: z.optional(z.number()),
  modified: z.optional(z.number()), gitIgnored: z.optional(z.boolean()),
}));
export const FilesystemListDirectoryInputSchema = lazyZodSchema(() => z.strictObject({
  ...filesystemRoot(), path: z.string().check(z.minLength(1)), includeGitIgnore: z.optional(z.boolean()),
  // Omission is the legacy wire shape. Null opts into continuation on the first page.
  continuation: z.optional(z.nullable(FilesystemDirectoryContinuationSchema)),
}));
export const FilesystemListDirectoryOutputSchema = lazyZodSchema(() => z.union([
  z.strictObject({ success: z.literal(true), entries: z.array(FilesystemDirectoryEntrySchema),
    truncated: z.optional(z.boolean()), gitIgnoreAvailable: z.optional(z.boolean()),
    nextContinuation: z.optional(FilesystemDirectoryContinuationSchema) }),
  FilesystemFailureSchema,
]));
export interface FilesystemTreeNode {
  readonly name: string;
  readonly path: string;
  readonly type: 'file' | 'directory';
  readonly size?: number;
  readonly modified?: number;
  readonly children?: readonly FilesystemTreeNode[];
}
export const FilesystemTreeNodeSchema: z.ZodMiniType<FilesystemTreeNode> = z.lazy(() => z.strictObject({
  name: z.string(), path: z.string(), type: z.enum(['file', 'directory']), size: z.optional(z.number()),
  modified: z.optional(z.number()), children: z.optional(z.array(FilesystemTreeNodeSchema)),
}));
export const FilesystemGetDirectoryTreeInputSchema = lazyZodSchema(() => z.strictObject({
  ...filesystemRoot(), path: z.string().check(z.minLength(1)), maxDepth: z.number().check(z.int(), z.nonnegative()),
}));
export const FilesystemGetDirectoryTreeOutputSchema = lazyZodSchema(() => z.union([
  z.strictObject({ success: z.literal(true), tree: FilesystemTreeNodeSchema, truncated: z.optional(z.boolean()) }),
  FilesystemFailureSchema,
]));

// These are public Action schemas: their classic carriers supply the existing
// author DTO/JSON-schema projections, constructed lazily at this public seam.
export const FilesystemCreateDirectoryInputSchema = lazyZodSchema(() => z.strictObject({
  ...filesystemRoot(),
  path: z.string().check(z.minLength(1)),
}));
export const FilesystemRenameInputSchema = lazyZodSchema(() => z.strictObject({
  ...filesystemRoot(),
  from: z.string().check(z.minLength(1)),
  to: z.string().check(z.minLength(1)),
  overwrite: z.boolean(),
}));
export const FilesystemDeleteInputSchema = lazyZodSchema(() => z.strictObject({
  ...filesystemRoot(),
  path: z.string().check(z.minLength(1)),
  recursive: z.boolean(),
}));
export const FilesystemLocalCopyInputSchema = lazyZodSchema(() => z.strictObject({
  ...filesystemRoot(),
  from: z.string().check(z.minLength(1)),
  to: z.string().check(z.minLength(1)),
  overwrite: z.boolean(),
  recursive: z.boolean(),
}));
export const FilesystemEntryTreeDescriptorSchema = lazyZodSchema(() => z.strictObject({
  operationId: z.string().check(z.minLength(1)),
  expectation: WorkspaceSyncEntryExpectationV1Schema,
  blobs: z.array(z.strictObject({ transferId: z.string().check(z.minLength(1)), sizeBytes: z.number().check(z.int(), z.nonnegative()),
    manifestHash: z.string().check(z.regex(/^sha256:[a-f0-9]{64}$/i)) })),
}));
const FilesystemPreparedCopyFileSourceSchema = lazyZodSchema(() => z.strictObject({
    kind: z.literal('file'),
    serverId: z.string().check(z.minLength(1)), machineId: z.string().check(z.minLength(1)),
    rootPath: z.string().check(z.minLength(1)), path: z.string().check(z.minLength(1)),
    sourceId: z.string().check(z.minLength(1)), sizeBytes: z.number().check(z.int(), z.nonnegative()),
    sha256: z.string().check(z.regex(/^[a-f0-9]{64}$/i)),
}));
const FilesystemPreparedCopyEntrySourceSchema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(z.omit(FilesystemPreparedCopyFileSourceSchema, { kind: true }), { kind: z.literal('entry_tree'), entryTree: FilesystemEntryTreeDescriptorSchema })));
export const FilesystemPreparedCopyInputSchema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('prepared_transfer'),
  source: z.union([FilesystemPreparedCopyFileSourceSchema, FilesystemPreparedCopyEntrySourceSchema]),
  destination: z.strictObject({
    serverId: z.string().check(z.minLength(1)), machineId: z.string().check(z.minLength(1)),
    rootPath: z.string().check(z.minLength(1)), path: z.string().check(z.minLength(1)),
  }),
  overwrite: z.boolean(), recursive: z.boolean(),
}));
export const FilesystemTargetCopyInputSchema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('target_copy'),
  source: z.strictObject({
    serverId: z.string().check(z.minLength(1)), machineId: z.string().check(z.minLength(1)),
    rootPath: z.string().check(z.minLength(1)), path: z.string().check(z.minLength(1)),
  }),
  destination: z.strictObject({
    serverId: z.string().check(z.minLength(1)), machineId: z.string().check(z.minLength(1)),
    rootPath: z.string().check(z.minLength(1)), path: z.string().check(z.minLength(1)),
  }),
  overwrite: z.boolean(), recursive: z.boolean(),
}));
export const FilesystemCopyInputSchema = lazyZodSchema(() => z.union([
  FilesystemLocalCopyInputSchema, FilesystemPreparedCopyInputSchema, FilesystemTargetCopyInputSchema,
]));
export const FilesystemMutationOutputSchema = lazyZodSchema(() => z.union([
  z.strictObject({ success: z.literal(true) }),
  FilesystemFailureSchema,
]));

export type FilesystemCreateDirectoryInput = z.infer<typeof FilesystemCreateDirectoryInputSchema>;
export type FilesystemRenameInput = z.infer<typeof FilesystemRenameInputSchema>;
export type FilesystemDeleteInput = z.infer<typeof FilesystemDeleteInputSchema>;
export type FilesystemCopyInput = z.infer<typeof FilesystemCopyInputSchema>;
export type FilesystemLocalCopyInput = z.infer<typeof FilesystemLocalCopyInputSchema>;
export type FilesystemPreparedCopyInput = z.infer<typeof FilesystemPreparedCopyInputSchema>;
export type FilesystemTargetCopyInput = z.infer<typeof FilesystemTargetCopyInputSchema>;
export type FilesystemMutationOutput = z.infer<typeof FilesystemMutationOutputSchema>;

export const FileUploadSourceV1Schema = lazyZodSchema(() => z.strictObject({
  sourceId: z.string().check(z.minLength(1)), sizeBytes: z.number().check(z.int(), z.nonnegative()),
  sha256: z.string().check(z.regex(/^[a-f0-9]{64}$/i)),
}));
export const FileUploadSourceV1ProtocolSchema = projectZodProtocolSchema(FileUploadSourceV1Schema);
export type FileUploadSourceV1 = z.infer<typeof FileUploadSourceV1Schema>;

export const FilesystemUploadInputSchema = lazyZodSchema(() => z.strictObject({
  ...filesystemRoot(),
  path: z.string().check(z.minLength(1)),
  source: z.strictObject({ ...FileUploadSourceV1Schema.shape, sha256: z.optional(FileUploadSourceV1Schema.shape.sha256) }),
  overwrite: z.boolean(),
  expectedHash: z.optional(z.nullable(z.string())),
}));
export const FileDownloadDestinationV1Schema = lazyZodSchema(() => z.strictObject({
  destinationId: z.string().check(z.minLength(1)),
}));
export const FileDownloadDestinationV1ProtocolSchema = projectZodProtocolSchema(FileDownloadDestinationV1Schema);
export type FileDownloadDestinationV1 = z.infer<typeof FileDownloadDestinationV1Schema>;

/** In-process acquisition input; streaming sources are opened once with the staging lifetime. */
export type AcquiredFileDownloadInput = Readonly<{
  name: string;
  destination: FileDownloadDestinationV1;
}> & (
  | Readonly<{ bytes: Uint8Array }>
  | Readonly<{ bytes: (signal: AbortSignal) => AsyncIterable<Uint8Array>; expectedSizeBytes?: number }>
);

export const FilesystemDownloadInputSchema = lazyZodSchema(() => z.strictObject({
  ...filesystemRoot(),
  path: z.string().check(z.minLength(1)),
  destination: FileDownloadDestinationV1Schema,
  asZip: z.boolean(),
  format: z.optional(z.literal('entry_tree')),
}).check(z.refine(input => !input.format || !input.asZip, { message: 'Entry-tree export cannot also be a ZIP export' })));
export const FilesystemTransferCancelInputSchema = lazyZodSchema(() => z.strictObject({
  ...filesystemRoot(), direction: z.enum(['upload', 'download']), transferId: z.string().check(z.minLength(1)),
}));

const PreparedFilesystemEndpointSchema = lazyZodSchema(() => z.intersection(TransferEndpointCandidateSchema, z.strictObject({
  kind: z.enum(['http', 'https']), url: z.string(), authorizationToken: z.optional(z.string()),
  expiresAt: z.number().check(z.int(), z.nonnegative()),
})));
const FilesystemTransferFailureSchema = lazyZodSchema(() => z.strictObject({
  success: z.literal(false), status: z.enum(['failed', 'cancelled', 'unknown']),
  error: z.string(), errorCode: z.optional(z.string()),
  details: z.optional(FilesystemEffectFailureDetailsV1Schema),
}));
export const FilesystemPreparedImportSchema = lazyZodSchema(() => z.strictObject({
  uploadId: z.string().check(z.minLength(1)), destDisplayPath: z.string().check(z.minLength(1)), expectedSizeBytes: z.number().check(z.int(), z.nonnegative()),
  chunkSizeBytes: z.number().check(z.int(), z.positive()), recipientPublicKeyBase64: z.string().check(z.minLength(1)),
  expiresAt: z.number().check(z.int(), z.positive()), endpointCandidates: z.array(PreparedFilesystemEndpointSchema),
}));
export const FilesystemPreparedExportSchema = lazyZodSchema(() => z.strictObject({
  transferId: z.string().check(z.minLength(1)), name: z.string().check(z.minLength(1)), sizeBytes: z.number().check(z.int(), z.nonnegative()),
  manifestHash: z.string().check(z.regex(/^sha256:[a-f0-9]{64}$/i)), expiresAt: z.number().check(z.int(), z.positive()),
  endpointCandidates: z.array(PreparedFilesystemEndpointSchema),
}));
export const FilesystemUploadOutputSchema = lazyZodSchema(() => z.union([
  z.strictObject({ success: z.literal(true), status: z.literal('accepted'), operationId: z.string().check(z.minLength(1)),
    sourceId: z.string().check(z.minLength(1)), prepared: FilesystemPreparedImportSchema }),
  z.strictObject({ success: z.literal(true), status: z.literal('completed'), transferId: z.string().check(z.minLength(1)),
    sourceId: z.string().check(z.minLength(1)), path: z.string().check(z.minLength(1)), sizeBytes: z.number().check(z.int(), z.nonnegative()),
    sha256: z.string().check(z.regex(/^[a-f0-9]{64}$/i)) }),
  FilesystemTransferFailureSchema,
]));
export const FilesystemUploadOutputAnswerSchema: typeof FilesystemUploadOutputSchema =
  createAnswerReadSchema(FilesystemUploadOutputSchema);
export const FilesystemDownloadOutputSchema = createAnswerReadSchema(lazyZodSchema(() => z.union([
  z.strictObject({ success: z.literal(true), status: z.literal('accepted'), operationId: z.string().check(z.minLength(1)),
    destinationId: z.string().check(z.minLength(1)), prepared: FilesystemPreparedExportSchema, entryTree: FilesystemEntryTreeDescriptorSchema }),
  z.strictObject({ success: z.literal(true), status: z.literal('accepted'), operationId: z.string().check(z.minLength(1)),
    destinationId: z.string().check(z.minLength(1)), prepared: FilesystemPreparedExportSchema }),
  z.strictObject({ success: z.literal(true), status: z.literal('completed'), transferId: z.string().check(z.minLength(1)),
    destinationId: z.string().check(z.minLength(1)), name: z.string().check(z.minLength(1)), sizeBytes: z.number().check(z.int(), z.nonnegative()),
    sha256: z.string().check(z.regex(/^[a-f0-9]{64}$/i)) }),
  FilesystemTransferFailureSchema,
])));
export const FileDownloadResultV1ProtocolSchema = projectZodProtocolSchema(FilesystemDownloadOutputSchema);
export type FileDownloadResultV1 = z.infer<typeof FilesystemDownloadOutputSchema>;
export const FilesystemTransferCancelOutputSchema = lazyZodSchema(() => z.union([
  z.strictObject({ success: z.literal(true), aborted: z.boolean() }),
  FilesystemFailureSchema,
]));
export type FilesystemUploadInput = z.infer<typeof FilesystemUploadInputSchema>;
export type FilesystemUploadOutput = z.infer<typeof FilesystemUploadOutputSchema>;
export type FilesystemDownloadInput = z.infer<typeof FilesystemDownloadInputSchema>;
export type FilesystemDownloadOutput = z.infer<typeof FilesystemDownloadOutputSchema>;
export type FilesystemTransferCancelInput = z.infer<typeof FilesystemTransferCancelInputSchema>;
export type FilesystemTransferCancelOutput = z.infer<typeof FilesystemTransferCancelOutputSchema>;
export const FilesystemCopyOutputSchema = lazyZodSchema(() => z.union([
  FilesystemMutationOutputSchema, FilesystemUploadOutputSchema,
  z.strictObject({ success: z.literal(true), status: z.literal('accepted'), operationId: z.string().check(z.minLength(1)), sourceId: z.string().check(z.minLength(1)),
    prepared: z.strictObject({ manifest: FilesystemPreparedImportSchema,
      blobs: z.array(z.strictObject({ transferId: z.string().check(z.minLength(1)), prepared: FilesystemPreparedImportSchema })) }) }),
  z.strictObject({ success: z.literal(true), status: z.literal('completed'), sourceId: z.string().check(z.minLength(1)),
    path: z.string().check(z.minLength(1)), expectation: WorkspaceSyncEntryExpectationV1Schema }),
]));
export const FilesystemCopyOutputAnswerSchema: typeof FilesystemCopyOutputSchema =
  createAnswerReadSchema(FilesystemCopyOutputSchema);
export type FilesystemCopyOutput = z.infer<typeof FilesystemCopyOutputSchema>;
export type FilesystemEntryTreeDescriptor = z.infer<typeof FilesystemEntryTreeDescriptorSchema>;
