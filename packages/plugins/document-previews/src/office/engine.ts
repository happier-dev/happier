import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { PluginInvocationContext, WorktreeEnvironmentServiceV1 } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { encodeBase64, readArtifactBodyEditionFactsV1, type ArtifactBodyEditionFactsV1 } from '@happier-dev/plugin-sdk/protocol';
import type { OfficeAddress, OfficePlace, OfficeSource } from './address.js';
import { hasWordArtifactRevision, readOfficeArtifactRevision, readWordArtifact, restoreWordArtifact, updateWordArtifact } from './artifactWord.js';
import { acquireBetterOffice } from './betterOffice.js';
import {
    OfficeChangeRecordSchema,
    type OfficeChangeRecord as OfficeChange, type OfficeEditInput, type OfficeEditOperation, type OfficeEditResult, type OfficeInspectInput, type OfficeInspectResult, type OfficeSettleInput,
} from './contracts.js';
import { editDocx, inspectDocx } from './docx.js';
import { DOCX_TRACKED_MARKS_PRESENT, inspectDocxNotices } from './docxNotices.js';
import { rejectPassword } from './password.js';
import { editPptx, inspectPptx, mergePptxChanges, namePictureSlides, type PptxOperation } from './pptx.js';
import { exactPptxShape, inspectPptxPicture, type PptxPictureEdition } from './pptxPicture.js';
import { otherPresentContent } from './refusal.js';
import { compareXlsx, editXlsx, inspectXlsx, rejectMacros } from './xlsx.js';

type WorkspaceSource = Extract<OfficeSource, { kind: 'workspaceFile' }>;
type Checkout = NonNullable<Awaited<ReturnType<NonNullable<WorktreeEnvironmentServiceV1['admitCheckout']>>>>;
type FileVersion = { bytes: Uint8Array; sha256: string };
const deckMime = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

function workspace(source: OfficeSource): WorkspaceSource {
    if (source.kind !== 'workspaceFile') throw new PluginError({ code: 'office_source_unsupported' });
    return source;
}

function editablePlace(place: OfficePlace): Exclude<OfficePlace, { format: 'pptx' }> {
    if (place.format === 'pptx') throw new PluginError({ code: 'office_format_unsupported' });
    return place;
}

function exactPptxPlace(place: OfficePlace) {
    const shape = exactPptxShape(place);
    if (!shape) throw new PluginError({ code: 'placeNotFound' });
    return shape;
}

/** The operations of a call name their places as the question shows them, counted from 1. */
function placed(operations: OfficeEditInput['operations']): readonly OfficeEditOperation[] {
    return operations.map((operation): OfficeEditOperation => {
        if (operation.kind === 'setCells') return operation;
        if (operation.kind === 'replacePicture') {
            const { slideNumber, ...place } = operation.place;
            return { ...operation, place: { ...place, slide: slideNumber - 1 } };
        }
        if (operation.place.format === 'docx') {
            const { paragraphNumber, shownAs, ...place } = operation.place;
            return { ...operation, shownAs, place: { ...place, paragraph: paragraphNumber - 1 } };
        }
        const { slideNumber, ...place } = operation.place;
        return { ...operation, place: { ...place, slide: slideNumber - 1 } };
    });
}

function versionExtension(format: OfficePlace['format'], path: string) {
    return format === 'pptx' && /\.pptm$/i.test(path) ? 'pptm' : format;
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
    checkout: Checkout, path: string, expectedHash: string | undefined, mismatchCode: 'hash_mismatch' | 'STALE_TARGET' = 'hash_mismatch',
    message?: string,
): Promise<FileVersion> {
    const version = await readFileVersion(checkout, path);
    if (expectedHash !== undefined && version.sha256 !== expectedHash) {
        throw new PluginError({ code: mismatchCode, ...(message ? { message } : {}) });
    }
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

async function readChange(path: string, entry: 'change.json' | 'kept.json' = 'change.json'): Promise<OfficeChange> {
    const metadata = await readFile(join(path, entry), 'utf8').catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new PluginError({ code: 'office_change_not_found' });
        throw error;
    });
    return OfficeChangeRecordSchema.parse(JSON.parse(metadata));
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

async function prepareWorkbook(
    context: PluginInvocationContext, bytesBefore: Uint8Array, beforePath: string, afterPath: string,
    operations: readonly OfficeEditOperation[],
) {
    const run = await acquireBetterOffice(context);
    const sheets = operations.filter(operation => operation.kind === 'setCells');
    if (sheets.length !== operations.length) throw new PluginError({ code: 'office_format_unsupported' });
    await editXlsx(run, beforePath, afterPath, sheets);
    const bytes = await readFile(afterPath);
    const comparison = await compareXlsx(run, beforePath, afterPath, bytesBefore, bytes, sheets, context.signal);
    return { bytes, comparison, notices: [] };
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

function workspaceWord(change: OfficeChange): change is OfficeChange & { source: WorkspaceSource } {
    return change.source.kind === 'workspaceFile' && change.changes[0]?.place.format === 'docx';
}

function copyPointer(change: OfficeChange, observedSha256: string | undefined) {
    if (!workspaceWord(change) || change.after.sha256 !== observedSha256) return undefined;
    return {
        changeId: change.changeId,
        afterSha256: change.after.sha256,
        hadPriorRevisions: change.notices.includes(DOCX_TRACKED_MARKS_PRESENT),
    };
}

async function readWordCopyPair(
    input: Extract<OfficeInspectInput, { copyPair: object }>, context: PluginInvocationContext,
): Promise<OfficeInspectResult> {
    if (context.surface !== 'ui' || context.agentCaller) throw new PluginError({ code: 'access_denied' });
    const path = join(await requesterDirectory(context), input.changeId);
    const change = await readChange(path).catch((error: unknown) => {
        if (missingChange(error)) return readChange(path, 'kept.json');
        throw error;
    });
    if (!workspaceWord(change)) throw new PluginError({ code: 'office_change_not_found' });
    if (change.after.sha256 !== input.copyPair.afterSha256) throw new PluginError({ code: 'STALE_TARGET' });
    const checkout = await admit(context, change.source, 'read');
    const current = await readFileVersion(checkout, change.source.path);
    if (current.sha256 !== change.after.sha256) throw new PluginError({ code: 'STALE_TARGET' });
    const before = await readFile(join(path, 'before.docx'));
    if (sha256(before) !== change.before.sha256) throw new PluginError({ code: 'office_change_not_found' });
    return { kind: 'docx_copy_pair', beforeBase64: encodeBase64(before, 'base64'), afterBase64: encodeBase64(current.bytes, 'base64') };
}

async function prepareDeck(
    context: PluginInvocationContext, bytes: Uint8Array, beforePath: string, afterPath: string,
    address: OfficeAddress, operations: readonly OfficeEditOperation[], readImage: (path: string) => Promise<Uint8Array>,
    openedEdition?: PptxPictureEdition, previous?: OfficeChange,
) {
    const slides: PptxOperation[] = operations.map(operation => {
        if (operation.kind === 'setCells') throw new PluginError({ code: 'office_format_unsupported' });
        return { ...operation, place: exactPptxPlace(operation.place) };
    });
    let runner: ReturnType<typeof acquireBetterOffice> | undefined;
    const { notices, edition, ...comparison } = await editPptx({
        bytes, source: beforePath, target: afterPath, label: address.label,
        addressPlace: exactPptxPlace(address.place), operations: slides, signal: context.signal,
        run: async (...args) => (await (runner ??= acquireBetterOffice(context)))(...args),
        readImage, edition: openedEdition,
    });
    // The question showed these words and this picture. The file has to hold them.
    for (const operation of operations) {
        if (operation.kind === 'setCells') continue;
        const held = await inspectPptx(bytes, exactPptxPlace(operation.place));
        if (operation.kind === 'replaceText' ? held.kind !== 'text' || held.text !== operation.place.text
            : held.kind !== 'picture' || held.name !== operation.place.picture) throw new PluginError({ code: 'STALE_TARGET', message: otherPresentContent });
    }
    const edited = await readFile(afterPath);
    const changes = await namePictureSlides<OfficeChange['changes'][number]>(edited,
        previous ? mergePptxChanges<OfficeChange['changes'][number]>(previous.changes, comparison.changes) : comparison.changes);
    return { bytes: edited, comparison: { ...comparison, changes }, notices, edition };
}

function openedDeckEdition(
    { change, kept }: { change?: OfficeChange; kept?: OfficeChange },
    sha: string | undefined, stored?: ArtifactBodyEditionFactsV1,
): PptxPictureEdition {
    const matches = (record?: OfficeChange) => record && record.after.sha256 === sha;
    const exact = matches(change) ? change : matches(kept) ? kept : undefined;
    if (!exact) return readArtifactBodyEditionFactsV1(stored);
    return exact.notices.includes('previousPictureMayRemain')
        ? { previousPictureMayRemain: true, ...(exact.previousPictureParts ? { previousPictureParts: exact.previousPictureParts } : {}) }
        : {};
}

function joinDeckChange(
    previous: OfficeChange, after: OfficeChange['after'],
    prepared: Readonly<{ comparison: Pick<OfficeChange, 'changes'>; notices: OfficeChange['notices']; edition?: PptxPictureEdition }>,
): OfficeChange {
    const { previousPictureParts: _previousParts, ...review } = previous;
    const parts = prepared.edition?.previousPictureParts;
    return {
        ...review, after, changes: prepared.comparison.changes,
        notices: [...new Set([...previous.notices.filter(notice => notice !== 'previousPictureMayRemain'), ...prepared.notices])],
        ...(parts ? { previousPictureParts: [...parts] } : {}),
    };
}

async function editKeptArtifact(
    input: OfficeEditInput, context: PluginInvocationContext,
    base: string, source: Extract<OfficeSource, { kind: 'artifact' }>,
): Promise<OfficeEditResult> {
    const { format } = input.address.place;
    const { joins } = input;
    const operations = placed(input.operations);
    const opened = await readWordArtifact(context, source.artifactId, source.revision);
    if (sha256(opened.bytes) !== input.address.sha256) throw new PluginError({ code: 'STALE_TARGET' });
    if (format !== 'pptx') {
        rejectPassword(opened.bytes);
        await rejectMacros(opened.bytes, context.signal);
    }
    const changeId = joins ?? input.changeId ?? randomUUID();
    const root = join(base, changeId);
    let previous: OfficeChange | undefined;
    if (joins) {
        const initial = await readChange(root);
        if (initial.changes[0]?.place.format !== 'pptx' || !sameOfficeFile(initial.source, source)) {
            throw new PluginError({ code: 'office_change_not_found' });
        }
        const edition = await reviewEdition(root, initial, input.address.sha256, source.revision);
        previous = recoverArtifactEdition(edition.change, source, opened.artifact.header.officeWordReview);
        if (previous.after.sha256 !== input.address.sha256 || previous.after.revision !== source.revision) {
            throw new PluginError({ code: 'version_mismatch' });
        }
    }
    const review = joins ? join(root, `joined-${randomUUID()}`) : root;
    const directory = await stage(base, context.signal);
    let reserved = false;
    let retainReview = false;
    try {
        const beforePath = join(directory, `before.${format}`);
        const afterPath = join(directory, `after.${format}`);
        await writeFile(beforePath, opened.bytes, { mode: 0o600 });
        const prepared = await (async () => {
            if (format === 'docx') return prepareWord(context, opened.bytes, beforePath, afterPath, operations);
            if (format === 'xlsx') return prepareWorkbook(context, opened.bytes, beforePath, afterPath, operations);
            const openedEdition = openedDeckEdition(
                previous ? { change: previous } : opened.edition?.previousPictureMayRemain
                    ? await findReview(base, source, input.address.sha256, context.signal, opened.artifact.header.officeWordReview) : {},
                input.address.sha256, opened.edition,
            );
            return prepareDeck(context, opened.bytes, beforePath, afterPath, input.address, operations, async () => {
                throw new PluginError({ code: 'office_source_unsupported' });
            }, openedEdition, previous);
        })();
        const after = { sha256: sha256(prepared.bytes) };
        if (previous && after.sha256 === input.address.sha256) return { kind: 'edited', change: previous };
        const deck = 'edition' in prepared ? prepared.edition : undefined;
        const change: OfficeChange = previous ? { ...joinDeckChange(previous, after, prepared), source } : {
            changeId,
            source,
            before: { sha256: input.address.sha256, revision: source.revision },
            after,
            ...prepared.comparison,
            notices: prepared.notices,
            ...(deck?.previousPictureParts ? { previousPictureParts: [...deck.previousPictureParts] } : {}),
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
            const revision = await updateWordArtifact(context, opened, prepared.bytes, change, deck);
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

async function settleKeptArtifact(
    input: Extract<OfficeSettleInput, { changeId: string }>, context: PluginInvocationContext, directory: string,
    initial: OfficeChange, source: ArtifactSource,
): Promise<OfficeEditResult> {
    const { kind } = input.operation;
    if (kind === 'keep' && initial.after.revision && initial.changes[0]?.place.format !== 'pptx') {
        await rename(join(directory, 'change.json'), join(directory, 'kept.json'));
        return { kind: 'kept' };
    }
    const current = await readWordArtifact(context, source.artifactId);
    const currentSource = { ...source, revision: String(current.artifact.revision.bodyVersion) };
    const hash = sha256(current.bytes);
    const selected = await reviewEdition(directory, initial, hash, currentSource.revision);
    const change = recoverArtifactEdition(selected.change, currentSource, current.artifact.header.officeWordReview);
    if (kind === 'keep') {
        if (!change.after.revision) throw new PluginError({ code: 'office_change_not_found' });
        await recordArtifactChange(directory, change);
        await rename(join(directory, 'change.json'), join(directory, 'kept.json'));
        await discardJoinedEditions(context, directory);
        return { kind: 'kept', ...readArtifactBodyEditionFactsV1(openedDeckEdition({ change }, hash, current.edition)) };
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

async function pictureBefore(bytes: Uint8Array, change: OfficeChange, place: NonNullable<ReturnType<typeof exactPptxShape>>): Promise<OfficeInspectResult> {
    if (!change.changes.some(delta => delta.part === 'picture' && delta.place.format === 'pptx'
        && delta.place.slide === place.slide && delta.place.shapeId === place.shapeId)) return { kind: 'no_review' };
    if (sha256(bytes) !== change.before.sha256) throw new PluginError({ code: 'STALE_TARGET' });
    const picture = await inspectPptxPicture({ bytes, place });
    return picture.image ? { kind: 'picture_before', contentType: picture.image.contentType,
        base64: encodeBase64(picture.image.bytes, 'base64') } : { kind: 'no_review' };
}

function artifactReviewState(change: OfficeChange, source: ArtifactSource, hash: string): ReturnType<typeof reviewState> {
    if (change.after.revision === source.revision && change.after.sha256 === hash) return 'prepared';
    if (change.before.revision === source.revision && change.before.sha256 === hash) return 'original';
    return 'changed';
}

async function artifactReview(
    context: PluginInvocationContext, initial: OfficeChange, source: ArtifactSource, hash: string, marker: unknown,
    stored?: ArtifactBodyEditionFactsV1,
): Promise<OfficeInspectResult> {
    const change = recoverArtifactEdition(initial, source, marker);
    const state = artifactReviewState(change, source, hash);
    const edition = readArtifactBodyEditionFactsV1(openedDeckEdition({ change }, hash, stored));
    if (state === 'original' || !initial.after.revision && state === 'changed') return { kind: 'no_review', ...edition };
    // A later change was taken back: the file holds this change again, and what it replaced is in History.
    if (state === 'changed' && change.after.sha256 === hash) return { kind: 'no_review', ...edition };
    const priorAvailable = change.before.revision
        && await hasWordArtifactRevision(context, source.artifactId, change.before.revision);
    return {
        kind: 'review', state,
        change: priorAvailable ? change : { ...change, notices: [...change.notices, 'earlier_version_gone'] },
        ...edition,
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
    return saved.kind === 'workspaceFile' && saved.workspaceId === opened.workspaceId
        && saved.machineId === opened.machineId && saved.path === opened.path;
}

function reviewState(change: OfficeChange, hash: string): 'prepared' | 'original' | 'changed' {
    if (hash === change.after.sha256) return 'prepared';
    return hash === change.before.sha256 ? 'original' : 'changed';
}

/** Stands beside a change once its write was answered. Without it, an original in place can mean that the write never arrived. */
const ANSWERED = 'answered';

async function reviewEdition(directory: string, initial: OfficeChange, observedSha256?: string, observedRevision?: string) {
    const matches = (change: OfficeChange) => change.after.sha256 === observedSha256
        && (observedRevision === undefined || change.after.revision === observedRevision
            || !change.after.revision && change.source.kind === 'artifact'
                && String(Number(change.source.revision) + 1) === observedRevision);
    const root = { change: initial, directory };
    if (initial.changes[0]?.place.format !== 'pptx' || matches(initial)) return root;
    const entries = await readdir(directory, { withFileTypes: true });
    let latest = { ...root, time: 0 };
    for (const entry of entries) {
        if (!entry.isDirectory() || !entry.name.startsWith('joined-')) continue;
        const path = join(directory, entry.name);
        try {
            const change = await readChange(path);
            if (matches(change)) return { change, directory: path };
            const time = (await stat(join(path, 'change.json'))).mtimeMs;
            if (time > latest.time) latest = { change, directory: path, time };
        } catch (error) {
            if (!(error instanceof PluginError && error.code === 'office_change_not_found')
                && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
    }
    return latest;
}

async function discardJoinedEditions(context: PluginInvocationContext, directory: string) {
    const entries = await readdir(directory, { withFileTypes: true });
    await Promise.all(entries.filter(entry => entry.isDirectory() && entry.name.startsWith('joined-'))
        .map(entry => discardStage(context, join(directory, entry.name))));
}

async function findReview(base: string, source: OfficeSource, observedSha256: string | undefined, signal: AbortSignal, marker?: unknown) {
    const entries = await readdir(base, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return [];
        throw error;
    });
    let newest: { change: OfficeChange; time: number; state: ReturnType<typeof reviewState> } | undefined;
    let kept: OfficeChange | undefined;
    for (const entry of entries) {
        signal.throwIfAborted();
        if (!entry.isDirectory() || entry.name.startsWith('staged-')) continue;
        const path = join(base, entry.name);
        try {
            const initial = await readChange(path);
            if (!sameOfficeFile(initial.source, source)) continue;
            const { change, directory } = await reviewEdition(path, initial, observedSha256,
                source.kind === 'artifact' ? source.revision : undefined);
            const hash = observedSha256 ?? '';
            const state = source.kind === 'artifact'
                ? artifactReviewState(recoverArtifactEdition(change, source, marker), source, hash) : reviewState(change, hash);
            if (source.kind === 'artifact' && !change.after.revision && state === 'changed') continue;
            // The write had arrived and somebody put the original back since: that change is over.
            if (source.kind === 'workspaceFile' && observedSha256 && state === 'original'
                && (await readdir(directory)).includes(ANSWERED)) continue;
            // Prefer a change that produced the edition currently on the screen. Otherwise
            // use the most recently prepared review for this file, including a lost reply.
            if (newest?.state === 'prepared' && state !== 'prepared') continue;
            const time = (await stat(join(directory, 'change.json'))).mtimeMs;
            // Identical After bytes do not identify which Word review owns Before.
            if (state === 'prepared' && newest?.state === 'prepared' && workspaceWord(change) && workspaceWord(newest.change)) {
                return { change: undefined, kept: undefined };
            }
            if (!newest || (state === 'prepared' && newest.state !== 'prepared') || time > newest.time) {
                newest = { change, time, state };
            }
        } catch (error) {
            if (!missingChange(error) && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
            if (!kept) {
                const settled = await readKeptChange(path);
                if (settled && sameOfficeFile(settled.source, source) && (source.kind === 'artifact' && settled.after.revision === source.revision
                    || observedSha256 && openedDeckEdition({ kept: settled }, observedSha256).previousPictureMayRemain)) kept = settled;
            }
        }
    }
    return { change: newest?.change, kept };
}

export async function inspectOffice(input: OfficeInspectInput, context: PluginInvocationContext): Promise<OfficeInspectResult> {
    if (!('address' in input)) {
        if ('copyPair' in input) return readWordCopyPair(input, context);
        if ('pictureBefore' in input && (context.surface !== 'ui' || context.agentCaller)) {
            throw new PluginError({ code: 'access_denied' });
        }
        let change: OfficeChange | undefined;
        try {
            const base = await requesterDirectory(context);
            if (!('pictureBefore' in input) && 'source' in input) {
                const source = input.source;
                const observed = input.observedSha256;
                let marker: unknown;
                let stored: ArtifactBodyEditionFactsV1 | undefined;
                if (source.kind === 'workspaceFile') {
                    await admit(context, source, 'read');
                } else {
                    const artifact = await readOfficeArtifactRevision(context, source.artifactId, source.revision);
                    if (!artifact) return { kind: 'review', state: 'could_not_check', code: 'artifact_revision_unavailable' };
                    marker = artifact.header.officeWordReview;
                    // Only a deck's body says whether its earlier picture is still inside.
                    if (observed && artifact.body && typeof artifact.body === 'object' && artifact.body.mime === deckMime
                        && 'sha256' in artifact.body && artifact.body.sha256 === observed) {
                        stored = readArtifactBodyEditionFactsV1(artifact.provenance);
                    }
                }
                const directory = input.changeId && join(base, input.changeId);
                const result = directory ? await (async () => {
                    try {
                        const { change } = await reviewEdition(directory, await readChange(directory), observed,
                            source.kind === 'artifact' ? source.revision : undefined);
                        // The selected picture review can predate the text currently open.
                        const kept = source.kind === 'workspaceFile' && observed && observed !== change.after.sha256
                            && change.changes[0]?.place.format === 'pptx' && sameOfficeFile(change.source, source)
                            ? (await findReview(base, source, observed, context.signal)).kept : undefined;
                        return { change, kept };
                    } catch (error) {
                        if (!missingChange(error)) throw error;
                        return { change: undefined, kept: await readKeptChange(directory) };
                    }
                })() : await findReview(base, source, observed, context.signal, marker);
                const saved = result.change;
                if (saved && !sameOfficeFile(saved.source, source)) return { kind: 'no_review' };
                if (!saved) {
                    const kept = result.kept && sameOfficeFile(result.kept.source, source) ? result.kept : undefined;
                    const trackedCopy = kept && copyPointer(kept, observed);
                    return { ...(source.kind === 'artifact' && kept ? await keptArtifactReview(context, kept, source)
                        : { kind: 'no_review' as const, ...(trackedCopy ? { trackedCopy } : {}) }),
                        ...readArtifactBodyEditionFactsV1(openedDeckEdition({ kept }, observed, stored)) };
                }
                change = saved;
                // The page supplies the digest of the bytes it is showing. Every write
                // still checks its expected revision or hash at the owner.
                if (source.kind === 'artifact') {
                    if (!observed) return { kind: 'review', state: 'could_not_check', code: 'office_content_unavailable', change };
                    return await artifactReview(context, saved, source, observed, marker, stored);
                }
                // An Agent asks without a digest. The file itself answers, so a change that was put back never reads as done.
                const held = observed ?? (await readFileVersion(await admit(context, source, 'read'), source.path)).sha256;
                const trackedCopy = copyPointer(saved, held);
                return { kind: 'review', state: reviewState(change, held), change, ...(trackedCopy ? { trackedCopy } : {}),
                    ...readArtifactBodyEditionFactsV1(openedDeckEdition({ change, kept: result.kept }, held)) };
            }
            const directory = join(base, input.changeId);
            const saved = await readChange(directory);
            if (saved.source.kind === 'artifact') {
                change = saved;
                const current = await readWordArtifact(context, saved.source.artifactId);
                const source = { ...saved.source, revision: String(current.artifact.revision.bodyVersion) };
                const hash = sha256(current.bytes);
                const selected = await reviewEdition(directory, saved, hash, source.revision);
                const marker = current.artifact.header.officeWordReview;
                if ('pictureBefore' in input) {
                    const edition = recoverArtifactEdition(selected.change, source, marker);
                    if (!edition.before.revision || edition.after.revision !== source.revision
                        || edition.after.sha256 !== hash) return { kind: 'no_review' };
                    const before = await readWordArtifact(context, source.artifactId, edition.before.revision);
                    return await pictureBefore(before.bytes, edition, input.pictureBefore);
                }
                return await artifactReview(context, selected.change, source, hash, marker, current.edition);
            }
            const source = workspace(saved.source);
            const checkout = await admit(context, source, 'read');
            change = saved;
            const current = await readFileVersion(checkout, source.path);
            change = (await reviewEdition(directory, saved, current.sha256)).change;
            if ('pictureBefore' in input) {
                const bytes = await readFile(join(directory, `before.${versionExtension('pptx', source.path)}`));
                return await pictureBefore(bytes, change, input.pictureBefore);
            }
            const trackedCopy = copyPointer(change, current.sha256);
            return { kind: 'review', state: reviewState(change, current.sha256), change, ...(trackedCopy ? { trackedCopy } : {}),
                ...readArtifactBodyEditionFactsV1(openedDeckEdition({ change }, current.sha256)) };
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

    const asked = input.address;
    const { source } = asked;
    const place = asked.place.format === 'pptx' ? asked.place : editablePlace(asked.place);
    const opened = source.kind === 'artifact'
        ? await readWordArtifact(context, source.artifactId, source.revision)
        : await readOpened(await admit(context, source, 'read'), source.path, asked.sha256, place.format === 'docx' ? 'STALE_TARGET' : 'hash_mismatch',
            'The file has changed since it was read. Leave sha256 out of the address to read it as it is now.');
    const address = { ...asked, sha256: sha256(opened.bytes) };
    if (asked.sha256 !== undefined && asked.sha256 !== address.sha256) throw new PluginError({ code: 'STALE_TARGET' });
    if (place.format === 'pptx') {
        const inspected = await inspectPptx(opened.bytes, exactPptxPlace(place));
        if (inspected.kind === 'picture') {
            const { description, replaceable } = inspected;
            const { shapeId } = exactPptxPlace(place);
            return { kind: 'inspected', address, picture: { description, replaceable,
                ...('reason' in inspected ? { reason: inspected.reason } : {}) },
                ...(inspected.name === undefined ? {} : { operationPlace: { format: 'pptx', slideNumber: place.slide + 1, shapeId, picture: inspected.name } }) };
        }
        return { kind: 'inspected', address, pptxText: { text: inspected.text, editable: inspected.editable },
            operationPlace: { format: 'pptx', slideNumber: place.slide + 1, shapeId: exactPptxPlace(place).shapeId, text: inspected.text } };
    }
    rejectPassword(opened.bytes);
    const directory = await stage(await requesterDirectory(context), context.signal);
    try {
        const path = join(directory, `before.${place.format}`);
        await writeFile(path, opened.bytes, { mode: 0o600 });
        if (place.format === 'docx') {
            const read = await inspectDocx(context, path, place, asked.sha256 === undefined);
            return { kind: 'inspected', address: { ...address, place: read.place }, outline: read.outline, paragraphs: read.paragraphs,
                operationPlace: { format: 'docx', paragraphNumber: read.place.paragraph + 1, text: read.place.text,
                    ...(read.shownAs && { shownAs: read.shownAs }) } };
        }
        const run = await acquireBetterOffice(context);
        const inspected = await inspectXlsx(run, path, place.sheet, place.range, opened.bytes, context.signal);
        return { kind: 'inspected', address, ...inspected };
    } finally {
        await discardStage(context, directory);
    }
}

export async function settleOffice(input: OfficeSettleInput, context: PluginInvocationContext): Promise<OfficeEditResult> {
    const base = await requesterDirectory(context);
    if ('typedSave' in input) {
        const { source, typedSave: { fromSha256, toSha256 } } = input;
        await admit(context, source, 'read');
        const prior = await findReview(base, source, fromSha256, context.signal);
        const facts = openedDeckEdition(prior, fromSha256);
        if (!facts.previousPictureMayRemain || fromSha256 === toSha256) {
            return { kind: 'kept', ...readArtifactBodyEditionFactsV1(facts) };
        }

        // Like an ordinary Office edit, stage the change before the guarded write.
        // The notice belongs only to the exact bytes that the write would publish.
        const change: OfficeChange = {
            changeId: randomUUID(), source, before: { sha256: fromSha256 }, after: { sha256: toSha256 },
            changes: [], consequences: [], notices: ['previousPictureMayRemain'],
            ...(facts.previousPictureParts ? { previousPictureParts: [...facts.previousPictureParts] } : {}),
        };
        const staging = await stage(base, context.signal);
        try {
            await writeFile(join(staging, 'kept.json'), JSON.stringify(change), { mode: 0o600 });
            context.signal.throwIfAborted();
            await rename(staging, join(base, change.changeId));
        } catch (error) {
            await discardStage(context, staging);
            throw error;
        }
        return { kind: 'kept', previousPictureMayRemain: true };
    }
    const directory = join(base, input.changeId);
    const initial = await readChange(directory);
    if (initial.source.kind === 'artifact') return settleKeptArtifact(input, context, directory, initial, initial.source);
    const kind = input.operation.kind;
    if (kind === 'keep') {
        if (initial.changes[0]?.place.format === 'pptx') {
            const source = workspace(initial.source);
            const opened = await readFileVersion(await admit(context, source, 'read'), source.path);
            const { change } = await reviewEdition(directory, initial, opened.sha256);
            const notice = openedDeckEdition({ change }, opened.sha256);
            if (notice.previousPictureMayRemain) {
                await writeFile(join(directory, 'kept.json'), JSON.stringify(change), { mode: 0o600 });
                await rm(join(directory, 'change.json'));
                await discardStage(context, join(directory, `before.${versionExtension('pptx', source.path)}`));
                await discardStage(context, join(directory, `after.${versionExtension('pptx', source.path)}`));
                await discardJoinedEditions(context, directory);
            } else await discardStage(context, directory);
            return notice.previousPictureMayRemain
                ? { kind: 'kept', previousPictureMayRemain: true } : { kind: 'kept' };
        }
        if (workspaceWord(initial)) await rename(join(directory, 'change.json'), join(directory, 'kept.json'));
        else await rm(directory, { recursive: true });
        return { kind: 'kept' };
    }
    const source = workspace(initial.source);
    const checkout = await admit(context, source, 'write');
    const undo = kind === 'undo';
    const format = initial.changes[0]?.place.format ?? 'xlsx';
    const current = format === 'pptx' ? await readFileVersion(checkout, source.path) : undefined;
    const selected = await reviewEdition(directory, initial, current?.sha256);
    const { change } = selected;
    const bytes = await readFile(join(undo ? directory : selected.directory,
        `${undo ? 'before' : 'after'}.${versionExtension(format, source.path)}`));
    const answered = join(selected.directory, ANSWERED);
    // Until this write is answered the change is open again; a refused write leaves it as it was.
    const wasAnswered = (await readdir(selected.directory)).includes(ANSWERED);
    await rm(answered, { force: true });
    await replace(checkout, source.path, bytes, undo ? change.after.sha256 : change.before.sha256, async () => {
        if (wasAnswered) await writeFile(answered, '', { mode: 0o600 });
    });
    if (undo) await discardStage(context, directory);
    else await writeFile(answered, '', { mode: 0o600 }).catch(() => undefined);
    return { kind: undo ? 'undone' : 'edited', change };
}

export async function editOffice(input: OfficeEditInput, context: PluginInvocationContext): Promise<OfficeEditResult> {
    const base = await requesterDirectory(context);
    const { address } = input;
    const operations = placed(input.operations);
    if (address.source.kind === 'artifact') return editKeptArtifact(input, context, base, address.source);
    const source = address.source;
    const format = address.place.format === 'pptx' ? 'pptx' : editablePlace(address.place).format;
    const checkout = await admit(context, source, 'write');
    const opened = await readOpened(checkout, source.path, address.sha256, address.place.format === 'docx' ? 'STALE_TARGET' : 'hash_mismatch');
    if (format !== 'pptx') {
        rejectPassword(opened.bytes);
        await rejectMacros(opened.bytes, context.signal);
    }

    const { joins } = input;
    const changeId = joins ?? input.changeId ?? randomUUID();
    const root = join(base, changeId);
    let previous: OfficeChange | undefined;
    if (joins) {
        const saved = await readChange(root);
        if (format !== 'pptx' || saved.changes[0]?.place.format !== 'pptx' || !sameOfficeFile(saved.source, source)) {
            throw new PluginError({ code: 'office_change_not_found' });
        }
        previous = (await reviewEdition(root, saved, opened.sha256)).change;
        if (previous.after.sha256 !== opened.sha256) throw new PluginError({ code: 'hash_mismatch' });
    }
    const directory = await stage(base, context.signal);
    const review = joins ? join(root, `joined-${randomUUID()}`) : root;
    let retained = false;
    try {
        const extension = versionExtension(format, source.path);
        const beforePath = join(directory, `before.${extension}`);
        const afterPath = join(directory, `after.${extension}`);
        await writeFile(beforePath, opened.bytes, { mode: 0o600 });
        const prepared = await (async () => {
            if (format === 'pptx') {
                const review = previous ? { change: previous } : await findReview(base, source, opened.sha256, context.signal);
                const edition = openedDeckEdition(review, opened.sha256);
                return prepareDeck(context, opened.bytes, beforePath, afterPath, address, operations, async path => {
                    const [image] = await checkout.readFiles([path]);
                    if (!image) throw new PluginError({ code: 'expected_file_missing' });
                    return image;
                }, edition, previous);
            }
            if (format === 'docx') return prepareWord(context, opened.bytes, beforePath, afterPath, operations);
            return prepareWorkbook(context, opened.bytes, beforePath, afterPath, operations);
        })();
        const after = { sha256: sha256(prepared.bytes) };
        if (previous && after.sha256 === opened.sha256) return { kind: 'edited', change: previous };
        const deck = 'edition' in prepared ? prepared.edition : undefined;
        const change: OfficeChange = previous ? joinDeckChange(previous, after, prepared)
            : { changeId, source, before: { sha256: opened.sha256 }, after, ...prepared.comparison, notices: prepared.notices,
                ...(deck?.previousPictureParts ? { previousPictureParts: [...deck.previousPictureParts] } : {}) };
        await writeFile(join(directory, 'change.json'), JSON.stringify(change), { mode: 0o600 });
        if (joins) await rm(beforePath);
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
        // The file is written: without this mark the page only asks once more about a change somebody took back.
        await writeFile(join(review, ANSWERED), '', { mode: 0o600 }).catch(() => undefined);
        return { kind: 'edited', change };
    } finally {
        if (!retained) await discardStage(context, directory);
    }
}
