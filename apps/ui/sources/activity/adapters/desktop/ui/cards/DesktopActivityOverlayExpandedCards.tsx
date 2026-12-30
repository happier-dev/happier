import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { resolveDesktopActivityOverlayPanelInsets } from '../desktopActivityOverlayPanelInsets';
import { VirtualizedList, type VirtualizedListProps } from '@/components/ui/lists/virtualized';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';

import { activityInstanceKey, normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';

import {
    type DesktopActivityOverlayFocusTargetRef,
    type DesktopActivityOverlayInitialFocusTarget,
    resolveDesktopActivityOverlayInitialFocusTarget,
} from '../resolveDesktopActivityOverlayInitialFocusTarget';
import type { DesktopActivityOverlayVisualModeForTestID as DesktopActivityOverlayVisualMode } from '../shared/desktopActivityOverlaySelectors';
import { DesktopActivityOverlayLeadRowClearance, DesktopActivityOverlaySessionRow } from '../DesktopActivityOverlaySessionRow';
import { DesktopActivityOverlayItemRow } from '../DesktopActivityOverlayItemRow';
import { NotchActivityBranch } from '../forms/NotchActivityForms';
import { formatActivitySentence, resolveActivityExecutionRunBranch } from '@/activity/presentation/activityItemForm';
import type { DesktopActivityOverlayItemRowModel } from '../../presentation/model/desktopActivityOverlayModelTypes';
import type {
    DesktopActivityOverlayActionHandler,
    DesktopActivityOverlayExpandedCard,
    DesktopActivityOverlaySessionRowModel,
    DesktopActivityOverlayUiModel,
} from '../shared/desktopActivityOverlayUiModel';
import {
    resolveDesktopActivityOverlayCardInstanceTestID,
    resolveDesktopActivityOverlayCardKindTestID,
} from '../shared/desktopActivityOverlaySelectors.mjs';
import { DesktopActivityOverlayCardActionStateProvider, useDesktopActivityOverlayCardsSettled } from './DesktopActivityOverlayCardActionState';
import { DesktopActivityOverlayCardFrame } from './DesktopActivityOverlayCardFrame';
import { DesktopActivityOverlayCompletionStateCard } from './DesktopActivityOverlayCompletionStateCard';
import { DesktopActivityOverlayPermissionRequestCard } from './DesktopActivityOverlayPermissionRequestCard';
import { DesktopActivityOverlayQuotaSummaryCard } from './DesktopActivityOverlayQuotaSummaryCard';
import { DesktopActivityOverlayUserQuestionCard } from './DesktopActivityOverlayUserQuestionCard';
import type { BotFaceSnapshot } from '../../presentation/notchBotTypes';
import { DesktopActivityOverlayBotRow, NotchConversationMenu, type NotchConversationHandlers, type NotchConversationTarget } from '../faces/DesktopActivityOverlayFaces';

function wrapCard(
    card: DesktopActivityOverlayExpandedCard,
    child: React.ReactElement,
): React.ReactElement {
    return (
        <View key={card.id} testID={resolveDesktopActivityOverlayCardKindTestID(card.kind)}>
            {child}
        </View>
    );
}

const NO_FACES: readonly BotFaceSnapshot[] = [];
const NO_ITEMS: readonly DesktopActivityOverlayItemRowModel[] = [];

function sessionRowKey(sessionId: string, serverId: string | null): string {
    return `${serverId ?? ''}:${sessionId}`;
}

function buildSessionRowKey(sessionId: string, serverId: string | null): string {
    const address = normalizeSessionAddress(serverId, sessionId);
    return activityInstanceKey(
        address ?? { serverId: null, sessionId },
        'desktop_overlay_row',
    );
}

function DesktopActivityOverlayAutoDismissCompletionCard(props: React.PropsWithChildren<Readonly<{
    card: Extract<DesktopActivityOverlayExpandedCard, { kind: 'completion_state' }>;
    paused: boolean;
    onDismiss: (cardId: string) => void;
}>>): React.ReactElement {
    React.useEffect(() => {
        if (props.paused || props.card.sticky || props.card.autoDismissMs <= 0) {
            return;
        }

        const timeoutId = setTimeout(() => {
            props.onDismiss(props.card.id);
        }, props.card.autoDismissMs);

        return () => {
            clearTimeout(timeoutId);
        };
    }, [props.card.autoDismissMs, props.card.id, props.card.sticky, props.onDismiss, props.paused]);

    return <>{props.children}</>;
}

function ConversationRow(props: React.ComponentProps<typeof DesktopActivityOverlaySessionRow> & Readonly<{
    target: NotchConversationTarget;
    conversationHandlers?: NotchConversationHandlers;
}>): React.ReactElement {
    const { target, conversationHandlers, ...row } = props;
    if (!conversationHandlers) return <DesktopActivityOverlaySessionRow {...row} liftKey={target.sessionId} />;
    return <NotchConversationMenu target={target} handlers={conversationHandlers}
        testID={`desktop-activity-overlay-session-menu-${target.sessionId}`}
        trigger={menu => <DesktopActivityOverlaySessionRow {...row} liftKey={target.sessionId}
            onContextMenu={menu.onContextMenu} onKeyDown={menu.onKeyDown} />} />;
}

function renderCard(params: Readonly<{
    card: Exclude<DesktopActivityOverlayExpandedCard, { kind: 'multi_session_list' }>;
    visualMode: DesktopActivityOverlayVisualMode;
    onOpenSession: (sessionId: string, serverId?: string | null) => void;
    conversationHandlers?: NotchConversationHandlers;
    onAction?: DesktopActivityOverlayActionHandler;
    onDismissKey?: () => void;
    initialFocusTarget: DesktopActivityOverlayInitialFocusTarget | null;
    initialFocusRef?: DesktopActivityOverlayFocusTargetRef;
    /** Another ask leads the panel: this one's primary choice stands bordered, so the list keeps one filled button. */
    quietPrimary?: boolean;
}>): React.ReactElement {
    const instanceTestID = resolveDesktopActivityOverlayCardInstanceTestID(params.card);
    const focusTarget = params.initialFocusTarget;
    const initialFocusActionId = focusTarget?.kind === 'card_action' && focusTarget.cardId === params.card.id
        ? focusTarget.actionId
        : null;
    const resolveRowFocusRef = (sessionId: string, serverId: string | null) => (
        focusTarget?.kind === 'session_row'
        && focusTarget.cardId === params.card.id
        && focusTarget.sessionId === sessionId
        && focusTarget.serverId === serverId
            ? params.initialFocusRef
            : undefined
    );
    const cardFocusProps = initialFocusActionId
        ? { initialFocusActionId, initialFocusRef: params.initialFocusRef }
        : {};

    switch (params.card.kind) {
        case 'idle_state':
            // One line that says what is true: no title band over it, and no finished-turn copy naming no Session.
            return wrapCard(
                params.card,
                <DesktopActivityOverlayCardFrame
                    testID={instanceTestID}
                    visualMode={params.visualMode}
                    title={params.card.title}
                />,
            );
        case 'permission_request':
            return wrapCard(
                params.card,
                <DesktopActivityOverlayPermissionRequestCard
                    card={params.card}
                    testID={instanceTestID}
                    visualMode={params.visualMode}
                    quietPrimary={params.quietPrimary}
                    {...cardFocusProps}
                    onAction={params.onAction}
                />,
            );
        case 'user_question':
            return wrapCard(
                params.card,
                <DesktopActivityOverlayUserQuestionCard
                    card={params.card}
                    testID={instanceTestID}
                    visualMode={params.visualMode}
                    {...cardFocusProps}
                    onAction={params.onAction}
                    onDismissKey={params.onDismissKey}
                />,
            );
        case 'quota_summary':
            return wrapCard(
                params.card,
                <DesktopActivityOverlayQuotaSummaryCard
                    card={params.card}
                    testID={instanceTestID}
                    visualMode={params.visualMode}
                />,
            );
        case 'completion_state':
            return wrapCard(
                params.card,
                <DesktopActivityOverlayCompletionStateCard
                    card={params.card}
                    testID={instanceTestID}
                    visualMode={params.visualMode}
                    {...cardFocusProps}
                    onAction={params.onAction}
                />,
            );
        case 'session_overview': {
            const card = params.card;
            return wrapCard(
                card,
                <View testID={instanceTestID}>
                    <ConversationRow
                        target={card}
                        conversationHandlers={params.conversationHandlers}
                        testID={`desktop-activity-overlay-session-row-${card.sessionId}`}
                        visualMode={params.visualMode}
                        pressableRef={resolveRowFocusRef(card.sessionId, card.serverId)}
                        {...resolveSessionRowWords(card)}
                        waitSinceMs={card.tone === 'attention' ? card.askSinceMs ?? null : null}
                        tone={card.tone}
                        agentId={card.agentId}
                        machineId={card.machineId}
                        botFace={card.botFace}
                        serverId={card.serverId}
                        onPress={() => params.onOpenSession(card.sessionId, card.serverId)}
                    />
                </View>,
            );
        }
        default: {
            const unsupportedCard = params.card as { kind?: unknown };
            throw new Error(`Unsupported desktop activity overlay card kind: ${String(unsupportedCard.kind)}`);
        }
    }
}

type RequestCard = Extract<DesktopActivityOverlayExpandedCard, { kind: 'permission_request' | 'user_question' }>;

/** An asker's row over its asks: once every ask is answered it no longer waits on the person, so its dot leaves. */
function AskerRow(props: Readonly<{ cardIds: readonly string[]; render: (settled: boolean) => React.ReactNode }>): React.ReactNode {
    return props.render(useDesktopActivityOverlayCardsSettled(props.cardIds));
}

/**
 * A Session's words in the island's grammar (`HappierFocusLiveActivityView.swift` `askTitle`, `whisper`): while it waits
 * on you and the owner sends its ask (include_preview only), the ask is the title and the Session's name and place step
 * down to a whisper above it, with no state word (the dot and the wait say it). Otherwise its name leads over its state.
 */
function resolveSessionRowWords(row: Readonly<{ title: string; subtitle: string | null; statusText?: string | null;
    previewText: string | null; tone?: DesktopActivityOverlaySessionRowModel['tone']; askHeadline?: string }>) {
    if (row.tone === 'attention' && row.askHeadline) {
        return { title: row.askHeadline, whisper: formatActivitySentence([row.title, row.subtitle]), subtitle: null,
            statusText: null, previewText: null };
    }
    return { title: row.title, whisper: null, subtitle: row.subtitle, statusText: row.statusText ?? null, previewText: row.previewText };
}

function isRequestCard(card: DesktopActivityOverlayExpandedCard): card is RequestCard {
    return card.kind === 'permission_request' || card.kind === 'user_question';
}

export function DesktopActivityOverlayExpandedCards(props: Readonly<{
    model: Pick<DesktopActivityOverlayUiModel, 'expanded'>;
    visualMode: DesktopActivityOverlayVisualMode;
    onOpenSession: (sessionId: string, serverId?: string | null) => void;
    conversationHandlers?: NotchConversationHandlers;
    onAction?: DesktopActivityOverlayActionHandler;
    completionAutoDismissPaused?: boolean;
    initialFocusRef?: DesktopActivityOverlayFocusTargetRef;
    onDismissKey?: () => void;
    /**
     * The opened list's Bot section (N3 F8): every Show-Bots member first, each followed by its own
     * pending ask, then the Sessions that are not Bots. Absent, the list is Sessions only.
     */
    bots?: Readonly<{ faces: readonly BotFaceSnapshot[]; handlers: NotchConversationHandlers }> | null;
    /** The expanded panel owns the scroll viewport; a conversation renders its own few ask cards inline. */
    scroll?: Omit<VirtualizedListProps<ExpandedRow>, 'data' | 'renderItem' | 'keyExtractor'> & Readonly<{ maxHeight: number }>;
    /** How much of its trailing end the first row keeps clear for the panel's pin standing over it. */
    leadRowClearance?: number;
    /** The surface already names the asker (the pinned conversation's header): its asks stand without their row. */
    askerShown?: boolean;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const botFaces = props.bots?.faces ?? NO_FACES;
    const firstBot = botFaces[0];
    const focusRequested = Boolean(props.initialFocusRef);
    const focusTarget = React.useMemo(() => focusRequested
        ? resolveDesktopActivityOverlayInitialFocusTarget(props.model, firstBot)
        : null, [firstBot, focusRequested, props.model]);
    const botKeys = React.useMemo(() => new Set(botFaces.map((face) => sessionRowKey(face.sessionId, face.serverId))), [botFaces]);
    const isBot = (sessionId: string, serverId: string | null) => botKeys.has(sessionRowKey(sessionId, serverId));
    const allCards = props.model.expanded.cards ?? [];
    const allRows = props.model.expanded.rows;
    const rowsByKey = new Map<string, DesktopActivityOverlaySessionRowModel>();
    const rowIndex = new Map<string, number>();
    for (let index = 0; index < allRows.length; index += 1) {
        const row = allRows[index]!;
        const key = sessionRowKey(row.sessionId, row.serverId);
        rowsByKey.set(key, row);
        rowIndex.set(key, index);
    }
    // Every ask stands under the Session that asks it (lab ntdock-T: identity, then the ask well), so
    // two Sessions asking the same thing still read as two. A Bot's asks follow its Bot row; every other
    // Session's asks follow that Session's own row, and the Session is not listed again below.
    const askGroups: { key: string; sessionId: string; serverId: string | null; row: DesktopActivityOverlaySessionRowModel | null; cards: RequestCard[] }[] = [];
    const askGroupsByKey = new Map<string, (typeof askGroups)[number]>();
    const botAsks = new Map<string, RequestCard[]>();
    for (const card of allCards) {
        if (!isRequestCard(card)) continue;
        const key = sessionRowKey(card.sessionId, card.serverId);
        if (botKeys.has(key)) {
            const asks = botAsks.get(key);
            if (asks) asks.push(card);
            else botAsks.set(key, [card]);
            continue;
        }
        const group = askGroupsByKey.get(key);
        if (group) {
            group.cards.push(card);
            continue;
        }
        const row = card.session ?? rowsByKey.get(key) ?? null;
        const created = { key, sessionId: card.sessionId, serverId: card.serverId, row, cards: [card] };
        askGroupsByKey.set(key, created);
        askGroups.push(created);
    }
    const isListedAbove = (sessionId: string, serverId: string | null) => {
        const key = sessionRowKey(sessionId, serverId);
        return botKeys.has(key) || askGroupsByKey.has(key);
    };
    const cards = allCards.flatMap((card): DesktopActivityOverlayExpandedCard[] => {
        if (isRequestCard(card)) return [];
        if (card.kind === 'session_overview' && isListedAbove(card.sessionId, card.serverId)) return [];
        if (card.kind === 'multi_session_list') {
            const rows = card.rows.filter((row) => !isListedAbove(row.sessionId, row.serverId));
            return rows.length === 0 ? [] : [rows.length === card.rows.length ? card : { ...card, rows }];
        }
        return [card];
    });
    const [dismissedCompletionCardIds, setDismissedCompletionCardIds] = React.useState<ReadonlySet<string>>(
        () => new Set(),
    );
    const completionCardIds: string[] = [];
    for (const card of cards) {
        if (card.kind === 'completion_state') {
            completionCardIds.push(card.id);
        }
    }
    const presentCompletionCardIdsKey = completionCardIds.join('\0');
    const dismissCompletionCard = React.useCallback((cardId: string) => {
        setDismissedCompletionCardIds((previous) => {
            if (previous.has(cardId)) {
                return previous;
            }
            const next = new Set(previous);
            next.add(cardId);
            return next;
        });
    }, []);

    React.useEffect(() => {
        setDismissedCompletionCardIds((previous) => {
            if (previous.size === 0) {
                return previous;
            }
            const presentIds = new Set(presentCompletionCardIdsKey ? presentCompletionCardIdsKey.split('\0') : []);
            const next = new Set<string>();
            for (const cardId of previous) {
                if (presentIds.has(cardId)) {
                    next.add(cardId);
                }
            }
            return next.size === previous.size ? previous : next;
        });
    }, [presentCompletionCardIdsKey]);
    const remainingCards = cards.filter((card) => (
        card.kind !== 'completion_state' || !dismissedCompletionCardIds.has(card.id)
    ));
    // A finished turn's card leaves on its own; the island then shows the Sessions it already knows
    // rather than an empty panel.
    const sessionRows = allRows.filter((row) => !isListedAbove(row.sessionId, row.serverId));
    const listsAbove = botFaces.length > 0 || askGroups.length > 0;
    const visibleCards: DesktopActivityOverlayExpandedCard[] = remainingCards.length === 0 && cards.length > 0 && sessionRows.length > 0
        ? [{
            id: 'multi-session-list',
            kind: 'multi_session_list' as const,
            title: props.model.expanded.title,
            rows: sessionRows,
        }]
        : remainingCards;
    const quotaOnly = remainingCards.length > 0 && remainingCards.every((card) => card.kind === 'quota_summary');
    // Keep the remaining Sessions below Bots, asks, or a quota-only summary.
    if ((listsAbove || quotaOnly) && sessionRows.length > 0
        && !visibleCards.some((card) => card.kind === 'multi_session_list' || card.kind === 'session_overview')) {
        visibleCards.push({ id: 'multi-session-list', kind: 'multi_session_list', title: props.model.expanded.title, rows: sessionRows });
    }
    // The open list keeps one filled button: the first ask's decision, in reading order (Bots' asks, then the others).
    let leadAskId: string | null = null;
    if (props.bots) {
        for (const face of botFaces) {
            const firstBotAsk = botAsks.get(sessionRowKey(face.sessionId, face.serverId))?.[0];
            if (firstBotAsk) {
                leadAskId = firstBotAsk.id;
                break;
            }
        }
    }
    if (leadAskId === null) {
        leadAskId = askGroups[0]?.cards[0]?.id ?? null;
    }
    const render = (card: Exclude<DesktopActivityOverlayExpandedCard, { kind: 'multi_session_list' }>) => renderCard({
        card,
        quietPrimary: leadAskId !== null && card.id !== leadAskId,
        visualMode: props.visualMode,
        onOpenSession: props.onOpenSession,
        conversationHandlers: props.conversationHandlers,
        onAction: props.onAction,
        initialFocusTarget: focusTarget,
        initialFocusRef: props.initialFocusRef,
        onDismissKey: props.onDismissKey,
    });
    const isFocusedSession = (sessionId: string, serverId: string | null) => focusTarget?.kind === 'session_row'
        && focusTarget.sessionId === sessionId && focusTarget.serverId === serverId;
    const resolveRowFocusRef = (sessionId: string, serverId: string | null) => (
        isFocusedSession(sessionId, serverId) ? props.initialFocusRef : undefined
    );
    const sessionRow = (row: DesktopActivityOverlaySessionRowModel, asking?: Readonly<{ count: number; settled: boolean }>) => {
        // A Session's background runs hang under it as a branch, never as rows of their own (Quiet forms).
        const branch = resolveActivityExecutionRunBranch(row.executionRun, row.tone === 'attention');
        return <ConversationRow
            target={row}
            conversationHandlers={props.conversationHandlers}
            testID={`desktop-activity-overlay-session-row-${row.sessionId}`}
            visualMode={props.visualMode}
            pressableRef={resolveRowFocusRef(row.sessionId, row.serverId)}
            {...(asking ? { title: row.title, subtitle: row.subtitle, statusText: row.statusText, previewText: row.previewText }
                : resolveSessionRowWords(row))}
            tone={row.tone} agentId={row.agentId} machineId={row.machineId} botFace={row.botFace} serverId={row.serverId}
            asking={asking}
            waitSinceMs={row.tone === 'attention' && !asking ? row.askSinceMs ?? null : null}
            under={branch ? <NotchActivityBranch testID={`desktop-activity-overlay-session-row-${row.sessionId}-branch`} form={branch} /> : null}
            onPress={() => props.onOpenSession(row.sessionId, row.serverId)}
        />;
    };
    // Descriptors hold every item in reading order; row elements are constructed only when the list asks for them.
    const rows: ExpandedRow[] = [];
    let previousEndsOnAsk = false;
    // Items read in the Session rows' order: each stands just above the row the model placed it before.
    const placedItems = (props.model.expanded.items ?? NO_ITEMS)
        .map((item, order) => ({ item, order, place: item.beforeRowKey === null ? Infinity : rowIndex.get(item.beforeRowKey) ?? Infinity }))
        .sort((left, right) => left.place - right.place || left.order - right.order);
    let nextItem = 0;
    let listContinues = false;
    const addItemsBefore = (place: number) => {
        while (nextItem < placedItems.length && placedItems[nextItem]!.place <= place) {
            const { item } = placedItems[nextItem]!;
            nextItem += 1;
            add(`item:${item.key}`, () => <DesktopActivityOverlayItemRow item={item} visualMode={props.visualMode} onAction={props.onAction} />,
                false, listContinues);
            listContinues = true;
        }
    };
    const add = (key: string, render: () => React.ReactNode, endsOnAsk: boolean, continues = false, focus = false) => {
        rows.push({ key, render, gap: rows.length === 0 ? 0 : continues ? theme.space.s2 : theme.space.s10,
            separator: previousEndsOnAsk, focus });
        previousEndsOnAsk = endsOnAsk;
    };
    const containsFocusCard = (cards: readonly DesktopActivityOverlayExpandedCard[]) => focusTarget?.kind === 'card_action'
        && cards.some(card => card.id === focusTarget.cardId);
    if (props.bots) for (const [index, face] of botFaces.entries()) {
        const key = sessionRowKey(face.sessionId, face.serverId);
        const asks = botAsks.get(key) ?? [];
        add(`bot:${key}`, () => (
            <View testID={index === 0 ? 'desktop-activity-overlay-bots-section' : undefined} style={styles.rows}>
                <DesktopActivityOverlayBotRow face={face} handlers={props.bots!.handlers}
                    pressableRef={resolveRowFocusRef(face.sessionId, face.serverId)} askCount={asks.length}
                    askContext={asks.length > 0 ? rowsByKey.get(key)?.subtitle ?? null : null} />
                {asks.length > 0 ? <View style={styles.asks}>{asks.map(render)}</View> : null}
            </View>
        ), asks.length > 0, index > 0, isFocusedSession(face.sessionId, face.serverId) || containsFocusCard(asks));
    }
    for (const group of askGroups) {
        add(`asks:${group.key}`, () => (
            <View testID={`desktop-activity-overlay-ask-group-${group.sessionId}`} style={styles.rows}>
                {group.row && !props.askerShown ? (
                    <AskerRow cardIds={group.cards.map((card) => card.id)}
                        render={(settled) => sessionRow(group.row!, { count: group.cards.length, settled })} />
                ) : null}
                <View style={props.askerShown ? styles.asksOnly : styles.asks}>{group.cards.map(render)}</View>
            </View>
        ), true, false, isFocusedSession(group.sessionId, group.serverId) || containsFocusCard(group.cards));
    }
    for (const card of visibleCards) {
        if (card.kind === 'multi_session_list') {
            for (const [index, row] of card.rows.entries()) {
                addItemsBefore(rowIndex.get(sessionRowKey(row.sessionId, row.serverId)) ?? Infinity);
                add(buildSessionRowKey(row.sessionId, row.serverId),
                    () => <View testID={index === 0 ? resolveDesktopActivityOverlayCardKindTestID(card.kind) : undefined}>
                        <View testID={index === 0 ? resolveDesktopActivityOverlayCardInstanceTestID(card) : undefined}>{sessionRow(row)}</View>
                    </View>, false, index > 0 || listContinues, isFocusedSession(row.sessionId, row.serverId));
                listContinues = true;
            }
        } else {
            if (card.kind === 'session_overview') addItemsBefore(rowIndex.get(sessionRowKey(card.sessionId, card.serverId)) ?? Infinity);
            add(`card:${card.id}`, () => <View style={styles.onContentEdge}>{render(card)}</View>, false, card.kind === 'session_overview' && listContinues,
                containsFocusCard([card]) || card.kind === 'session_overview' && isFocusedSession(card.sessionId, card.serverId));
            listContinues = card.kind === 'session_overview';
        }
    }
    addItemsBefore(Infinity);
    const leadClearance = props.leadRowClearance ?? 0;
    const drawRow = (row: ExpandedRow) => <View style={{ paddingTop: row.gap }}>
        {row.separator ? <View style={[styles.separator, { marginBottom: row.gap }]} /> : null}
        {leadClearance > 0 && row.key === rows[0]?.key ? (
            <DesktopActivityOverlayLeadRowClearance.Provider value={leadClearance}>{row.render()}</DesktopActivityOverlayLeadRowClearance.Provider>
        ) : row.render()}
    </View>;
    return <DesktopActivityOverlayCardActionStateProvider cards={allCards}>
        {/* Completion lifetime belongs to this inventory, including cards currently outside the viewport. */}
        {cards.map(card => card.kind === 'completion_state' && !dismissedCompletionCardIds.has(card.id)
            ? <DesktopActivityOverlayAutoDismissCompletionCard key={card.id} card={card}
                paused={props.completionAutoDismissPaused === true} onDismiss={dismissCompletionCard} /> : null)}
        {props.scroll ? <ExpandedCardList rows={rows} drawRow={drawRow} scroll={props.scroll}
            focusRequested={focusRequested} />
            : <View>{rows.map(row => <React.Fragment key={row.key}>{drawRow(row)}</React.Fragment>)}</View>}
    </DesktopActivityOverlayCardActionStateProvider>;
}

type ExpandedRow = Readonly<{
    key: string;
    render: () => React.ReactNode;
    gap: number;
    separator: boolean;
    focus: boolean;
}>;

function extractExpandedRowKey(row: ExpandedRow): string {
    return row.key;
}

function ExpandedCardList(props: Readonly<{
    rows: readonly ExpandedRow[];
    drawRow: (row: ExpandedRow) => React.ReactElement;
    scroll: NonNullable<React.ComponentProps<typeof DesktopActivityOverlayExpandedCards>['scroll']>;
    focusRequested: boolean;
}>) {
    const [contentHeight, setContentHeight] = React.useState<number | null>(null);
    const { maxHeight, onContentSizeChange, style, ...scroll } = props.scroll;
    const drawRowRef = React.useRef(props.drawRow);
    drawRowRef.current = props.drawRow;
    const renderItem = React.useCallback(
        ({ item }: { item: ExpandedRow }) => drawRowRef.current(item),
        [],
    );
    const handleContentSizeChange = React.useCallback((width: number, height: number) => {
        setContentHeight(height);
        onContentSizeChange?.(width, height);
    }, [onContentSizeChange]);
    const initialIndex = props.focusRequested ? props.rows.findIndex(row => row.focus) : -1;
    const resolvedHeight = Math.min(maxHeight, contentHeight ?? props.rows.length * PAGE_LIST_METRICS.rowMinHeightPx);
    const listStyle = React.useMemo(
        () => [style, { flexGrow: 0, flexShrink: 1, minHeight: 0, height: resolvedHeight }],
        [resolvedHeight, style],
    );
    return <VirtualizedList {...scroll} data={props.rows} keyExtractor={extractExpandedRowKey}
        renderItem={renderItem} estimatedItemSize={PAGE_LIST_METRICS.rowMinHeightPx}
        initialScrollIndex={initialIndex > 0 ? initialIndex : undefined}
        onContentSizeChange={handleContentSizeChange}
        style={listStyle} />;
}

const styles = StyleSheet.create((theme) => ({
    rows: {
        gap: theme.space.s2,
    },
    // An ask well sits a step below its identity row and a step above whatever follows.
    // Cards stand on the panel's content edge, under the row marks (owner 11-19 O9).
    asks: {
        marginHorizontal: resolveDesktopActivityOverlayPanelInsets(theme).content,
        gap: theme.space.s8,
        marginTop: theme.space.s4,
        marginBottom: theme.space.s6,
    },
    onContentEdge: {
        marginHorizontal: resolveDesktopActivityOverlayPanelInsets(theme).content,
    },
    // Under a header that already names the asker, the asks keep only their own rhythm.
    asksOnly: {
        gap: theme.space.s8,
    },
    separator: {
        height: StyleSheet.hairlineWidth,
        marginHorizontal: resolveDesktopActivityOverlayPanelInsets(theme).content,
        backgroundColor: theme.colors.border.default,
    },
}));
