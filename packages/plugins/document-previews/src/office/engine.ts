import { revisionFromWorkspaceStat } from '@happier-dev/protocol/plugins/openableContent';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { PluginInvocationContext, WorktreeEnvironmentServiceV1 } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { encodeBase64 } from '@happier-dev/plugin-sdk/protocol';
import type { OfficeAddress, OfficePlace, OfficeSource } from './address.js';
import { hasWordArtifactRevision, readOfficeArtifactRevision, readWordArtifact, restoreWordArtifact, updateWordArtifact } from './artifactWord.js';
import { acquireBetterOffice } from './betterOffice.js';
import {
    ConnectedOfficeRecoveryStageSchema, OfficeChangeSchema,
    type ConnectedOfficeRecovery, type ConnectedOfficeRecoveryReadInput, type ConnectedOfficeRecoveryReadResult,
    type ConnectedOfficeRecoveryDiscardInput, type ConnectedOfficeRecoveryDiscardResult,
    type OfficeChange, type OfficeEditInput, type OfficeEditOperation, type OfficeEditResult, type OfficeInspectInput, type OfficeInspectResult,
} from './contracts.js';
import { editDocx, inspectDocx } from './docx.js';
import { inspectDocxNotices } from './docxNotices.js';
import { compareXlsx, editXlsx, inspectXlsx, rejectMacros, rejectPassword } from './xlsx.js';

type WorkspaceSource = Extract<OfficeSource, { kind: 'workspaceFile' }>;
type Checkout = NonNullable<Awaited<ReturnType<NonNullable<WorktreeEnvironmentServiceV1['admitCheckout']>>>>;
type FileVersion = { bytes: Uint8Array; sha256: string };
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

function workspace(source: OfficeSource): WorkspaceSource {
    if (source.kind !== 'workspaceFile') throw new PluginError({ code: 'office_source_unsupported' });
    return source;
}

function editablePlace(place: OfficePlace): Exclude<OfficePlace, { format: 'pptx' }> {
    if (place.format === 'pptx') throw new PluginError({ code: 'office_format_unsupported' });
    return place;
}

type CheckoutContext = Readonly<{ services: Pick<PluginInvocationContext['services'], 'worktreeEnvironment'> }>;

async function admit(context: CheckoutContext, source: WorkspaceSource, access: 'read' | 'write'): Promise<Checkout> {
    const checkout = await context.services.worktreeEnvironment?.admitCheckout?.({
        workspaceId: source.workspaceId, machineId: source.machineId, access,
    });
    if (!checkout) throw new PluginError({ code: 'office_checkout_unavailable' });
    return checkout;
}

async function readFileVersion(checkout: Checkout, path: string): Promise<FileVersion> {
    const [bytes] = await checkout.readFiles([path]);
    if (!bytes) throw new PluginError({ code: 'expected_file_missing' });
    return { bytes, sha256: sha256(bytes) };
}

async function readOpened(
    checkout: Checkout, path: string, expectedHash: string, mismatchCode: 'hash_mismatch' | 'STALE_TARGET' = 'hash_mismatch',
): Promise<FileVersion> {
    const version = await readFileVersion(checkout, path);
    if (version.sha256 !== expectedHash) throw new PluginError({ code: mismatchCode });
    return version;
}

function requireFileWriter(checkout: Checkout): NonNullable<Checkout['replaceFile']> {
    if (!checkout.replaceFile) throw new PluginError({ code: 'access_denied' });
    return checkout.replaceFile.bind(checkout);
}

async function replace(
    checkout: Checkout, path: string, bytes: Uint8Array, expectedHash: string,
    onRefusal?: () => Promise<void>,
): Promise<void> {
    const result = await requireFileWriter(checkout)({ path, bytes, expectedHash });
    if (!result.success) {
        await onRefusal?.();
        throw new PluginError({ code: result.errorCode });
    }
}

async function requesterDirectory(context: PluginInvocationContext): Promise<string> {
    const requester = context.requesterAccount;
    if (!requester) throw new PluginError({ code: 'office_requester_required' });
    const base = await context.services.fs.getPluginDataDirectory({ relativePath: 'office', signal: context.signal });
    return join(base, sha256(new TextEncoder().encode(requester.accountId)));
}

async function stage(base: string, signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted();
    await mkdir(base, { recursive: true, mode: 0o700 });
    return mkdtemp(join(base, 'staged-'));
}

async function discardStage(context: PluginInvocationContext, path: string): Promise<boolean> {
    try {
        await rm(path, { force: true, recursive: true });
        return true;
    } catch {
        context.services.logger.warn('Office could not clean up private staged files');
        return false;
    }
}

type ConnectedHead = ConnectedOfficeRecovery['opened'];
type ConnectedWriteResult = { ok: true; head: ConnectedHead } | { ok: false; reason: string; recovery?: { id: string } };

async function stageConnectedWrite(
    context: PluginInvocationContext, base: string, source: OfficeSource, opened: ConnectedHead, bytes: Uint8Array,
    replaceFile: () => Promise<ConnectedWriteResult>, review?: ConnectedOfficeRecovery['review'],
): Promise<ConnectedWriteResult> {
    const directory = await stage(base);
    let retained = false;
    try {
        await writeFile(join(directory, 'recovery.bin'), bytes, { mode: 0o600 });
        const result = await replaceFile();
        if (result.ok) return result;
        try {
            const id = randomUUID();
            await writeFile(join(directory, 'recovery.json'), JSON.stringify({ source, opened, review }), { mode: 0o600 });
            // Publish the prepared bytes and their binding together.
            await rename(directory, join(base, `staged-${id}`));
            retained = true;
            return { ...result, recovery: { id } };
        } catch {
            context.services.logger.warn('Office could not retain the refused edit');
            return result;
        }
    } finally {
        if (!retained) await discardStage(context, directory);
    }
}

function workspaceHead(sizeBytes: number, hash: string): ConnectedHead {
    return { revision: revisionFromWorkspaceStat(sizeBytes, hash), sha256: hash };
}

export async function admitWorkspaceOfficeDocument(
    context: PluginInvocationContext, source: WorkspaceSource, expectedHash: string, review?: ConnectedOfficeRecovery['review'],
) {
    const checkout = await admit(context, source, 'write');
    const replaceFile = requireFileWriter(checkout);
    const { path } = source;
    const version = await readOpened(checkout, path, expectedHash);
    const base = await requesterDirectory(context);
    const opened = { bytes: version.bytes, head: workspaceHead(version.bytes.byteLength, version.sha256) };
    let retainedDraft: string | undefined;
    return {
        opened,
        async write(bytes: Uint8Array, expected: ConnectedHead) {
            const outcome = await stageConnectedWrite(context, base, source, opened.head, bytes, async () => {
                try {
                    context.signal.throwIfAborted();
                    const result = await replaceFile({ path, bytes, expectedHash: expected.sha256, confirmOnError: true });
                    return result.success ? { ok: true, head: workspaceHead(bytes.byteLength, result.hash) } : { ok: false, reason: result.errorCode };
                } catch {
                    return { ok: false, reason: 'office_editor_write_unconfirmed' };
                }
            }, review);
            if (outcome.ok || outcome.recovery) {
                const previous = retainedDraft;
                retainedDraft = outcome.ok ? undefined : outcome.recovery?.id;
                if (previous) await discardStage(context, join(base, `staged-${previous}`));
            }
            return outcome;
        },
    };
}

async function connectedRecovery(
    context: PluginInvocationContext, source: OfficeSource, observed: ConnectedHead, id?: string,
) {
    if (context.surface !== 'ui' || context.agentCaller) throw new PluginError({ code: 'access_denied' });
    const base = await requesterDirectory(context);
    const ids = id ? [id] : (await readdir(base).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return [];
        throw error;
    })).flatMap(entry => {
        const match = /^staged-([0-9a-f-]{36})$/u.exec(entry);
        return match ? [match[1]!] : [];
    });
    let newest: { id: string; directory: string; time: number; opened: ConnectedHead; review?: ConnectedOfficeRecovery['review'] } | undefined;
    for (const candidate of ids) {
        context.signal.throwIfAborted();
        const directory = join(base, `staged-${candidate}`);
        const metadata = join(directory, 'recovery.json');
        try {
            const saved = ConnectedOfficeRecoveryStageSchema.parse(JSON.parse(await readFile(metadata, 'utf8')));
            if (!sameOfficeFile(saved.source, source)) continue;
            const time = (await stat(metadata)).mtimeMs;
            if (!newest || time > newest.time) newest = { id: candidate, directory, time, opened: saved.opened, review: saved.review };
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
    }
    if (!newest) return undefined;
    const file = workspace(source);
    const version = await readOpened(await admit(context, file, 'read'), file.path, observed.sha256);
    if (workspaceHead(version.bytes.byteLength, version.sha256).revision !== observed.revision) {
        throw new PluginError({ code: 'hash_mismatch' });
    }
    context.signal.throwIfAborted();
    return newest;
}

export async function readConnectedRecovery(
    input: ConnectedOfficeRecoveryReadInput, context: PluginInvocationContext,
): Promise<ConnectedOfficeRecoveryReadResult> {
    const observed = { revision: input.observedRevision, sha256: input.observedSha256 };
    const retained = await connectedRecovery(context, input.source, observed, input.recovery.id);
    if (!retained) return { kind: 'no_connected_recovery' };
    const bytes = await readFile(join(retained.directory, 'recovery.bin')).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return undefined;
        throw error;
    });
    return bytes ? { kind: 'connected_recovery', recovery: { id: retained.id, opened: retained.opened, bytesBase64: encodeBase64(bytes, 'base64'), ...(retained.review ? { review: retained.review } : {}) } }
        : { kind: 'no_connected_recovery' };
}

export async function discardConnectedRecovery(
    input: ConnectedOfficeRecoveryDiscardInput, context: PluginInvocationContext,
): Promise<ConnectedOfficeRecoveryDiscardResult> {
    const observed = { revision: input.observedRevision, sha256: input.observedSha256 };
    const retained = await connectedRecovery(context, input.source, observed, input.discardRecovery.id);
    if (retained && !await discardStage(context, retained.directory)) {
        throw new PluginError({ code: 'office_recovery_cleanup_failed' });
    }
    return { kind: 'connected_recovery_discarded' };
}

async function readChange(path: string, entry: 'change.json' | 'kept.json' = 'change.json'): Promise<OfficeChange> {
    const metadata = await readFile(join(path, entry), 'utf8').catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new PluginError({ code: 'office_change_not_found' });
        throw error;
    });
    return OfficeChangeSchema.parse(JSON.parse(metadata));
}

function missingChange(error: unknown): boolean {
    return error instanceof PluginError && error.code === 'office_change_not_found';
}

async function readKeptChange(path: string): Promise<OfficeChange | undefined> {
    try {
        return await readChange(path, 'kept.json');
    } catch (error) {
        if (missingChange(error)) return undefined;
        throw error;
    }
}

async function prepareWord(
    context: PluginInvocationContext, bytesBefore: Uint8Array, beforePath: string, afterPath: string,
    operations: readonly OfficeEditOperation[],
) {
    const word = operations.filter(operation => operation.kind === 'replaceText');
    if (word.length !== operations.length) throw new PluginError({ code: 'office_format_unsupported' });
    const comparison = await editDocx(context, await acquireBetterOffice(context), beforePath, afterPath, word);
    const bytes = await readFile(afterPath);
    const notices = await inspectDocxNotices(bytesBefore, context.signal);
    return { bytes, comparison, notices };
}

async function editKeptWord(
    input: Extract<OfficeEditInput, { address: OfficeAddress }>, context: PluginInvocationContext,
    base: string, source: Extract<OfficeSource, { kind: 'artifact' }>,
): Promise<OfficeEditResult> {
    if (input.address.place.format !== 'docx') {
        throw new PluginError({ code: 'office_format_unsupported' });
    }
    const opened = await readWordArtifact(context, source.artifactId, source.revision);
    if (sha256(opened.bytes) !== input.address.sha256) throw new PluginError({ code: 'STALE_TARGET' });
    rejectPassword(opened.bytes);
    await rejectMacros(opened.bytes, context.signal);
    const changeId = input.changeId ?? randomUUID();
    const review = join(base, changeId);
    const directory = await stage(base, context.signal);
    let reserved = false;
    let retainReview = false;
    try {
        const beforePath = join(directory, 'before.docx');
        const afterPath = join(directory, 'after.docx');
        await writeFile(beforePath, opened.bytes, { mode: 0o600 });
        const prepared = await prepareWord(context, opened.bytes, beforePath, afterPath, input.operations);
        const change: OfficeChange = {
            changeId,
            source,
            before: { sha256: input.address.sha256, revision: source.revision },
            after: { sha256: sha256(prepared.bytes) },
            ...prepared.comparison,
            notices: prepared.notices,
        };
        try {
            await mkdir(review, { mode: 0o700 });
            reserved = true;
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new PluginError({ code: 'office_change_exists' });
            throw error;
        }
        // Keep only review metadata. Both document editions belong to Artifact History.
        const metadata = join(review, 'change.json');
        await writeFile(metadata, JSON.stringify(change), { mode: 0o600 });
        try {
            const revision = await updateWordArtifact(context, opened, prepared.bytes, change);
            retainReview = true;
            const edited = withArtifactEdition(change, { ...source, revision });
            await recordArtifactChange(review, edited);
            return { kind: 'edited', change: edited };
        } catch (error) {
            if (context.signal.aborted || error instanceof PluginError && error.data.effectAttempted) retainReview = true;
            throw error;
        }
    } finally {
        if (reserved && !retainReview) await discardStage(context, review);
        await discardStage(context, directory);
    }
}

type ArtifactSource = Extract<OfficeSource, { kind: 'artifact' }>;

function withArtifactEdition(change: OfficeChange, source: ArtifactSource): OfficeChange {
    return { ...change, source, after: { ...change.after, revision: source.revision } };
}

function recoverArtifactEdition(change: OfficeChange, source: ArtifactSource, marker: unknown): OfficeChange {
    return !change.after.revision && change.source.kind === 'artifact'
        && String(Number(change.source.revision) + 1) === source.revision
        && marker !== null && typeof marker === 'object' && 'changeId' in marker && marker.changeId === change.changeId
        ? withArtifactEdition(change, source) : change;
}

async function recordArtifactChange(directory: string, change: OfficeChange) {
    const nextMetadata = join(directory, 'saved.json');
    await writeFile(nextMetadata, JSON.stringify(change), { mode: 0o600 });
    await rename(nextMetadata, join(directory, 'change.json'));
}

async function settleKeptWord(
    input: Extract<OfficeEditInput, { operation: object }>, context: PluginInvocationContext, directory: string,
    initial: OfficeChange, source: ArtifactSource,
): Promise<OfficeEditResult> {
    const { kind } = input.operation;
    if (kind === 'keep' && initial.after.revision) {
        await rename(join(directory, 'change.json'), join(directory, 'kept.json'));
        return { kind: 'kept' };
    }
    const current = await readWordArtifact(context, source.artifactId);
    const currentSource = { ...source, revision: String(current.artifact.revision.bodyVersion) };
    const hash = sha256(current.bytes);
    const change = recoverArtifactEdition(initial, currentSource, current.artifact.header.officeWordReview);
    if (kind === 'keep') {
        if (!change.after.revision) throw new PluginError({ code: 'office_change_not_found' });
        await recordArtifactChange(directory, change);
        await rename(join(directory, 'change.json'), join(directory, 'kept.json'));
        return { kind: 'kept' };
    }
    if (!change.before.revision || !change.after.revision) throw new PluginError({ code: 'office_change_not_found' });
    // An edition that was never saved has nothing to apply again: History holds only saved ones.
    if (kind !== 'undo' || hash !== change.after.sha256 || currentSource.revision !== change.after.revision) {
        throw new PluginError({ code: 'version_mismatch' });
    }
    const revision = await restoreWordArtifact(context, current, change.before.revision);
    await discardStage(context, directory);
    return { kind: 'undone', change: { ...change, source: { ...source, revision } } };
}

function artifactReviewState(change: OfficeChange, source: ArtifactSource, hash: string): ReturnType<typeof reviewState> {
    if (change.after.revision === source.revision && change.after.sha256 === hash) return 'prepared';
    if (change.before.revision === source.revision && change.before.sha256 === hash) return 'original';
    return 'changed';
}

async function artifactReview(
    context: PluginInvocationContext, initial: OfficeChange, source: ArtifactSource, hash: string, marker: unknown,
): Promise<OfficeInspectResult> {
    const change = recoverArtifactEdition(initial, source, marker);
    const state = artifactReviewState(change, source, hash);
    if (state === 'original' || !initial.after.revision && state === 'changed') return { kind: 'no_review' };
    const priorAvailable = change.before.revision
        && await hasWordArtifactRevision(context, source.artifactId, change.before.revision);
    return {
        kind: 'review', state,
        change: priorAvailable ? change : { ...change, notices: [...change.notices, 'earlier_version_gone'] },
    };
}

async function keptArtifactReview(context: PluginInvocationContext, change: OfficeChange, source: ArtifactSource): Promise<Extract<OfficeInspectResult, { kind: 'no_review' }>> {
    const earlier = change.before.revision;
    if (earlier && change.after.revision === source.revision
        && !await hasWordArtifactRevision(context, source.artifactId, earlier)) {
        return { kind: 'no_review', notices: ['earlier_version_gone'] };
    }
    return { kind: 'no_review' };
}

function sameOfficeFile(saved: OfficeSource, opened: OfficeSource): boolean {
    if (opened.kind === 'artifact') return saved.kind === 'artifact' && saved.artifactId === opened.artifactId;
    return opened.kind === 'workspaceFile' && saved.kind === 'workspaceFile' && saved.workspaceId === opened.workspaceId
        && saved.machineId === opened.machineId && saved.path === opened.path;
}

function reviewState(change: OfficeChange, hash: string): 'prepared' | 'original' | 'changed' {
    if (hash === change.after.sha256) return 'prepared';
    return hash === change.before.sha256 ? 'original' : 'changed';
}

async function findReview(base: string, source: OfficeSource, observedSha256: string | undefined, signal: AbortSignal, marker?: unknown) {
    const entries = await readdir(base, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return [];
        throw error;
    });
    let newest: { change: OfficeChange; time: number; prepared: boolean } | undefined;
    let kept: OfficeChange | undefined;
    for (const entry of entries) {
        signal.throwIfAborted();
        if (!entry.isDirectory() || entry.name.startsWith('staged-')) continue;
        const path = join(base, entry.name);
        try {
            const change = await readChange(path);
            if (!sameOfficeFile(change.source, source)) continue;
            let prepared = change.after.sha256 === observedSha256;
            if (source.kind === 'artifact') {
                const state = artifactReviewState(recoverArtifactEdition(change, source, marker), source, observedSha256 ?? '');
                if (!change.after.revision && state === 'changed') continue;
                prepared = state === 'prepared';
            }
            // Prefer a change that produced the edition currently on the screen. Otherwise
            // use the most recently prepared review for this file, including a lost reply.
            if (newest?.prepared && !prepared) continue;
            const time = (await stat(join(path, 'change.json'))).mtimeMs;
            if (!newest || (prepared && !newest.prepared) || time > newest.time) {
                newest = { change, time, prepared };
            }
        } catch (error) {
            if (!missingChange(error) && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
            if (!kept && source.kind === 'artifact') {
                const settled = await readKeptChange(path);
                if (settled && sameOfficeFile(settled.source, source) && settled.after.revision === source.revision) kept = settled;
            }
        }
    }
    return { change: newest?.change, kept };
}

export async function inspectOffice(input: OfficeInspectInput, context: PluginInvocationContext): Promise<OfficeInspectResult> {
    if (!('address' in input)) {
        let change: OfficeChange | undefined;
        try {
            const base = await requesterDirectory(context);
            if ('source' in input) {
                const source = input.source;
                let marker: unknown;
                if (source.kind === 'workspaceFile') {
                    await admit(context, source, 'read');
                } else {
                    const artifact = await readOfficeArtifactRevision(context, source.artifactId, source.revision);
                    if (!artifact) return { kind: 'review', state: 'could_not_check', code: 'artifact_revision_unavailable' };
                    marker = artifact.header.officeWordReview;
                }
                const observed = input.observedSha256;
                const directory = input.changeId && join(base, input.changeId);
                const result = directory ? await (async () => {
                    try {
                        return { change: await readChange(directory), kept: undefined };
                    } catch (error) {
                        if (!missingChange(error)) throw error;
                        return { change: undefined, kept: source.kind === 'artifact' ? await readKeptChange(directory) : undefined };
                    }
                })() : await findReview(base, source, observed, context.signal, marker);
                const saved = result.change;
                if (saved && !sameOfficeFile(saved.source, source)) return { kind: 'no_review' };
                if (!saved) {
                    const kept = result.kept;
                    return source.kind === 'artifact' && kept && sameOfficeFile(kept.source, source)
                        ? await keptArtifactReview(context, kept, source) : { kind: 'no_review' };
                }
                change = saved;
                // The page supplies the digest of the bytes it is showing. Every write
                // still checks its expected revision or hash at the owner.
                if (!observed) return { kind: 'review', state: 'could_not_check', code: 'office_content_unavailable', change };
                return source.kind === 'artifact' ? await artifactReview(context, saved, source, observed, marker)
                    : { kind: 'review', state: reviewState(change, observed), change };
            }
            const saved = await readChange(join(base, input.changeId));
            if (saved.source.kind === 'artifact') {
                change = saved;
                const current = await readWordArtifact(context, saved.source.artifactId);
                const source = { ...saved.source, revision: String(current.artifact.revision.bodyVersion) };
                return await artifactReview(context, saved, source, sha256(current.bytes), current.artifact.header.officeWordReview);
            }
            const source = workspace(saved.source);
            const checkout = await admit(context, source, 'read');
            change = saved;
            const current = await readFileVersion(checkout, source.path);
            return { kind: 'review', state: reviewState(change, current.sha256), change };
        } catch (error) {
            context.signal.throwIfAborted();
            if (error instanceof PluginError && error.code === 'office_change_not_found') {
                return { kind: 'no_review' };
            }
            if (change && error instanceof PluginError && error.code === 'expected_file_missing') {
                return { kind: 'review', state: 'changed', change };
            }
            return { kind: 'review', state: 'could_not_check', code: error instanceof PluginError ? error.code : 'office_review_unavailable',
                ...(change ? { change } : {}) };
        }
    }

    const { address } = input;
    const place = editablePlace(address.place);
    const { source } = address;
    if (source.kind === 'artifact' && place.format !== 'docx') throw new PluginError({ code: 'office_format_unsupported' });
    const opened = source.kind === 'artifact'
        ? await readWordArtifact(context, source.artifactId, source.revision)
        : await readOpened(await admit(context, source, 'read'), source.path, address.sha256, place.format === 'docx' ? 'STALE_TARGET' : 'hash_mismatch');
    if (source.kind === 'artifact' && sha256(opened.bytes) !== address.sha256) throw new PluginError({ code: 'STALE_TARGET' });
    rejectPassword(opened.bytes);
    const directory = await stage(await requesterDirectory(context), context.signal);
    try {
        const path = join(directory, `before.${place.format}`);
        await writeFile(path, opened.bytes, { mode: 0o600 });
        if (place.format === 'docx') {
            return { kind: 'inspected', address, ...await inspectDocx(context, path, place) };
        }
        const run = await acquireBetterOffice(context);
        const inspected = await inspectXlsx(run, path, place.sheet, place.range, opened.bytes, context.signal);
        return { kind: 'inspected', address, ...inspected };
    } finally {
        await discardStage(context, directory);
    }
}

export async function editOffice(input: OfficeEditInput, context: PluginInvocationContext): Promise<OfficeEditResult> {
    const base = await requesterDirectory(context);
    if (!('address' in input)) {
        const directory = join(base, input.changeId);
        const change = await readChange(directory);
        if (change.source.kind === 'artifact') return settleKeptWord(input, context, directory, change, change.source);
        const kind = input.operation.kind;
        if (kind === 'keep') {
            await rm(directory, { recursive: true });
            return { kind: 'kept' };
        }
        const source = workspace(change.source);
        const checkout = await admit(context, source, 'write');
        const undo = kind === 'undo';
        const format = change.changes[0]?.place.format ?? 'xlsx';
        const bytes = await readFile(join(directory, `${undo ? 'before' : 'after'}.${format}`));
        await replace(checkout, source.path, bytes, undo ? change.after.sha256 : change.before.sha256);
        if (undo) await discardStage(context, directory);
        return { kind: undo ? 'undone' : 'edited', change };
    }

    const { address, operations } = input;
    if (address.source.kind === 'artifact') return editKeptWord(input, context, base, address.source);
    const source = workspace(address.source);
    const { format } = editablePlace(address.place);
    const checkout = await admit(context, source, 'write');
    const opened = await readOpened(checkout, source.path, address.sha256, address.place.format === 'docx' ? 'STALE_TARGET' : 'hash_mismatch');
    rejectPassword(opened.bytes);
    await rejectMacros(opened.bytes, context.signal);

    const changeId = input.changeId ?? randomUUID();
    const directory = await stage(base, context.signal);
    const review = join(base, changeId);
    let retained = false;
    try {
        const beforePath = join(directory, `before.${format}`);
        const afterPath = join(directory, `after.${format}`);
        await writeFile(beforePath, opened.bytes, { mode: 0o600 });
        const prepared = await (async () => {
            if (format === 'docx') return prepareWord(context, opened.bytes, beforePath, afterPath, operations);
            const sheets = operations.filter(operation => operation.kind === 'setCells');
            if (sheets.length !== operations.length) throw new PluginError({ code: 'office_format_unsupported' });
            const run = await acquireBetterOffice(context);
            await editXlsx(run, beforePath, afterPath, sheets);
            const bytes = await readFile(afterPath);
            const comparison = await compareXlsx(run, beforePath, afterPath, opened.bytes, bytes, sheets, context.signal);
            return { bytes, comparison, notices: [] };
        })();
        const change: OfficeChange = {
            changeId, source, before: { sha256: opened.sha256 }, after: { sha256: sha256(prepared.bytes) },
            ...prepared.comparison, notices: prepared.notices,
        };
        await writeFile(join(directory, 'change.json'), JSON.stringify(change), { mode: 0o600 });
        // The review must already be readable if the replacement reply is lost on either side of publication.
        try {
            await rename(directory, review);
        } catch (error) {
            const code = (error as NodeJS.ErrnoException).code;
            if (code === 'EEXIST' || code === 'ENOTEMPTY') throw new PluginError({ code: 'office_change_exists' });
            throw error;
        }
        retained = true;
        await replace(checkout, source.path, prepared.bytes, address.sha256, async () => {
            await discardStage(context, review);
        });
        return { kind: 'edited', change };
    } finally {
        if (!retained) await discardStage(context, directory);
    }
}
