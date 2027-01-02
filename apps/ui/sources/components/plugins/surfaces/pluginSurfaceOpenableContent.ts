import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import {
    artifactOpenableContentRevision,
    HARD_OPENABLE_CONTENT_MAX_BYTES_V1,
    parseWorkspaceFileRevision,
    revisionFromWorkspaceStat,
    OpenableContentReadRequestV1Schema,
    OpenableContentReadResultV1Schema,
    OpenableContentRefV1Schema,
    OpenableContentSaveRequestV1Schema,
    OpenableContentSaveResultV1Schema,
    OpenableContentStatRequestV1Schema,
    OpenableContentStatResultV1Schema,
    type OpenableContentBodyV1,
    type OpenableContentReadRequestV1,
    type OpenableContentReadResultV1,
    type OpenableContentRefV1,
    type OpenableContentSaveRequestV1,
    type OpenableContentSaveResultV1,
    type OpenableContentStatResultV1,
} from '@happier-dev/protocol/plugins/openableContent';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { DATABASE_PLUGIN_ID_V1 } from '@happier-dev/database-protocol';
import { ArtifactBlobReferenceV1Schema, readArtifactBodyEditionFactsV1, type ArtifactBlobReferenceV1, type ArtifactBodyEditionFactsV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { ARTIFACT_CREATE_ACTION_ID_V1, ARTIFACT_UPDATE_ACTION_ID_V1 } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import type { ArtifactRevisionV1 } from '@happier-dev/protocol/artifacts/artifactRevisionV1';
import { readArtifactHistoryAuthorV1, readArtifactRevisionDisplayAuthorV1, readArtifactSavedByV1, type ArtifactSavedByV1 } from '@happier-dev/protocol/artifacts/artifactSavedByV1';
import { isFilesystemWriteGuardErrorCode } from '@happier-dev/protocol/actions/filesystemActionFamily';
import { isActionOutcomeUnknownErrorCodeV1, readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { MACHINE_RPC_TIMEOUT_ERROR_CODE } from '@happier-dev/protocol/rpcErrors';
import type { DatabaseTargetV1 } from '@happier-dev/plugin-sdk/database';
import { normalizeWorkspaceRootPathV1, resolveWorkspaceSubpathV1, workspaceAddressFromRefV2 } from '@happier-dev/protocol/workspaces';
import type {
    PluginUiHostApiRequestEnvelopeV1,
    PluginUiHostApiSurfaceTargetV1,
    PluginUiJsonValueV1,
} from '@happier-dev/protocol/plugins/ui';

import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { randomUUID } from '@/platform/randomUUID';
import { hashArtifactBinaryContent } from '@/sync/domains/artifacts/artifactBinaryContent';
import { isBinaryContent, isTextReadableFileViewerKind, resolveFileViewerKind } from '@/scm/utils/filePresentation';
import { resolveMachineAbsolutePath } from '@/sync/domains/fileSystem/resolveMachineAbsolutePath';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import type { executeDefaultActionInCapturedAccount } from '@/sync/ops/actions/defaultActionExecutor';
import {
    workspaceReadFile,
    workspaceStatFile,
    workspaceWriteFile,
    type WorkspaceFileSystemTarget,
} from '@/sync/ops/workspaceFileSystem';
import { followMachineScmWorkspaceChanges } from '@/sync/ops/scm/machineScmWorkspaceWatch';
import { classifyTransferFailure, readTransferFailureCode, type TransferFinalizeRecoveryContinuation } from '@/sync/domains/transfers/runtime/transferRuntime';
import type { WorkspaceFileUploadFinalizeResponse } from '@/sync/domains/transfers/runtime/transferRuntime/families/workspaceFileTransfers';

import type {
    PluginSurfaceHostApiHandlers,
    PluginSurfaceHostApiRequestOptions,
} from './createPluginSurfaceHostApi';
import { createPluginSurfaceHostApiError } from './createPluginSurfaceHostApi';

/** The App's own page may learn which kept Document its copy became; a plugin page never does. */
export type OpenableContentSaveOptions = PluginSurfaceHostApiRequestOptions & Readonly<{ onArtifactCopy?: (artifactId: string) => void }>;

/**
 * The host owns the selected content for the lifetime of the mount.
 * Public Openable Content methods identify the mounted file by its opaque ref.
 */
type OpenableContentEditionBinding = Readonly<{
    ref: OpenableContentRefV1;
    stat: (options?: PluginSurfaceHostApiRequestOptions) => Promise<OpenableContentStatResultV1>;
    read: (
        request: OpenableContentReadRequestV1,
        options?: PluginSurfaceHostApiRequestOptions,
    ) => Promise<OpenableContentReadResultV1>;
    save?: (
        request: OpenableContentSaveRequestV1,
        options?: OpenableContentSaveOptions,
    ) => Promise<OpenableContentSaveResultV1>;
}>;

export type PluginSurfaceOpenableContentBinding = OpenableContentEditionBinding & Readonly<{
    workspaceFile?: PluginSurfaceOpenableWorkspaceFile;
    /** No Project of this person holds the file: its page shows it to read. */
    withoutCheckout?: true;
    knownSize?: Readonly<{ read: () => number | null; subscribe: (listener: () => void) => () => void }>;
    readOpenedEdition?: () => OpenedWorkspaceFileEdition | null;
    watchOpenedEdition?: (listener: () => void) => () => void;
    recordOpenedPictureNotice?: (sha256: string, inspection: ArtifactBodyEditionFactsV1) => void;
    watch?: (listener: () => void) => () => void;
    resolveEdition?: (ref: OpenableContentRefV1) => OpenableContentEditionBinding | undefined;
}>;

export type OpenedWorkspaceFileEdition = Readonly<ArtifactBodyEditionFactsV1 & {
    bytes: Uint8Array;
    sha256: string;
    mimeType: string;
    pictureInspectionSettled?: true;
}>;

export type PluginSurfaceOpenableWorkspaceFile = Readonly<{ target: WorkspaceFileSystemTarget; path: string }>;

/** Phone Details admission uses the private, current File handoff for both host types. */
export function readPluginSurfaceFileViewerHostPurpose(binding: Readonly<{
    openableContent?: PluginSurfaceOpenableContentBinding;
    openableWorkspaceFile?: PluginSurfaceOpenableWorkspaceFile;
}> | undefined): 'openableContentViewer' | undefined {
    return binding?.openableContent || binding?.openableWorkspaceFile ? 'openableContentViewer' : undefined;
}

function readMountedWorkspaceFileCheckout(input: Readonly<{
    target?: PluginUiHostApiSurfaceTargetV1;
    account?: ServerAccountScope;
    file?: PluginSurfaceOpenableWorkspaceFile;
    allowNestedRoot?: boolean;
}>) {
    const { file, account, target } = input;
    if (!file || !account || (target?.kind !== 'project' && target?.kind !== 'session')) return undefined;
    const project = target.kind === 'project' ? target : target.project;
    const checkout = project?.checkout;
    if (!project || !checkout) return undefined;
    const workspace = workspaceAddressFromRefV2(checkout);
    const fileTarget = file.target;
    if (workspace.kind === 'managed' || fileTarget.kind === 'managed'
        || workspace.machineId !== fileTarget.machineId
        || !areServerProfileIdentifiersEquivalent(workspace.serverId, account.serverId)
        || (fileTarget.serverId && !areServerProfileIdentifiersEquivalent(workspace.serverId, fileTarget.serverId))) return undefined;

    let path = file.path;
    if (normalizeWorkspaceRootPathV1(workspace.rootPath) !== normalizeWorkspaceRootPathV1(fileTarget.rootPath)) {
        if (!input.allowNestedRoot || !resolveWorkspaceSubpathV1(workspace.rootPath, fileTarget.rootPath).ok) return undefined;
        // A retained File Details root may be below the accepted checkout. Keep the
        // selected file's spelling when addressing it from the checkout.
        path = resolveMachineAbsolutePath({ rootPath: fileTarget.rootPath, requestPath: file.path, pathKind: 'workspace_entry' });
        if (!resolveWorkspaceSubpathV1(fileTarget.rootPath, path).ok) return undefined;
    }
    return { project, path,
        workspace: { serverId: workspace.serverId, workspaceId: workspace.workspaceId, machineId: workspace.machineId, rootPath: workspace.rootPath },
        accountId: account.accountId,
        installationId: target.installationId ?? project.installationId };
}

/** Path-selected viewers receive the exact checkout operand for their own admitted Actions. */
export function readMountedWorkspaceFileViewerLaunch(input: Parameters<typeof readMountedWorkspaceFileCheckout>[0]) {
    const selected = readMountedWorkspaceFileCheckout(input);
    if (!selected) return undefined;
    const { workspaceId, machineId } = selected.workspace;
    return Object.freeze({ workspaceFile: Object.freeze({ workspaceId, machineId, path: selected.path }) });
}

/** An opaque file viewer gets a checkout operand only when the person's code runs. */
export function readMountedOpaqueWorkspaceFileViewerLaunch(input: Readonly<{
    target?: PluginUiHostApiSurfaceTargetV1;
    account?: ServerAccountScope;
    binding: PluginSurfaceOpenableContentBinding;
    fileViewerPosition?: PluginUiJsonValueV1;
    pageCodeForeign: boolean;
}>) {
    const { target, account, binding, pageCodeForeign } = input;
    const toRead = { ...binding.ref, ref: binding.ref, readOnlySnapshot: true as const };
    if (pageCodeForeign) return Object.freeze(toRead);
    const checkout = readMountedWorkspaceFileViewerLaunch({ target, account, file: binding.workspaceFile, allowNestedRoot: true });
    const position: Readonly<Record<string, PluginUiJsonValueV1>> = input.fileViewerPosition === undefined ? {}
        : { fileViewerPosition: input.fileViewerPosition };
    if (checkout) return Object.freeze({ ...binding.ref, ref: binding.ref, ...checkout, ...position });
    return binding.withoutCheckout ? Object.freeze({ ...toRead, ...position }) : binding.ref;
}

/** Give the Workbench the file selected by the mounted Files view. */
export function readMountedDatabaseWorkbenchOpenableTarget(input: Readonly<{
    pluginId: string;
    target?: PluginUiHostApiSurfaceTargetV1;
    account?: ServerAccountScope;
    file?: PluginSurfaceOpenableWorkspaceFile;
    requiresManagedTarget?: true;
}>): Extract<DatabaseTargetV1, { kind: 'worktree' | 'session_file' }> | undefined {
    if (input.pluginId !== DATABASE_PLUGIN_ID_V1 || input.requiresManagedTarget) return undefined;
    const selected = readMountedWorkspaceFileCheckout({ ...input, allowNestedRoot: true });
    if (selected?.installationId) return {
        kind: 'worktree', accountId: selected.accountId, projectKey: selected.project.projectKey,
        installationId: selected.installationId, workspace: selected.workspace,
        source: { kind: 'sqlite_file', path: selected.path, readOnly: true },
    };
    const { target, account, file } = input;
    if (target?.kind !== 'session' || target.project || !account || !file || file.target.kind === 'managed'
        || (file.target.serverId && !areServerProfileIdentifiersEquivalent(account.serverId, file.target.serverId))) return undefined;
    const path = resolveMachineAbsolutePath({ rootPath: file.target.rootPath, requestPath: file.path, pathKind: 'workspace_entry' });
    if (!resolveWorkspaceSubpathV1(file.target.rootPath, path).ok) return undefined;
    return { kind: 'session_file', sessionId: target.sessionId, path };
}

const CANCELLED = Symbol('openable-content-cancelled');

type CancellableResult<T> = T | typeof CANCELLED;

function sameRef(left: OpenableContentRefV1, right: OpenableContentRefV1): boolean {
    return left.kind === right.kind && left.handle === right.handle;
}

function staleSurface(): PluginUiJsonValueV1 {
    return createPluginSurfaceHostApiError('stale_surface', ['plugin_surface_retired']);
}

function invalidPayload(reason: string): PluginUiJsonValueV1 {
    return createPluginSurfaceHostApiError('invalid_payload', [reason]);
}

function currentOrStale(isCurrent: (() => boolean) | undefined): PluginUiJsonValueV1 | null {
    return isCurrent?.() === false ? staleSurface() : null;
}

async function awaitCancellable<T>(
    promise: Promise<T>,
    signal: AbortSignal | undefined,
): Promise<CancellableResult<T>> {
    if (!signal) return await promise;
    if (signal.aborted) return CANCELLED;
    return await new Promise<CancellableResult<T>>((resolve, reject) => {
        const onAbort = () => {
            cleanup();
            resolve(CANCELLED);
        };
        const cleanup = () => signal.removeEventListener('abort', onAbort);
        signal.addEventListener('abort', onAbort, { once: true });
        void promise.then(
            (value) => {
                cleanup();
                resolve(value);
            },
            (error) => {
                cleanup();
                reject(error);
            },
        );
    });
}

function privateWorkspaceFileExtension(filePath: string): string | undefined {
    const basename = filePath.replaceAll('\\', '/').split('/').pop() ?? '';
    const dot = basename.lastIndexOf('.');
    if (dot <= 0 || dot === basename.length - 1) return undefined;
    return `.${basename.slice(dot + 1).toLowerCase()}`;
}

type OpenableContentKind = Readonly<{
    contentClass: 'text' | 'image' | 'binary';
    mimeType: string;
    extension?: string;
}>;

/**
 * How far content classification may read.
 *
 * The daemon transfer refuses a file larger than the ceiling it is given, so a
 * cheap prefix probe does not exist: a probe reads the whole file or nothing.
 * Use the public hard maximum so classification can admit every file an
 * explicit read may request. The default read budget belongs to each read,
 * not viewer selection. Above the hard maximum an undecided filename cannot
 * be classified within the openable-content contract.
 */
const CONTENT_CLASSIFICATION_PROBE_MAX_BYTES = HARD_OPENABLE_CONTENT_MAX_BYTES_V1;

/**
 * The canonical classifier supplies kind and MIME. Text candidates still need
 * the bounded UTF-8 probe before a plugin is promised text bytes.
 */
export function deriveWorkspaceFileOpenableContentKind(
    filePath: string, head?: Uint8Array, binaryContent?: boolean, mimeType?: string,
): OpenableContentKind {
    const normalizedPath = filePath.replaceAll('\\', '/');
    const viewer = resolveFileViewerKind({ path: normalizedPath, head, isBinaryContent: binaryContent, mimeType });
    const extension = privateWorkspaceFileExtension(normalizedPath);
    const withExtension = extension ? { extension } : {};
    if (viewer.kind === 'image' || viewer.kind === 'svg') {
        return { contentClass: 'image', mimeType: viewer.mimeType, ...withExtension };
    }
    if (!isTextReadableFileViewerKind(viewer.kind)) {
        return { contentClass: 'binary', mimeType: viewer.mimeType, ...withExtension };
    }
    return { contentClass: 'text', mimeType: viewer.mimeType, ...withExtension };
}

function decodeStrictUtf8(bytes: Uint8Array): string | null {
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
        return null;
    }
}

/**
 * The one content question this owner answers from bytes: are they the UTF-8
 * text a text viewer will be handed? Stat and read below both decide it here,
 * so metadata and delivered content cannot disagree, and `isBinaryContent`
 * stays the shared owner of the control-byte rule the built-in file viewer
 * already applies.
 */
function classifyOpenableContentBytes(bytes: Uint8Array): 'text' | 'binary' {
    const text = decodeStrictUtf8(bytes);
    if (text === null) return 'binary';
    return isBinaryContent(text) ? 'binary' : 'text';
}

function encodeOpenableContent(bytes: Uint8Array, kind: OpenableContentKind): OpenableContentBodyV1 {
    const text = kind.contentClass === 'text' ? decodeStrictUtf8(bytes) : null;
    return text !== null && !isBinaryContent(text)
        ? { kind: 'utf8', text }
        : { kind: 'base64', base64: encodeBase64(bytes, 'base64') };
}

function revisionFromBytes(bytes: Uint8Array): string {
    return revisionFromWorkspaceStat(bytes.byteLength, bytesToHex(sha256(bytes)));
}

type WorkspaceOpenableContentMetadata =
  | Readonly<{ status: 'ready'; sizeBytes: number; revision: string }>
  | Readonly<{ status: 'unavailable'; errorCode?: string; missing?: true }>
  | Readonly<{ status: 'unsupported' | 'cancelled' }>
  | Extract<OpenableContentStatResultV1, { status: 'tooLarge' }>;

/**
 * Host-owned metadata plus the canonical file-content digest. The digest is
 * opt-in at STAT_FILE so ordinary workspace browsing keeps its cheap path;
 * an over-limit stat has no readable revision. Within the limit this owner
 * requires the digest before issuing a readable revision.
 */
async function statWorkspaceFileMetadata(input: Readonly<{
    target: WorkspaceFileSystemTarget;
    filePath: string;
    signal?: AbortSignal;
}>): Promise<WorkspaceOpenableContentMetadata> {
    try {
        const result = await awaitCancellable(
            workspaceStatFile(input.target, input.filePath, {
                includeContentHash: true,
                ...(input.signal ? { signal: input.signal } : {}),
            }),
            input.signal,
        );
        if (result === CANCELLED) return { status: 'cancelled' };
        if (!result.success) return { status: 'unavailable', ...(result.errorCode ? { errorCode: result.errorCode } : {}) };
        if (!result.exists) return { status: 'unavailable', missing: true };
        if (result.kind !== 'file') return { status: 'unsupported' };
        if (
            typeof result.sizeBytes !== 'number'
            || !Number.isFinite(result.sizeBytes)
            || result.sizeBytes < 0
            || typeof result.modifiedMs !== 'number'
            || !Number.isFinite(result.modifiedMs)
            || result.modifiedMs < 0
        ) {
            return { status: 'unavailable' };
        }

        const sizeBytes = Math.floor(result.sizeBytes);
        if (sizeBytes > HARD_OPENABLE_CONTENT_MAX_BYTES_V1) return { status: 'tooLarge', sizeBytes };
        const contentHash = typeof result.contentHash === 'string'
            && /^[0-9a-f]{64}$/iu.test(result.contentHash)
            ? result.contentHash.toLowerCase()
            : null;
        if (contentHash === null) return { status: 'unsupported' };
        return {
            status: 'ready',
            sizeBytes,
            revision: revisionFromWorkspaceStat(sizeBytes, contentHash),
        };
    } catch (error) {
        if (input.signal?.aborted) return { status: 'cancelled' };
        const errorCode = readTransferFailureCode(error);
        return { status: 'unavailable', ...(errorCode ? { errorCode } : {}) };
    }
}

/** One classification, bound to the exact revision whose bytes produced it. */
type OpenableContentClassificationMemo = {
    current: Readonly<{ revision: string; kind: OpenableContentKind }> | null;
};

async function classifyWorkspaceOpenableContent(input: Readonly<{
    target: WorkspaceFileSystemTarget;
    filePath: string;
    sizeBytes: number;
    revision: string;
    memo: OpenableContentClassificationMemo;
    signal?: AbortSignal;
}>): Promise<OpenableContentKind | null> {
    const derived = deriveWorkspaceFileOpenableContentKind(input.filePath);
    // An empty file is valid UTF-8, so it needs no probe to be called text.
    if (derived.contentClass !== 'text' || input.sizeBytes === 0) return derived;
    const memo = input.memo.current;
    if (memo && memo.revision === input.revision) return memo.kind;
    if (input.sizeBytes > CONTENT_CLASSIFICATION_PROBE_MAX_BYTES) return null;

    const probe = await awaitCancellable(
        workspaceReadFile(input.target, input.filePath, {
            maxBytes: CONTENT_CLASSIFICATION_PROBE_MAX_BYTES,
            knownSizeBytes: input.sizeBytes,
            ...(input.signal ? { signal: input.signal } : {}),
        }),
        input.signal,
    );
    // A failed, cancelled or raced probe is deliberately not memoized: the
    // filename answer stands for this call and the next stat probes again.
    if (probe === CANCELLED || !probe.success) return derived;
    const bytes = decodeBase64(probe.content, 'base64');
    if (bytes.byteLength !== input.sizeBytes) return derived;
    // The stat digest and probe bytes must describe one exact snapshot. A
    // same-size ABA during this classification is not safe to memoize.
    if (revisionFromBytes(bytes) !== input.revision) return null;

    const sniffed = deriveWorkspaceFileOpenableContentKind(input.filePath, bytes);
    const kind = sniffed.contentClass === 'text' && classifyOpenableContentBytes(bytes) === 'binary'
        ? deriveWorkspaceFileOpenableContentKind(input.filePath, bytes, true)
        : sniffed;
    input.memo.current = Object.freeze({ revision: input.revision, kind });
    return kind;
}

async function statWorkspaceOpenableContent(input: Readonly<{
    target: WorkspaceFileSystemTarget;
    filePath: string;
    memo: OpenableContentClassificationMemo;
    signal?: AbortSignal;
}>): Promise<OpenableContentStatResultV1> {
    const metadata = await statWorkspaceFileMetadata({
        target: input.target,
        filePath: input.filePath,
        ...(input.signal ? { signal: input.signal } : {}),
    });
    if (metadata.status === 'unavailable') return { status: 'unavailable', ...(metadata.errorCode ? { errorCode: metadata.errorCode } : {}) };
    if (metadata.status !== 'ready') return metadata;
    const kind = await classifyWorkspaceOpenableContent({
        target: input.target,
        filePath: input.filePath,
        sizeBytes: metadata.sizeBytes,
        revision: metadata.revision,
        memo: input.memo,
        ...(input.signal ? { signal: input.signal } : {}),
    });
    if (input.signal?.aborted) return { status: 'cancelled' };
    if (kind === null) return { status: 'unsupported' };
    return {
        status: 'ready',
        ...kind,
        sizeBytes: metadata.sizeBytes,
        revision: metadata.revision,
    };
}

function validatedStatResult(value: unknown): OpenableContentStatResultV1 {
    const parsed = OpenableContentStatResultV1Schema.safeParse(value);
    return parsed.success ? parsed.data : { status: 'unavailable' };
}

function validatedReadResult(value: unknown): OpenableContentReadResultV1 {
    const parsed = OpenableContentReadResultV1Schema.safeParse(value);
    return parsed.success ? parsed.data : { status: 'unavailable' };
}

type SavedCopy = Readonly<{ name: string; topFolder?: true }>;

type WorkspaceSaveRecovery = Readonly<{
    as: OpenableContentSaveRequestV1['as'];
    copyNameSuffix?: Extract<OpenableContentSaveRequestV1, { as: 'copy' }>['copyNameSuffix'];
    path: string;
    copied?: SavedCopy;
    expectedRevision: OpenableContentSaveRequestV1['expectedRevision'];
    original: string | null;
    prepared: string;
    continuation: TransferFinalizeRecoveryContinuation<WorkspaceFileUploadFinalizeResponse>;
}>;

function openableSaveRefusal(errorCode?: string | null, approvalArtifactId?: string): OpenableContentSaveResultV1 {
    return {
        status: 'refused',
        ...(errorCode ? { errorCode } : {}),
        ...(approvalArtifactId ? { approvalArtifactId } : {}),
    };
}

/** What a page is told about a refused save: the App's own reason, so the page can say why. */
function saveRefusalForPage(result: OpenableContentSaveResultV1): OpenableContentSaveResultV1 {
    if (result.status !== 'refused' || result.approvalArtifactId) return result;
    switch (classifyTransferFailure(result)) {
        case 'unreachable': case 'carrierUnavailable': case 'carrierInterrupted': case 'targetUnavailable':
            return { status: 'unavailable' };
        case 'permission':
            return { status: 'refused', errorCode: 'permission_denied' };
        default:
            return result;
    }
}

function appendOpenableCopySuffix(name: string, suffix: string): string {
    const dot = name.lastIndexOf('.');
    return dot > 0 ? `${name.slice(0, dot)}${suffix}${name.slice(dot)}` : `${name}${suffix}`;
}

export function readWorkspaceOpenableContentRevisionSha256(revision: string): string | undefined {
    return parseWorkspaceFileRevision(revision)?.sha256;
}

function createWorkspaceOpenableContentSave(input: Readonly<{
    target: WorkspaceFileSystemTarget;
    filePath: string;
    accountId?: string;
}>): NonNullable<PluginSurfaceOpenableContentBinding['save']> {
    const { target, filePath, accountId } = input;
    let pending: WorkspaceSaveRecovery | undefined;

    function saved(sizeBytes: number, hash: string, copied?: SavedCopy): OpenableContentSaveResultV1 {
        return { status: 'saved', revision: revisionFromWorkspaceStat(sizeBytes, hash), ...copied };
    }

    async function compareAfterFinalize(
        path: string,
        original: string | null,
        prepared: string,
        continuation: WorkspaceSaveRecovery['continuation'] | undefined,
        signal: AbortSignal | undefined,
        copied?: SavedCopy,
    ): Promise<OpenableContentSaveResultV1> {
        const observed = await statWorkspaceFileMetadata({ target, filePath: path, signal });
        if (observed.status === 'ready' && observed.revision === prepared) {
            return { status: 'saved', revision: observed.revision, ...copied };
        }
        const current = observed.status === 'ready' ? observed.revision
            : observed.status === 'unavailable' && observed.missing ? null : undefined;
        if (observed.status === 'tooLarge' || (current !== undefined && current !== original)) {
            return { status: 'changed' };
        }
        return current === original
            ? { status: 'unconfirmed', current: 'original', canApplyAgain: continuation?.isActionable() === true }
            : { status: 'unconfirmed', current: 'unknown', canApplyAgain: false };
    }

    return async (request, options) => {
        const signal = options?.signal;
        try {
            const bytes = decodeBase64(request.base64, 'base64');
            const prepared = revisionFromBytes(bytes);
            const copyNameSuffix = request.as === 'copy' ? request.copyNameSuffix : undefined;
            if (pending?.prepared === prepared && pending.as === request.as && pending.copyNameSuffix === copyNameSuffix
                && pending.expectedRevision === request.expectedRevision) {
                const attempt = pending;
                const observed = await compareAfterFinalize(attempt.path, attempt.original, prepared, attempt.continuation, signal, attempt.copied);
                if (signal?.aborted) return { status: 'cancelled' };
                if (observed.status !== 'unconfirmed' || !observed.canApplyAgain) return observed;
                const result = await attempt.continuation.invoke('retry_finalize', signal);
                if (result.status === 'finalized' && result.response.success) {
                    if (pending === attempt) pending = undefined;
                    return saved(bytes.byteLength, result.response.sha256, attempt.copied);
                }
                if (result.status === 'unavailable' && result.errorCode) {
                    if (pending === attempt) pending = undefined;
                    return isFilesystemWriteGuardErrorCode(result.errorCode)
                        ? { status: 'changed' } : openableSaveRefusal(result.errorCode);
                }
                return await compareAfterFinalize(attempt.path, attempt.original, prepared, attempt.continuation, signal, attempt.copied);
            }

            const original = request.as === 'replace' ? request.expectedRevision : null;
            const expectedHash = original === null ? null : readWorkspaceOpenableContentRevisionSha256(original);
            if (expectedHash === undefined) return { status: 'changed' };
            const separator = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
            let folder = filePath.slice(0, separator + 1);
            let topFolder = false;
            const basename = filePath.slice(separator + 1);
            for (let copy = 1; ; copy += 1) {
                const suffix = copyNameSuffix
                    ? `${copy === 1 ? '' : ` (${copy})`}${copyNameSuffix}`
                    : ` (copy${copy === 1 ? '' : ` ${copy}`})`;
                const name = original === null ? appendOpenableCopySuffix(basename, suffix) : undefined;
                const path = name === undefined ? filePath : folder + name;
                const copied: SavedCopy | undefined = name === undefined ? undefined : { name, ...(topFolder ? { topFolder } : {}) };
                let recovery: WorkspaceSaveRecovery['continuation'] | undefined;
                const written = await workspaceWriteFile(target, path, bytes, expectedHash, {
                    signal,
                    accountId,
                    onFinalizeRecovery: continuation => { recovery = continuation; },
                });
                if (written.success) return saved(bytes.byteLength, written.hash, copied);
                if (name !== undefined && written.errorCode === 'expected_file_absent') continue;
                if (written.kind === 'conflict') return { status: 'changed' };
                // A copy beside a file in a read-only folder can't be written: it goes to the top folder instead.
                if (name !== undefined && folder && !/^([\\/~]|[A-Za-z]:)/.test(folder) && classifyTransferFailure(written) === 'permission') {
                    folder = '';
                    topFolder = true;
                    copy = 0;
                    continue;
                }
                // A write that timed out or lost its connection may be on disk; every other failure proves it is not.
                const failureReason = classifyTransferFailure(written);
                const mayBeWritten = failureReason === 'unconfirmed' || failureReason === 'carrierInterrupted'
                    || written.errorCode === MACHINE_RPC_TIMEOUT_ERROR_CODE;
                if (!recovery && !mayBeWritten) {
                    return written.kind === 'unreachable' ? { status: 'unavailable' }
                        : openableSaveRefusal(written.errorCode, written.approvalArtifactId);
                }
                const result = await compareAfterFinalize(path, original, prepared, recovery, signal, copied);
                if (recovery && result.status === 'unconfirmed' && result.canApplyAgain) {
                    pending?.continuation.releaseLocalScope?.();
                    pending = { as: request.as, copyNameSuffix, expectedRevision: request.expectedRevision, path, copied, original, prepared, continuation: recovery };
                } else {
                    recovery?.releaseLocalScope?.();
                }
                return result;
            }
        } catch (error) {
            return signal?.aborted ? { status: 'cancelled' } : openableSaveRefusal(readTransferFailureCode(error));
        }
    };
}

/**
 * Creates an opaque, mount-bound workspace-file binding. The opaque reference
 * is intentionally only returned to the UI selection/presentation owner; its
 * private target/path closure is consumed solely by the host handlers below.
 */
export function createWorkspaceFileOpenableContentBinding(input: Readonly<{
    target: WorkspaceFileSystemTarget;
    filePath: string;
    writable?: boolean;
    accountId?: string;
    retainOpenedEdition?: boolean;
}>): PluginSurfaceOpenableContentBinding {
    const filePath = input.filePath;
    if (!filePath.trim()) {
        throw new Error('Workspace openable content requires a non-empty workspace file path.');
    }
    const ref = OpenableContentRefV1Schema.parse({
        kind: 'workspaceFile',
        handle: `workspaceFile_${randomUUID()}`,
    });
    // One slot, holding one revision's classification. A later revision
    // replaces it rather than accumulating, so this binding never describes an
    // edit it has not read.
    const classification: OpenableContentClassificationMemo = { current: null };
    let knownSizeBytes: number | null = null;
    const sizeListeners = new Set<() => void>();
    const publishSize = (sizeBytes: number) => {
        if (knownSizeBytes === sizeBytes) return;
        knownSizeBytes = sizeBytes;
        for (const listener of sizeListeners) listener();
    };
    let openedEdition: OpenedWorkspaceFileEdition | null = null;
    const editionListeners = new Set<() => void>();
    const publishOpenedEdition = (next: OpenedWorkspaceFileEdition) => {
        openedEdition = next;
        for (const listener of editionListeners) listener();
    };
    const holdOpenedEdition = (bytes: Uint8Array, digest: string, mimeType: string,
        pictureInspection?: Pick<OpenedWorkspaceFileEdition, 'pictureInspectionSettled' | 'previousPictureMayRemain'>): void => {
        if (!input.retainOpenedEdition || openedEdition?.sha256 === digest) return;
        publishOpenedEdition({ bytes, sha256: digest, mimeType, ...pictureInspection });
    };

    const stat = async (options?: PluginSurfaceHostApiRequestOptions): Promise<OpenableContentStatResultV1> => {
        const result = await statWorkspaceOpenableContent({
            target: input.target,
            filePath,
            memo: classification,
            ...(options?.signal ? { signal: options.signal } : {}),
        });
        if (!options?.signal?.aborted && (result.status === 'ready' || result.status === 'tooLarge')) publishSize(result.sizeBytes);
        return result;
    };

    const read = async (
        request: OpenableContentReadRequestV1,
        options?: PluginSurfaceHostApiRequestOptions,
    ): Promise<OpenableContentReadResultV1> => {
        const signal = options?.signal;
        if (signal?.aborted) return { status: 'cancelled' };
        const expected = parseWorkspaceFileRevision(request.expectedRevision);
        if (!expected) return { status: 'changed' };
        if (expected.sizeBytes > request.maxBytes) {
            return { status: 'tooLarge', sizeBytes: expected.sizeBytes };
        }

        try {
            const readResult = await awaitCancellable(
                workspaceReadFile(input.target, filePath, {
                    maxBytes: request.maxBytes,
                    knownSizeBytes: expected.sizeBytes,
                    ...(signal ? { signal } : {}),
                }),
                signal,
            );
            if (readResult === CANCELLED || signal?.aborted) return { status: 'cancelled' };
            if (!readResult.success) {
                return { status: 'unavailable', ...(readResult.errorCode ? { errorCode: readResult.errorCode } : {}) };
            }

            const bytes = decodeBase64(readResult.content, 'base64');
            if (bytes.byteLength !== expected.sizeBytes) return { status: 'changed' };
            const digest = bytesToHex(sha256(bytes));
            if (digest !== expected.sha256) return { status: 'changed' };

            // The bytes in hand are the authority, and they are classified by
            // the same rule the stat metadata used. A file the filename could
            // not decide is therefore delivered as the text or binary it
            // actually is, instead of being refused as `unsupported` because a
            // filename promised text.
            const derived = deriveWorkspaceFileOpenableContentKind(filePath, bytes);
            const content = encodeOpenableContent(bytes, derived);
            if (signal?.aborted) return { status: 'cancelled' };
            holdOpenedEdition(bytes, digest, derived.mimeType);
            publishSize(bytes.byteLength);
            return {
                status: 'ready',
                content,
                revision: request.expectedRevision,
            };
        } catch (error) {
            if (signal?.aborted) return { status: 'cancelled' };
            const errorCode = readTransferFailureCode(error);
            return { status: 'unavailable', ...(errorCode ? { errorCode } : {}) };
        }
    };

    const writeFile = createWorkspaceOpenableContentSave(input);
    const save: typeof writeFile = async (request, options) => {
        const before = openedEdition;
        const result = await writeFile(request, options);
        // The page keeps showing what it saved without reading it again.
        if (request.as === 'replace' && result.status === 'saved') {
            const bytes = decodeBase64(request.base64, 'base64');
            const digest = bytesToHex(sha256(bytes));
            const pictureInspection = before?.pictureInspectionSettled
                && before.sha256 === readWorkspaceOpenableContentRevisionSha256(request.expectedRevision)
                ? { pictureInspectionSettled: true as const, ...readArtifactBodyEditionFactsV1(before) } : undefined;
            holdOpenedEdition(bytes, digest, deriveWorkspaceFileOpenableContentKind(filePath, bytes).mimeType, pictureInspection);
            publishSize(bytes.byteLength);
        }
        return result;
    };

    const target = input.target;
    const serverId = target.kind === 'managed' ? undefined : target.serverId;
    const watch = target.kind !== 'managed' && serverId
        ? (listener: () => void) => followMachineScmWorkspaceChanges(target.machineId, {
            serverId, directory: target.rootPath, onChange: listener,
        }) : undefined;
    return Object.freeze({
        ref,
        workspaceFile: Object.freeze({ target: input.target, path: filePath }),
        knownSize: {
            read: () => knownSizeBytes,
            subscribe: (listener: () => void) => {
                sizeListeners.add(listener);
                return () => { sizeListeners.delete(listener); };
            },
        },
        stat,
        read,
        ...(watch ? { watch } : {}),
        ...(input.retainOpenedEdition ? {
            readOpenedEdition: () => openedEdition,
            watchOpenedEdition: (listener: () => void) => {
                editionListeners.add(listener);
                return () => { editionListeners.delete(listener); };
            },
            recordOpenedPictureNotice: (digest: string, inspection: ArtifactBodyEditionFactsV1) => {
                if (openedEdition?.sha256 !== digest) return;
                const { bytes, sha256, mimeType } = openedEdition;
                publishOpenedEdition({ bytes, sha256, mimeType, pictureInspectionSettled: true,
                    ...readArtifactBodyEditionFactsV1(inspection) });
            },
        } : {}),
        ...(input.writable === false ? {} : { save }),
    });
}

type ArtifactOpenableContentEdition = Readonly<ArtifactBodyEditionFactsV1 & {
    revision: ArtifactRevisionV1;
    reference: ArtifactBlobReferenceV1;
    name: string | null | undefined;
    savedBy?: ArtifactSavedByV1;
}>;

export function createArtifactOpenableContentSave(input: Readonly<ArtifactBodyEditionFactsV1 & {
    artifactId: string;
    revision: ArtifactRevisionV1;
    reference: ArtifactBlobReferenceV1;
    name: string;
    account: LazyActionAccountContext | ServerAccountScope;
    executor?: typeof executeDefaultActionInCapturedAccount;
    exposeLatest: (edition: ArtifactOpenableContentEdition) => OpenableContentRefV1;
}>): NonNullable<PluginSurfaceOpenableContentBinding['save']> {
    const { artifactId, revision: opened, reference, name } = input;
    const openedRevision = artifactOpenableContentRevision(opened.bodyVersion, reference.sha256);
    type Artifact = Awaited<ReturnType<LazyActionAccountContext['readArtifact']>>;
    function editionFrom(artifact: Artifact, accountId: string): ArtifactOpenableContentEdition | undefined {
        if (!artifact || artifact.bodyVersion === undefined) return;
        const blob = ArtifactBlobReferenceV1Schema.safeParse(artifact.body);
        if (blob.success) return {
            revision: { headerVersion: artifact.headerVersion, bodyVersion: artifact.bodyVersion },
            reference: blob.data,
            name: artifact.title,
            savedBy: readArtifactSavedByV1(artifact, { accountId, accountMode: undefined }),
            ...readArtifactBodyEditionFactsV1(artifact.provenance),
        };
    }
    function isOpened(edition: ArtifactOpenableContentEdition): boolean {
        return edition.revision.headerVersion === opened.headerVersion && edition.revision.bodyVersion === opened.bodyVersion;
    }
    function savedEdition(edition: ArtifactOpenableContentEdition): OpenableContentSaveResultV1 {
        return { status: 'saved', revision: artifactOpenableContentRevision(edition.revision.bodyVersion, edition.reference.sha256),
            latest: input.exposeLatest(edition) };
    }

    const saveInAccount = async (account: LazyActionAccountContext, request: OpenableContentSaveRequestV1,
        options?: OpenableContentSaveOptions): Promise<OpenableContentSaveResultV1> => {
        const signal = options?.signal;
        async function changed(edition: ArtifactOpenableContentEdition | undefined): Promise<OpenableContentSaveResultV1> {
            if (!edition) return { status: 'changed' };
            const latest = input.exposeLatest(edition);
            if (edition.revision.bodyVersion === opened.bodyVersion || edition.savedBy?.kind !== 'person') {
                return { status: 'changed', latest };
            }
            const history = await account.listArtifactRevisions({ artifactId, projection: 'headers' }, signal).catch(() => undefined);
            const writer = history?.historyWriters?.find(row => row.bodyVersion === edition.revision.bodyVersion);
            const author = readArtifactHistoryAuthorV1(writer, { provenance: { savedBy: edition.savedBy } });
            return { status: 'changed', latest, ...(author.kind === 'member' && author.name ? { by: author.name } : {}) };
        }

        const read = (id: string) => account.readArtifact(id, { fresh: true, prepareRecipientKeys: false, signal });
        let artifact: Artifact;
        let execute: typeof executeDefaultActionInCapturedAccount;
        try {
            artifact = await read(artifactId);
            execute = input.executor ?? (await import('@/sync/ops/actions/defaultActionExecutor')).executeDefaultActionInCapturedAccount;
        } catch (error) {
            return signal?.aborted ? { status: 'cancelled' } : openableSaveRefusal(readActionErrorCodeV1(error) ?? readTransferFailureCode(error));
        }
        if (!artifact) return openableSaveRefusal('not_found');
        if (!artifact.isDecrypted || !artifact.rawHeader || artifact.bodyVersion === undefined) return { status: 'unavailable' };

        const bytes = decodeBase64(request.base64, 'base64');
        const preparedHash = hashArtifactBinaryContent(bytes);
        const copy = request.as === 'copy';
        const destination = copy ? randomUUID() : artifactId;
        const copyName = copy ? appendOpenableCopySuffix(name, request.copyNameSuffix ?? ' copy') : undefined;
        const savedCopy = (bodyVersion: number): OpenableContentSaveResultV1 => {
            options?.onArtifactCopy?.(destination);
            return { status: 'saved', revision: artifactOpenableContentRevision(bodyVersion, preparedHash), name: copyName };
        };
        const current = editionFrom(artifact, account.accountId);
        if (!copy) {
            if (request.expectedRevision !== openedRevision || !current || !isOpened(current)) return changed(current);
        }

        const readDestinationEdition = async () => editionFrom(await read(destination), account.accountId);
        const unconfirmed = (current: 'original' | 'unknown'): OpenableContentSaveResultV1 =>
            ({ status: 'unconfirmed', current, canApplyAgain: false });
        const reconcile = async (): Promise<OpenableContentSaveResultV1> => {
            try {
                const observed = await read(destination);
                const edition = editionFrom(observed, account.accountId);
                if (!edition) return unconfirmed(copy && !observed ? 'original' : 'unknown');
                if (copy && edition.reference.sha256 === preparedHash) return savedCopy(edition.revision.bodyVersion);
                if (copy) return unconfirmed('unknown');
                if (isOpened(edition)) return unconfirmed('original');
                const author = observed && readArtifactRevisionDisplayAuthorV1(observed);
                if (edition.revision.bodyVersion === opened.bodyVersion + 1
                    && edition.reference.sha256 === preparedHash
                    && (!author || (author.kind === 'person' && author.accountId === account.accountId))) {
                    return savedEdition(edition);
                }
                return await changed(edition);
            } catch {
                return unconfirmed('unknown');
            }
        };
        const actionId = copy ? ARTIFACT_CREATE_ACTION_ID_V1 : ARTIFACT_UPDATE_ACTION_ID_V1;
        const uploadHandle = randomUUID();
        const facts = readArtifactBodyEditionFactsV1(input);
        let committed: ArtifactOpenableContentEdition | undefined;
        try {
            const result = await execute(account, actionId, {
                artifactId: destination,
                header: copyName === undefined ? artifact.rawHeader : { ...artifact.rawHeader, title: copyName },
                uploadHandle,
                ...(copy ? {} : { expectedRevision: opened }),
            }, {
                surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                expectedAccountId: account.accountId, signal,
                artifactBinaryTransfer: {
                    consume: subject => subject.artifactId === destination && subject.uploadHandle === uploadHandle ? {
                        bytes, mime: reference.mime, ...facts,
                        ...(copy ? {} : { committed: edition => { committed = { ...edition, name, ...facts }; } }),
                    } : undefined,
                },
            });
            if (!result.ok) {
                // This guarded upload has no inner retry. A version mismatch is a refusal of this attempt.
                if (!copy && result.errorCode === 'version_mismatch') {
                    return await changed(await readDestinationEdition().catch(() => undefined));
                }
                if (result.effectAttempted === false) return openableSaveRefusal(result.errorCode);
                return isActionOutcomeUnknownErrorCodeV1(result.errorCode) ? await reconcile() : openableSaveRefusal(result.errorCode);
            }
            const approval = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result);
            if (approval.success) return openableSaveRefusal('approval_required', approval.data.artifactId);
            const saved = ArtifactActionOutputSchemasV1[actionId].safeParse(result.result);
            if (!saved.success) return { status: 'unavailable' };
            if (!copy) return committed ? savedEdition(committed) : unconfirmed('unknown');
            return savedCopy(saved.data.revision.bodyVersion);
        } catch (error) {
            if (signal?.aborted) return { status: 'cancelled' };
            const code = readActionErrorCodeV1(error) ?? readTransferFailureCode(error);
            return isActionOutcomeUnknownErrorCodeV1(code) ? await reconcile() : openableSaveRefusal(code);
        }
    };
    return async (request, options) => {
        if ('readArtifact' in input.account) return saveInAccount(input.account, request, options);
        const scope = input.account;
        try {
            const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
            const account = await captureLazyActionAccountContext(scope.serverId, options?.signal, undefined, scope);
            try {
                return await saveInAccount(account, request, options);
            } finally {
                account.dispose();
            }
        } catch (error) {
            return options?.signal?.aborted ? { status: 'cancelled' } : openableSaveRefusal(readActionErrorCodeV1(error));
        }
    };
}

export function createArtifactOpenableContentRef(): OpenableContentRefV1 {
    return OpenableContentRefV1Schema.parse({ kind: 'artifact', handle: `artifact_${randomUUID()}` });
}

/** Exactly one version. */
function createPinnedArtifactOpenableContentBinding(input: Readonly<{
    ref: OpenableContentRefV1;
    artifactId: string;
    bodyVersion: number;
    name: string;
    reference: ArtifactBlobReferenceV1;
    initialBytes?: Uint8Array;
    readBytes: (artifactId: string, reference: ArtifactBlobReferenceV1, signal?: AbortSignal) => Promise<Uint8Array>;
    signal?: AbortSignal;
}>): OpenableContentEditionBinding {
    const { ref, artifactId, bodyVersion, reference, signal } = input;
    const metadata = deriveWorkspaceFileOpenableContentKind(input.name, undefined, true, reference.mime);
    type Snapshot = Readonly<{ status: 'opened'; bytes: Uint8Array; stat: Extract<OpenableContentStatResultV1, { status: 'ready' }> }>
        | Exclude<OpenableContentStatResultV1, { status: 'ready' }>;
    let opened: Promise<Snapshot> | undefined;

    async function open(): Promise<Snapshot> {
        try {
            signal?.throwIfAborted();
            if (reference.sizeBytes > HARD_OPENABLE_CONTENT_MAX_BYTES_V1) {
                return { status: 'tooLarge', sizeBytes: reference.sizeBytes };
            }
            const bytes = input.initialBytes ?? await input.readBytes(artifactId, reference, signal);
            signal?.throwIfAborted();
            if (bytes.byteLength > HARD_OPENABLE_CONTENT_MAX_BYTES_V1) {
                return { status: 'tooLarge', sizeBytes: bytes.byteLength };
            }
            return { status: 'opened', bytes, stat: { status: 'ready', ...metadata, sizeBytes: bytes.byteLength,
                revision: artifactOpenableContentRevision(bodyVersion, hashArtifactBinaryContent(bytes)) } };
        } catch (error) {
            if (signal?.aborted) return { status: 'cancelled' };
            // A failed read isn't kept: Try again asks the Home again.
            opened = undefined;
            const errorCode = readActionErrorCodeV1(error);
            return { status: 'unavailable', ...(errorCode ? { errorCode } : {}) };
        }
    }

    async function snapshot(options?: PluginSurfaceHostApiRequestOptions): Promise<Snapshot> {
        if (signal?.aborted || options?.signal?.aborted) return { status: 'cancelled' };
        const result = await awaitCancellable(opened ??= open(), options?.signal);
        return result === CANCELLED || signal?.aborted ? { status: 'cancelled' } : result;
    }

    return Object.freeze({
        ref,
        stat: async options => {
            const result = await snapshot(options);
            return result.status === 'opened' ? result.stat : result;
        },
        read: async (request, options) => {
            if (!sameRef(request.ref, ref)) return { status: 'unsupported' };
            const result = await snapshot(options);
            if (result.status !== 'opened') return result;
            const { stat, bytes } = result;
            if (stat.revision !== request.expectedRevision) return { status: 'changed' };
            if (stat.sizeBytes > request.maxBytes) return { status: 'tooLarge', sizeBytes: stat.sizeBytes };
            return { status: 'ready', content: encodeOpenableContent(bytes, stat), revision: stat.revision };
        },
    } satisfies OpenableContentEditionBinding);
}

/** One version of a Document as the App read it. */
export type ArtifactOpenableContentFollowedEdition = ArtifactOpenableContentEdition & Readonly<{ initialBytes?: Uint8Array; officeWordReview?: unknown }>;

export type ArtifactOpenableContentBinding = PluginSurfaceOpenableContentBinding & Readonly<{
    /**
     * The App read a later version of this same Document: the page watching this ref is told and opens it in place.
     * False when no page watches, so the later version needs a page of its own.
     */
    follow: (edition: ArtifactOpenableContentFollowedEdition) => boolean;
    /** Answers which change the newest version carries, for a page that compares it with the one before. */
    reviewRef?: OpenableContentRefV1;
}>;

/**
 * One Document under one ref. It answers with the newest version this App knows: what the App follows, and what the
 * page's own save stored or met. A page that is never told of a later version keeps the one it was mounted with.
 */
export function createArtifactOpenableContentBinding(input: Omit<Parameters<typeof createPinnedArtifactOpenableContentBinding>[0], 'save' | 'ref'> & Readonly<ArtifactBodyEditionFactsV1 & {
    save?: Pick<Parameters<typeof createArtifactOpenableContentSave>[0], 'revision' | 'account' | 'executor'>;
}>): ArtifactOpenableContentBinding {
    const { save, ...pinned } = input;
    const ref = createArtifactOpenableContentRef();
    const listeners = new Set<() => void>();
    const open = ({ revision, reference, name, initialBytes }: ArtifactOpenableContentFollowedEdition) => createPinnedArtifactOpenableContentBinding({
        ...pinned, ref, bodyVersion: revision.bodyVersion, name: name ?? pinned.name, reference, initialBytes,
    });
    /** A save goes out from the version its words were typed on, so a later one is met and never written over. */
    const saves: Array<Readonly<{ openedRevision: string; write: NonNullable<OpenableContentEditionBinding['save']> }>> = [];
    const acceptSaves = (edition: ArtifactOpenableContentEdition) => {
        if (!save) return;
        const { revision, reference } = edition;
        saves.unshift({ openedRevision: artifactOpenableContentRevision(revision.bodyVersion, reference.sha256), write: createArtifactOpenableContentSave({
            ...save, artifactId: pinned.artifactId, revision, reference, name: edition.name ?? pinned.name,
            ...readArtifactBodyEditionFactsV1(edition),
            exposeLatest: latest => { follow(latest); return ref; },
        }) });
    };
    const first: ArtifactOpenableContentFollowedEdition = {
        revision: save?.revision ?? { headerVersion: 0, bodyVersion: pinned.bodyVersion }, reference: pinned.reference, name: pinned.name,
        initialBytes: pinned.initialBytes, ...readArtifactBodyEditionFactsV1(pinned),
    };
    let newest = { revision: first.revision, content: open(first) };
    acceptSaves(first);

    function follow(edition: ArtifactOpenableContentFollowedEdition): boolean {
        const { revision } = edition;
        const sameBody = revision.bodyVersion === newest.revision.bodyVersion;
        if (pinned.signal?.aborted || revision.bodyVersion < newest.revision.bodyVersion
            || (sameBody && revision.headerVersion <= newest.revision.headerVersion)) return true;
        newest = { revision, content: sameBody ? newest.content : open(edition) };
        acceptSaves(edition);
        if (sameBody) return true;
        for (const listener of listeners) listener();
        return listeners.size > 0;
    }

    return Object.freeze({
        ref,
        stat: async options => {
            for (;;) {
                const { content } = newest;
                const result = await content.stat(options);
                // An answer about a version that is no longer the newest is asked again.
                if (content === newest.content) return result;
            }
        },
        read: (request, options) => newest.content.read(request, options),
        ...(save ? { save: (request, options) =>
            (saves.find(({ openedRevision }) => openedRevision === request.expectedRevision) ?? saves[0]!).write(request, options) } : {}),
        watch: listener => {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        follow,
    } satisfies ArtifactOpenableContentBinding);
}

/**
 * Host-adapter parser for the public Openable methods. The selected
 * binding is the authority for its exact reference, including the Artifact
 * body version when mounted from a kept result.
 */
export function createPluginSurfaceOpenableContentHandlers(input: Readonly<{
    binding: PluginSurfaceOpenableContentBinding;
    isCurrent?: () => boolean;
}>): Pick<PluginSurfaceHostApiHandlers, 'statOpenableContent' | 'readOpenableContent' | 'saveOpenableContent' | 'watchOpenableContent'> {
    const { save, watch } = input.binding;
    const resolveEdition = input.binding.resolveEdition ?? ((ref: OpenableContentRefV1) =>
        sameRef(ref, input.binding.ref) ? input.binding : undefined);
    return {
        ...(watch ? { watchOpenableContent: async (request, options) => {
            const stale = currentOrStale(input.isCurrent);
            if (stale) return stale;
            const parsed = OpenableContentStatRequestV1Schema.safeParse(request.payload);
            const subscription = options?.openableContentSubscription;
            if (!parsed.success || !subscription || !sameRef(parsed.data.ref, input.binding.ref)) {
                return invalidPayload('plugin_surface_openable_content_ref_invalid');
            }
            subscription.retain(watch(() => {
                if (input.isCurrent?.() !== false) subscription.publish();
            }));
            return null;
        } } satisfies Pick<PluginSurfaceHostApiHandlers, 'watchOpenableContent'> : {}),
        ...(save ? {
            saveOpenableContent: async (request, options): Promise<PluginUiJsonValueV1> => {
                const stale = currentOrStale(input.isCurrent);
                if (stale) return stale;
                const parsed = OpenableContentSaveRequestV1Schema.safeParse(request.payload);
                if (!parsed.success) return invalidPayload('plugin_surface_openable_content_save_invalid');
                const edition = resolveEdition(parsed.data.ref);
                if (!edition?.save) return { status: 'unsupported' };

                const result = OpenableContentSaveResultV1Schema.safeParse(await edition.save(parsed.data, options));
                return currentOrStale(input.isCurrent) ?? (result.success ? saveRefusalForPage(result.data) : { status: 'unavailable' });
            },
        } satisfies Pick<PluginSurfaceHostApiHandlers, 'saveOpenableContent'> : {}),
        statOpenableContent: async (request, options): Promise<PluginUiJsonValueV1> => {
            const stale = currentOrStale(input.isCurrent);
            if (stale) return stale;
            const parsed = OpenableContentStatRequestV1Schema.safeParse(request.payload);
            if (!parsed.success) return invalidPayload('plugin_surface_openable_content_ref_invalid');
            const edition = resolveEdition(parsed.data.ref);
            if (!edition) return { status: 'unsupported' };

            const result = validatedStatResult(await edition.stat(options));
            return currentOrStale(input.isCurrent) ?? result;
        },
        readOpenableContent: async (request, options): Promise<PluginUiJsonValueV1> => {
            const stale = currentOrStale(input.isCurrent);
            if (stale) return stale;
            const parsed = OpenableContentReadRequestV1Schema.safeParse(request.payload);
            if (!parsed.success) return invalidPayload('plugin_surface_openable_content_read_invalid');
            const edition = resolveEdition(parsed.data.ref);
            if (!edition) return { status: 'unsupported' };

            const result = validatedReadResult(await edition.read(parsed.data, options));
            return currentOrStale(input.isCurrent) ?? result;
        },
    };
}
