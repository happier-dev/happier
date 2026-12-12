import { transcriptMessageRowOwnsId } from '@/components/sessions/transcript/thinking/thinkingGroupRows';
import { resolvePendingMessageDisplayText } from '@/components/sessions/pending/pendingMessageDisplayText';
import type { ChatListItem } from '@/components/sessions/chatListItems';
import type { TranscriptTurn } from '@/components/sessions/transcript/turnGrouping/buildTranscriptTurns';
import type { TranscriptToolGroupUnitItem } from '@/components/sessions/transcript/turnGrouping/buildTranscriptTurnUnits';
import type { TranscriptWindowGapItem } from '@/components/sessions/transcript/viewport/window/transcriptTargetWindowTypes';
import {
    groupedToolCallRowPaintDependsOnGroupExpansion,
} from '@/components/sessions/transcript/toolCalls/units/groupedToolCallRowRenderDecision';
import {
    getPendingMessageVisualState,
    isPendingMessageProviderDeliveryInFlight,
    resolvePendingMessageHeightBearingChrome,
} from '@/components/sessions/pending/pendingMessageVisualState';
import { resolveSessionActionDraftHeightBearingPaint } from '@/components/sessions/actions/sessionActionDraftPresentation';
import type { ResolveSessionActionFieldOptions } from '@/components/sessions/actions/sessionActionFieldOptions';
import { resolveToolStatusIndicatorKind } from '@/components/tools/shell/presentation/resolveToolStatusIndicatorKind';
import type { Message } from '@/sync/domains/messages/messageTypes';
import type { SessionActionDraft } from '@/sync/domains/sessionActions/sessionActionDraftTypes';
import type { DiscardedPendingMessage, PendingMessage } from '@/sync/domains/state/storageTypes';

import type {
    TranscriptItemHeightRowState,
    TranscriptItemHeightValiditySignature,
} from './transcriptItemHeightCache';
// The reconciler is the single owner of which row states are still GROWING; this module consumes
// that set rather than re-listing it, so a future state cannot diverge between the reservation
// policy and the size-version key.
import { TRANSCRIPT_GROWING_ROW_STATES } from './transcriptMeasurementReconciler';

const TRANSCRIPT_COLLAPSED_TOOL_GROUP_SIGNATURE_PREVIEW_COUNT = 15;

export type TranscriptRowShellItem =
    | ChatListItem
    | {
        kind: 'turn';
        id: string;
        turn: TranscriptTurn;
    }
    | TranscriptToolGroupUnitItem
    | TranscriptWindowGapItem;

function isToolGroupUnitItem(item: TranscriptRowShellItem): item is TranscriptToolGroupUnitItem {
    return (
        item.kind === 'tool-group-header' ||
        item.kind === 'tool-group-expand' ||
        item.kind === 'tool-group-tool' ||
        item.kind === 'tool-group-footer'
    );
}

export function resolveTranscriptItemActiveThinkingMessageId(
    item: TranscriptRowShellItem,
    activeThinkingMessageId: string | null,
): string | null {
    if (!activeThinkingMessageId) return null;
    if (item.kind === 'message') {
        return transcriptMessageRowOwnsId(item, activeThinkingMessageId) ? item.messageId : null;
    }
    if (item.kind === 'turn') {
        return turnContainsMessageId(item.turn, activeThinkingMessageId) ? activeThinkingMessageId : null;
    }
    return null;
}

export function resolveTranscriptRowItemType(params: Readonly<{
    activeThinkingMessageId: string | null;
    getMessageById: (messageId: string) => Message | null;
    item: TranscriptRowShellItem;
}>): string {
    const { item } = params;
    if (item.kind === 'message') {
        return resolveMessageRowType(params.getMessageById(item.messageId), params.activeThinkingMessageId);
    }
    if (item.kind === 'tool-calls-group') return 'tool-group';
    if (isToolGroupUnitItem(item)) return item.kind;
    if (item.kind === 'pending-queue') return 'pending-action';
    if (item.kind === 'pending-user-action') return 'pending-action';
    if (item.kind === 'action-draft') return 'pending-action';
    if (item.kind === 'fork-divider') return 'fork-divider';
    if (item.kind === 'transcript-window-gap') return 'transcript-window-gap';
    if (item.kind === 'turn') {
        if (item.turn.content.some((content) => content.kind === 'tool_calls')) return 'turn:tool';
        const messageIds = collectMessageIdsFromTurn(item.turn);
        if (messageIds.some((messageId) => {
            const message = params.getMessageById(messageId);
            return message?.kind === 'agent-text' && (message.isThinking === true || message.id === params.activeThinkingMessageId);
        })) {
            return 'turn:thinking';
        }
        return 'turn:text';
    }
    return 'message:agent';
}

export function buildTranscriptRowShellSignature(params: Readonly<{
    activeThinkingMessageId: string | null;
    expandedToolCallsAnchorMessageIds: ReadonlySet<string>;
    forkMessageMetadataById: Readonly<Record<string, { originSessionId: string; isReadOnlyContext: boolean }>> | null;
    getMessageById: (messageId: string) => Message | null;
    /**
     * R1: message structural keys are revision-based, never content-based. The store bumps
     * `messageRevisionsById` exactly when a message is written, so `id + revision` invalidates
     * whenever content can have changed — without serializing the (potentially multi-MB) message.
     * Returning `null` (message without a tracked revision, e.g. fork-context messages) falls
     * back to the legacy content signature for that message only.
     */
    getMessageRevisionById: (messageId: string) => number | null;
    groupingMode: string;
    item: TranscriptRowShellItem;
    latestCommittedActivityKey: string | null;
    /**
     * F-4: the option list an `action-draft` row's `select` / `multiselect` fields paint. The card
     * resolves this from a settings subscription it owns, and an OFFSCREEN row has no card — so the
     * producer of the key has to carry it. `useTranscriptItemsPipeline` takes it from
     * `useSessionActionFieldOptionsForRowHeight`, whose whole job is to be the narrowest subscription
     * that answers this question. Rows other than `action-draft` never call it.
     */
    resolveActionDraftFieldOptions: ResolveSessionActionFieldOptions;
    /**
     * Whether an agent reply's suggested-reply buttons are hidden because the user answered. The
     * buttons collapse without a content write, so an offscreen row needs this to drop the height it
     * was measured at while they showed.
     */
    resolveSuggestedRepliesAnswered: (message: Message) => boolean;
    resolveThinkingExpanded: (messageId: string) => boolean;
    sessionActive: boolean;
    widthBucket: string;
    fontScaleKey: string;
}>): TranscriptItemHeightValiditySignature {
    const item = params.item;
    const base = {
        itemId: item.id,
        kind: resolveTranscriptRowItemType({
            activeThinkingMessageId: params.activeThinkingMessageId,
            getMessageById: params.getMessageById,
            item,
        }),
        widthBucket: params.widthBucket,
        fontScaleKey: params.fontScaleKey,
        groupingMode: params.groupingMode || 'linear',
        forkContextKey: resolveForkContextKeyForItem(item, params.forkMessageMetadataById),
    } as const;

    if (item.kind === 'message') {
        const message = params.getMessageById(item.messageId);
        const rowState = resolveMessageRowState({
            activeThinkingMessageId: resolveTranscriptItemActiveThinkingMessageId(item, params.activeThinkingMessageId),
            isLatestCommittedActivity: transcriptMessageRowOwnsId(item, params.latestCommittedActivityKey),
            message,
            sessionActive: params.sessionActive,
        });
        return {
            ...base,
            // R2: a row classified GROWING keeps its own measurement across the writes that grow it
            // — see `buildGrowingMessageShellStructuralKey`. P2 scoped that classification to the
            // rows that can actually grow; `resolveMessageRowState` owns the decision.
            structuralKey: TRANSCRIPT_GROWING_ROW_STATES.has(rowState)
                ? buildGrowingMessageShellStructuralKey(item.messageId)
                : item.thinkingGroupMessageIds
                    ? item.thinkingGroupMessageIds.map((messageId) => buildMessageShellStructuralKey(
                        messageId,
                        messageId === item.messageId ? message : params.getMessageById(messageId),
                        params.getMessageRevisionById(messageId),
                    )).join('|')
                    : buildMessageShellStructuralKey(item.messageId, message, params.getMessageRevisionById(item.messageId)),
            expansionKey: [
                'tools:none',
                buildThinkingExpansionKey({
                    getMessageById: params.getMessageById,
                    messageIds: [item.messageId],
                    resolveThinkingExpanded: params.resolveThinkingExpanded,
                }),
                buildSuggestedRepliesExpansionKey({
                    getMessageById: params.getMessageById,
                    messageIds: [item.messageId],
                    resolveSuggestedRepliesAnswered: params.resolveSuggestedRepliesAnswered,
                }),
            ].join('|'),
            rowState,
        };
    }

    if (item.kind === 'tool-calls-group') {
        const messageStates = item.toolMessageIds.map((messageId) => resolveMessageRowState({
            activeThinkingMessageId: params.activeThinkingMessageId,
            isLatestCommittedActivity: messageId === params.latestCommittedActivityKey,
            message: params.getMessageById(messageId),
            sessionActive: params.sessionActive,
        }));
        return {
            ...base,
            structuralKey: buildToolGroupShellStructuralKey({
                id: item.id,
                getMessageById: params.getMessageById,
                getMessageRevisionById: params.getMessageRevisionById,
                expandedToolCallsAnchorMessageIds: params.expandedToolCallsAnchorMessageIds,
                toolMessageIds: item.toolMessageIds,
            }),
            expansionKey: [
                buildToolExpansionKey(item.toolMessageIds, params.expandedToolCallsAnchorMessageIds),
                'thinking:none',
            ].join('|'),
            rowState: messageStates.includes('tool-progress') ? 'tool-progress' : 'stable',
        };
    }

    // Per-unit tool-group rows (N2c): deliberately SMALL structural keys so the height
    // cache stays valid across sibling churn — caps key on group facts only, tool rows
    // key on their OWN message revision (plus group expansion only where it can change
    // what the row paints — see F-P1 below).
    if (item.kind === 'tool-group-header') {
        // F-P1: expansion is NOT an input here. The header's only expansion-dependent output is a
        // 16px chevron in a row whose height is set by its 13px title text, and the live per-variant
        // header measurement behind `estimateTranscriptRowHeightFromCache` has no expanded/collapsed
        // split for exactly that reason. Keying on it only discarded the header's measured height
        // (Legend `validateItemSizeVersion` drops `sizesKnown` + `sizes`) on every tap.
        return {
            ...base,
            structuralKey: buildStableJsonSignature({
                groupId: item.groupId,
                count: item.toolMessageIds.length,
                status: buildToolStatusSummary({
                    getMessageById: params.getMessageById,
                    toolMessageIds: item.toolMessageIds,
                }),
            }),
            expansionKey: 'tools:none|thinking:none',
            rowState: 'stable',
        };
    }

    if (item.kind === 'tool-group-expand') {
        return {
            ...base,
            structuralKey: buildStableJsonSignature({
                groupId: item.groupId,
                hiddenCount: item.hiddenCount,
            }),
            expansionKey: 'tools:collapsed|thinking:none',
            rowState: 'stable',
        };
    }

    if (item.kind === 'tool-group-tool') {
        const message = params.getMessageById(item.toolMessageId);
        // F-P1: group expansion belongs in this row's size version ONLY when it can change what the
        // row PAINTS. `ChatListInternal` wires Legend's vendored `getItemSizeVersion` to this
        // signature and `validateItemSizeVersion` DELETES `sizesKnown` + `sizes` whenever the version
        // moves, so keying every grouped tool row on expansion made one expand/collapse tap throw
        // away the measured height of every tool row in the group and re-place them from estimates.
        // The renderer module stays the single decision-maker; this only consumes its answer.
        const expansionAffectsPaint = message?.kind === 'tool-call'
            && groupedToolCallRowPaintDependsOnGroupExpansion(message);
        return {
            ...base,
            structuralKey: buildStableJsonSignature({
                groupId: item.groupId,
                groupExpanded: expansionAffectsPaint ? item.expanded : null,
                messageRevision: buildMessageShellStructuralKey(item.toolMessageId, message, params.getMessageRevisionById(item.toolMessageId)),
            }),
            expansionKey: [
                expansionAffectsPaint
                    ? (item.expanded ? 'tools:expanded' : 'tools:collapsed')
                    : 'tools:none',
                'thinking:none',
            ].join('|'),
            rowState: resolveMessageRowState({
                activeThinkingMessageId: params.activeThinkingMessageId,
                isLatestCommittedActivity: item.toolMessageId === params.latestCommittedActivityKey,
                message,
                sessionActive: params.sessionActive,
            }),
        };
    }

    if (item.kind === 'tool-group-footer') {
        return {
            ...base,
            structuralKey: buildStableJsonSignature({ groupId: item.groupId, hasVisibleTools: item.hasVisibleTools }),
            expansionKey: 'tools:none|thinking:none',
            rowState: 'stable',
        };
    }

    if (item.kind === 'turn') {
        const messageIds = collectMessageIdsFromTurn(item.turn);
        const messageStates = messageIds.map((messageId) => resolveMessageRowState({
            activeThinkingMessageId: params.activeThinkingMessageId,
            isLatestCommittedActivity: messageId === params.latestCommittedActivityKey,
            message: params.getMessageById(messageId),
            sessionActive: params.sessionActive,
        }));
        const hasToolProgress = messageStates.includes('tool-progress');
        const hasThinking = messageStates.includes('thinking');
        const hasStreaming = messageStates.includes('streaming');
        return {
            ...base,
            structuralKey: buildTurnShellStructuralKey({
                expandedToolCallsAnchorMessageIds: params.expandedToolCallsAnchorMessageIds,
                getMessageById: params.getMessageById,
                getMessageRevisionById: params.getMessageRevisionById,
                turn: item.turn,
            }),
            expansionKey: [
                buildToolExpansionKey(
                    item.turn.content.flatMap((content) => content.kind === 'tool_calls' ? content.toolMessageIds : []),
                    params.expandedToolCallsAnchorMessageIds,
                ),
                buildThinkingExpansionKey({
                    getMessageById: params.getMessageById,
                    messageIds,
                    resolveThinkingExpanded: params.resolveThinkingExpanded,
                }),
                buildSuggestedRepliesExpansionKey({
                    getMessageById: params.getMessageById,
                    messageIds,
                    resolveSuggestedRepliesAnswered: params.resolveSuggestedRepliesAnswered,
                }),
            ].join('|'),
            rowState: hasToolProgress
                ? 'tool-progress'
                : hasThinking
                    ? 'thinking'
                    : hasStreaming
                        ? 'streaming'
                        : 'stable',
        };
    }

    // J/D2 (2026-07-30): the remaining shapes are keyed on PRESENTATION facts, never on a
    // serialization of the record. `ChatListInternal` wires the vendored Legend
    // `getItemSizeVersion` to this signature and `validateItemSizeVersion` DELETES `sizesKnown` +
    // `sizes` whenever the version moves, while `TranscriptRowShell` additionally calls
    // `resetReservationForStructuralChange` (wiping `minHeight` AND `lastMeasuredHeight`) on an
    // `isStructuralSignatureDelta`. Routing these five through `buildStableJsonSignature(item)`
    // therefore destroyed the row's measured height on every field bump anywhere in the record —
    // and a `PendingMessage` carries `updatedAt` plus the whole `rawRecord`, so every server touch
    // of a queued message (delivery status, outbox operation, send state) re-sized the row from an
    // estimate. Measured native consequence: a ±12.70px scroll oscillation with `contentLength`
    // byte-identical while the pending row is on screen, each reversal re-virtualising the list.
    // This is the same rule message rows already follow (`buildMessageShellStructuralKey`:
    // "Never serialize the message itself"); these shapes never got it.
    if (item.kind === 'pending-queue') {
        // F-P2 (2026-08-10): HEIGHT-bearing presentation only, not visible-state. The J/D2 fix above
        // stopped serializing the record and keyed on `getPendingMessageVisualState(...).kind`
        // instead — but that kind is a STATUS, and the chrome it selects splits in two: the status
        // chip is `position: 'absolute'` (`pendingAffordanceChip`) and cannot move the row at all,
        // while three states paint a real in-flow notice. So a plain send
        // (`saving → send_unconfirmed → queued → delivering`) moved this key two or three times with
        // the painted box byte-identical, and every one of those moves deleted the row's measured
        // size (Legend `validateItemSizeVersion`) and its reservation
        // (`resetReservationForStructuralChange`). `resolvePendingMessageHeightBearingChrome` is the
        // owner's own answer to "which in-flow notice does this row paint", the same rule F-P1 states
        // for grouped tool rows; the block renders from that descriptor, so key and paint cannot
        // drift. `deliveryBlockedPresentation.labelKey` stays because it decides the notice's own
        // copy, hence its line count.
        //
        // The session-runtime inputs (`sessionRuntime`, FIFO predecessor) and the block's own local
        // `materializingLocalIds` are still NOT available here — those flip `queued` ↔
        // `queued_behind_turn` without changing the record, and for that the row's own `onLayout`
        // stays the measurement authority. `hasProviderDeliveryInFlight` IS available and is folded
        // in, because a sibling taking provider custody genuinely adds the wait notice to its
        // neighbours. What matters otherwise is that the key still moves on every change of the
        // queue's COMPOSITION (ids, order, count) and of each message's text extent, which is what
        // `isStructuralSignatureDelta` needs to re-seed the floor when the queue drains.
        // KNOWN RESIDUAL: if a runtime-derived wait notice DISAPPEARS while the same queue stays put,
        // the reservation floor keeps that row's taller measured height (a forcing `minHeight`) until
        // the next composition change, i.e. up to one notice of blank space. That is bounded and
        // transient, and it is the deliberate trade against the previous behaviour, which destroyed
        // the row's measurement on every server tick. Do not buy it back with a ticking field.
        const hasProviderDeliveryInFlight = item.pendingMessages.some(isPendingMessageProviderDeliveryInFlight);
        return {
            ...base,
            structuralKey: [
                ...item.pendingMessages.map((message) => buildPendingMessagePresentationKey(message, hasProviderDeliveryInFlight)),
                ...item.discardedMessages.map((message) => buildDiscardedPendingMessagePresentationKey(message)),
            ].join('|'),
            expansionKey: 'tools:none|thinking:none',
            rowState: 'pending-action',
        };
    }

    if (item.kind === 'pending-user-action') {
        // `request.arguments` is arbitrary provider payload (unbounded) and is immutable for a given
        // request id, so it is identity, not a signature input.
        return {
            ...base,
            structuralKey: `${item.request.id}:${item.request.kind}:${item.request.tool}`,
            expansionKey: 'tools:none|thinking:none',
            rowState: 'pending-action',
        };
    }

    if (item.kind === 'action-draft') {
        // F-P3 (2026-08-10): same rule as the pending row above — HEIGHT-bearing presentation only.
        // See `buildActionDraftPresentationKey` for why `status` is deliberately absent.
        return {
            ...base,
            structuralKey: buildActionDraftPresentationKey(item.draft, params.resolveActionDraftFieldOptions),
            expansionKey: 'tools:none|thinking:none',
            rowState: 'pending-action',
        };
    }

    if (item.kind === 'fork-divider') {
        return {
            ...base,
            structuralKey: `${item.parentSessionId}:${item.childSessionId}:${item.parentCutoffSeqInclusive}`,
            expansionKey: 'tools:none|thinking:none',
            rowState: 'stable',
        };
    }

    if (item.kind === 'transcript-window-gap') {
        return {
            ...base,
            structuralKey: `${item.id}:${item.direction}`,
            expansionKey: 'tools:none|thinking:none',
            rowState: 'stable',
        };
    }

    // Exhaustive: a NEW row shape must declare its own presentation-scoped key rather than silently
    // inheriting a whole-record serialization in this per-row-per-render path.
    const unhandled: never = item;
    return {
        ...base,
        structuralKey: (unhandled as { id?: string }).id ?? 'unknown',
        expansionKey: 'tools:none|thinking:none',
        rowState: 'stable',
    };
}

/**
 * Text extent BOUNDED BY THE BOX THAT PAINTS IT. THE rule for keying a painted line, used by every
 * row that paints live text. A painted line can be very large (a pasted spec) and this runs per row
 * per render, so the key carries only the facts that decide how many lines the box paints.
 *
 * `maxLines` is the painter's own clamp — a `numberOfLines` on the `Text`, or a `multiline={false}`
 * `TextInput`, which is a clamp of one — and `null` means the box grows with its content.
 *
 *   - UNBOUNDED box: rendered length AND hard line breaks. Both can add a line.
 *   - CLAMP OF ONE: a constant. No value it can hold paints a second line, so neither its length nor
 *     its hard breaks are height-bearing.
 *   - CLAMP OF TWO OR MORE: rendered length AND hard line breaks, the breaks capped at
 *     `maxLines - 1`. Such a box is NOT height-invariant in its text — it paints one line while the
 *     value fits and `maxLines` once it does not — so length stays in exactly as it does for an
 *     unbounded box. The cap is what keeps breaks the clamp already swallows out of the key.
 *
 * Keying a live line VERBATIM is the churn defect (F-P2 / F-P3): the same box repainted at the same
 * height would delete the row's measured size on every tick through `validateItemSizeVersion`.
 * Keying a SINGLE-LINE box by its length is the same defect one level down (V-1 / V-2): a user
 * typing in a single-line input, or a counter stepping `9 / 10 -> 10 / 10`, moved the key with the
 * painted box byte-identical.
 *
 * F-1 (2026-08-11): V-2 dropped length at ANY clamp, which over-corrected into the opposite defect.
 * Every case V-2 measured — `9 / 10 -> 10 / 10`, `99 -> 100 / 200`, `Compiling -> Linking` — paints
 * inside a clamp of ONE; dropping length inside a clamp of TWO was a real UNDER-key, and an
 * offscreen row whose two-line label grew kept a stale measured height and a stale floor. The drop
 * is therefore restricted to the clamp that can actually pay for it.
 *
 * The residual is deliberate and bounded, and it is the same residual in both directions: two
 * same-length strings of different glyph widths can wrap differently without moving the key. The
 * row's own `onLayout` stays the measurement authority for that — the same trade this file has
 * always made for the pending prompt.
 */
function buildTextExtentPresentationKey(rendered: string, maxLines: number | null): string {
    let newlines = 0;
    for (let i = 0; i < rendered.length; i += 1) {
        if (rendered.charCodeAt(i) === 10) newlines += 1;
    }
    if (maxLines === null) return `${rendered.length}n${newlines}`;
    if (maxLines <= 1) return `c${maxLines}`;
    return `c${maxLines}:${rendered.length}n${Math.min(newlines, maxLines - 1)}`;
}

/**
 * Reads `resolvePendingMessageDisplayText` — the same string `PendingMessagesTranscriptBlock` renders.
 *
 * Keyed as UNBOUNDED. Observed 2026-08-11 and deliberately left alone this round: the block paints
 * that text through `numberOfLines={collapsedLines}` while the message is COLLAPSED, so this is an
 * over-key of the same family as V-1 — but the clamp comes from the
 * `transcriptPendingMessageCollapsedLines` SETTING and the collapsed/expanded state is the block's
 * own local state, neither of which reaches this module. Fixing it needs that state threaded in, not
 * a hardcoded clamp here, which would UNDER-key the expanded message.
 */
function buildPendingTextPresentationKey(message: Pick<PendingMessage, 'text' | 'displayText' | 'rawRecord'>): string {
    return buildTextExtentPresentationKey(resolvePendingMessageDisplayText(message), null);
}

function buildPendingMessagePresentationKey(
    message: PendingMessage,
    hasProviderDeliveryInFlight: boolean,
): string {
    const visualState = getPendingMessageVisualState(message, { hasProviderDeliveryInFlight });
    return [
        message.id,
        message.localId ?? '',
        resolvePendingMessageHeightBearingChrome(visualState),
        visualState.deliveryBlockedPresentation?.labelKey ?? '',
        buildPendingTextPresentationKey(message),
    ].join(':');
}

function buildDiscardedPendingMessagePresentationKey(message: DiscardedPendingMessage): string {
    return [
        'discarded',
        message.id,
        message.localId ?? '',
        message.discardedReason ? 'reason' : '',
        buildPendingTextPresentationKey(message),
    ].join(':');
}

/**
 * A draft row paints an action form, so the row's height moves with WHICH fields that form paints and
 * with how much text each of them displays — both read off the painter,
 * `resolveSessionActionDraftHeightBearingPaint`, exactly as the pending row's chrome is.
 *
 * F-P3 (2026-08-10): `draft.status` is DELIBERATELY absent, for the same reason `visualState.kind`
 * left the pending row's key. `SessionActionDraftCard` reads `props.draft.status` in exactly three
 * places — `ActionInputFields.editable` (forwarded only to `TextInput.editable` and
 * `Pressable.disabled`), the cancel button's `disabled`, and both buttons' `opacity`. None of them
 * adds, removes, or reflows a box, so `editing -> running` on every action start moved this key with
 * the painted card byte-identical, and every move deleted the row's measured size (Legend
 * `validateItemSizeVersion`) and its reservation (`resetReservationForStructuralChange`). That
 * invariant is pinned at the owner by
 * `SessionActionDraftCard.test.tsx#paints byte-identical in-flow chrome for every draft status`.
 *
 * F-P6 (2026-08-11), the CONVERSE, found while auditing F-P3: what remained was still a PROXY over
 * the raw payload (top-level key count + summed top-level string lengths), and a proxy is blind the
 * other way. The card's visible field SET is a function of the input VALUES (`visibleWhen`), and
 * `review.start` drives all three of its conditional fields from an OBJECT (`base.kind`) or an ARRAY
 * (`engineIds`) — both scored as zero by that proxy — so a labelled `TextInput` appeared or vanished
 * with the key byte-identical, and the reconciler handed the taller frame the shorter row's floor.
 * Nested and array-valued text (`base.baseBranch`, `engines.coderabbit.configFiles`) was invisible
 * for the same reason. Keying the PAINT rather than the payload fixes all of it at once; the field
 * `disabled` flag stays out, because like `status` it only reaches a chip's opacity.
 *
 * V-1 (2026-08-11): F-P6 over-corrected. It keyed EVERY text field by extent, and most of them paint
 * a `multiline={false}` `TextInput` — one line tall for every value — so the key moved on every
 * keystroke in a `text` field or a comma `text_list`, which the pre-F-P6 key did not do. The
 * descriptor now names each field's box (`textBox.maxLines`) and the bounded extent rule above does
 * the rest: extent where the box grows, a constant where it cannot.
 *
 * V-4 (2026-08-11): `errorLine` is now the line the card actually paints — `validationError ??
 * draft.error` — resolved by the descriptor. It is keyed by extent rather than presence because a
 * one-line failure and a pasted stack trace are different heights, and it is UNBOUNDED because the
 * card's notice `<Text>` carries no `numberOfLines`.
 *
 * F-4 (2026-08-11): the OPTION LIST of a `select` / `multiselect` is keyed too, and it is the last
 * height-bearing input this row had left outside the key. `ActionInputFields` paints one chip per
 * option into a `flexDirection: 'row', flexWrap: 'wrap'` container, so gaining or losing a chip can
 * add or remove a wrapped line — and the list is a function of the SYNCED
 * `backendEnabledByTargetKey` setting, so another device can change it while this row is offscreen,
 * where no `onLayout` exists and the reconciler's floor is monotonic within one structuralKey.
 *
 * WHAT is keyed, and why not less: each option's LABEL, under the same bounded-extent rule as every
 * other painted line (the chip's `<Text>` carries no `numberOfLines`, so it is unbounded), in PAINT
 * ORDER.
 *   - A bare COUNT is not enough: two lists of the same length whose labels differ in width wrap
 *     differently in that `flexWrap` row, and ../dev additionally lets the capabilities snapshot
 *     rename an option at an unchanged id.
 *   - An unordered SET of option VALUES is not enough either: it is blind to a label change at an
 *     unchanged value, and to a reorder, which repacks the wrapped rows.
 *   - `disabled` is deliberately EXCLUDED. Like `draft.status` in F-P3 it reaches only the chip's
 *     `opacity` and its press handler. Excluding it is also what keeps the async
 *     machine-capabilities snapshot — the one input that flips it — out of the transcript's
 *     subscriptions entirely.
 * The residual is the corridor's usual one and is stated once above: two labels of the same length
 * and different glyph widths can wrap differently without moving the key.
 */
function buildActionDraftPresentationKey(
    draft: SessionActionDraft,
    resolveFieldOptions: ResolveSessionActionFieldOptions,
): string {
    const paint = resolveSessionActionDraftHeightBearingPaint({
        draft,
        sessionId: draft.sessionId,
        resolveFieldOptions,
    });
    return [
        draft.id,
        draft.actionId,
        buildTextExtentPresentationKey(paint.errorLine, null),
        paint.fields
            .map((entry) => `${entry.field.path}@${entry.field.widget}${
                entry.textBox === null ? '' : `=${buildTextExtentPresentationKey(entry.textBox.text, entry.textBox.maxLines)}`
            }${
                entry.options === null
                    ? ''
                    : `#${entry.options.map((option) => buildTextExtentPresentationKey(option.label, null)).join('/')}`
            }`)
            .join(','),
    ].join(':');
}

function resolveForkContextKeyForItem(
    item: TranscriptRowShellItem,
    forkMessageMetadataById: Readonly<Record<string, { originSessionId: string; isReadOnlyContext: boolean }>> | null,
): string {
    if (item.kind === 'fork-divider') {
        return `fork-divider:${item.parentSessionId}:${item.childSessionId}:${item.parentCutoffSeqInclusive}`;
    }
    if ('originSessionId' in item && item.originSessionId) {
        return `fork:${item.originSessionId}:${item.isReadOnlyContext === true ? 'readonly' : 'active'}`;
    }
    if (item.kind === 'turn') {
        const messageIds = collectMessageIdsFromTurn(item.turn);
        for (const messageId of messageIds) {
            const metadata = forkMessageMetadataById?.[messageId];
            if (metadata) {
                return `fork:${metadata.originSessionId}:${metadata.isReadOnlyContext ? 'readonly' : 'active'}`;
            }
        }
    }
    return 'fork:root';
}

function turnContainsMessageId(turn: TranscriptTurn, messageId: string): boolean {
    if (turn.userMessageId === messageId) return true;
    for (const content of turn.content) {
        if (content.kind === 'message') {
            if (content.messageId === messageId) return true;
            continue;
        }
        if (content.toolMessageIds.includes(messageId)) return true;
    }
    return false;
}

export function collectMessageIdsFromTurn(turn: TranscriptTurn): string[] {
    const ids: string[] = [];
    if (turn.userMessageId) ids.push(turn.userMessageId);
    for (const content of turn.content) {
        if (content.kind === 'message') {
            ids.push(content.messageId);
            continue;
        }
        for (const toolMessageId of content.toolMessageIds) {
            ids.push(toolMessageId);
        }
    }
    return ids;
}

/**
 * C1 (T2): the FlashList recycle type must be SHAPE-only, never SIZE-based. A length-gated
 * short/long split flips the type mid-stream (at the old 512-char threshold), remounting the cell
 * into a different recycle pool and stranding it at an unmeasured estimate for >=1 frame — the prime
 * overlap trigger. Thinking is kept as a genuinely distinct rendered shell shape; only the size flip
 * was the bug. See `.reviews/2026-06-14-091335-transcript-deep-audit/subagents/19-design-C1-measurement.md`.
 */
function resolveMessageRowType(message: Message | null, activeThinkingMessageId: string | null): string {
    if (!message) return 'message:agent';
    if (message.kind === 'tool-call') return 'message:tool';
    if (message.kind === 'agent-text') {
        if (message.isThinking === true || message.id === activeThinkingMessageId) return 'message:thinking';
        return 'message:agent';
    }
    if (message.kind === 'user-text') {
        return 'message:user';
    }
    return 'message:agent';
}

function buildMessageShellStructuralKey(
    messageId: string,
    message: Message | null,
    revision: number | null,
): string {
    if (!message) return `${messageId}:missing`;
    // R1: revision-keyed — the store bumps the revision on every write of this message, so
    // `id + revision` changes exactly when the message content can have changed. Never
    // serialize the message itself (tool results reach tens of MB).
    if (typeof revision === 'number' && Number.isFinite(revision)) {
        return `${messageId}:r${Math.trunc(revision)}`;
    }
    return buildStableJsonSignature(message);
}

/**
 * R2 (2026-08-10) — the structural key of a row classified GROWING carries identity only.
 *
 * P2 (2026-08-10) narrowed what "growing" means. `resolveMessageRowState` decides it, and it is a
 * LIVENESS test intersected with the one message kind whose body arrives incrementally
 * (`agent-text`) — it is NOT a proof that this particular row is still receiving content. A finished
 * agent reply that is still the tail of an active session stays growing-classified until the next
 * message commits, because no per-row growth signal exists to intersect with (see that function).
 * The consequence to hold in mind when reading the guarantee below: the revision is dropped for that
 * finished tail row too, so a REWRITE of it while it is unmounted keeps a stale size until it
 * remounts. Everything else here is unchanged.
 *
 * `ChatListInternal` wires the vendored Legend `getItemSizeVersion` to
 * `buildTranscriptItemHeightSignatureKey(...)`, and `validateItemSizeVersion` answers a moved
 * version by deleting the row's `sizesKnown` AND `sizes` entries. Because
 * {@link buildMessageShellStructuralKey} is revision-keyed and the store bumps a message's revision
 * on EVERY write, a streaming reply's own measured height was deleted on every chunk and the list
 * was re-positioned from `getEstimatedItemSize` for the whole time the user was watching it — the
 * reported down-then-up excursion. Tuning that estimate was treating the symptom; the discard is
 * the defect.
 *
 * A growing row does not need the version to re-measure: a MOUNTED Legend container carries a live
 * `onLayout` (`processContainerLayout` -> `updateItemSizes`) and, on the New Architecture, an
 * unconditional `useLayoutEffect` that re-schedules its own layout on every commit
 * (`@legendapp/list` 3.3.3 `useContainerMeasurement`). The version's real job is the row that
 * CANNOT re-measure itself — one scrolled out of the render window, with no container and no
 * onLayout — and every such change is still keyed: `kind`, `expansionKey`, `widthBucket`,
 * `fontScaleKey`, `groupingMode`, `forkContextKey` and `rowState` are all separate members of the
 * signature, so a collapse, a kind flip, a resize and the streaming -> stable finalize each still
 * move the version. Only the per-write revision of a row that is growing on screen is dropped.
 *
 * This is scoped to {@link TRANSCRIPT_GROWING_ROW_STATES} because those are exactly the states in
 * which `structuralKey` has no other live consumer: `isFloorShapeValid` returns before comparing it
 * for a growing floor, `isStructuralSignatureDelta` skips its `structuralKey` clause when either
 * side is growing, `hasStructuralDelta` never reads it, and the exact-height LRU cache is written
 * and read only for `stable` rows (`isTranscriptItemHeightSignatureStable`). Deleting the revision
 * here therefore removes the discard and nothing else.
 *
 * `tool-progress` is deliberately NOT included even though a running tool also grows: the reconciler
 * classifies it as SHRINK-CAPABLE (a `permission_pending` -> `running` collapse keeps that same row
 * state, so no other signature member moves) and its measured height genuinely must be dropped when
 * the row shrinks offscreen. Extending this rule to it needs its own evidence, not a symmetry
 * argument.
 */
function buildGrowingMessageShellStructuralKey(messageId: string): string {
    return `${messageId}:growing`;
}

function buildTurnShellStructuralKey(params: Readonly<{
    expandedToolCallsAnchorMessageIds: ReadonlySet<string>;
    getMessageById: (messageId: string) => Message | null;
    getMessageRevisionById: (messageId: string) => number | null;
    turn: TranscriptTurn;
}>): string {
    const messageRevisions: string[] = [];
    if (params.turn.userMessageId) {
        messageRevisions.push(buildMessageShellStructuralKey(
            params.turn.userMessageId,
            params.getMessageById(params.turn.userMessageId),
            params.getMessageRevisionById(params.turn.userMessageId),
        ));
    }
    return buildStableJsonSignature({
        id: params.turn.id,
        userMessageId: params.turn.userMessageId,
        content: params.turn.content.map((content) => {
            if (content.kind === 'message') {
                messageRevisions.push(buildMessageShellStructuralKey(
                    content.messageId,
                    params.getMessageById(content.messageId),
                    params.getMessageRevisionById(content.messageId),
                ));
                return content;
            }
            return {
                kind: 'tool_calls',
                id: content.id,
                signature: buildToolGroupShellSignatureValue({
                    getMessageById: params.getMessageById,
                    getMessageRevisionById: params.getMessageRevisionById,
                    expandedToolCallsAnchorMessageIds: params.expandedToolCallsAnchorMessageIds,
                    toolMessageIds: content.toolMessageIds,
                }),
            };
        }),
        messageRevisions,
    });
}

function readToolStatusSignature(message: Message | null): string {
    if (message?.kind !== 'tool-call') return 'missing';
    const indicator = resolveToolStatusIndicatorKind(message.tool);
    if (indicator === 'running' || indicator === 'permission_pending') return 'running';
    if (indicator === 'error') return 'error';
    return 'completed';
}

function buildToolStatusSummary(params: Readonly<{
    getMessageById: (messageId: string) => Message | null;
    toolMessageIds: readonly string[];
}>): string {
    let sawError = false;
    for (const messageId of params.toolMessageIds) {
        const status = readToolStatusSignature(params.getMessageById(messageId));
        if (status === 'running') return 'running';
        if (status === 'error') sawError = true;
    }
    return sawError ? 'error' : 'completed';
}

function selectCollapsedToolGroupSignatureMessageIds(toolMessageIds: readonly string[]): readonly string[] {
    return toolMessageIds.slice(-TRANSCRIPT_COLLAPSED_TOOL_GROUP_SIGNATURE_PREVIEW_COUNT);
}

function buildToolGroupShellSignatureValue(params: Readonly<{
    getMessageById: (messageId: string) => Message | null;
    getMessageRevisionById: (messageId: string) => number | null;
    expandedToolCallsAnchorMessageIds: ReadonlySet<string>;
    toolMessageIds: readonly string[];
}>) {
    const expanded = params.toolMessageIds.some((id) => params.expandedToolCallsAnchorMessageIds.has(id));
    const signatureMessageIds = expanded
        ? params.toolMessageIds
        : selectCollapsedToolGroupSignatureMessageIds(params.toolMessageIds);
    return {
        count: params.toolMessageIds.length,
        expanded,
        firstMessageId: params.toolMessageIds[0] ?? null,
        lastMessageId: params.toolMessageIds[params.toolMessageIds.length - 1] ?? null,
        status: buildToolStatusSummary({
            getMessageById: params.getMessageById,
            toolMessageIds: params.toolMessageIds,
        }),
        signatureMessageIds,
        messageRevisions: signatureMessageIds.map((messageId) => (
            buildMessageShellStructuralKey(messageId, params.getMessageById(messageId), params.getMessageRevisionById(messageId))
        )),
    };
}

function buildToolGroupShellStructuralKey(params: Readonly<{
    id: string;
    getMessageById: (messageId: string) => Message | null;
    getMessageRevisionById: (messageId: string) => number | null;
    expandedToolCallsAnchorMessageIds: ReadonlySet<string>;
    toolMessageIds: readonly string[];
}>): string {
    return buildStableJsonSignature({
        id: params.id,
        ...buildToolGroupShellSignatureValue(params),
    });
}

function resolveMessageRowState(params: Readonly<{
    activeThinkingMessageId: string | null;
    isLatestCommittedActivity: boolean;
    message: Message | null;
    sessionActive: boolean;
}>): TranscriptItemHeightRowState {
    const { message } = params;
    if (!message) return 'stable';
    if (message.kind === 'agent-text' && (message.isThinking === true || message.id === params.activeThinkingMessageId)) {
        // `rowState: 'thinking'` is a GROWING classification — the measurement reconciler holds a
        // monotonic height floor for growing rows and never releases it on a content change. Deriving
        // it from `message.isThinking` alone made it PERMANENT: every historical thinking block stayed
        // growing-classified for the life of the transcript and stranded its tallest measured height
        // as a self-fulfilling `minHeight`. Only a LIVE thinking block still grows.
        const isLiveThinking = message.id === params.activeThinkingMessageId
            || (params.sessionActive && params.isLatestCommittedActivity);
        return isLiveThinking ? 'thinking' : 'stable';
    }
    if (message.kind === 'tool-call') {
        const toolStatusKind = resolveToolStatusIndicatorKind(message.tool);
        if (toolStatusKind === 'running' || toolStatusKind === 'permission_pending') {
            return 'tool-progress';
        }
    }
    if (params.sessionActive && params.isLatestCommittedActivity) {
        if (message.kind === 'tool-call') return 'tool-progress';
        // P2 (2026-08-10) — `sessionActive && isLatestCommittedActivity` is a LIVENESS test, so it
        // must be intersected with the one thing that actually grows. Only an agent reply's body
        // ARRIVES INCREMENTALLY: a `user-text` row is whole at birth (the composer submits it in one
        // piece) and an `agent-event` row is a discrete record. Classifying those as growing gave
        // them a monotonic floor carried ACROSS content shapes, made
        // `estimateTranscriptRowHeightFromCache` refuse to serve their real last measurement, and —
        // after R2 dropped the per-write revision from a growing row's structural key — removed the
        // last invalidation of a content REWRITE, which for an unmounted row (no container, no
        // onLayout) strands a size the row no longer paints.
        //
        // This is an ALLOWLIST because there is no per-row growth signal to intersect with instead:
        // no message carries a streaming flag (`messageTypes.ts`), and the session-level
        // `session.thinking` toggles between chunks — `thinkingGraceUntil` exists precisely to
        // debounce that flicker for the indicator — so gating on it would delete a genuinely growing
        // row's measurement on every flicker, which is the R2 defect returning. An agent reply that
        // has FINISHED but is still the tail of an active session therefore stays growing-classified
        // until the next message commits; that residual is stated in
        // `.project/reviews/2026-08-10-port-gap-and-predicate/P2-predicate.md`.
        return message.kind === 'agent-text' ? 'streaming' : 'stable';
    }
    return 'stable';
}

function buildToolExpansionKey(
    toolMessageIds: readonly string[],
    expandedToolCallsAnchorMessageIds: ReadonlySet<string>,
): string {
    if (toolMessageIds.length === 0) return 'tools:none';
    return toolMessageIds.some((id) => expandedToolCallsAnchorMessageIds.has(id))
        ? `tools:expanded:${toolMessageIds.join(',')}`
        : `tools:collapsed:${toolMessageIds.length}:${toolMessageIds[0] ?? ''}:${toolMessageIds[toolMessageIds.length - 1] ?? ''}`;
}

function buildThinkingExpansionKey(params: Readonly<{
    getMessageById: (messageId: string) => Message | null;
    messageIds: readonly string[];
    resolveThinkingExpanded: (messageId: string) => boolean;
}>): string {
    const thinkingIds = params.messageIds.filter((messageId) => {
        const message = params.getMessageById(messageId);
        return message?.kind === 'agent-text' && message.isThinking === true;
    });
    if (thinkingIds.length === 0) return 'thinking:none';
    return `thinking:${thinkingIds.map((messageId) => `${messageId}:${params.resolveThinkingExpanded(messageId) ? 'expanded' : 'collapsed'}`).join(',')}`;
}

function buildSuggestedRepliesExpansionKey(params: Readonly<{
    getMessageById: (messageId: string) => Message | null;
    messageIds: readonly string[];
    resolveSuggestedRepliesAnswered: (message: Message) => boolean;
}>): string {
    const answeredIds = params.messageIds.filter((messageId) => {
        const message = params.getMessageById(messageId);
        return message !== null && params.resolveSuggestedRepliesAnswered(message);
    });
    return answeredIds.length === 0 ? 'replies:none' : `replies:answered:${answeredIds.join(',')}`;
}

function buildStableJsonSignature(value: unknown): string {
    try {
        return JSON.stringify(value ?? null) ?? 'null';
    } catch {
        return String(value);
    }
}
