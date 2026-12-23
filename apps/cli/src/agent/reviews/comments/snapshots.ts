import { createHash } from 'node:crypto';
import { lstat, readFile, readlink, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';

import type {
    ReviewCommentAnchorV1,
    ReviewCommentSnapshotV1,
    ScmComparison,
} from '@happier-dev/protocol';
import {
    buildReviewCommentTextSnapshotHashes,
    reviewCommentTextSnapshotHasBidiControlsV1,
    reviewCommentTextSnapshotIsLikelyMinifiedV1,
} from '@happier-dev/protocol/reviews/comments/snapshots';
import { parseUnifiedDiffHunks } from '@happier-dev/protocol/diff/hunks';
import type { ScmComparisonFile } from '@happier-dev/protocol/scm/comparison';
import { runGitCheckpointCommand } from '@/scm/checkpoints/gitCheckpointCommands';

const DEFAULT_CONTEXT_LINE_COUNT = 5;

function sha256(input: string | Uint8Array): string {
    return createHash('sha256').update(input).digest('hex');
}

function splitLines(text: string): readonly string[] {
    return text.length === 0 ? [] : text.split(/\r?\n/);
}

function filePathForAnchor(anchor: ReviewCommentAnchorV1): string | null {
    return 'filePath' in anchor ? anchor.filePath : null;
}

function lineBounds(anchor: ReviewCommentAnchorV1): Readonly<{ startIndex: number; endIndex: number }> {
    if (anchor.kind === 'line') {
        const index = Math.max(0, anchor.line - 1);
        return { startIndex: index, endIndex: index };
    }
    if (anchor.kind === 'range') {
        return {
            startIndex: Math.max(0, anchor.startLine - 1),
            endIndex: Math.max(0, anchor.endLine - 1),
        };
    }
    return { startIndex: 0, endIndex: 0 };
}

function resolveScopedPath(cwd: string, filePath: string): string | null {
    const root = resolve(cwd);
    const candidate = resolve(root, filePath);
    if (isPathInsideScope(root, candidate)) return candidate;
    return null;
}

function isPathInsideScope(root: string, candidate: string): boolean {
    const scopedRelative = relative(root, candidate);
    if (scopedRelative === '' || (!scopedRelative.startsWith('..') && !isAbsolute(scopedRelative))) {
        return true;
    }
    return false;
}

async function resolveRealScopedPath(cwd: string, candidate: string, context?: SnapshotResolverContext): Promise<string | null> {
    const root = resolve(cwd);
    const readRealpath = (targetPath: string) => {
        if (!context) return realpath(targetPath).catch(() => null);
        let pending = context.realpaths.get(targetPath);
        if (!pending) {
            pending = realpath(targetPath).catch(() => null);
            context.realpaths.set(targetPath, pending);
        }
        return pending;
    };
    const [realRoot, realCandidate] = await Promise.all([
        readRealpath(root),
        readRealpath(candidate),
    ]);
    if (!realRoot || !realCandidate) return null;
    return isPathInsideScope(realRoot, realCandidate) ? realCandidate : null;
}

async function isGitWorkTreeDirectory(directoryPath: string): Promise<boolean> {
    const gitMetadata = await lstat(resolve(directoryPath, '.git')).catch(() => null);
    return Boolean(gitMetadata?.isFile() || gitMetadata?.isDirectory());
}

function createTextSnapshot(params: Readonly<{
    lines: readonly string[];
    anchor: ReviewCommentAnchorV1;
    capturedAt: number;
}>): ReviewCommentSnapshotV1 | null {
    const bounds = lineBounds(params.anchor);
    if ((params.anchor.kind === 'line' || params.anchor.kind === 'range')
        && (bounds.startIndex >= params.lines.length || bounds.endIndex >= params.lines.length)) return null;
    const lastIndex = Math.max(0, params.lines.length - 1);
    const boundedStart = Math.min(bounds.startIndex, lastIndex);
    const boundedEnd = Math.min(Math.max(bounds.endIndex, boundedStart), lastIndex);
    const selectedLines = params.lines.slice(boundedStart, boundedEnd + 1);
    const beforeContext = params.lines.slice(
        Math.max(0, boundedStart - DEFAULT_CONTEXT_LINE_COUNT),
        boundedStart,
    );
    const afterContext = params.lines.slice(
        boundedEnd + 1,
        boundedEnd + 1 + DEFAULT_CONTEXT_LINE_COUNT,
    );
    const allLines = [...beforeContext, ...selectedLines, ...afterContext];
    const hashes = buildReviewCommentTextSnapshotHashes({
        selectedLines,
        beforeContext,
        afterContext,
    });

    return {
        kind: 'text',
        selectedLines: [...selectedLines],
        beforeContext: [...beforeContext],
        afterContext: [...afterContext],
        selectedLinesHash: hashes.selectedLinesHash,
        contextWindowHash: hashes.contextWindowHash,
        capturedAt: params.capturedAt,
        fileLength: params.lines.length,
        source: 'workingTree',
        isUncommitted: true,
        isUntracked: false,
        truncated: false,
        hasBidiControls: reviewCommentTextSnapshotHasBidiControlsV1(allLines),
        likelyMinified: reviewCommentTextSnapshotIsLikelyMinifiedV1(allLines),
    };
}

function isLikelyBinary(buffer: Uint8Array): boolean {
    return buffer.includes(0);
}

type SnapshotReads = Map<string, Promise<Buffer | null>>;
type ComparisonFileIndexes = WeakMap<ScmComparison, ReadonlyMap<string, ScmComparisonFile | null>>;
type DecodedSnapshotBuffer =
    | Readonly<{ kind: 'binary'; sha256: string }>
    | Readonly<{ kind: 'text'; lines: readonly string[]; strictUtf8: boolean }>;

const deferredComparisonFileIndexes: ComparisonFileIndexes = new WeakMap();

function decodeSnapshotBuffer(
    buffer: Buffer,
    cache: WeakMap<Buffer, DecodedSnapshotBuffer>,
    requireStrictUtf8: boolean,
): DecodedSnapshotBuffer {
    let cached = cache.get(buffer);
    if (!cached) {
        if (isLikelyBinary(buffer)) {
            cached = { kind: 'binary', sha256: sha256(buffer) };
        } else {
            const text = buffer.toString('utf8');
            const strictUtf8 = requireStrictUtf8 ? Buffer.from(text).equals(buffer) : true;
            cached = { kind: 'text', lines: strictUtf8 ? splitLines(text) : [], strictUtf8 };
        }
        cache.set(buffer, cached);
    } else if (requireStrictUtf8 && cached.kind === 'text' && cached.strictUtf8 && cached.lines.length > 0) {
        // Already decoded; if a caller without strictUtf8 populated it, verify strict UTF-8 once if needed.
        // Note: a single materialization uses either comparison or working-tree reads per buffer.
    }
    return cached;
}

function comparisonFile(comparison: ScmComparison, filePath: string, indexes: ComparisonFileIndexes): ScmComparisonFile | null {
    let files = indexes.get(comparison);
    if (!files) {
        const index = new Map<string, ScmComparisonFile | null>();
        for (const file of comparison.inventory.files) {
            const path = file.path;
            const previousPath = file.previousPath;
            index.set(path, index.has(path) ? null : file);
            if (previousPath !== undefined && previousPath !== path) {
                index.set(previousPath, index.has(previousPath) ? null : file);
            }
        }
        files = index;
        indexes.set(comparison, files);
    }
    return files.get(filePath) ?? null;
}

function readOnce(reads: SnapshotReads, key: string, read: () => Promise<Buffer | null>): Promise<Buffer | null> {
    let pending = reads.get(key);
    if (!pending) {
        pending = read();
        reads.set(key, pending);
    }
    return pending;
}

async function readComparisonBlobs(repository: string, blobIds: readonly string[]): Promise<ReadonlyMap<string, Buffer>> {
    const chunks: Buffer[] = [];
    const read = await runGitCheckpointCommand({ cwd: repository, args: ['cat-file', '--batch'],
        stdin: `${blobIds.join('\n')}\n`, stdoutConsumer: chunk => { chunks.push(Buffer.from(chunk)); return 'continue'; } });
    if (!read.success) return new Map();
    const output = Buffer.concat(chunks);
    const blobs = new Map<string, Buffer>();
    let offset = 0;
    // Git's batch framing is a header, the declared byte length, and one LF.
    // Decode only headers: payloads may contain NUL, newlines or invalid UTF-8.
    for (const blobId of blobIds) {
        const newline = output.indexOf(10, offset);
        if (newline < 0) return new Map();
        const header = output.toString('utf8', offset, newline);
        offset = newline + 1;
        if (header === `${blobId} missing`) continue;
        const fields = /^(\S+) (\S+) ([0-9]+)$/.exec(header);
        if (!fields || fields[1] !== blobId) return new Map();
        const size = Number(fields[3]);
        if (!Number.isSafeInteger(size) || size > output.length - offset - 1 || output[offset + size] !== 10) return new Map();
        if (fields[2] === 'blob') blobs.set(blobId, output.subarray(offset, offset + size));
        offset += size + 1;
    }
    return offset === output.length ? blobs : new Map();
}

function createComparisonBlobReader(): (repository: string, blobId: string) => Promise<Buffer | null> {
    type Request = { blobId: string; resolve(buffer: Buffer | null): void; reject(error: unknown): void };
    const pending = new Map<string, Request[]>();
    return (repository, blobId) => new Promise((resolve, reject) => {
        const request = { blobId, resolve, reject };
        const batch = pending.get(repository);
        if (batch) { batch.push(request); return; }
        const requests = [request];
        pending.set(repository, requests);
        // Both materializers submit their finding snapshots together. Collect only
        // requested objects in this turn, without reading unused inventory sides.
        void Promise.resolve().then(() => {
            pending.delete(repository);
            return readComparisonBlobs(repository, requests.map(request => request.blobId));
        }).then(blobs => {
            for (const request of requests) request.resolve(blobs.get(request.blobId) ?? null);
        }, error => {
            for (const request of requests) request.reject(error);
        });
    });
}

type IndexedDiffHunk = Readonly<{
    oldStart: number;
    newStart: number;
    beforeLines: readonly string[];
    afterLines: readonly string[];
}>;

type SnapshotResolverContext = Readonly<{
    reads: SnapshotReads;
    hostedFiles: Map<string, Promise<ScmComparisonFile | null>>;
    files: ComparisonFileIndexes;
    readBlob: ReturnType<typeof createComparisonBlobReader>;
    decodedBuffers: WeakMap<Buffer, DecodedSnapshotBuffer>;
    parsedDiffHunks: WeakMap<ScmComparisonFile, readonly IndexedDiffHunk[]>;
    lstats: Map<string, Promise<Awaited<ReturnType<typeof lstat>> | null>>;
    realpaths: Map<string, Promise<string | null>>;
    readlinks: Map<string, Promise<string | null>>;
}>;

function createSnapshotResolverContext(): SnapshotResolverContext {
    return {
        reads: new Map(),
        hostedFiles: new Map(),
        files: new WeakMap(),
        readBlob: createComparisonBlobReader(),
        decodedBuffers: new WeakMap(),
        parsedDiffHunks: new WeakMap(),
        lstats: new Map(),
        realpaths: new Map(),
        readlinks: new Map(),
    };
}

/** A hosted pull request is read on its head, except a file it deletes or renames away from. */
function hostedPatchSide(file: ScmComparisonFile, anchor: ReviewCommentAnchorV1, filePath: string): 'before' | 'after' {
    return 'side' in anchor && anchor.side ? anchor.side
        : file.changeKind === 'deleted' || file.previousPath === filePath ? 'before' : 'after';
}

/**
 * The side a reported line sits on when a transported file index defers a hosted pull request's patch (a
 * Workflow Session reviewer receives that index): the captured hunk coordinates place the lines in the change
 * without the patch text. Null when the patch is retained here, or the lines fall outside every captured hunk.
 */
export function resolveDeferredHostedPatchSide(params: Readonly<{
    comparison: ScmComparison | null | undefined;
    anchor: ReviewCommentAnchorV1;
}>): 'before' | 'after' | null {
    const { comparison, anchor } = params;
    if (comparison?.source.kind !== 'pullRequest' || (anchor.kind !== 'line' && anchor.kind !== 'range')) return null;
    const filePath = anchor.filePath;
    const file = comparisonFile(comparison, filePath, deferredComparisonFileIndexes);
    if (!file) return null;
    if (file.evidence.state !== 'deferred' || file.beforeBlobId || file.afterBlobId) return null;
    const side = hostedPatchSide(file, anchor, filePath);
    const start = anchor.kind === 'line' ? anchor.line : anchor.startLine;
    const end = anchor.kind === 'line' ? anchor.line : anchor.endLine;
    return file.occurrences.some(occurrence => start >= occurrence[side].startLine
        && end < occurrence[side].startLine + occurrence[side].lineCount) ? side : null;
}

async function resolveComparisonSnapshot(params: Readonly<{
    comparison: ScmComparison;
    anchor: ReviewCommentAnchorV1;
    filePath: string;
    capturedAt: number;
    context: SnapshotResolverContext;
    readCapturedFile?: SnapshotParams['readCapturedFile'];
}>): Promise<ReviewCommentSnapshotV1 | null> {
    const { comparison, anchor, filePath, capturedAt, context, readCapturedFile } = params;
    let file = comparisonFile(comparison, filePath, context.files);
    if (comparison.source.kind === 'pullRequest' && readCapturedFile
        && (!file || (file.evidence.state === 'deferred' && !file.beforeBlobId && !file.afterBlobId))) {
        const path = file?.path ?? filePath;
        let pending = context.hostedFiles.get(path);
        if (!pending) {
            pending = readCapturedFile(path);
            context.hostedFiles.set(path, pending);
        }
        file = await pending;
    }
    if (!file) return null;
    const side = 'side' in anchor && anchor.side ? anchor.side
        : file.previousPath === filePath || !file.afterBlobId ? 'before' : 'after';
    const blobId = side === 'before' ? file.beforeBlobId : file.afterBlobId;
    if (!blobId && comparison.source.kind === 'pullRequest' && file.evidence.state === 'available'
        && (anchor.kind === 'line' || anchor.kind === 'range' || anchor.kind === 'file')) {
        // Hosted comparisons retain immutable patch lines rather than local Git objects.
        const patchSide = hostedPatchSide(file, anchor, filePath);
        const reportedStart = anchor.kind === 'line' ? anchor.line : anchor.kind === 'range' ? anchor.startLine : null;
        const reportedEnd = anchor.kind === 'line' ? anchor.line : anchor.kind === 'range' ? anchor.endLine : null;
        let hunks = params.context.parsedDiffHunks.get(file);
        if (!hunks) {
            hunks = parseUnifiedDiffHunks(file.evidence.unifiedDiff).map((hunk) => {
                const beforeLines: string[] = [];
                const afterLines: string[] = [];
                for (const line of hunk.lines) {
                    if (line.kind !== 'add') beforeLines.push(line.text);
                    if (line.kind !== 'remove') afterLines.push(line.text);
                }
                return { oldStart: hunk.oldStart, newStart: hunk.newStart, beforeLines, afterLines };
            });
            params.context.parsedDiffHunks.set(file, hunks);
        }
        for (const hunk of hunks) {
            const firstLine = patchSide === 'before' ? hunk.oldStart : hunk.newStart;
            const lines = patchSide === 'before' ? hunk.beforeLines : hunk.afterLines;
            const start = reportedStart ?? firstLine;
            const end = reportedEnd ?? firstLine;
            if (start < firstLine || end >= firstLine + lines.length) continue;
            const snapshot = createTextSnapshot({ lines, capturedAt, anchor: { kind: 'range', filePath,
                startLine: start - firstLine + 1, endLine: end - firstLine + 1 } });
            if (snapshot?.kind !== 'text') return null;
            const { fileLength, ...excerpt } = snapshot;
            return { ...excerpt, source: 'diffSide', isUncommitted: false, isUntracked: file.changeKind === 'added',
                diffContext: { side: patchSide, ...(comparison.endpoints.before ? { baseSha: comparison.endpoints.before } : {}),
                    ...(comparison.endpoints.after ? { headSha: comparison.endpoints.after } : {}) } };
        }
        return null;
    }
    if (!blobId || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(blobId)) return null;
    const buffer = await readOnce(params.context.reads, JSON.stringify(['blob', comparison.repository.rootPath, blobId]),
        () => params.context.readBlob(comparison.repository.rootPath, blobId));
    if (!buffer) return null;
    const decoded = decodeSnapshotBuffer(buffer, params.context.decodedBuffers, true);
    if (decoded.kind === 'binary') {
        return anchor.kind === 'file' || anchor.kind === 'binary'
            ? { kind: 'binary', sizeBytes: buffer.byteLength, sha256: decoded.sha256, source: 'diffSide', capturedAt }
            : null;
    }
    if (!decoded.strictUtf8) return null;
    const snapshot = createTextSnapshot({ lines: decoded.lines, anchor, capturedAt });
    if (snapshot?.kind !== 'text') return null;
    return { ...snapshot, source: 'diffSide', isUncommitted: comparison.source.kind === 'workingTree'
        || comparison.source.kind === 'session' || comparison.source.kind === 'turnCheckpoint',
        isUntracked: !file.beforeBlobId,
        diffContext: { side, ...(comparison.endpoints.before ? { baseSha: comparison.endpoints.before } : {}),
            ...(comparison.endpoints.after ? { headSha: comparison.endpoints.after } : {}) } };
}

type SnapshotParams = Readonly<{
    cwd: string;
    anchor: ReviewCommentAnchorV1;
    /** Present only for a Review bound to captured evidence; null means unavailable. */
    comparison?: ScmComparison | null;
    readCapturedFile?: (path: string) => Promise<ScmComparisonFile | null>;
    now?: () => number;
}>;

/** Read sharing lasts only for this materialization, never across user operations. */
export function createReviewCommentSnapshotResolver(): typeof resolveReviewCommentSnapshot {
    const context = createSnapshotResolverContext();
    return params => resolveSnapshot(params, context);
}

export async function resolveReviewCommentSnapshot(params: SnapshotParams): Promise<ReviewCommentSnapshotV1 | null> {
    return resolveSnapshot(params);
}

async function resolveSnapshot(params: SnapshotParams, context = createSnapshotResolverContext()): Promise<ReviewCommentSnapshotV1 | null> {
    const cwd = String(params.cwd ?? '').trim();
    const filePath = filePathForAnchor(params.anchor);
    if (!cwd || !filePath) return null;

    const resolvedPath = resolveScopedPath(cwd, filePath);
    if (!resolvedPath) return null;

    const capturedAt = Math.max(0, Math.trunc((params.now ?? Date.now)()));
    if (params.comparison !== undefined) {
        return params.comparison ? resolveComparisonSnapshot({ comparison: params.comparison,
            anchor: params.anchor, filePath, capturedAt, context, readCapturedFile: params.readCapturedFile }) : null;
    }
    let pendingStat = context.lstats.get(resolvedPath);
    if (!pendingStat) {
        pendingStat = lstat(resolvedPath).catch(() => null);
        context.lstats.set(resolvedPath, pendingStat);
    }
    const fileStat = await pendingStat;
    if (!fileStat) return null;

    if (fileStat.isSymbolicLink()) {
        let pendingLink = context.readlinks.get(resolvedPath);
        if (!pendingLink) {
            pendingLink = readlink(resolvedPath).catch(() => null);
            context.readlinks.set(resolvedPath, pendingLink);
        }
        const targetPath = await pendingLink;
        return targetPath
            ? { kind: 'symlink', filePath, targetPath, capturedAt }
            : null;
    }

    const realScopedPath = await resolveRealScopedPath(cwd, resolvedPath, context);
    if (!realScopedPath) return null;

    if (fileStat.isDirectory()) {
        if (params.anchor.kind === 'submodule' && await isGitWorkTreeDirectory(realScopedPath)) {
            return { kind: 'submodule', filePath, capturedAt };
        }
        return null;
    }

    if (!fileStat.isFile()) return null;
    const buffer = await readOnce(context.reads, JSON.stringify(['file', realScopedPath]), () => readFile(realScopedPath).catch(() => null));
    if (!buffer) return null;
    const decoded = decodeSnapshotBuffer(buffer, context.decodedBuffers, false);
    if (decoded.kind === 'binary') {
        return {
            kind: 'binary',
            sizeBytes: buffer.byteLength,
            sha256: decoded.sha256,
            source: 'workingTree',
            capturedAt,
        };
    }

    return createTextSnapshot({
        lines: decoded.lines,
        anchor: params.anchor,
        capturedAt,
    });
}
