import { flushSync } from 'react-dom';
import { useEffect, useRef, useState } from 'react';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { computeSha256HexDigest, decodeBase64, encodeBase64, isMachineRequestReachabilityFailureV1, isMachineTransferReachabilityFailureCodeV1, readArtifactOpenableContentBodyVersion } from '@happier-dev/plugin-sdk/protocol';
import type { OpenableContentRef, PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';

import { previewOffice } from '../../formats/office.js';
import { documentFailureCode, previewDocumentBytes, readDocumentBytes, type Preview } from '../../preview.js';
import { officePlaceKey, type OfficePlace, type OfficeSource } from '../address.js';
import { readKeptWordReview, type HostedOfficeFormat, type KeptWordReview } from './readOfficeFile.js';
import { OfficeEditResultSchema, OfficeInspectResultSchema, type OfficeChange, type OfficeEditResult, type OfficeInspectResult } from '../contracts.js';
import { OFFICE_ACTION_REFS } from '../officeActionIds.js';
import { rejectPassword } from '../password.js';
import { createOfficeTyping } from '../typing/createOfficeTyping.js';
import { typedWordsOnDevice } from '../typing/typedWords.js';
import type { OfficeTyping } from '../typing/typing.js';
import type { TrackedCopy, TrackedCopyFailure } from '../trackedCopy.js';
import type { CreateOfficeAdapter, OfficeAdapter, OfficeFind, OfficeFontSubstitution, OfficeMark, OfficeParagraphName, OfficeParts, OfficeRemarks, OfficeSelection } from '../viewer/adapter.js';

export type OfficeDocumentOptions = {
    host: Pick<PluginUiHostApi, 'statOpenableContent' | 'readOpenableContent' | 'executeAction'>
        & Partial<Pick<PluginUiHostApi, 'saveOpenableContent' | 'deviceState'>>;
    file: Readonly<{
        ref: OpenableContentRef;
        /** Absent for a file that is only there to read. */
        source?: OfficeSource;
        format: HostedOfficeFormat;
        changeId?: string;
        /** Answers which change the newest version of a kept letter carries. */
        reviewRef?: OpenableContentRef;
        authorName?: string;
        inspectArtifactReview?: true;
        readOnlySnapshot?: true;
        previousPictureMayRemain?: true;
    }>;
    container: HTMLElement | null;
    loadAdapter: () => Promise<CreateOfficeAdapter>;
    locale?: string;
    /** Stands over a paragraph as it was, inside the letter. */
    beforeLabel?: string;
    /** What a comment's place in a letter is called for somebody who doesn't see the mark. */
    remarksLabel?: string;
    makeTrackedCopy?: TrackedCopy;
    /** Reads the whole answer a change belongs to, and tells what its earlier changes did in this file. */
    readAnswer?: (change: OfficeChange & Readonly<{ groupId: string }>) => Promise<readonly OfficeMark[]>;
    watchFile?: (listener: (changeId?: string) => void) => () => void;
    reviewReadiness?: Readonly<{ pending: boolean; ready?: boolean; revision: number }>;
};

type Viewer =
    | { status: 'loading' }
    /** `opening`: the version before stands until the next one is drawn. */
    | { status: 'ready'; opening?: true }
    | { status: 'failed'; code: string };
type Content =
    | { status: 'loading' }
    | { status: 'ready'; revision: string; sha256: string; preview: Preview | null }
    | { status: 'failed'; code: string; sizeBytes?: number };
type Review = {
    state: 'prepared' | 'original' | 'changed' | 'could_not_check';
    change?: OfficeChange;
    checkingChangeId?: string;
    code?: string;
    refusal?: string;
    index: number;
    /** What was pressed and is still being done. */
    busy: ReviewOperation | null;
};

type TrackedCopyPointer = NonNullable<Extract<OfficeInspectResult, { kind: 'no_review' }>['trackedCopy']>;
export type TrackedCopySaveResult = Readonly<
    { status: 'saved'; name?: string } | { status: 'failed'; code?: TrackedCopyFailure }
>;
const copyFailed = { status: 'failed' } as const;

const empty = {
    computerAway: false,
    content: { status: 'loading' } as Content,
    /** The kept file's newer version that couldn't be shown; `content` is the one before it. */
    unshown: null as Readonly<{ code: string; sizeBytes?: number }> | null,
    kept: {} as KeptWordReview,
    viewer: { status: 'loading' } as Viewer,
    selection: null as OfficeSelection | null,
    /** What people wrote at the place that was pressed. */
    remarks: null as OfficeRemarks | null,
    remarksPlaceless: false,
    parts: null as OfficeParts | null,
    missingFonts: [] as readonly string[],
    fontSubstitutions: [] as readonly OfficeFontSubstitution[],
    review: null as Review | null,
    changedParagraph: null as Readonly<{ paragraph: number; name: OfficeParagraphName }> | null,
    settledEarlierVersionGone: false,
    previousPictureMayRemain: undefined as true | undefined,
    typing: null as OfficeTyping | null,
    trackedCopy: null as TrackedCopyPointer | null,
    find: null as OfficeFind | null,
};

type ReviewOperation = 'undo' | 'keep' | 'applyAgain';
/** `stays`: the change is named and marked, the page doesn't go there. */
type ShowChangeOptions = Readonly<{ stays?: true }>;
/** Settles this file's change together with the others of one answer. Null: this file was left as it is. */
type SettleAnswer = () => Promise<Extract<OfficeEditResult, { kind: 'kept' }> | Readonly<{ kind: 'undone' }> | null>;

function sourceAt(source: OfficeSource | undefined, revision: string | undefined): OfficeSource | undefined {
    const version = source?.kind === 'artifact' && revision ? readArtifactOpenableContentBodyVersion(revision) : undefined;
    return source?.kind === 'artifact' && version ? { ...source, revision: version } : source;
}

export function useOfficeDocument({ host, file, container, loadAdapter, makeTrackedCopy, readAnswer, watchFile, locale, beforeLabel, remarksLabel, reviewReadiness }: OfficeDocumentOptions) {
    const [state, setState] = useState(empty);
    const active = useRef<{
        adapter: () => OfficeAdapter | undefined;
        markEarlier: (changeId: string, marks: readonly OfficeMark[]) => void;
        showChange: (index: number | ((shown: number) => number), options?: ShowChangeOptions) => Promise<void>;
        operate: (kind: ReviewOperation, settleAnswer?: SettleAnswer) => Promise<void>;
        refreshReview: () => Promise<void>;
        checkReview: () => Promise<void>;
        startViewer: () => Promise<void>;
        copyTrackedChanges: (pointer: TrackedCopyPointer) => Promise<TrackedCopySaveResult>;
    } | null>(null);
    const fileKey = JSON.stringify([file.ref, file.source, file.format, file.changeId, file.reviewRef,
        file.inspectArtifactReview, file.previousPictureMayRemain]);
    const reviewPaused = reviewReadiness?.pending === true || reviewReadiness?.ready === false;
    const reviewConnection = reviewReadiness?.revision;
    const options = useRef({ file, host, loadAdapter, makeTrackedCopy, readAnswer, watchFile, locale, beforeLabel, remarksLabel, reviewPaused, reviewConnection });
    options.current = { file, host, loadAdapter, makeTrackedCopy, readAnswer, watchFile, locale, beforeLabel, remarksLabel, reviewPaused, reviewConnection };

    useEffect(() => {
        if (!container) return;
        const { file, host, loadAdapter, watchFile } = options.current;
        const workspaceDeck = file.format === 'pptx' && file.source?.kind === 'workspaceFile' ? file.source : undefined;
        const controller = new AbortController();
        const { signal } = controller;
        const cleanups: (() => void)[] = [];
        let adapter: OfficeAdapter | undefined;
        let typing: OfficeTyping | null = null;
        let typingEdition: AbortController | undefined;
        const onDevice = file.source ? typedWordsOnDevice(host, file.source) : undefined;
        const keepWords = () => onDevice?.flush();
        let openedRef = file.ref;
        let revision: string | undefined;
        let changeId = file.changeId;
        let review: Review | null = null;
        /** What earlier changes of the same answer did in this file, the newest first. */
        let earlier: { changeId: string; marks: readonly OfficeMark[] } | undefined;
        let observedSha256: string | undefined;
        let kept: KeptWordReview = {};
        let previousPictureMayRemain: true | undefined;
        let pendingDeckInspection: Promise<void> | undefined;
        let openingWord: { inspection: Promise<void>; draw?: () => void } | undefined;
        let opening: Promise<void> | undefined;
        let dirty = false;
        let computerAway = false;
        let inspectedConnection: number | null | undefined = options.current.reviewConnection;
        let actionPending: ReviewOperation | null = null;
        /** Several files are being settled; what became of this one is told with all of them. */
        let answerPending = false;
        /** The answered change of an Undo: its card stays as it is until the words from before are drawn. */
        let undoing: Review | null = null;
        /** The version on which a kept file's change was undone, while the restored one is still on its way from the Home. */
        let awaitsRestored: string | null = null;
        let view: typeof empty = empty;
        setState(view);

        function publish(patch: Partial<typeof empty>) {
            if (signal.aborted) return;
            view = { ...view, ...patch };
            setState(view);
        }

        function setComputerAway(away: boolean) {
            if (computerAway === away) return;
            computerAway = away;
            publish({ computerAway });
        }

        function lostComputerConnection(code: string | undefined): boolean {
            const checksReview = file.source?.kind === 'workspaceFile' ? revision !== undefined : file.inspectArtifactReview;
            return !!checksReview && (isMachineRequestReachabilityFailureV1({ code }) || isMachineTransferReachabilityFailureCodeV1(code));
        }

        /** This kept file as the shown version, which a later one may have replaced since the page opened. */
        function shownSource(): OfficeSource | undefined {
            return sourceAt(file.source, revision);
        }

        function closeTyping() {
            typingEdition?.abort();
            typing = null;
        }

        function makePreview(bytes: Uint8Array) {
            return Promise.resolve().then(() => previewDocumentBytes(bytes,
                (archive, signal) => previewOffice(file.format, archive, signal), signal)).catch(() => null);
        }

        function adoptTypedEdition(edition: { bytes: Uint8Array; revision: string; ref: OpenableContentRef }, savedFrom?: string) {
            const sha256 = computeSha256HexDigest(edition.bytes);
            if (savedFrom === undefined || savedFrom !== revision) previousPictureMayRemain = undefined;
            if (savedFrom !== undefined && file.format === 'pptx') changeId = undefined;
            revision = edition.revision;
            openedRef = edition.ref;
            observedSha256 = sha256;
            publish({ content: { status: 'ready', revision: edition.revision, sha256, preview: null },
                trackedCopy: null, previousPictureMayRemain });
            void makePreview(edition.bytes).then(preview => {
                if (revision === edition.revision && observedSha256 === sha256) {
                    publish({ content: { status: 'ready', revision, sha256, preview } });
                }
            });
            // A watch event may have been handled by typing while this edition was reopening.
            void refresh(true);
        }

        function ignoreReviewFailure(code: string | undefined) {
            return file.source?.kind === 'artifact' ? options.current.reviewPaused : lostComputerConnection(code);
        }

        function marksFor(next: Review | null): readonly OfficeMark[] {
            const change = next?.state === 'prepared' ? next.change : undefined;
            if (!change) return [];
            const gone = file.format === 'docx' && change.notices.includes('earlier_version_gone');
            const others = earlier?.changeId === change.changeId ? earlier.marks : [];
            const stands = others.find(mark => mark.current);
            const own = [
                ...change.changes.map((delta, index) => ({ ...delta, ...(gone && { before: null, beforeText: undefined }), kind: 'change' as const,
                    current: stands ? officePlaceKey(delta.place) === officePlaceKey(stands.place) : index === next?.index })),
                ...change.consequences.map(delta => ({ ...delta, kind: 'consequence' as const })),
            ];
            // A place changed again shows what the later change did.
            const places = new Set(own.map(mark => officePlaceKey(mark.place)));
            return [...own, ...others.filter(({ place }) => !places.has(officePlaceKey(place)) && places.add(officePlaceKey(place)))];
        }

        function showReview(next: Review | null, drawn?: { review: Review | null }) {
            review = next?.state === 'could_not_check' && file.source?.kind !== 'artifact' && !changeId && !next.refusal
                ? null : next;
            // "The paragraph is new" waits until the new one is drawn, also when the page has just opened; a card that stands already stays.
            const drawing = view.viewer.status === 'ready' ? view.viewer.opening : view.viewer.status === 'loading' && view.content.status === 'ready';
            if (drawing && (!view.review || openingWord) && next?.state === 'prepared' && !next.busy && !drawn) return;
            const shown = review;
            const publishReview = () => {
                if (review !== shown || signal.aborted) return;
                publish({ review: shown?.state === 'could_not_check' && changeId && !shown.change
                    ? { ...shown, checkingChangeId: changeId } : shown ?? undoing, ...undoing ? {} : { previousPictureMayRemain } });
                const place = shown?.state === 'prepared' ? shown.change?.changes[shown.index]?.place : undefined;
                if (place?.format === 'docx') void adapter?.nameParagraph?.(place).then(name => {
                    if (review === shown) publish({ changedParagraph: name ? { paragraph: place.paragraph, name } : null });
                }).catch(() => undefined);
            };
            const placed = drawn?.review === shown && drawn ? undefined : adapter?.mark(marksFor(shown));
            if (placed && shown?.state === 'prepared') {
                // The Word overlay commits its reservations in another React root.
                void placed.then(() => flushSync(publishReview));
            } else publishReview();
        }

        function inspectReview(requested: string | undefined) {
            const inspection = readReview(requested);
            if (!workspaceDeck) return inspection;
            // The refresh loop serializes inspections. A typed save can share this one.
            pendingDeckInspection = inspection.finally(() => { pendingDeckInspection = undefined; });
            return pendingDeckInspection;
        }

        /** Which change the letter shown now carries. */
        async function readKeptReview() {
            const source = shownSource();
            if (!file.reviewRef || source?.kind !== 'artifact') return;
            const inspected = revision;
            const named = await readDocumentBytes(host, file.reviewRef, signal);
            if (signal.aborted || revision !== inspected || named.status !== 'ready') return;
            const value: unknown = JSON.parse(new TextDecoder().decode(named.bytes));
            kept = value && typeof value === 'object' ? readKeptWordReview(value, source, file.ref) : {};
            publish({ kept });
        }

        async function readReview(requested: string | undefined) {
            if (signal.aborted || !file.source || file.readOnlySnapshot || computerAway) return;
            const artifact = file.source.kind === 'artifact';
            const keptWord = artifact && file.format === 'docx';
            if (keptWord) await readKeptReview().catch(() => undefined);
            if (signal.aborted || artifact && (!file.inspectArtifactReview || !observedSha256 || options.current.reviewPaused)) return;
            inspectedConnection = options.current.reviewConnection;
            const previous = changeId;
            const source = shownSource() ?? file.source;
            const inspectedSha256 = observedSha256;
            try {
                const result = OfficeInspectResultSchema.parse(await host.executeAction(OFFICE_ACTION_REFS.inspect, {
                    source, ...(requested ? { changeId: requested } : {}),
                    ...(inspectedSha256 ? { observedSha256: inspectedSha256 } : {}),
                }, { signal }));
                if (signal.aborted || changeId !== previous || observedSha256 !== inspectedSha256) return;
                if (result.kind === 'review' && result.state === 'could_not_check' && ignoreReviewFailure(result.code)) return;
                if (result.kind === 'no_review' && answerPending) return;
                publish({ trackedCopy: !artifact && 'trackedCopy' in result ? result.trackedCopy ?? null : null });
                if (result.kind === 'no_review' || result.kind === 'review' && result.state !== 'could_not_check') {
                    previousPictureMayRemain = result.previousPictureMayRemain;
                }
                if (result.kind === 'no_review') {
                    publish({ settledEarlierVersionGone: result.notices?.includes('earlier_version_gone') === true });
                    changeId = artifact ? undefined : result.trackedCopy?.changeId;
                    showReview(null);
                    return;
                }
                if (result.kind !== 'review') throw new Error();
                let change = result.change ?? review?.change;
                const index = change && review?.change?.changeId === change.changeId ? review.index : 0;
                changeId = change?.changeId ?? requested ?? previous;
                const named = kept.change;
                if (keptWord && result.state === 'prepared' && change && named?.changeId === change.changeId
                    && source.kind === 'artifact' && named.after.revision === source.revision && named.after.sha256 === inspectedSha256
                    && named.before.sha256 === change.before.sha256 && named.before.revision === change.before.revision) {
                    const gone = change.notices.includes('earlier_version_gone') || kept.beforeFailure === 'earlier_version_gone';
                    if (gone && !change.notices.includes('earlier_version_gone')) {
                        change = { ...change, notices: [...change.notices, 'earlier_version_gone'] };
                    }
                    if (!gone) {
                        let code = kept.beforeFailure;
                        if (kept.beforeRef) {
                            const earlier = await readDocumentBytes(host, kept.beforeRef, signal);
                            if (signal.aborted || changeId !== change.changeId || observedSha256 !== inspectedSha256) return;
                            code = earlier.status === 'ready'
                                ? computeSha256HexDigest(earlier.bytes) === change.before.sha256 ? undefined : 'version_mismatch'
                                : 'code' in earlier && earlier.code ? earlier.code : earlier.status;
                        }
                        if (code) {
                            showReview({ state: 'could_not_check', change, index, code, busy: actionPending });
                            return;
                        }
                    }
                }
                // Everything the answer did in this file is drawn together.
                if (result.state === 'prepared' && change?.groupId && options.current.readAnswer) {
                    const marks = await options.current.readAnswer({ ...change, groupId: change.groupId });
                    if (signal.aborted || changeId !== change.changeId || observedSha256 !== inspectedSha256) return;
                    earlier = { changeId: change.changeId, marks };
                }
                showReview({ ...result, change, index, busy: actionPending });
            } catch (error) {
                if (signal.aborted || changeId !== previous || observedSha256 !== inspectedSha256) return;
                const code = documentFailureCode(error, 'office_review_unavailable');
                if (ignoreReviewFailure(code)) return;
                changeId = requested ?? previous;
                publish({ trackedCopy: null });
                const pluginError = isPluginError(error) ? error : undefined;
                const cause = pluginError?.data.failureCause;
                const refusal = cause && 'nativeErrorReason' in cause && cause.nativeErrorReason === 'restricted_machine'
                    ? pluginError?.message : undefined;
                showReview({ ...review, state: 'could_not_check', index: review?.index ?? 0, code, refusal, busy: actionPending });
            }
        }

        /** Words somebody typed keep the opened version in place. An Undo is drawn at once: the words come back from the device after it. */
        function typingStays(newest: string) {
            const { drafts, onlyHere } = typing?.get() ?? {};
            if (actionPending === 'undo' && onDevice && drafts?.length && !onlyHere) {
                keepWords();
                return false;
            }
            return typing?.fileChanged(newest) === true;
        }

        /** A kept file that is already drawn keeps its last version when the next one can't be shown. The App ends the page of one this person may no longer read. */
        function keepsShown(code: string, sizeBytes?: number) {
            if (file.source?.kind !== 'artifact' || revision === undefined || code === 'cancelled') return false;
            publish({ unshown: { code, ...(sizeBytes === undefined ? {} : { sizeBytes }) } });
            return true;
        }

        async function openEdition(request: string | true | undefined) {
            const artifact = file.source?.kind === 'artifact';
            const requested = typeof request === 'string' ? request : undefined;
            const result = await readDocumentBytes(host, openedRef, signal,
                observed => observed === revision || typingStays(observed));
            if (signal.aborted) return;
            if (file.source?.kind === 'workspaceFile') {
                setComputerAway(result.status === 'unavailable' && lostComputerConnection(result.code));
            } else if (artifact && result.status === 'unavailable' && lostComputerConnection(result.code)) {
                inspectedConnection = null;
            }
            if (computerAway && revision !== undefined) return;
            // The file moved on between its two answers, and the page was told: the next look is already asked for.
            if (result.status === 'changed' && dirty) return;
            if (result.status === 'unchanged') {
                publish({ unshown: null });
                // The words that were typed already met the restored version, and it was opened for them.
                if (awaitsRestored !== null && revision !== awaitsRestored) endOperation();
                if (artifact && !request && inspectedConnection === options.current.reviewConnection) return;
                const inspection = inspectReview(requested ?? (artifact ? undefined : changeId));
                if (openingWord) {
                    openingWord.inspection = inspection;
                    openingWord.draw?.();
                }
                return inspection;
            }
            if (result.status !== 'ready') {
                if (keepsShown('code' in result && result.code ? result.code : result.status, result.status === 'tooLarge' ? result.sizeBytes : undefined)) return;
                if (typing?.get().drafts.length) return;
                closeTyping();
                observedSha256 = undefined;
                previousPictureMayRemain = undefined;
                publish({ content: { status: 'failed', code: 'code' in result && result.code ? result.code : result.status,
                    ...(result.status === 'tooLarge' ? { sizeBytes: result.sizeBytes } : {}) },
                    selection: null, remarks: null, remarksPlaceless: false, typing: null, trackedCopy: null, previousPictureMayRemain: undefined, viewer: { status: 'loading' } });
                revision = undefined;
                if (!artifact) return inspectReview(requested ?? changeId);
                return;
            }
            if (typingStays(result.revision)) return;

            try {
                rejectPassword(result.bytes);
            } catch (error) {
                if (keepsShown(documentFailureCode(error, 'unsupported'))) return;
                closeTyping();
                observedSha256 = undefined;
                previousPictureMayRemain = undefined;
                publish({ content: { status: 'failed', code: documentFailureCode(error, 'unsupported') },
                    selection: null, remarks: null, remarksPlaceless: false, typing: null, trackedCopy: null, previousPictureMayRemain: undefined, viewer: { status: 'loading' } });
                revision = undefined;
                if (!artifact) return inspectReview(requested ?? changeId);
                return;
            }
            const sha256 = computeSha256HexDigest(result.bytes);
            const preview = await makePreview(result.bytes);
            if (signal.aborted) return;
            if (typingStays(result.revision) || result.revision === revision) return;
            closeTyping();
            revision = result.revision;
            observedSha256 = sha256;
            const shown = shownSource();
            previousPictureMayRemain = shown?.kind !== 'artifact' || file.source?.kind === 'artifact' && shown.revision === file.source.revision
                ? file.previousPictureMayRemain : undefined;
            const knownWordChange = file.format === 'docx' && !!(requested ?? changeId);
            publish({
                unshown: null,
                content: { status: 'ready', revision: result.revision, sha256, preview },
                viewer: view.viewer.status === 'ready' ? { status: 'ready', opening: true } : { status: 'loading' },
                selection: null, remarks: null, remarksPlaceless: false, missingFonts: [], fontSubstitutions: [], typing: null, trackedCopy: null,
                ...undoing ? {} : { previousPictureMayRemain },
            });
            const inspection = inspectReview(requested);
            const drawing = startViewer(result, knownWordChange ? inspection : undefined);
            // The first Word drawing can wait for a face while the next file notice is inspected.
            if (knownWordChange && view.viewer.status === 'loading' && !actionPending) return inspection;
            await Promise.all([drawing, inspection]);
            if (awaitsRestored !== null) endOperation();
        }

        function endOperation() {
            awaitsRestored = null;
            actionPending = null;
            undoing = null;
            if (review?.busy) showReview({ ...review, busy: null });
            else publish({ review, previousPictureMayRemain });
        }

        /** The edition the viewer didn't open, kept for "Try again". */
        let unopened: { bytes: Uint8Array; revision: string } | undefined;
        async function startViewer(edition: { bytes: Uint8Array; revision: string }, inspection?: Promise<void>) {
            unopened = undefined;
            const word: typeof openingWord = file.format === 'docx' ? { inspection: inspection ?? Promise.resolve() } : undefined;
            openingWord = word;
            function superseded() {
                return signal.aborted || revision !== edition.revision || !!word && openingWord !== word;
            }
            try {
                if (!adapter) {
                    const create = await loadAdapter();
                    if (superseded()) return;
                    adapter = create(container!, { signal, beforeLabel: options.current.beforeLabel, remarksLabel: options.current.remarksLabel, onMissingFonts: fonts => publish({
                        missingFonts: fonts.map(font => typeof font === 'string' ? font : font.wanted),
                        fontSubstitutions: fonts.filter((font): font is OfficeFontSubstitution => typeof font !== 'string'),
                    }) });
                    cleanups.push(adapter.onSelect(selection => publish({ selection })),
                        adapter.onParts(parts => publish({ parts })),
                        ...adapter.onRemarks ? [adapter.onRemarks((remarks, remarksPlaceless) => publish({ remarks, remarksPlaceless }))] : []);
                }
                let drawn: { review: Review | null } | undefined;
                if (word) {
                    await adapter.open(edition.bytes, replace => {
                        word.draw = () => {
                            const requested = word.inspection;
                            replace(requested.then(() => {
                                if (word.inspection !== requested) return [];
                                drawn = { review };
                                return marksFor(review);
                            }));
                        };
                        word.draw();
                    });
                } else await adapter.open(edition.bytes);
                if (superseded()) return;
                openingWord = undefined;
                const reviewWasDrawn = drawn && drawn.review === review && review?.state === 'prepared';
                if (reviewWasDrawn) {
                    flushSync(() => {
                        publish({ viewer: { status: 'ready' }, find: adapter?.find ?? null });
                        showReview(review, drawn);
                    });
                }
                if (onDevice && !file.readOnlySnapshot && adapter.read && adapter.following) {
                    const typedWords = host.saveOpenableContent ? await onDevice.read() : null;
                    // Edit is offered once it is known that something can be typed; a press still says what this check couldn't.
                    const viewOnly = (await adapter.cannotType?.().catch(() => null))?.reason === 'macros';
                    if (signal.aborted || revision !== edition.revision) return;
                    typingEdition = new AbortController();
                    const typingSignal = typingEdition.signal;
                    typing = createOfficeTyping({ ...edition, adapter: { ...adapter, read: adapter.read, following: adapter.following },
                        host, ref: openedRef, locale: options.current.locale ?? Intl.DateTimeFormat().resolvedOptions().locale,
                        signal: typingSignal, canWrite: () => !computerAway, onOpened: adoptTypedEdition,
                        replacementNotice: workspaceDeck && {
                            async warns(before) {
                                if (before.revision !== revision) return false;
                                if (pendingDeckInspection) await pendingDeckInspection;
                                return before.revision === revision && previousPictureMayRemain === true;
                            },
                            async prepareReplacement(before, after) {
                                OfficeEditResultSchema.parse(await host.executeAction(OFFICE_ACTION_REFS.settle, {
                                    source: workspaceDeck, typedSave: {
                                        fromSha256: before.revision === revision && observedSha256
                                            ? observedSha256 : computeSha256HexDigest(before.bytes),
                                        toSha256: computeSha256HexDigest(after),
                                    },
                                }, { signal: typingSignal }));
                            },
                        },
                        typedWords, onTyped: onDevice.keep, viewOnly });
                    const typedAt = typedWords?.revision === edition.revision ? typedWords.words.at(-1)?.place : undefined;
                    if (typedAt) void adapter.goTo(typedAt).catch(() => undefined);
                }
                publish({ viewer: { status: 'ready' }, typing, find: adapter.find ?? null });
                if (!reviewWasDrawn || drawn?.review !== review) showReview(review, drawn);
            } catch (error) {
                if (signal.aborted || revision !== edition.revision || word && openingWord && openingWord !== word) return;
                openingWord = undefined;
                unopened = edition;
                publish({ viewer: { status: 'failed', code: documentFailureCode(error, 'office_viewer_unavailable') } });
                showReview(review);
            }
        }

        // An explicit check can also ask about an edition already drawn.
        let pendingReview: string | true | undefined = file.changeId;
        function refresh(request?: string | true): Promise<void> {
            if (signal.aborted) return Promise.resolve();
            if (typeof request === 'string' || request && !pendingReview) pendingReview = request;
            dirty = true;
            if (opening) return opening;
            opening = Promise.resolve().then(async () => {
                try {
                    while (dirty && !signal.aborted) {
                        dirty = false;
                        const request = pendingReview;
                        pendingReview = undefined;
                        await openEdition(request);
                    }
                } catch (error) {
                    publish({ content: { status: 'failed', code: documentFailureCode(error, 'unavailable') }, trackedCopy: null });
                } finally {
                    // In the loop's own step: a refresh asked right after its last look starts a new one.
                    opening = undefined;
                }
            });
            return opening;
        }

        active.current = {
            adapter: () => adapter,
            markEarlier(changeId, marks) {
                if (openingWord || review?.change?.changeId !== changeId) return;
                earlier = { changeId, marks };
                void adapter?.mark(marksFor(review));
            },
            async showChange(next, options) {
                if (!review?.change || !adapter) return;
                const index = typeof next === 'function' ? next(review.index) : next;
                const delta = review.change.changes[index];
                if (!delta) return;
                const before = review;
                if (!options?.stays) await adapter.goTo(delta.place);
                if (before === review) showReview({ ...before, index });
            },
            async operate(kind, settleAnswer) {
                if (computerAway || options.current.reviewPaused || !changeId || !review || actionPending) return;
                if (!settleAnswer && kind === 'undo' && (review.state !== 'prepared' || review.change?.notices.includes('earlier_version_gone'))) return;
                if (kind === 'applyAgain' && review.state !== 'original') return;
                const leavingDraft = file.source?.kind === 'artifact' && kind === 'keep' && review.state === 'original';
                const requested = changeId;
                const pressedOn = revision;
                actionPending = kind;
                answerPending = settleAnswer !== undefined;
                showReview({ ...review, busy: kind });
                try {
                    const result = settleAnswer ? await settleAnswer().finally(() => { answerPending = false; }) : OfficeEditResultSchema.parse(
                        await host.executeAction(OFFICE_ACTION_REFS.settle, {
                            changeId: requested, operation: { kind },
                            ...(file.source?.kind === 'workspaceFile' ? { source: file.source } : {}),
                        }, { signal }),
                    );
                    if (signal.aborted || changeId !== requested) return;
                    if (result?.kind === 'kept' || result?.kind === 'undone') {
                        changeId = result.kind === 'kept' && file.source?.kind === 'workspaceFile' && file.format === 'docx'
                            ? requested : undefined;
                        if (result.kind === 'undone') undoing = review;
                        showReview(null);
                    }
                    if (result?.kind === 'undone') {
                        previousPictureMayRemain = undefined;
                        publish({ trackedCopy: null });
                    }
                    if (result?.kind === 'kept') {
                        previousPictureMayRemain = result.previousPictureMayRemain;
                        publish({ previousPictureMayRemain });
                    }
                    if (result?.kind !== 'kept' || leavingDraft) await refresh(true);
                    awaitsRestored = result?.kind === 'undone' && file.source?.kind === 'artifact' && watchFile !== undefined && revision === pressedOn ? revision ?? null : null;
                } catch (error) {
                    if (signal.aborted || changeId !== requested) return;
                    const code = documentFailureCode(error, 'office_edit_unavailable');
                    if (file.source?.kind === 'artifact' && ignoreReviewFailure(code)) return;
                    await refresh(true);
                    if (signal.aborted || ignoreReviewFailure(code)) return;
                    if (review?.change?.changeId === requested) {
                        const change = review.change;
                        if (kind === 'undo' && file.source?.kind === 'artifact' && code === 'not_found'
                            && !change.notices.includes('earlier_version_gone')) {
                            showReview({ ...review, code, change: { ...change, notices: [...change.notices, 'earlier_version_gone'] } });
                        } else {
                            showReview({ ...review, code });
                        }
                    } else if (!review && file.source?.kind === 'artifact') {
                        showReview({ state: 'could_not_check', code, index: 0, busy: actionPending });
                    }
                } finally {
                    if (awaitsRestored === null) endOperation();
                }
            },
            refreshReview: () => refresh(),
            checkReview: () => refresh(true),
            async startViewer() {
                if (!unopened) return;
                publish({ viewer: { status: 'loading' } });
                await startViewer(unopened);
            },
            async copyTrackedChanges({ changeId, afterSha256 }) {
                const make = options.current.makeTrackedCopy;
                if (!make || !host.saveOpenableContent || !revision || observedSha256 !== afterSha256 || signal.aborted) return copyFailed;
                const expectedRevision = revision;
                const ref = openedRef;
                let before: Uint8Array;
                let after: Uint8Array;
                if (file.source?.kind === 'artifact') {
                    const { beforeRef, change } = kept;
                    if (!beforeRef || !change) return copyFailed;
                    const [earlier, current] = await Promise.all([
                        readDocumentBytes(host, beforeRef, signal),
                        readDocumentBytes(host, ref, signal),
                    ]);
                    if (earlier.status !== 'ready' || computeSha256HexDigest(earlier.bytes) !== change.before.sha256
                        || current.status !== 'ready' || current.revision !== expectedRevision
                        || computeSha256HexDigest(current.bytes) !== afterSha256) return copyFailed;
                    before = earlier.bytes;
                    after = current.bytes;
                } else {
                    const result = OfficeInspectResultSchema.parse(await host.executeAction(OFFICE_ACTION_REFS.inspect, {
                        changeId, copyPair: { afterSha256 },
                        ...(file.source?.kind === 'workspaceFile' ? { source: file.source } : {}),
                    }, { signal }));
                    if (result.kind !== 'docx_copy_pair') return copyFailed;
                    before = decodeBase64(result.beforeBase64, 'base64');
                    after = decodeBase64(result.afterBase64, 'base64');
                }
                signal.throwIfAborted();
                const copied = await make({
                    before: Uint8Array.from(before).buffer,
                    after: Uint8Array.from(after).buffer,
                    author: options.current.file.authorName,
                }, { signal });
                if (signal.aborted || revision !== expectedRevision || openedRef !== ref) return copyFailed;
                if ('code' in copied) return { status: 'failed', code: copied.code };
                const saved = await host.saveOpenableContent({
                    ref, expectedRevision, base64: encodeBase64(new Uint8Array(copied.bytes)), as: 'copy', copyNameSuffix: ', with changes',
                }, { signal });
                return saved.status === 'saved' ? { status: 'saved', name: saved.name } : copyFailed;
            },
        };
        const unwatch = watchFile?.(id => { void refresh(id); });
        container.ownerDocument.addEventListener('focusout', keepWords);
        window.addEventListener('pagehide', keepWords);
        void refresh();
        return () => {
            container.ownerDocument.removeEventListener('focusout', keepWords);
            window.removeEventListener('pagehide', keepWords);
            keepWords();
            active.current = null;
            controller.abort();
            closeTyping();
            unwatch?.();
            for (const cleanup of cleanups) cleanup();
            adapter?.dispose();
        };
    }, [container, fileKey]);

    // A kept file's bytes are available from the Home. The host signals when its review can be read again.
    useEffect(() => {
        if (reviewConnection !== undefined) void active.current?.refreshReview();
    }, [reviewConnection]);

    const { kept } = state;
    const keptChange = file.source?.kind === 'artifact' && state.content.status === 'ready'
        && kept.change?.after.sha256 === state.content.sha256 ? kept.change : undefined;
    const keptNotices = keptChange?.notices ?? [];
    const earlierVersionGone = (keptChange !== undefined && kept.beforeFailure === 'earlier_version_gone') || keptNotices.includes('earlier_version_gone')
        || state.settledEarlierVersionGone || state.review?.change?.notices.includes('earlier_version_gone') === true;
    const artifactCopy = keptChange && kept.beforeRef ? {
            changeId: keptChange.changeId, afterSha256: keptChange.after.sha256,
            hadPriorRevisions: keptNotices.includes('tracked_marks_present'),
        } : null;
    const trackedCopy = !makeTrackedCopy || !host.saveOpenableContent || earlierVersionGone
        ? null : file.source?.kind === 'artifact' ? artifactCopy : state.trackedCopy;
    return {
        ...state,
        reviewReadOnly: state.computerAway || reviewPaused,
        /** The file as the version on the page. */
        source: sourceAt(file.source, state.content.status === 'ready' ? state.content.revision : undefined),
        trackedCopy,
        earlierVersionGone,
        copyTrackedChanges: () => (trackedCopy ? active.current?.copyTrackedChanges(trackedCopy) : undefined) ?? Promise.resolve(copyFailed),
        showPart: (index: number) => active.current?.adapter()?.showPart(index) ?? Promise.resolve(),
        goTo: (place: OfficePlace) => active.current?.adapter()?.goTo(place) ?? Promise.resolve(),
        clearSelection: () => active.current?.adapter()?.clearSelection?.(),
        openRemarks: () => active.current?.adapter()?.openRemarks?.(),
        closeRemarks: () => active.current?.adapter()?.closeRemarks?.(),
        followField: (field: HTMLElement | null) => active.current?.adapter()?.followField?.(field),
        previousChange: () => active.current?.showChange(shown => shown - 1) ?? Promise.resolve(),
        nextChange: () => active.current?.showChange(shown => shown + 1) ?? Promise.resolve(),
        showChange: (index: number, options?: ShowChangeOptions) => active.current?.showChange(index, options) ?? Promise.resolve(),
        /** What the answer did in this file before the change that waits, the newest first. */
        markEarlier(changeId: string, marks: readonly OfficeMark[]) { active.current?.markEarlier(changeId, marks); },
        undo: () => active.current?.operate('undo') ?? Promise.resolve(),
        keep: () => active.current?.operate('keep') ?? Promise.resolve(),
        settleAnswer: (kind: 'undo' | 'keep', settle: SettleAnswer) => active.current?.operate(kind, settle) ?? Promise.resolve(),
        applyAgain: () => active.current?.operate('applyAgain') ?? Promise.resolve(),
        checkReview: () => active.current?.checkReview() ?? Promise.resolve(),
        startViewer: () => active.current?.startViewer() ?? Promise.resolve(),
    };
}
