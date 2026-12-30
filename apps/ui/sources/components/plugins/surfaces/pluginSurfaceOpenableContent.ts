import {
    HARD_OPENABLE_CONTENT_MAX_BYTES_V1,
    OpenableContentReadRequestV1Schema,
    OpenableContentReadResultV1Schema,
    OpenableContentRefV1Schema,
    OpenableContentStatRequestV1Schema,
    OpenableContentStatResultV1Schema,
    type OpenableContentBodyV1,
    type OpenableContentReadRequestV1,
    type OpenableContentReadResultV1,
    type OpenableContentRefV1,
    type OpenableContentStatResultV1,
} from '@happier-dev/protocol/plugins/openableContent';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { DATABASE_PLUGIN_ID_V1 } from '@happier-dev/database-protocol';
import type { ArtifactBlobReferenceV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { DatabaseTargetV1 } from '@happier-dev/plugin-sdk/database';
import { normalizeWorkspaceRootPathV1, resolveWorkspaceSubpathV1, workspaceAddressFromRefV2 } from '@happier-dev/protocol/workspaces';
import type {
    PluginUiHostApiRequestEnvelopeV1,
    PluginUiHostApiSurfaceTargetV1,
    PluginUiJsonValueV1,
} from '@happier-dev/protocol/plugins/ui';

import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { randomUUID } from '@/platform/randomUUID';
import { isBinaryContent, isTextReadableFileViewerKind, resolveFileViewerKind } from '@/scm/utils/filePresentation';
import { hashArtifactBinaryContent } from '@/sync/domains/artifacts/artifactBinaryContent';
import { resolveMachineAbsolutePath } from '@/sync/domains/fileSystem/resolveMachineAbsolutePath';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import {
    workspaceReadFile,
    workspaceStatFile,
    type WorkspaceFileSystemTarget,
} from '@/sync/ops/workspaceFileSystem';
import { watchMachineScmWorkspaceChanges } from '@/sync/ops/scm/machineScmWorkspaceWatch';

import type {
    PluginSurfaceHostApiHandlers,
    PluginSurfaceHostApiRequestOptions,
} from './createPluginSurfaceHostApi';
import { createPluginSurfaceHostApiError } from './createPluginSurfaceHostApi';

/**
 * The host owns the selected content for the lifetime of the mount.
 * Public Openable Content methods and launch input use only the opaque ref.
 */
export type PluginSurfaceOpenableContentBinding = Readonly<{
    ref: OpenableContentRefV1;
    workspaceFile?: PluginSurfaceOpenableWorkspaceFile;
    watch?: (listener: () => void) => () => void;
    stat: (options?: PluginSurfaceHostApiRequestOptions) => Promise<OpenableContentStatResultV1>;
    read: (
        request: OpenableContentReadRequestV1,
        options?: PluginSurfaceHostApiRequestOptions,
    ) => Promise<OpenableContentReadResultV1>;
    readOpenedEdition?: () => OpenedWorkspaceFileEdition | null;
}>;

/** The exact bytes the mounted viewer read last. */
export type OpenedWorkspaceFileEdition = Readonly<{
    bytes: Uint8Array;
    sha256: string;
    mimeType: string;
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
    pageCodeForeign: boolean;
}>) {
    const { target, account, binding, pageCodeForeign } = input;
    if (pageCodeForeign) return binding.ref;
    const checkout = readMountedWorkspaceFileViewerLaunch({ target, account, file: binding.workspaceFile, allowNestedRoot: true });
    return checkout ? Object.freeze({ ...binding.ref, ref: binding.ref, ...checkout }) : binding.ref;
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
function revisionFromWorkspaceStat(
    sizeBytes: number,
    contentHash: string,
): string {
    return `workspace-file:${sizeBytes}:${contentHash}`;
}

type WorkspaceOpenableContentMetadata =
  | Readonly<{ status: 'ready'; sizeBytes: number; revision: string }>
  | Exclude<OpenableContentStatResultV1, { status: 'ready' }>;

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
        if (!result.success || !result.exists) return { status: 'unavailable' };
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
    } catch {
        return input.signal?.aborted ? { status: 'cancelled' } : { status: 'unavailable' };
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

/**
 * Creates an opaque, mount-bound workspace-file binding. The opaque reference
 * is intentionally only returned to the UI selection/presentation owner; its
 * private target/path closure is consumed solely by the host handlers below.
 */
export function createWorkspaceFileOpenableContentBinding(input: Readonly<{
    target: WorkspaceFileSystemTarget;
    filePath: string;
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
    let openedEdition: OpenedWorkspaceFileEdition | null = null;

    const stat = async (options?: PluginSurfaceHostApiRequestOptions): Promise<OpenableContentStatResultV1> => (
        await statWorkspaceOpenableContent({
            target: input.target,
            filePath,
            memo: classification,
            ...(options?.signal ? { signal: options.signal } : {}),
        })
    );

    const statMetadata = async (signal: AbortSignal | undefined): Promise<WorkspaceOpenableContentMetadata> => (
        await statWorkspaceFileMetadata({
            target: input.target,
            filePath,
            ...(signal ? { signal } : {}),
        })
    );

    const read = async (
        request: OpenableContentReadRequestV1,
        options?: PluginSurfaceHostApiRequestOptions,
    ): Promise<OpenableContentReadResultV1> => {
        const signal = options?.signal;
        const before = await statMetadata(signal);
        if (before.status !== 'ready') return before;
        const readyBefore = before;
        if (readyBefore.revision !== request.expectedRevision) return { status: 'changed' };
        if (readyBefore.sizeBytes > request.maxBytes) {
            return { status: 'tooLarge', sizeBytes: readyBefore.sizeBytes };
        }

        try {
            const readResult = await awaitCancellable(
                workspaceReadFile(input.target, filePath, {
                    maxBytes: request.maxBytes,
                    knownSizeBytes: readyBefore.sizeBytes,
                    ...(signal ? { signal } : {}),
                }),
                signal,
            );
            if (readResult === CANCELLED) return { status: 'cancelled' };

            const after = await statMetadata(signal);
            if (after.status !== 'ready') return after;
            const readyAfter = after;
            if (readyAfter.revision !== readyBefore.revision) return { status: 'changed' };
            if (readyAfter.sizeBytes > request.maxBytes) {
                return { status: 'tooLarge', sizeBytes: readyAfter.sizeBytes };
            }
            if (!readResult.success) return { status: 'unavailable' };

            const bytes = decodeBase64(readResult.content, 'base64');
            if (bytes.byteLength > request.maxBytes) {
                return { status: 'tooLarge', sizeBytes: bytes.byteLength };
            }
            // A response whose decoded length conflicts with the owner stat is
            // not a stable snapshot. Do not reinterpret it as a usable read.
            if (bytes.byteLength !== readyAfter.sizeBytes) return { status: 'changed' };
            // Metadata can return to an earlier value while the read is in
            // flight. Hash the delivered bytes at this owner boundary so an
            // ABA cannot be disclosed under the old revision.
            const digest = bytesToHex(sha256(bytes));
            if (revisionFromWorkspaceStat(bytes.byteLength, digest) !== readyBefore.revision) return { status: 'changed' };

            // The bytes in hand are the authority, and they are classified by
            // the same rule the stat metadata used. A file the filename could
            // not decide is therefore delivered as the text or binary it
            // actually is, instead of being refused as `unsupported` because a
            // filename promised text.
            const derived = deriveWorkspaceFileOpenableContentKind(filePath, bytes);
            const content = encodeOpenableContent(bytes, derived);
            if (input.retainOpenedEdition) openedEdition = { bytes, sha256: digest, mimeType: derived.mimeType };
            return {
                status: 'ready',
                content,
                revision: readyAfter.revision,
            };
        } catch {
            return signal?.aborted ? { status: 'cancelled' } : { status: 'unavailable' };
        }
    };

    const target = input.target;
    const serverId = target.kind === 'managed' ? undefined : target.serverId;
    const watch = target.kind !== 'managed' && serverId
        ? (listener: () => void) => watchMachineScmWorkspaceChanges(target.machineId, {
            serverId, directory: target.rootPath, onChange: listener,
            onUnavailable: () => {},
        }).dispose : undefined;
    return Object.freeze({
        ref,
        workspaceFile: Object.freeze({ target: input.target, path: filePath }),
        stat,
        read,
        ...(watch ? { watch } : {}),
        ...(input.retainOpenedEdition ? { readOpenedEdition: () => openedEdition } : {}),
    });
}

function artifactOpenableContentRevision(bodyVersion: number, hash: string): string {
    return `artifact:${bodyVersion}:${hash}`;
}

/** One kept version of an Artifact, read through the Account that opened it. */
export function createArtifactOpenableContentBinding(input: Readonly<{
    artifactId: string;
    bodyVersion: number;
    name: string;
    reference: ArtifactBlobReferenceV1;
    initialBytes?: Uint8Array;
    readBytes: (artifactId: string, reference: ArtifactBlobReferenceV1, signal?: AbortSignal) => Promise<Uint8Array>;
    signal?: AbortSignal;
}>): PluginSurfaceOpenableContentBinding {
    const { artifactId, bodyVersion, reference, signal } = input;
    const ref = OpenableContentRefV1Schema.parse({ kind: 'artifact', handle: `artifact_${randomUUID()}` });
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
    } satisfies PluginSurfaceOpenableContentBinding);
}

/**
 * Host-adapter parser for the exact public Openable methods. The selected
 * binding is the authority for the one opaque reference; a foreign ref cannot
 * reach a reader even if it has a syntactically valid handle.
 */
export function createPluginSurfaceOpenableContentHandlers(input: Readonly<{
    binding: PluginSurfaceOpenableContentBinding;
    isCurrent?: () => boolean;
}>): Pick<PluginSurfaceHostApiHandlers, 'statOpenableContent' | 'readOpenableContent' | 'watchOpenableContent'> {
    const { watch } = input.binding;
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
        statOpenableContent: async (request, options): Promise<PluginUiJsonValueV1> => {
            const stale = currentOrStale(input.isCurrent);
            if (stale) return stale;
            const parsed = OpenableContentStatRequestV1Schema.safeParse(request.payload);
            if (!parsed.success) return invalidPayload('plugin_surface_openable_content_ref_invalid');
            if (!sameRef(parsed.data.ref, input.binding.ref)) return { status: 'unsupported' };

            const result = validatedStatResult(await input.binding.stat(options));
            return currentOrStale(input.isCurrent) ?? result;
        },
        readOpenableContent: async (request, options): Promise<PluginUiJsonValueV1> => {
            const stale = currentOrStale(input.isCurrent);
            if (stale) return stale;
            const parsed = OpenableContentReadRequestV1Schema.safeParse(request.payload);
            if (!parsed.success) return invalidPayload('plugin_surface_openable_content_read_invalid');
            if (!sameRef(parsed.data.ref, input.binding.ref)) return { status: 'unsupported' };

            const result = validatedReadResult(await input.binding.read(parsed.data, options));
            return currentOrStale(input.isCurrent) ?? result;
        },
    };
}
