import type { Message } from '@happier-dev/session-core/messages';

import type { TranscriptListOrientation } from '@/components/sessions/transcript/listOrientation';
import {
    resolveTranscriptRunRowTrailingGapPx,
    type TranscriptRhythmLayout,
    type TranscriptRhythmRole,
} from '@/components/sessions/transcript/messageActions/messageActionNeighbourGap';

const EMPTY_RUN_ROW_TRAILING_GAPS: ReadonlyMap<string, number> = new Map<string, number>();
const EMPTY_FOLD_BODY_ROW_IDS: ReadonlySet<string> = new Set<string>();

/** Any transcript list's row: the main list's and the chain list's rows share these kinds. */
type RhythmItem = Readonly<{ id: string; kind: string; messageId?: string; expanded?: boolean }>;

type RhythmInputs = Readonly<{
    getMessageById: (messageId: string) => Message | null;
    /** Tool rows are one-line run rows only in the activity feed; in `cards` mode a tool row is a whole card. */
    toolRowsAreRuns: boolean;
    /**
     * An inline thought that is folded to its one line. It draws no action row until it is opened
     * (`MessageView`), so it has no band of its own and joins its run like any other run row.
     */
    isThinkingFolded?: (messageId: string) => boolean;
}>;

/** What a list row is to the transcript's rhythm (`messageActionNeighbourGap.ts`). */
export function resolveTranscriptItemRhythmRole(item: RhythmItem, inputs: RhythmInputs): TranscriptRhythmRole {
    if (TOOL_GROUP_ROW_KINDS.has(item.kind)) return 'run';
    if (item.kind !== 'message' || item.messageId === undefined) return 'other';
    const message = inputs.getMessageById(item.messageId);
    if (message?.kind === 'tool-call') return inputs.toolRowsAreRuns ? 'run' : 'other';
    if (message?.kind === 'agent-text') return message.isThinking === true ? 'run' : 'prose';
    return 'other';
}

/**
 * The one folded-thought rule every transcript host passes as `isThinkingFolded`: an inline thought whose host
 * says it is closed. Thinking drawn as a tool card, or hidden, is not an inline thought.
 */
export function createThinkingFoldedPredicate(
    thinkingDisplayMode: string | undefined,
    resolveThinkingExpanded: ((messageId: string) => boolean) | null | undefined,
): ((messageId: string) => boolean) | undefined {
    if (thinkingDisplayMode !== 'inline' || !resolveThinkingExpanded) return undefined;
    return (messageId) => !resolveThinkingExpanded(messageId);
}

/** A Tool calls group's rows: its per-unit rows, a whole group drawn as one row, and a turn's group content. */
const TOOL_GROUP_ROW_KINDS: ReadonlySet<string> = new Set([
    'tool-group-header', 'tool-group-expand', 'tool-group-tool', 'tool-group-footer', 'tool-calls-group', 'tool_calls',
    // A plan step's header is a fold row of the same run.
    'transcript-plan-step',
]);

/** The space after each run row of the rendered list, keyed by row id; rows without an entry decide their own band. */
export function buildTranscriptRunRowTrailingGaps(params: RhythmInputs & Readonly<{
    items: readonly RhythmItem[];
    orientation: TranscriptListOrientation;
    layout: TranscriptRhythmLayout;
    space: Readonly<{ s4: number; s12: number; s16: number }>;
}>): ReadonlyMap<string, number> {
    const items = params.items;
    const count = items.length;
    if (count === 0) return EMPTY_RUN_ROW_TRAILING_GAPS;

    let gaps: Map<string, number> | null = null;
    // Walk from the newest rendered row toward the oldest so each item's newer neighbor
    // (`orientation === 'inverted' ? index - 1 : index + 1`) is already classified in one pass.
    const step = params.orientation === 'inverted' ? 1 : -1;
    let index = params.orientation === 'inverted' ? 0 : count - 1;
    let nextRole: TranscriptRhythmRole | null = null;

    for (let remaining = count; remaining > 0; remaining -= 1, index += step) {
        const item = items[index]!;
        let role: TranscriptRhythmRole;
        let needsGap = false;
        if (TOOL_GROUP_ROW_KINDS.has(item.kind)) {
            role = 'run';
            needsGap = true;
        } else if (item.kind === 'message' && item.messageId !== undefined) {
            const message = params.getMessageById(item.messageId);
            if (message?.kind === 'tool-call') {
                if (params.toolRowsAreRuns) {
                    role = 'run';
                    needsGap = true;
                } else {
                    role = 'other';
                }
            } else if (message?.kind === 'agent-text') {
                if (message.isThinking === true) {
                    role = 'run';
                    needsGap = params.isThinkingFolded?.(message.id) === true;
                } else {
                    role = 'prose';
                }
            } else {
                role = 'other';
            }
        } else {
            role = 'other';
        }

        if (needsGap) {
            (gaps ??= new Map<string, number>()).set(item.id, resolveTranscriptRunRowTrailingGapPx({
                next: nextRole,
                layout: params.layout,
                space: params.space,
                opensBody: item.kind === 'transcript-plan-step' && item.expanded === true,
            }));
        }
        nextRole = role;
    }

    return gaps ?? EMPTY_RUN_ROW_TRAILING_GAPS;
}

/** A list row as the fold-body rule reads it: an open fold's members, or a row naming the messages it draws. */
type FoldBodyItem = Readonly<{
    id: string;
    kind: string;
    expanded?: boolean;
    memberMessageIds?: readonly string[];
    messageId?: string;
    toolMessageId?: string;
    toolMessageIds?: readonly string[];
}>;

/**
 * The rows that sit in an open plan step's body (`by_plan_step`): every row drawing a message the step holds. The
 * row host draws them indented to the step's title beside the fold's gutter line (`TranscriptFoldBody`), one rule
 * for every kind of row; a folded step's rows are not in the list at all.
 */
export function buildTranscriptFoldBodyRowIds(items: readonly FoldBodyItem[]): ReadonlySet<string> {
    let members: Set<string> | null = null;
    for (let i = 0; i < items.length; i += 1) {
        const item = items[i]!;
        if (item.kind === 'transcript-plan-step' && item.expanded === true && item.memberMessageIds?.length) {
            const set = members ?? (members = new Set<string>());
            for (let j = 0; j < item.memberMessageIds.length; j += 1) {
                set.add(item.memberMessageIds[j]!);
            }
        }
    }
    if (members === null) return EMPTY_FOLD_BODY_ROW_IDS;
    let rowIds: Set<string> | null = null;
    for (let i = 0; i < items.length; i += 1) {
        const item = items[i]!;
        if (item.kind === 'transcript-plan-step') continue;
        const messageIds = item.toolMessageIds ?? (item.toolMessageId ?? item.messageId) ?? null;
        const held = typeof messageIds === 'string' ? members.has(messageIds) : messageIds?.some((id) => members!.has(id)) === true;
        if (held) (rowIds ??= new Set<string>()).add(item.id);
    }
    return rowIds ?? EMPTY_FOLD_BODY_ROW_IDS;
}

/**
 * The trailing space as a style drawn inside the row's own (measured) box. One stable object per value, so a
 * memoized row is not re-rendered by a fresh style.
 */
const RUN_ROW_TRAILING_GAP_STYLES = new Map<number, Readonly<{ paddingBottom: number }>>();
export function runRowTrailingGapStyle(gapPx: number | null | undefined): Readonly<{ paddingBottom: number }> | undefined {
    if (gapPx === null || gapPx === undefined) return undefined;
    let style = RUN_ROW_TRAILING_GAP_STYLES.get(gapPx);
    if (!style) {
        style = { paddingBottom: gapPx };
        RUN_ROW_TRAILING_GAP_STYLES.set(gapPx, style);
    }
    return style;
}
