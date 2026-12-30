import type { ManagedServiceNativeLogResultV1, ManagedServiceUnavailableReasonV1 } from '@happier-dev/protocol';
import type { MachineRecipeReferenceV1 } from '@happier-dev/protocol/machines/setup/machineRecipeReferenceV1';
import { buildLogIndexV1, type LogIndexV1 } from '@happier-dev/forge-ci/runtime';

type NativeLogPage = Extract<ManagedServiceNativeLogResultV1, { kind: 'page' }>['page'];
type LogFragment = Readonly<{ text: string; startLine: number; startByte: number }>;
type LogChunkNode = Readonly<{ prev: LogChunkNode | null; text: string }>;
type StrippedFragmentsState = Readonly<{
    fragments: readonly LogFragment[];
    pendingTail: string;
    nextLine: number;
    nextByte: number;
}>;
type CachedIndexState = Readonly<{
    sourceRevision: string;
    firstPage: NativeLogPage;
    firstState: StrippedFragmentsState;
    lastChunkNode: LogChunkNode | null;
    hasFollowed: boolean;
    state: StrippedFragmentsState;
}>;

const EMPTY_STRIP_STATE: StrippedFragmentsState = Object.freeze({
    fragments: Object.freeze([]),
    pendingTail: '',
    nextLine: 1,
    nextByte: 0,
});
const encoder = new TextEncoder();
const pageChunkNodes = new WeakMap<NativeLogPage, LogChunkNode>();
const indexStripStates = new WeakMap<LogIndexV1, CachedIndexState>();

/** Records an arriving log chunk in O(1) so downstream prefix stripping and indexing stay O(delta). */
export function recordMachineServiceLogPageChunk(page: NativeLogPage, previous: NativeLogPage | undefined, chunk: string): void {
    const prev = previous ? (pageChunkNodes.get(previous) ?? { prev: null, text: previous.text }) : null;
    pageChunkNodes.set(page, { prev, text: chunk });
}

function collectChunksSince(node: LogChunkNode, stopAt: LogChunkNode | null): string[] | null {
    const reversed: string[] = [];
    let current: LogChunkNode | null = node;
    while (current && current !== stopAt) {
        reversed.push(current.text);
        current = current.prev;
    }
    if (current !== stopAt) return null;
    reversed.reverse();
    return reversed;
}

function countNewlines(text: string): number {
    let count = 0;
    for (let i = 0; i < text.length; i += 1) {
        if (text.charCodeAt(i) === 10) count += 1;
    }
    return count;
}

function appendStrippedChunk(state: StrippedFragmentsState, chunk: string): StrippedFragmentsState {
    if (chunk.length === 0) return state;
    const combined = state.pendingTail.length > 0 ? state.pendingTail + chunk : chunk;
    const stripped = combined.replace(COMPOSE_PROJECT_PREFIX, '');
    const tailWindowStart = Math.max(0, stripped.length - COMPOSE_PROJECT_MAX_OVERLAP);
    const tailMatch = COMPOSE_PROJECT_INCOMPLETE_TAIL.exec(stripped.slice(tailWindowStart));
    const splitAt = tailMatch ? tailWindowStart + tailMatch.index : stripped.length;
    const emitted = stripped.slice(0, splitAt);
    const pendingTail = stripped.slice(splitAt);
    if (emitted.length === 0) {
        return pendingTail === state.pendingTail ? state : { ...state, pendingTail };
    }
    const fragment: LogFragment = { text: emitted, startLine: state.nextLine, startByte: state.nextByte };
    return {
        fragments: [...state.fragments, fragment],
        pendingTail,
        nextLine: state.nextLine + countNewlines(emitted),
        nextByte: state.nextByte + encoder.encode(emitted).length,
    };
}

function stripPageFromStart(page: NativeLogPage, initialState: StrippedFragmentsState = EMPTY_STRIP_STATE): StrippedFragmentsState {
    const node = pageChunkNodes.get(page);
    if (!node) return appendStrippedChunk(initialState, page.text);
    const chunks = collectChunksSince(node, null) ?? [page.text];
    let state = initialState;
    for (const chunk of chunks) state = appendStrippedChunk(state, chunk);
    return state;
}

/**
 * A cursorless tail can drop its head while retaining the same stream. Carry forward
 * positions only across a matching suffix, including a head cut in the middle of a line.
 */
function alignReplacementTail(state: StrippedFragmentsState, previous: LogIndexV1): StrippedFragmentsState {
    const text = state.fragments.map(fragment => fragment.text).join('') + state.pendingTail;
    const lines = previous.lines;
    const last = lines.at(-1);
    if (!text || !last) return state;
    const earlier = lines.map(line => line.originalText).join('');
    const newline = text.indexOf('\n');
    const head = newline === -1 ? text : text.slice(0, newline + 1);
    let offset = 0;
    let startLine = last.number + 1;
    let startByte = last.originalStartByte + encoder.encode(last.originalText).length;
    for (const line of lines) {
        const original = line.originalText;
        const cut = Math.max(0, original.length - head.length);
        const start = offset + cut;
        if (text.startsWith(earlier.slice(start))) {
            startLine = line.number;
            startByte = line.originalStartByte + encoder.encode(original.slice(0, cut)).length;
            break;
        }
        offset += original.length;
    }
    const lineShift = startLine - 1;
    return {
        ...state,
        fragments: state.fragments.map(fragment => ({
            ...fragment, startLine: fragment.startLine + lineShift, startByte: fragment.startByte + startByte,
        })),
        nextLine: state.nextLine + lineShift,
        nextByte: state.nextByte + startByte,
    };
}

export type MachineServiceLogProjection =
    | Readonly<{ kind: 'index'; index: LogIndexV1; truncated: boolean; secretMasking: boolean }>
    | Readonly<{ kind: 'sourceChanged'; index: LogIndexV1 | null }>
    /** `recipeRemedy`: the source's own named recipe that would let it read (the journal reader for a refused journal). */
    | Readonly<{ kind: 'unavailable'; reason: ManagedServiceUnavailableReasonV1; recipeRemedy?: MachineRecipeReferenceV1 }>;

/** Admit only the two finite native pages. Forge owns byte/ANSI indexing and all line projections. */
export function buildMachineServiceLogIndex(input: Readonly<{
    sourceKey: string;
    first: ManagedServiceNativeLogResultV1;
    followed?: ManagedServiceNativeLogResultV1;
    baseline?: LogIndexV1;
    /** False when the followed read is the latest window (a tail read without a cursor), not a continuation. */
    continues?: boolean;
}>): MachineServiceLogProjection {
    const { first, followed } = input;
    if (first.kind === 'unavailable') return { kind: 'unavailable', reason: first.reason,
        ...(first.recipeRemedy ? { recipeRemedy: first.recipeRemedy } : {}) };
    const previous = input.baseline?.sourceKey === input.sourceKey ? input.baseline : null;
    // A source transition is not an authority withdrawal. Keep only this exact
    // source/Account's already-admitted finite observation until Read again.
    if (first.kind === 'source-changed' || followed?.kind === 'source-changed')
        return { kind: 'sourceChanged', index: previous };
    if (followed?.kind === 'page' && followed.page.sourceRevision !== first.page.sourceRevision) {
        return { kind: 'sourceChanged', index: previous };
    }
    const next = followed?.kind === 'page' ? followed.page : null;
    // A cursor page continues exact bytes. Without a cursor the live answer is a replacement tail.
    const append = first.page.nextCursor !== null && input.continues !== false;
    const cached = previous ? indexStripStates.get(previous) : undefined;
    let firstState: StrippedFragmentsState;
    let state: StrippedFragmentsState;
    let lastChunkNode: LogChunkNode | null = null;
    const replacementBaseline = previous && cached?.sourceRevision === first.page.sourceRevision ? previous : null;
    if (next && !append) {
        firstState = EMPTY_STRIP_STATE;
        const nextNode = pageChunkNodes.get(next) ?? null;
        const delta = cached && cached.sourceRevision === first.page.sourceRevision && nextNode && cached.lastChunkNode
            ? collectChunksSince(nextNode, cached.lastChunkNode) : null;
        if (delta && cached) {
            state = cached.state;
            for (const chunk of delta) state = appendStrippedChunk(state, chunk);
        } else {
            state = stripPageFromStart(next);
            if (next.truncated && replacementBaseline) state = alignReplacementTail(state, replacementBaseline);
        }
        lastChunkNode = nextNode;
    } else if (next && append) {
        const nextNode = pageChunkNodes.get(next) ?? null;
        if (cached && cached.sourceRevision === first.page.sourceRevision && cached.firstPage === first.page) {
            firstState = cached.firstState;
            const delta = nextNode && cached.lastChunkNode ? collectChunksSince(nextNode, cached.lastChunkNode) : null;
            if (delta) {
                state = cached.state;
                for (const chunk of delta) state = appendStrippedChunk(state, chunk);
            } else if (!cached.hasFollowed) {
                state = stripPageFromStart(next, firstState);
            } else {
                state = stripPageFromStart(next, firstState);
            }
        } else {
            firstState = stripPageFromStart(first.page);
            state = stripPageFromStart(next, firstState);
        }
        lastChunkNode = nextNode;
    } else {
        const firstNode = pageChunkNodes.get(first.page) ?? null;
        const delta = cached && cached.sourceRevision === first.page.sourceRevision && !cached.hasFollowed && firstNode && cached.lastChunkNode
            ? collectChunksSince(firstNode, cached.lastChunkNode) : null;
        if (delta && cached) {
            state = cached.state;
            for (const chunk of delta) state = appendStrippedChunk(state, chunk);
            firstState = state;
        } else {
            firstState = stripPageFromStart(first.page);
            if (first.page.truncated && first.page.nextCursor === null && replacementBaseline && !cached?.hasFollowed)
                firstState = alignReplacementTail(firstState, replacementBaseline);
            state = firstState;
        }
        lastChunkNode = firstNode;
    }
    const fragments = state.pendingTail.length > 0
        ? [...state.fragments, { text: state.pendingTail, startLine: state.nextLine, startByte: state.nextByte }]
        : state.fragments;
    const start = fragments[0];
    const continuation = next ? next.nextCursor : first.page.nextCursor;
    const index = buildLogIndexV1({
        sourceKey: input.sourceKey, positionBasis: 'page', baseline: input.baseline,
        log: start
            ? { logId: first.page.sourceRevision, startLine: start.startLine, startByte: start.startByte, complete: false, continuation, fragments }
            : { logId: first.page.sourceRevision, startLine: 1, startByte: 0, complete: false, continuation, text: '' },
    });
    indexStripStates.set(index, {
        sourceRevision: first.page.sourceRevision,
        firstPage: first.page,
        firstState,
        lastChunkNode,
        hasFollowed: next !== null,
        state,
    });
    // The source's own notice that masking is incomplete stays beside the log, never one of its lines.
    const secretMasking = (next ?? first.page).secretMasking === 'incomplete';
    return { kind: 'index', index, truncated: next ? next.truncated || append && first.page.truncated : first.page.truncated,
        secretMasking };
}

/**
 * Happier names every Compose project `happier-<64 hex>`, and Compose prefixes each container, volume and network
 * with it, so a deployment's lines would carry the same 72 characters each. People know these resources by their
 * service, volume or network name: the prefix is dropped here, once, so lines, Find and Copy all read the same text.
 * Download still walks the source's own pages unchanged.
 */
const COMPOSE_PROJECT_PREFIX = /happier-[0-9a-f]{64}[-_]/gu;
const COMPOSE_PROJECT_MAX_OVERLAP = 72;
const COMPOSE_PROJECT_INCOMPLETE_TAIL = /(?:happier-[0-9a-f]{0,64}|happie|happi|happ|hap|ha|h)$/u;
