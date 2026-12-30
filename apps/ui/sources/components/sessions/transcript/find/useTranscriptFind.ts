import * as React from 'react';
import { matchFindText, type FindController, type FindOptions, type FindStatus, type FindCoverage } from '@happier-dev/plugin-ui/presentation';
import { buildMessageRouteId, type Message, type TranscriptOlderPageLoadResult } from '@happier-dev/session-core/messages';
import type { TranscriptForkMessageMetadataById } from '../chatListTypes';
import type { TranscriptHistoryState } from '../source/types';
import { isMessageOnSessionSeqAxis } from '../viewport/jump/host/useTranscriptJumpHost';
import type { TranscriptJumpResult, TranscriptJumpTarget } from '../viewport/jump/transcriptJumpTargetTypes';
import { projectTranscriptFindText, type TranscriptFindTextBlock, type TranscriptFindTextContext } from './transcriptFindText';
import { createTranscriptFindRowStore, type TranscriptFindRow, type TranscriptFindSourceRange } from './transcriptFindRowStore';
import { resolveTranscriptFindCoverage } from './transcriptFindCoverage';

export type TranscriptFindMatch = Readonly<{ messageId: string; blockId: string; start: number; end: number; message: Message }>;
export type TranscriptFindCorpus = Readonly<{
    messages: readonly Message[];
    history: TranscriptHistoryState;
    displayContexts?: ReadonlyMap<string, TranscriptFindTextContext>;
    hasPendingText?: boolean;
    hasUnreadableText?: boolean;
}>;
type PageDirection = 'older' | 'newer';

export type TranscriptFindModelInput = Readonly<{
    sequenceScope?: Readonly<{
        sessionId: string;
        forkMessageMetadataById: TranscriptForkMessageMetadataById | null | undefined;
    }>;
    readCorpus(): TranscriptFindCorpus;
    loadPage: ((direction: PageDirection) => Promise<TranscriptOlderPageLoadResult>) | null;
    jumpToTarget(target: TranscriptJumpTarget, context: Readonly<{ signal: AbortSignal }>): Promise<TranscriptJumpResult>;
    reveal(match: TranscriptFindMatch, context: Readonly<{ signal: AbortSignal }>): Promise<void>;
    afterLoad?: () => Promise<void>;
}>;

export type TranscriptFindSnapshot = Readonly<{
    open: boolean;
    query: string;
    options: FindOptions;
    status: FindStatus;
    pageDirection: PageDirection | null;
    seedUnavailable: boolean;
}>;
/** Where the matches are, for the overview ruler: matched messages in transcript order and the current one. */
export type TranscriptFindOverview = Readonly<{ messageIds: readonly string[]; currentMessageId: string | null }>;
const EMPTY_OVERVIEW: TranscriptFindOverview = { messageIds: [], currentMessageId: null };

type PrecomputedMatchSpans = Readonly<{
    start: number;
    end: number;
    spans: readonly Readonly<{ start: number; end: number }>[];
}>;

type PrecomputedBlockMatches = Readonly<{
    blockId: string;
    matches: readonly PrecomputedMatchSpans[];
    baseRanges: readonly TranscriptFindSourceRange[];
}>;

type MessageProjection = Readonly<{
    message: Message;
    context: TranscriptFindTextContext | undefined;
    blocks: readonly TranscriptFindTextBlock[];
    hasIncompleteBlock: boolean;
    matchKey: string;
    ranges: readonly (readonly (readonly [number, number])[])[];
    matchedBlocks: readonly PrecomputedBlockMatches[];
    baseRow: TranscriptFindRow | null;
}>;

function computeMatchSpans(
    block: TranscriptFindTextBlock,
    matchStart: number,
    matchEnd: number,
): readonly Readonly<{ start: number; end: number }>[] {
    // Markup can interrupt visible text. Publish the distinct source spans, never
    // highlight a link destination or a Markdown delimiter between visible glyphs.
    const spans: { start: number; end: number }[] = [];
    let start: number | null = null;
    let end = 0;
    for (let i = matchStart; i < matchEnd; i += 1) {
        const nextStart = block.sourceOffsets[i]!;
        const nextEnd = block.sourceEnds[i]!;
        if (start !== null && nextStart !== end) {
            spans.push({ start, end });
            start = null;
        }
        if (start === null) start = nextStart;
        end = nextEnd;
    }
    if (start !== null) spans.push({ start, end });
    return spans;
}

function buildMessageMatchData(
    blocks: readonly TranscriptFindTextBlock[],
    ranges: readonly (readonly (readonly [number, number])[])[],
): Readonly<{ matchedBlocks: readonly PrecomputedBlockMatches[]; baseRow: TranscriptFindRow | null }> {
    const matchedBlocks: PrecomputedBlockMatches[] = [];
    const rowBlocks: { id: string; sourceRanges: readonly TranscriptFindSourceRange[] }[] = [];
    for (let index = 0; index < blocks.length; index += 1) {
        const blockRanges = ranges[index];
        if (!blockRanges || blockRanges.length === 0) continue;
        const block = blocks[index]!;
        const matchesForBlock: PrecomputedMatchSpans[] = [];
        const baseRanges: TranscriptFindSourceRange[] = [];
        for (let r = 0; r < blockRanges.length; r += 1) {
            const [start, end] = blockRanges[r]!;
            const spans = computeMatchSpans(block, start, end);
            matchesForBlock.push({ start, end, spans });
            for (let s = 0; s < spans.length; s += 1) {
                const span = spans[s]!;
                baseRanges.push({ start: span.start, end: span.end, current: false });
            }
        }
        matchedBlocks.push({ blockId: block.id, matches: matchesForBlock, baseRanges });
        rowBlocks.push({ id: block.id, sourceRanges: baseRanges });
    }
    return {
        matchedBlocks,
        baseRow: rowBlocks.length > 0 ? { blocks: rowBlocks } : null,
    };
}

function buildHighlightedRow(
    projection: MessageProjection,
    activeMatch: TranscriptFindMatch,
    requestId: number,
): TranscriptFindRow | null {
    if (projection.matchedBlocks.length === 0) return null;
    const blocks = projection.matchedBlocks.map((entry) => {
        if (entry.blockId !== activeMatch.blockId) {
            return { id: entry.blockId, sourceRanges: entry.baseRanges };
        }
        const sourceRanges: TranscriptFindSourceRange[] = [];
        for (let m = 0; m < entry.matches.length; m += 1) {
            const item = entry.matches[m]!;
            const isCurrent = item.start === activeMatch.start && item.end === activeMatch.end;
            for (let s = 0; s < item.spans.length; s += 1) {
                const span = item.spans[s]!;
                sourceRanges.push({ start: span.start, end: span.end, current: isCurrent });
            }
        }
        return { id: entry.blockId, sourceRanges };
    });
    return {
        blocks,
        reveal: { blockId: activeMatch.blockId, requestId },
    };
}

/** One mounted transcript owns Find; messages and paging remain owned by its source. */
export function createTranscriptFindModel(input: TranscriptFindModelInput) {
    let snapshot: TranscriptFindSnapshot = { open: false, query: '', options: { matchCase: false, regex: false }, status: { kind: 'idle' }, pageDirection: null, seedUnavailable: false };
    let matches: readonly TranscriptFindMatch[] = [];
    let current: TranscriptFindMatch | null = null;
    let currentIndex = -1;
    let overview = EMPTY_OVERVIEW;
    let overviewMessageIds: readonly string[] = [];
    let seedTarget: TranscriptJumpTarget | null = null;
    let operation = 0;
    let revealRequest = 0;
    let searching: PageDirection | 'seed' | null = null;
    let stopped = false;
    let failedSearch: PageDirection | 'seed' | null = null;
    let pending: Promise<void> = Promise.resolve();
    let navigation: AbortController | null = null;
    function invalidateOperation() {
        navigation?.abort();
        navigation = null;
        return ++operation;
    }
    function startNavigation() {
        navigation?.abort();
        navigation = new AbortController();
        return { signal: navigation.signal };
    }
    const listeners = new Set<() => void>();
    const rowStore = createTranscriptFindRowStore();
    // Per message: its display blocks and, for the query they were last matched with, each block's
    // ranges and precomputed non-current row snapshot. A refresh (an arrival, an older page)
    // re-matches only messages that changed, and stepping updates only the previous and new
    // current message rows in O(1).
    const projections = new Map<string, MessageProjection>();
    let incompleteProjectionCount = 0;
    const publishedRows = new Map<string, TranscriptFindRow>();
    let publishedCurrentMessageId: string | null = null;

    function setProjection(messageId: string, nextProjection: MessageProjection) {
        const previous = projections.get(messageId);
        if (previous?.hasIncompleteBlock) incompleteProjectionCount -= 1;
        if (nextProjection.hasIncompleteBlock) incompleteProjectionCount += 1;
        projections.set(messageId, nextProjection);
    }
    function deleteProjection(messageId: string) {
        const previous = projections.get(messageId);
        if (previous?.hasIncompleteBlock) incompleteProjectionCount -= 1;
        projections.delete(messageId);
    }
    function clearProjections() {
        projections.clear();
        incompleteProjectionCount = 0;
    }

    function setCurrent(match: TranscriptFindMatch | null, index?: number) {
        current = match;
        if (match === null) {
            currentIndex = -1;
        } else if (index !== undefined && matches[index] === match) {
            currentIndex = index;
        } else {
            currentIndex = matches.indexOf(match);
        }
    }

    const sameMatch = (a: TranscriptFindMatch | null, b: TranscriptFindMatch) => a?.messageId === b.messageId
        && a.blockId === b.blockId && a.start === b.start && a.end === b.end;
    const messageMatchesTarget = (message: Message, target: TranscriptJumpTarget) => {
        if (target.kind === 'route-message-id') {
            return buildMessageRouteId(message) === target.routeMessageId
                || message.id === target.routeMessageId || message.realID === target.routeMessageId || message.localId === target.routeMessageId;
        }
        if (message.seq !== target.seq) return false;
        const scope = input.sequenceScope;
        return !scope || isMessageOnSessionSeqAxis(message.id, scope.sessionId, scope.forkMessageMetadataById);
    };
    function sameDisplayContext(a: TranscriptFindTextContext | undefined, b: TranscriptFindTextContext | undefined) {
        if (a === b) return true;
        if (!a || !b) return false;
        const keys = Object.keys(a) as (keyof TranscriptFindTextContext)[];
        return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
    }
    function emit(status: FindStatus, pageDirection = snapshot.pageDirection) {
        snapshot = { ...snapshot, status, pageDirection, seedUnavailable: failedSearch === 'seed' };
        for (const listener of listeners) listener();
    }
    function coverage(history: TranscriptFindCorpus['history']): FindCoverage {
        const corpus = input.readCorpus();
        return resolveTranscriptFindCoverage({ ...corpus, history, stopped, partialErrors: failedSearch !== null && failedSearch !== 'seed',
            hasUnreadableText: corpus.hasUnreadableText || incompleteProjectionCount > 0 });
    }
    function publishOverviewForIds(messageIds: readonly string[]) {
        const currentMessageId = current?.messageId ?? null;
        // A stable reference while the set and the current message hold, so the ruler skips the render.
        if (currentMessageId === overview.currentMessageId && messageIds.length === overview.messageIds.length
            && messageIds.every((id, index) => id === overview.messageIds[index])) {
            overviewMessageIds = overview.messageIds;
            return;
        }
        overviewMessageIds = messageIds;
        overview = messageIds.length ? { messageIds, currentMessageId } : EMPTY_OVERVIEW;
    }
    function publishOverviewCurrentOnly() {
        const currentMessageId = current?.messageId ?? null;
        if (currentMessageId === overview.currentMessageId) return;
        overview = overviewMessageIds.length ? { messageIds: overviewMessageIds, currentMessageId } : EMPTY_OVERVIEW;
    }
    function publishAllRows(matchedMessageIds: readonly string[]) {
        publishedRows.clear();
        const activeMessageId = current?.messageId ?? null;
        for (let i = 0; i < matchedMessageIds.length; i += 1) {
            const messageId = matchedMessageIds[i]!;
            const projection = projections.get(messageId);
            if (!projection) continue;
            const row = activeMessageId === messageId && current !== null
                ? buildHighlightedRow(projection, current, revealRequest)
                : projection.baseRow;
            if (row) publishedRows.set(messageId, row);
        }
        publishedCurrentMessageId = activeMessageId;
        rowStore.publish(publishedRows);
        publishOverviewForIds(matchedMessageIds);
    }
    function publishCurrentRowOnly() {
        const nextCurrentMessageId = current?.messageId ?? null;
        if (publishedCurrentMessageId !== null && publishedCurrentMessageId !== nextCurrentMessageId) {
            const prevBase = projections.get(publishedCurrentMessageId)?.baseRow;
            if (prevBase) publishedRows.set(publishedCurrentMessageId, prevBase);
            else publishedRows.delete(publishedCurrentMessageId);
        }
        if (current !== null) {
            const projection = projections.get(current.messageId);
            const row = projection ? buildHighlightedRow(projection, current, revealRequest) : null;
            if (row) publishedRows.set(current.messageId, row);
            else publishedRows.delete(current.messageId);
        }
        publishedCurrentMessageId = nextCurrentMessageId;
        rowStore.publish(publishedRows);
        publishOverviewCurrentOnly();
    }
    function clearRows() {
        publishedRows.clear();
        publishedCurrentMessageId = null;
        overviewMessageIds = [];
        rowStore.clear();
        overview = EMPTY_OVERVIEW;
    }
    function startReveal(): Promise<void> {
        if (!current) return Promise.resolve();
        const match = current;
        const context = startNavigation();
        // Revealing is navigation, not search: a match that cannot be scrolled to was still searched and
        // counted, so a failed reveal never claims that content went unsearched.
        pending = input.reveal(match, context).catch(() => {});
        return pending;
    }
    function recompute(selectFirst: boolean, shouldReveal: boolean | (() => boolean) = false): Promise<void> {
        if (!snapshot.open || snapshot.query === '') {
            matches = [];
            setCurrent(null);
            clearRows();
            emit({ kind: 'idle' }, null);
            return Promise.resolve();
        }
        const corpus = input.readCorpus();
        const next: TranscriptFindMatch[] = [];
        const matchedMessageIds: string[] = [];
        const present = new Set<string>();
        const matchKey = `${snapshot.options.matchCase ? 'c' : '-'}${snapshot.options.regex ? 'r' : '-'}${snapshot.query}`;
        for (const message of corpus.messages) {
            present.add(message.id);
            const previous = projections.get(message.id);
            const context = corpus.displayContexts?.get(message.id);
            const unchanged = previous?.message === message && sameDisplayContext(previous.context, context);
            let projection: MessageProjection;
            if (unchanged && previous.matchKey === matchKey) {
                projection = previous;
            } else {
                const blocks = unchanged ? previous.blocks : projectTranscriptFindText(message, context);
                const hasIncompleteBlock = unchanged ? previous.hasIncompleteBlock : blocks.some((block) => block.incomplete);
                const matched: (readonly (readonly [number, number])[])[] = [];
                for (const block of blocks) {
                    const result = matchFindText(block.text, snapshot.query, snapshot.options);
                    if ('invalidPattern' in result) {
                        matches = [];
                        setCurrent(null);
                        clearRows();
                        emit({ kind: 'invalidPattern' }, null);
                        return Promise.resolve();
                    }
                    matched.push(result.ranges);
                }
                const { matchedBlocks, baseRow } = buildMessageMatchData(blocks, matched);
                projection = { message, context, blocks, hasIncompleteBlock, matchKey, ranges: matched, matchedBlocks, baseRow };
                setProjection(message.id, projection);
            }
            if (projection.matchedBlocks.length > 0) {
                matchedMessageIds.push(message.id);
                for (let b = 0; b < projection.matchedBlocks.length; b += 1) {
                    const blockEntry = projection.matchedBlocks[b]!;
                    for (let m = 0; m < blockEntry.matches.length; m += 1) {
                        const spanEntry = blockEntry.matches[m]!;
                        next.push({ messageId: message.id, blockId: blockEntry.blockId, start: spanEntry.start, end: spanEntry.end, message });
                    }
                }
            }
        }
        // Validate even an empty corpus, so an invalid pattern is never misreported as zero.
        if ('invalidPattern' in matchFindText('', snapshot.query, snapshot.options)) {
            matches = [];
            setCurrent(null);
            clearRows();
            emit({ kind: 'invalidPattern' }, null);
            return Promise.resolve();
        }
        for (const id of projections.keys()) if (!present.has(id)) deleteProjection(id);
        matches = next;
        if (seedTarget) {
            const target = seedTarget;
            const foundIndex = searching === 'seed' ? -1 : matches.findIndex((match) => messageMatchesTarget(match.message, target));
            setCurrent(foundIndex >= 0 ? matches[foundIndex]! : null, foundIndex);
            if (current) {
                seedTarget = null;
                failedSearch = null;
            }
        } else {
            const prevCurrent = current;
            const foundIndex = prevCurrent ? matches.findIndex((match) => sameMatch(prevCurrent, match)) : -1;
            if (foundIndex >= 0) {
                setCurrent(matches[foundIndex]!, foundIndex);
            } else if (selectFirst && failedSearch !== 'seed' && matches.length > 0) {
                setCurrent(matches[0]!, 0);
            } else {
                setCurrent(null);
            }
        }
        const willReveal = current !== null && (typeof shouldReveal === 'function' ? shouldReveal() : shouldReveal);
        if (willReveal) revealRequest += 1;
        publishAllRows(matchedMessageIds);
        const currentPos = currentIndex >= 0 ? currentIndex + 1 : null;
        if (searching) {
            emit({ kind: 'searching', current: currentPos, total: matches.length }, searching === 'seed' ? null : searching);
        } else {
            const { history } = corpus;
            const failedPage = failedSearch === 'seed' ? null : failedSearch;
            const nextPage = failedPage ?? (history.hasOlder ? 'older' : history.hasNewer ? 'newer' : null);
            emit({ kind: 'results', current: currentPos, total: matches.length, coverage: coverage(history) }, nextPage);
        }
        return willReveal ? startReveal() : Promise.resolve();
    }
    function revealSelected() {
        if (!current) return Promise.resolve();
        revealRequest += 1;
        publishCurrentRowOnly();
        return startReveal();
    }
    function select(match: TranscriptFindMatch | null, index?: number) {
        if (failedSearch === 'seed') failedSearch = null;
        setCurrent(match, index);
        // Stepping changes selection, not the admitted corpus. Source changes
        // rematch through refresh; reveal publishes only the changed rows once.
        revealSelected();
        if (snapshot.status.kind === 'results') emit({ ...snapshot.status, current: currentIndex >= 0 ? currentIndex + 1 : null });
    }
    function search(direction: PageDirection, stepFrom: TranscriptFindMatch | null) {
        if (!input.loadPage || searching || !snapshot.open || snapshot.query === '' || snapshot.status.kind === 'invalidPattern') return;
        const token = invalidateOperation();
        stopped = false;
        failedSearch = null;
        searching = direction;
        emit({ kind: 'searching', current: currentIndex >= 0 ? currentIndex + 1 : null, total: matches.length }, direction);
        pending = (async () => {
            while (snapshot.open && token === operation) {
                const result = await input.loadPage!(direction);
                await input.afterLoad?.();
                if (!snapshot.open || token !== operation) return;
                if (result.status === 'retryable_error') { failedSearch = direction; break; }
                if (result.status === 'in_flight' || result.status === 'not_ready') break;
                recompute(false);
                const index = stepFrom ? matches.findIndex((match) => sameMatch(stepFrom, match)) : -1;
                const nextIndex = direction === 'older'
                    ? (index > 0 ? index - 1 : stepFrom ? -1 : matches.length - 1)
                    : (index >= 0 ? (index + 1 < matches.length ? index + 1 : -1) : (matches.length > 0 ? 0 : -1));
                const next = nextIndex >= 0 ? matches[nextIndex] : undefined;
                if (next) { setCurrent(next, nextIndex); revealSelected(); break; }
                if (!result.hasMore) break;
            }
            if (!snapshot.open || token !== operation) return;
            searching = null;
            recompute(false);
        })().catch(() => {
            if (!snapshot.open || token !== operation) return;
            searching = null;
            failedSearch = direction;
            recompute(false);
        });
    }
    function searchHistory() {
        const direction = snapshot.pageDirection;
        if (!direction) return;
        seedTarget = null;
        search(direction, (direction === 'older' ? matches[0] : matches.at(-1)) ?? null);
    }
    const controller: FindController = {
        get query() { return snapshot.query; },
        get options() { return snapshot.options; },
        get status() { return snapshot.status; },
        get capabilities() { return { regex: true, stop: searching !== null }; },
        setQuery(query) {
            if (snapshot.query === query && snapshot.open) return;
            seedTarget = null;
            invalidateOperation(); searching = null; stopped = false; failedSearch = null; setCurrent(null);
            snapshot = { ...snapshot, query, open: true };
            recompute(true, true);
        },
        setOptions(options) {
            if (snapshot.options.matchCase === options.matchCase && snapshot.options.regex === options.regex) return;
            seedTarget = null;
            invalidateOperation(); searching = null; stopped = false; failedSearch = null; setCurrent(null);
            snapshot = { ...snapshot, options };
            recompute(true, true);
        },
        step(direction) {
            if (!snapshot.open || searching) return;
            seedTarget = null;
            const index = currentIndex;
            const nextIndex = index < 0 ? (direction === 1 ? 0 : matches.length - 1) : index + direction;
            const next = nextIndex >= 0 && nextIndex < matches.length ? matches[nextIndex] : undefined;
            if (next) { select(next, nextIndex); return; }
            if (direction === 1 && matches.length === 0) { searchHistory(); return; }
            const history = input.readCorpus().history;
            if ((direction === -1 && history.hasOlder) || (direction === 1 && history.hasNewer)) { search(direction === -1 ? 'older' : 'newer', current); return; }
            if (coverage(history) === 'complete' && matches.length) {
                const wrapIndex = direction === 1 ? 0 : matches.length - 1;
                select(matches[wrapIndex] ?? null, wrapIndex);
            }
        },
        stop() {
            if (searching === 'seed') failedSearch = 'seed';
            else stopped = true;
            invalidateOperation();
            searching = null;
            seedTarget = null;
            recompute(false);
        },
        close() { invalidateOperation(); searching = null; stopped = false; failedSearch = null; seedTarget = null; snapshot = { ...snapshot, open: false }; matches = []; setCurrent(null); clearProjections(); clearRows(); emit({ kind: 'idle' }, null); },
    };
    return {
        get query() { return controller.query; }, get options() { return controller.options; }, get status() { return controller.status; }, get capabilities() { return controller.capabilities; },
        setQuery: controller.setQuery, setOptions: controller.setOptions, step: controller.step, stop: controller.stop, close: controller.close,
        open() { snapshot = { ...snapshot, open: true }; recompute(true); },
        /** Re-seat the selected result after the inline capsule changes the usable viewport. */
        revealCurrent() {
            return snapshot.open && !searching && !stopped ? revealSelected() : Promise.resolve();
        },
        refresh() {
            const pendingSeed = seedTarget !== null;
            const hadCurrent = current !== null;
            // A query can arrive before its corpus hydrates. Reveal its first selected result
            // through the same navigation owner; later appends keep the existing selection seated.
            recompute(true, () => !searching && !stopped && (pendingSeed || !hadCurrent));
        },
        searchHistory,
        applySeed(seed: Readonly<{ query: string; options: FindOptions; target: TranscriptJumpTarget }>) {
            invalidateOperation(); searching = null; stopped = false; failedSearch = null; setCurrent(null);
            seedTarget = seed.target;
            snapshot = { ...snapshot, query: seed.query, options: seed.options, open: true };
            const targetLoaded = input.readCorpus().messages.some((message) => messageMatchesTarget(message, seed.target));
            searching = targetLoaded ? null : 'seed';
            const revealPromise = recompute(false, targetLoaded);
            if (targetLoaded) return pending = revealPromise;
            const token = operation;
            const context = startNavigation();
            const target: TranscriptJumpTarget = seed.target.kind === 'seq' ? { ...seed.target, exact: true } : seed.target;
            pending = (async () => {
                // Target-window/older loading and cancellation stay with the jump owner.
                const result = await input.jumpToTarget(target, context);
                await input.afterLoad?.();
                if (!snapshot.open || token !== operation) return;
                searching = null;
                if (result.status === 'not-found' || result.status === 'aborted') {
                    // A cold transcript can still publish the exact hit after the viewport jump settles.
                    if (result.status === 'aborted' || result.reason !== 'unavailable') seedTarget = null;
                    failedSearch = 'seed';
                }
                await recompute(false, true);
            })().catch(() => {
                if (!snapshot.open || token !== operation) return;
                searching = null;
                seedTarget = null;
                failedSearch = 'seed';
                recompute(false);
            });
            return pending;
        },
        rowStore,
        getSnapshot: () => snapshot,
        getOverview: () => overview,
        subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
        async settled() { await pending; },
        dispose() { controller.close(); listeners.clear(); },
    };
}

export type TranscriptFindModel = ReturnType<typeof createTranscriptFindModel>;

/** The host keeps the controller stable; only the bar and changed message rows subscribe. */
export function useTranscriptFind(input: TranscriptFindModelInput): TranscriptFindModel {
    const latest = React.useRef(input);
    latest.current = input;
    const [model] = React.useState(() => createTranscriptFindModel({
        get sequenceScope() { return latest.current.sequenceScope; },
        readCorpus: () => latest.current.readCorpus(),
        loadPage: (direction) => latest.current.loadPage?.(direction) ?? Promise.resolve({ loaded: 0, hasMore: true, status: 'not_ready' }),
        jumpToTarget: (target, context) => latest.current.jumpToTarget(target, context),
        reveal: (match, context) => latest.current.reveal(match, context),
        afterLoad: () => latest.current.afterLoad?.() ?? Promise.resolve(),
    }));
    React.useEffect(() => () => { model.dispose(); }, [model]);
    return model;
}
