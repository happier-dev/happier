import { isChannelAnswerMessage } from '@/components/sessions/channelAnswers/channelAnswerModel';
import type { ChatListItem } from '@/components/sessions/chatListItems';
import type { TranscriptToolCalls } from '@happier-dev/protocol/sessions/metadata/transcriptToolCalls';
import type { Message } from "@happier-dev/session-core/messages";

import type { WorkflowTranscriptTurnItem } from './workflowTranscriptTurns';
import { resolveToolCallsGroupPresentation } from '@/components/sessions/transcript/toolCalls/resolveToolCallsGroupPresentation';
import { resolveTranscriptMessageItemId } from '@/components/sessions/transcript/events/contextCompactionLifecycleProjection';
import { isThinkingTranscriptMessage } from '@/components/sessions/transcript/thinking/isThinkingTranscriptMessage';
import { isRuntimeIssueMessageMeta } from '@/components/sessions/transcript/events/runtimeIssueMessage';
import type { TranscriptPlanStep, TranscriptPlanSteps } from '@/components/sessions/transcript/planSteps/transcriptPlanSteps';
import type { TranscriptTurn, TranscriptTurnContent } from './buildTranscriptTurns';

type HasPendingToolApproval = (messageId: string, getMessageById: (messageId: string) => Message | null) => boolean;

type CachedTurnUnitsEntry = Readonly<{
    collapsedPreviewCount: number;
    metadataByMessageId: Readonly<Record<string, ForkMessageMetadata>> | undefined;
    hasPendingToolApproval: HasPendingToolApproval | undefined;
    expandedKey: string;
    anchorMessageId: string;
    anchorMessageRef: Message;
    units: readonly TranscriptTurnUnitListItem[];
}>;

const cachedTurnUnitsByTurn = new WeakMap<TranscriptTurn, CachedTurnUnitsEntry>();

type ForkMessageMetadata = Readonly<{
    originSessionId: string;
    isReadOnlyContext: boolean;
}>;

/**
 * Stable per-unit virtualization rows for one semantic tool-call group (plan N2c).
 *
 * One semantic group decomposes into one `header..footer` span: dedicated cap rows own the
 * position-dependent chrome so every tool row stays uniform — streaming appends and prepend
 * merges become BETWEEN-row insertions that list-level position maintenance can handle.
 * All unit ids derive purely from `groupId` + `toolMessageId`, so upstream sticky group-id
 * remapping (`buildTranscriptTurnsCached`) keeps them stable across prepend merges.
 */
export type TranscriptToolGroupUnitItem =
    | {
        kind: 'tool-group-header';
        id: string; // `${groupId}#header`
        groupId: string;
        toolMessageIds: string[]; // ALL tools in the semantic group
        expanded: boolean;
        hiddenCount: number; // 0 when expanded
        createdAt: number; // first tool message createdAt (0 fallback)
        originSessionId?: string;
        isReadOnlyContext?: boolean;
    }
    | {
        kind: 'tool-group-expand';
        id: string; // `${groupId}#expand`
        groupId: string;
        toolMessageIds: string[];
        hiddenCount: number; // > 0 by construction, emitted only after collapsed preview rows
        createdAt: number;
        originSessionId?: string;
        isReadOnlyContext?: boolean;
    }
    | {
        kind: 'tool-group-tool';
        id: string; // `msg:${toolMessageId}` — stable across grouping, collapsed preview-tail, and expanded body rows
        groupId: string;
        toolMessageId: string;
        toolMessageIds: string[]; // full group membership (for expansion-state checks)
        expanded: boolean; // group expansion at build time
        createdAt: number; // own message createdAt (0 fallback)
        seq: number | null; // own message seq (normalized like splitter)
        originSessionId?: string;
        isReadOnlyContext?: boolean;
    }
    | {
        kind: 'tool-group-footer';
        hasVisibleTools: boolean;
        id: string; // `${groupId}#footer`
        groupId: string;
        toolMessageIds: string[];
        expanded: boolean;
        createdAt: number;
        originSessionId?: string;
        isReadOnlyContext?: boolean;
    };

/**
 * The header row of one plan step inside a turn (`by_plan_step`): the step's rows follow it while it is open and
 * are left out while it is folded. A run row (`transcriptRowRhythm.ts`).
 */
export type TranscriptPlanStepUnitItem = {
    kind: 'transcript-plan-step';
    id: string; // `planStep:${turnId}:${stepId}`, `#n` for a later stretch of the same step in that turn
    stepId: string;
    title: string;
    status: TranscriptPlanStep['status'];
    position: number;
    total: number;
    /** Every row the step holds in this stretch, oldest first. */
    memberMessageIds: string[];
    /** Its tool calls, whose live outcomes the header reports. */
    toolMessageIds: string[];
    expanded: boolean;
    /** False while a call waits for approval: the step cannot fold. */
    foldable: boolean;
    /** The step's turn is still running. */
    turnRunning: boolean;
    /** First to last row, while the turn runs; the turn's own "Worked for" is the only duration after it. */
    durationMs: number | null;
    createdAt: number;
    seq: number | null;
};

export type TranscriptPlanStepUnitBuild = Readonly<{
    steps: TranscriptPlanSteps;
    /** The turn still running, if any; its steps show their duration. */
    runningTurnId: string | null;
    resolveDisclosure: (input: Readonly<{
        step: TranscriptPlanStep;
        memberMessageIds: readonly string[];
        toolMessageIds: readonly string[];
    }>) => Readonly<{ expanded: boolean; foldable: boolean }>;
}>;

export type TranscriptTurnUnitSourceItem =
    | ChatListItem
    | WorkflowTranscriptTurnItem
    // Already-decomposed unit items pass through unchanged, so callers holding the
    // wider transcript row union (e.g. ChatList) can feed the builder without narrowing.
    | TranscriptToolGroupUnitItem
    | TranscriptPlanStepUnitItem;
export type TranscriptTurnUnitListItem = Exclude<ChatListItem, { kind: 'tool-calls-group' }> | TranscriptToolGroupUnitItem
    | TranscriptPlanStepUnitItem
    | Extract<TranscriptTurnUnitSourceItem, { kind: 'turn' }>;

function readMessageMetadata(
    metadataByMessageId: Readonly<Record<string, ForkMessageMetadata>> | undefined,
    messageId: string,
): ForkMessageMetadata | null {
    return metadataByMessageId?.[messageId] ?? null;
}

function normalizeCreatedAt(message: Message | null | undefined): number {
    return typeof message?.createdAt === 'number' && Number.isFinite(message.createdAt) ? message.createdAt : 0;
}

function normalizeSeq(message: Message | null | undefined): number | null {
    return typeof message?.seq === 'number' && Number.isFinite(message.seq) ? Math.trunc(message.seq) : null;
}

function metadataFields(metadata: ForkMessageMetadata | null): Partial<Pick<TranscriptToolGroupUnitItem, 'originSessionId' | 'isReadOnlyContext'>> {
    if (!metadata) return {};
    return {
        originSessionId: metadata.originSessionId,
        isReadOnlyContext: metadata.isReadOnlyContext,
    };
}

function buildMessageItem(params: Readonly<{
    messageId: string;
    getMessageById: (messageId: string) => Message | null;
    metadataByMessageId?: Readonly<Record<string, ForkMessageMetadata>>;
    toolStepsTurnId?: string;
}>): Extract<ChatListItem, { kind: 'message' }> {
    const message = params.getMessageById(params.messageId);
    const metadata = readMessageMetadata(params.metadataByMessageId, params.messageId);
    return {
        kind: 'message',
        id: message ? resolveTranscriptMessageItemId(message) : `msg:${params.messageId}`,
        messageId: params.messageId,
        ...(params.toolStepsTurnId === undefined ? {} : { toolStepsTurnId: params.toolStepsTurnId }),
        ...(message && isChannelAnswerMessage(message) ? { answerLetter: true as const } : {}),
        ...metadataFields(metadata),
        createdAt: normalizeCreatedAt(message),
        seq: normalizeSeq(message),
    };
}

function appendToolGroupUnits(params: Readonly<{
    output: TranscriptTurnUnitListItem[];
    groupId: string;
    toolMessageIds: readonly string[];
    getMessageById: (messageId: string) => Message | null;
    metadataByMessageId?: Readonly<Record<string, ForkMessageMetadata>>;
    /** Linear group items carry their own fork metadata; turn-derived groups pass null. */
    groupItemMetadata: ForkMessageMetadata | null;
    isGroupExpanded: (toolMessageIds: readonly string[]) => boolean;
    collapsedPreviewCount: number;
}>): void {
    if (params.toolMessageIds.length === 0) return;

    const toolMessageIds = [...params.toolMessageIds];
    const firstToolMessageId = toolMessageIds[0]!;
    const expanded = params.isGroupExpanded(toolMessageIds);
    const createdAt = normalizeCreatedAt(params.getMessageById(firstToolMessageId));
    const capMetadata = params.groupItemMetadata
        ?? readMessageMetadata(params.metadataByMessageId, firstToolMessageId);
    const capMetadataFields = metadataFields(capMetadata);

    const { visibleToolCalls: visibleToolMessageIds, hiddenCount, showExpandMore } = resolveToolCallsGroupPresentation({
        toolCalls: toolMessageIds,
        expanded,
        collapsedPreviewCount: params.collapsedPreviewCount,
    });

    params.output.push({
        kind: 'tool-group-header',
        id: `${params.groupId}#header`,
        groupId: params.groupId,
        toolMessageIds,
        expanded,
        hiddenCount,
        createdAt,
        ...capMetadataFields,
    });

    for (const toolMessageId of visibleToolMessageIds) {
        const message = params.getMessageById(toolMessageId);
        const toolMetadata = readMessageMetadata(params.metadataByMessageId, toolMessageId)
            ?? params.groupItemMetadata;
        params.output.push({
            kind: 'tool-group-tool',
            id: `msg:${toolMessageId}`,
            groupId: params.groupId,
            toolMessageId,
            toolMessageIds,
            expanded,
            createdAt: normalizeCreatedAt(message),
            seq: normalizeSeq(message),
            ...metadataFields(toolMetadata),
        });
    }

    if (showExpandMore) {
        params.output.push({
            kind: 'tool-group-expand',
            id: `${params.groupId}#expand`,
            groupId: params.groupId,
            toolMessageIds,
            hiddenCount,
            createdAt,
            ...capMetadataFields,
        });
    }

    // The footer closes the card (bottom corners) and separates the group from the next message.
    // A collapsed group without previews gets a bodiless footer, so it keeps the expanded card's
    // shape and gap without an empty body under its header.
    params.output.push({
        kind: 'tool-group-footer',
        hasVisibleTools: visibleToolMessageIds.length > 0,
        id: `${params.groupId}#footer`,
        groupId: params.groupId,
        toolMessageIds,
        expanded,
        createdAt,
        ...capMetadataFields,
    });
}

function normalizeSyntheticItemCreatedAt(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

// Persisted messages are already sequence-ordered before decomposition. Synthetic
// agent-state requests have no transcript sequence, so their creation time only
// determines where they join that established order.
function readChronologicalOrderStamp(
    item: TranscriptTurnUnitListItem,
    getMessageById: (messageId: string) => Message | null,
): number | 'footer' | null {
    if (item.kind === 'turn') {
        return item.turn.userMessageId
            ? normalizeSyntheticItemCreatedAt(getMessageById(item.turn.userMessageId)?.createdAt)
            : null;
    }
    if (
        item.kind === 'pending-user-action'
        || item.kind === 'tool-group-header'
        || item.kind === 'message'
        || item.kind === 'tool-group-tool'
    ) {
        return normalizeSyntheticItemCreatedAt(item.createdAt);
    }
    if (item.kind === 'tool-group-footer') {
        return 'footer';
    }
    return null;
}

function placeSyntheticUserActionItemsInChronologicalOrder(
    output: TranscriptTurnUnitListItem[],
    getMessageById: (messageId: string) => Message | null,
): TranscriptTurnUnitListItem[] {
    let syntheticItems: Array<Readonly<{
        item: Extract<TranscriptTurnUnitListItem, { kind: 'pending-user-action' }>;
        sourceIndex: number;
    }>> | null = null;
    for (let sourceIndex = 0; sourceIndex < output.length; sourceIndex += 1) {
        const item = output[sourceIndex]!;
        if (item.kind === 'pending-user-action' && normalizeSyntheticItemCreatedAt(item.createdAt) !== null) {
            (syntheticItems ??= []).push({ item, sourceIndex });
        }
    }
    if (!syntheticItems) return output;

    const orderedSyntheticItems = syntheticItems.slice().sort((left, right) => (
        left.item.createdAt - right.item.createdAt || left.sourceIndex - right.sourceIndex
    ));
    const syntheticItemIds = new Set(orderedSyntheticItems.map((entry) => entry.item.id));
    const baseItems: TranscriptTurnUnitListItem[] = [];
    const baseStamps: Array<number | 'footer' | null> = [];
    let lastChronologicalIndex = -1;

    for (let i = 0; i < output.length; i += 1) {
        const item = output[i]!;
        if (syntheticItemIds.has(item.id)) continue;
        const stamp = readChronologicalOrderStamp(item, getMessageById);
        const baseIndex = baseItems.length;
        baseItems.push(item);
        baseStamps.push(stamp);
        if (stamp !== null) lastChronologicalIndex = baseIndex;
    }

    const merged: TranscriptTurnUnitListItem[] = [];
    let syntheticIndex = 0;
    const syntheticCount = orderedSyntheticItems.length;

    for (let i = 0; i < baseItems.length; i += 1) {
        const stamp = baseStamps[i]!;
        if (typeof stamp === 'number') {
            while (syntheticIndex < syntheticCount && stamp > orderedSyntheticItems[syntheticIndex]!.item.createdAt) {
                merged.push(orderedSyntheticItems[syntheticIndex]!.item);
                syntheticIndex += 1;
            }
        }
        merged.push(baseItems[i]!);
        if (i === lastChronologicalIndex) {
            while (syntheticIndex < syntheticCount) {
                merged.push(orderedSyntheticItems[syntheticIndex]!.item);
                syntheticIndex += 1;
            }
        }
    }

    while (syntheticIndex < syntheticCount) {
        merged.push(orderedSyntheticItems[syntheticIndex]!.item);
        syntheticIndex += 1;
    }

    return merged;
}

type TranscriptTurnUnitBuildParams = Readonly<{
    items: readonly TranscriptTurnUnitSourceItem[];
    getMessageById: (messageId: string) => Message | null;
    metadataByMessageId?: Readonly<Record<string, { originSessionId: string; isReadOnlyContext: boolean }>>;
    isGroupExpanded: (toolMessageIds: readonly string[]) => boolean;
    collapsedPreviewCount: number; // already-resolved K; <= 0 means no preview tail
    toolCalls?: TranscriptToolCalls;
    shownToolStepsTurnIds?: ReadonlySet<string>;
    hasPendingToolApproval?: HasPendingToolApproval;
    /** Producer-observed suppressed notifications only; absent/unknown facts keep ordinary rows. */
    quietWorkflowTurnIds?: ReadonlySet<string>;
    /** Plan steps of `by_plan_step` turns; without it a step's rows render as ordinary rows. */
    planSteps?: TranscriptPlanStepUnitBuild | null;
}>;

function keepPendingApprovalsOutsideToolGroups(
    contents: readonly TranscriptTurnContent[],
    hasPendingToolApproval: HasPendingToolApproval,
    getMessageById: (messageId: string) => Message | null,
): TranscriptTurnContent[] {
    const projected: TranscriptTurnContent[] = [];
    for (const content of contents) {
        if (content.kind === 'message') {
            projected.push(content);
            continue;
        }
        let runStart = 0;
        for (let index = 0; index < content.toolMessageIds.length; index += 1) {
            const messageId = content.toolMessageIds[index]!;
            if (!hasPendingToolApproval(messageId, getMessageById)) continue;
            if (index > runStart) {
                projected.push({
                    ...content,
                    id: runStart === 0 ? content.id : `${content.id}#after:${content.toolMessageIds[runStart - 1]}`,
                    toolMessageIds: content.toolMessageIds.slice(runStart, index),
                });
            }
            projected.push({ kind: 'message', messageId, stepId: content.stepId });
            runStart = index + 1;
        }
        if (runStart === 0) projected.push(content);
        else if (runStart < content.toolMessageIds.length) {
            projected.push({
                ...content,
                id: `${content.id}#after:${content.toolMessageIds[runStart - 1]}`,
                toolMessageIds: content.toolMessageIds.slice(runStart),
            });
        }
    }
    return projected;
}

function collectContentMessageIds(
    contents: readonly TranscriptTurnContent[],
    getMessageById: (messageId: string) => Message | null,
): Readonly<{ members: string[]; tools: string[] }> {
    const members: string[] = [];
    const tools: string[] = [];
    for (const content of contents) {
        if (content.kind === 'message') {
            members.push(content.messageId);
            if (getMessageById(content.messageId)?.kind === 'tool-call') tools.push(content.messageId);
            continue;
        }
        members.push(...content.toolMessageIds);
        tools.push(...content.toolMessageIds);
    }
    return { members, tools };
}

/** The turn's last answer; thinking and a failure notice (which has no message menu) are not one. Its id names the row that offers the turn's hidden steps. */
function findLastAnswerMessageId(
    contents: readonly TranscriptTurnContent[],
    getMessageById: (messageId: string) => Message | null,
): string | undefined {
    for (let index = contents.length - 1; index >= 0; index -= 1) {
        const content = contents[index]!;
        if (content.kind !== 'message') continue;
        const message = getMessageById(content.messageId);
        if (message?.kind === 'agent-text' && !isThinkingTranscriptMessage(message)
            && !isRuntimeIssueMessageMeta(message.meta)) return content.messageId;
    }
    return undefined;
}

function buildPlanStepUnit(params: Readonly<{
    id: string;
    step: TranscriptPlanStep;
    contents: readonly TranscriptTurnContent[];
    turnRunning: boolean;
    build: TranscriptPlanStepUnitBuild;
    getMessageById: (messageId: string) => Message | null;
}>): TranscriptPlanStepUnitItem {
    const { members, tools } = collectContentMessageIds(params.contents, params.getMessageById);
    const first = params.getMessageById(members[0] ?? '');
    const last = params.getMessageById(members[members.length - 1] ?? '');
    const disclosure = params.build.resolveDisclosure({ step: params.step, memberMessageIds: members, toolMessageIds: tools });
    return {
        kind: 'transcript-plan-step',
        id: params.id,
        stepId: params.step.id,
        title: params.step.title,
        status: params.step.status,
        position: params.step.position,
        total: params.step.total,
        memberMessageIds: members,
        toolMessageIds: tools,
        expanded: disclosure.expanded,
        foldable: disclosure.foldable,
        turnRunning: params.turnRunning,
        durationMs: params.turnRunning ? Math.max(0, normalizeCreatedAt(last) - normalizeCreatedAt(first)) : null,
        createdAt: normalizeCreatedAt(first),
        seq: normalizeSeq(first),
    };
}

/** Without quiet evidence every semantic turn is decomposed into ordinary rows. */
export function buildTranscriptTurnUnits(
    params: TranscriptTurnUnitBuildParams & Readonly<{ quietWorkflowTurnIds?: undefined }>,
): Exclude<TranscriptTurnUnitListItem, { kind: 'turn' }>[];
export function buildTranscriptTurnUnits(params: TranscriptTurnUnitBuildParams): TranscriptTurnUnitListItem[];
export function buildTranscriptTurnUnits(params: TranscriptTurnUnitBuildParams): TranscriptTurnUnitListItem[] {
    const collapsedPreviewCount = params.collapsedPreviewCount;
    const output: TranscriptTurnUnitListItem[] = [];

    const items: TranscriptTurnUnitSourceItem[] = [];
    for (const item of params.items) {
        if (item.kind === 'turn' && item.linearItems && params.toolCalls !== 'hidden' && !params.quietWorkflowTurnIds?.has(item.id)) items.push(...item.linearItems);
        else items.push(item);
    }
    for (const item of items) {
        if (item.kind === 'turn') {
            const contents = params.hasPendingToolApproval
                ? keepPendingApprovalsOutsideToolGroups(item.turn.content, params.hasPendingToolApproval, params.getMessageById)
                : item.turn.content;
            const hideSteps = params.toolCalls === 'hidden' && !params.shownToolStepsTurnIds?.has(item.id);
            const toolStepsTurnId = hideSteps && contents.some((content) => content.kind === 'tool_calls')
                ? item.id : undefined;
            // Read only where rows are built: an unchanged turn returns its cached rows without looking at its messages.
            const readDisclosureMessageId = () => toolStepsTurnId === undefined ? undefined
                : findLastAnswerMessageId(contents, params.getMessageById) ?? item.turn.userMessageId ?? undefined;
            if (params.quietWorkflowTurnIds?.has(item.id)) {
                output.push(toolStepsTurnId || contents !== item.turn.content ? {
                    ...item,
                    turn: { ...item.turn, content: hideSteps ? contents.filter((content) => content.kind !== 'tool_calls') : contents },
                    toolStepsMessageId: readDisclosureMessageId(),
                } : item);
                continue;
            }
            const hasPlanStepsInTurn = params.planSteps != null
                && contents.some((content) => content.stepId !== undefined && params.planSteps!.steps.byId.has(content.stepId));

            if (!hasPlanStepsInTurn) {
                let expandedKey = hideSteps ? 'hidden' : '';
                if (!hideSteps) {
                    for (let index = 0; index < contents.length; index += 1) {
                        const content = contents[index]!;
                        if (content.kind === 'tool_calls') {
                            expandedKey += params.isGroupExpanded(content.toolMessageIds) ? '1' : '0';
                        }
                    }
                }
                const cached = cachedTurnUnitsByTurn.get(item.turn);
                if (
                    cached
                    && cached.collapsedPreviewCount === collapsedPreviewCount
                    && cached.metadataByMessageId === params.metadataByMessageId
                    && cached.hasPendingToolApproval === params.hasPendingToolApproval
                    && cached.expandedKey === expandedKey
                    && params.getMessageById(cached.anchorMessageId) === cached.anchorMessageRef
                ) {
                    for (let index = 0; index < cached.units.length; index += 1) {
                        output.push(cached.units[index]!);
                    }
                    continue;
                }

                const disclosureMessageId = readDisclosureMessageId();
                const turnUnits: TranscriptTurnUnitListItem[] = [];
                let allCommitted = true;
                let anchorMessageId: string | null = null;
                let anchorMessageRef: Message | null = null;
                const getTurnMessage = (messageId: string): Message | null => {
                    const message = params.getMessageById(messageId);
                    if (anchorMessageId === null) {
                        anchorMessageId = messageId;
                        anchorMessageRef = message;
                    }
                    if (
                        !message
                        || normalizeSeq(message) === null
                        || normalizeCreatedAt(message) <= 0
                        || resolveTranscriptMessageItemId(message) !== `msg:${message.id}`
                    ) {
                        allCommitted = false;
                    }
                    return message;
                };

                if (item.turn.userMessageId) {
                    turnUnits.push(buildMessageItem({
                        messageId: item.turn.userMessageId,
                        getMessageById: getTurnMessage,
                        metadataByMessageId: params.metadataByMessageId,
                        toolStepsTurnId: disclosureMessageId === item.turn.userMessageId ? toolStepsTurnId : undefined,
                    }));
                }
                let groupIdx = 0;
                for (let index = 0; index < contents.length; index += 1) {
                    const content = contents[index]!;
                    if (content.kind === 'message') {
                        turnUnits.push(buildMessageItem({
                            messageId: content.messageId,
                            getMessageById: getTurnMessage,
                            metadataByMessageId: params.metadataByMessageId,
                            toolStepsTurnId: disclosureMessageId === content.messageId ? toolStepsTurnId : undefined,
                        }));
                    } else if (!hideSteps) {
                        const groupExpanded = expandedKey[groupIdx] === '1';
                        groupIdx += 1;
                        appendToolGroupUnits({
                            output: turnUnits,
                            groupId: content.id,
                            toolMessageIds: content.toolMessageIds,
                            getMessageById: getTurnMessage,
                            metadataByMessageId: params.metadataByMessageId,
                            groupItemMetadata: null,
                            isGroupExpanded: () => groupExpanded,
                            collapsedPreviewCount,
                        });
                    }
                }
                if (allCommitted && anchorMessageId !== null && anchorMessageRef !== null) {
                    cachedTurnUnitsByTurn.set(item.turn, {
                        collapsedPreviewCount,
                        metadataByMessageId: params.metadataByMessageId,
                        hasPendingToolApproval: params.hasPendingToolApproval,
                        expandedKey,
                        anchorMessageId,
                        anchorMessageRef,
                        units: turnUnits,
                    });
                }
                for (let index = 0; index < turnUnits.length; index += 1) {
                    output.push(turnUnits[index]!);
                }
                continue;
            }

            const disclosureMessageId = readDisclosureMessageId();
            if (item.turn.userMessageId) {
                output.push(buildMessageItem({
                    messageId: item.turn.userMessageId,
                    getMessageById: params.getMessageById,
                    metadataByMessageId: params.metadataByMessageId,
                    toolStepsTurnId: disclosureMessageId === item.turn.userMessageId ? toolStepsTurnId : undefined,
                }));
            }
            const appendContent = (content: TranscriptTurnContent) => {
                if (content.kind === 'message') {
                    output.push(buildMessageItem({
                        messageId: content.messageId,
                        getMessageById: params.getMessageById,
                        metadataByMessageId: params.metadataByMessageId,
                        toolStepsTurnId: disclosureMessageId === content.messageId ? toolStepsTurnId : undefined,
                    }));
                    return;
                }
                if (hideSteps) return;
                appendToolGroupUnits({
                    output,
                    groupId: content.id,
                    toolMessageIds: content.toolMessageIds,
                    getMessageById: params.getMessageById,
                    metadataByMessageId: params.metadataByMessageId,
                    groupItemMetadata: null,
                    isGroupExpanded: params.isGroupExpanded,
                    collapsedPreviewCount,
                });
            };
            const stretchesByStepId = new Map<string, number>();
            for (let index = 0; index < contents.length;) {
                const stepId = contents[index]!.stepId;
                const step = stepId === undefined ? undefined : params.planSteps?.steps.byId.get(stepId);
                if (!step || !params.planSteps) {
                    appendContent(contents[index]!);
                    index += 1;
                    continue;
                }
                let end = index + 1;
                while (end < contents.length && contents[end]!.stepId === stepId) end += 1;
                const stretch = contents.slice(index, end);
                const ordinal = (stretchesByStepId.get(step.id) ?? 0) + 1;
                stretchesByStepId.set(step.id, ordinal);
                const unit = buildPlanStepUnit({
                    id: `planStep:${item.id}:${step.id}${ordinal > 1 ? `#${ordinal}` : ''}`,
                    step,
                    contents: stretch,
                    turnRunning: params.planSteps.runningTurnId === item.id,
                    build: params.planSteps,
                    getMessageById: params.getMessageById,
                });
                output.push(unit);
                if (unit.expanded) stretch.forEach(appendContent);
                index = end;
            }
            continue;
        }

        if (item.kind === 'tool-calls-group') {
            if (params.toolCalls === 'hidden') {
                if (params.hasPendingToolApproval) {
                    for (const messageId of item.toolMessageIds) {
                        if (params.hasPendingToolApproval(messageId, params.getMessageById)) output.push(buildMessageItem({ ...params, messageId }));
                    }
                }
                continue;
            }
            const groupItemMetadata: ForkMessageMetadata | null =
                item.originSessionId != null && item.isReadOnlyContext != null
                    ? { originSessionId: item.originSessionId, isReadOnlyContext: item.isReadOnlyContext }
                    : null;
            appendToolGroupUnits({
                output,
                groupId: item.id,
                toolMessageIds: item.toolMessageIds,
                getMessageById: params.getMessageById,
                metadataByMessageId: params.metadataByMessageId,
                groupItemMetadata,
                isGroupExpanded: params.isGroupExpanded,
                collapsedPreviewCount,
            });
            continue;
        }

        output.push(item);
    }

    return placeSyntheticUserActionItemsInChronologicalOrder(output, params.getMessageById);
}
