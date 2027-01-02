import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { HappierPressable, HAPPIER_PRESS_FEEDBACK_V1 } from '@happier-dev/plugin-ui/presentation';
import * as React from 'react';
import {
    View,
    type NativeScrollEvent,
    type NativeSyntheticEvent,
    type StyleProp,
    type ViewStyle,
} from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import type { WorkflowRunInvocationIndexV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { HAPPIER_POINTER_MINIMUM_INTERACTIVE_TARGET_SIZE } from '@happier-dev/plugin-ui/environment';
import { ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';
import { VirtualizedList, type VirtualizedListRef } from '@/components/ui/lists/virtualized';

import { WORKFLOW_ORDINAL_GAP_PX } from '@/components/workflows/editor/workflowEditorStyles';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { WorkflowLifecycleStatus } from '@/components/workflows/presentation/WorkflowLifecycleStatus';
import {
    describeWorkflowInvocationAttempt,
    describeWorkflowInvocationLifecycle,
    workflowLifecycleAwaitsDecision,
    type WorkflowInvocationLifecycleContext,
} from '@/components/workflows/presentation/workflowLifecyclePresentation';
import { WorkflowActivityInvocation, type WorkflowActivityPresentation } from './WorkflowActivityInvocation';

/**
 * The Run's invocation outline.
 *
 * Rows are the canonical index the server returned, in the order it returned
 * them. Pagination is presentation infrastructure, not a completeness cliff:
 * every admitted row stays reachable, and a still-loading page says so instead
 * of looking like the end of history.
 *
 * Counters render the canonical decimal strings verbatim. They are never parsed
 * into numbers, because these counters are 64-bit on the server and a JSON
 * number would silently lose precision.
 */

/**
 * Rows and the paging action draw at the WCAG 2.2 pointer floor under every pointer; a finger reaches
 * its touch target through the `HappierPressable` hit area past this drawn box.
 */
const MINIMUM_TARGET_SIZE = HAPPIER_POINTER_MINIMUM_INTERACTIVE_TARGET_SIZE;

const styles = StyleSheet.create((theme) => ({
    scroll: {
        flex: 1,
    },
    list: {
        gap: 0,
    },
    listHeader: {
        marginBottom: theme.space.s16,
    },
    listFooter: {
        marginTop: theme.space.s16,
    },
    /** Row rhythm carries the structure; the reserved border keeps the focus ring from moving layout. */
    row: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s12,
        paddingVertical: theme.space.s6,
        minHeight: MINIMUM_TARGET_SIZE,
        borderWidth: 1,
        borderColor: 'transparent',
        borderRadius: theme.borderRadius.md,
    },
    rowSelected: {
        backgroundColor: theme.colors.surface.selected,
    },
    /**
     * The state glyph, in the page's ordinal column, so the name lands where a step's does. It spans
     * the row's height, so the day's spine (lab round 1106 F1) runs from row edge to row edge through it.
     */
    marker: {
        width: ICON_SIZE.lg,
        marginRight: WORKFLOW_ORDINAL_GAP_PX - theme.space.s12,
        alignItems: 'center',
        justifyContent: 'center',
        alignSelf: 'stretch',
        // Through the row's padding and its reserved focus border, to the row's edges.
        marginVertical: -(theme.space.s6 + 1),
    },
    /** One half of the spine through a row's glyph: to the previous or next run of the same day. */
    markerSpine: {
        flex: 1,
        width: 0,
        borderLeftWidth: 1,
        borderColor: theme.colors.border.strong,
    },
    markerSpineGap: {
        flex: 1,
    },
    label: {
        ...Typography.variant('label', 'medium'),
        color: theme.colors.text.primary,
        flexShrink: 1,
    },
    /** Finished work steps back, so what is still happening leads the list. */
    labelFinished: {
        ...Typography.default('regular'),
        color: theme.colors.text.secondary,
    },
    word: {
        ...Typography.variant('meta'),
        flexShrink: 1,
    },
    wordSpeaking: {
        ...Typography.default('semiBold'),
    },
    day: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
        paddingTop: theme.space.s16,
        paddingBottom: theme.space.s4,
    },
    identity: {
        flex: 1,
        minWidth: 0,
    },
    occurrence: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    labelSelected: {
        ...Typography.default('semiBold'),
    },
    ordinal: {
        ...Typography.variant('meta'),
        ...Typography.tabular(),
        color: theme.colors.text.tertiary,
    },
    trailing: {
        marginLeft: 'auto',
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
    },
    footer: {
        paddingVertical: theme.space.s12,
        alignItems: 'center',
    },
    footerTarget: {
        minHeight: MINIMUM_TARGET_SIZE,
        borderWidth: 1,
        borderColor: 'transparent',
        justifyContent: 'center',
    },
    footerAction: {
        ...Typography.variant('label', 'semiBold'),
        color: theme.colors.button.secondary.tint,
    },
    footerNote: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    empty: {
        ...Typography.variant('body'),
        color: theme.colors.text.secondary,
        paddingVertical: theme.space.s12,
    },
}));

function localDayKey(ms: number): number {
    if (!Number.isFinite(ms)) return Number.NaN;
    const d = new Date(ms);
    return d.getFullYear() * 10000 + d.getMonth() * 100 + d.getDate();
}

/** The label over the first row of each day, so each row can say just its time. */
function formatDayLabel(at: number, todayKey: number): string {
    if (localDayKey(at) === todayKey) return t('sessionHistory.today');
    return formatWithCachedDateTimeFormatter(at, undefined, { month: 'short', day: 'numeric' });
}

type InvocationRowInset = Readonly<{
    paddingLeft?: number;
    paddingRight?: number;
    paddingHorizontal?: number;
}>;

export type WorkflowInvocationListProps = Readonly<{
    invocationStatusContext?: WorkflowInvocationLifecycleContext;
    invocations: readonly WorkflowRunInvocationIndexV1[];
    selectedInvocationId: string | null;
    /** The press event travels so the caller can return focus to this row later. */
    onSelectInvocation: (invocationId: string, event?: Parameters<React.ComponentProps<typeof HappierPressable>['onPress']>[0]) => void;
    /** Present only while the canonical reader reports another page. */
    onLoadMore?: () => void;
    loadingMore?: boolean;
    /**
     * That next page could not be loaded. Every loaded row stays and the cursor
     * is untouched; only the paging action becomes the reason plus a Retry that
     * asks for exactly the same page again.
     */
    loadMoreFailed?: boolean;
    loaded: boolean;
    presentation: WorkflowActivityPresentation;
    /** Places the glyph on the page's gutter and the name on its text column. */
    rowInsetStyle?: InvocationRowInset;
    /** A phone: the state word moves under the name, which keeps the line. */
    compact?: boolean;
    ListHeaderComponent?: React.ReactElement | null;
    ListFooterComponent?: React.ReactElement | null;
    contentContainerStyle?: StyleProp<ViewStyle>;
    listRef?: React.Ref<VirtualizedListRef>;
    onScroll?: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
    testIDPrefix?: string;
}>;

export function WorkflowInvocationLoading({ testID, rowInsetStyle }: Readonly<{
    testID: string;
    rowInsetStyle?: InvocationRowInset;
}>): React.ReactElement {
    return <Text testID={testID} style={[styles.empty, rowInsetStyle]}>{t('common.loading')}</Text>;
}

type InvocationRowEntry = Readonly<{
    invocation: WorkflowRunInvocationIndexV1;
    day: string | null;
    nextSameDay: boolean;
}>;

type InvocationSelectionStore = Readonly<{
    isSelected: (id: string) => boolean;
    subscribe: (id: string, listener: () => void) => () => void;
    setSelected: (nextId: string | null) => void;
}>;

function createInvocationSelectionStore(initialId: string | null): InvocationSelectionStore {
    let selectedId = initialId;
    const listenersById = new Map<string, Set<() => void>>();
    const notifyId = (id: string | null) => {
        if (id === null) return;
        const listeners = listenersById.get(id);
        if (!listeners) return;
        for (const listener of [...listeners]) listener();
    };
    return {
        isSelected: (id) => selectedId === id,
        subscribe: (id, listener) => {
            let listeners = listenersById.get(id);
            if (!listeners) {
                listeners = new Set();
                listenersById.set(id, listeners);
            }
            listeners.add(listener);
            return () => {
                const active = listenersById.get(id);
                if (!active) return;
                active.delete(listener);
                if (active.size === 0) listenersById.delete(id);
            };
        },
        setSelected: (nextId) => {
            if (selectedId === nextId) return;
            const previousId = selectedId;
            selectedId = nextId;
            notifyId(previousId);
            notifyId(nextId);
        },
    };
}

function useIsInvocationSelected(store: InvocationSelectionStore, id: string): boolean {
    const subscribe = React.useCallback((listener: () => void) => store.subscribe(id, listener), [store, id]);
    const getSnapshot = React.useCallback(() => store.isSelected(id), [store, id]);
    return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

const WorkflowInvocationRow = React.memo(function WorkflowInvocationRow(props: Readonly<{
    entry: InvocationRowEntry;
    selectedStore: InvocationSelectionStore;
    presentation: WorkflowActivityPresentation;
    invocationStatusContext?: WorkflowInvocationLifecycleContext;
    onSelectInvocation: (invocationId: string, event?: Parameters<React.ComponentProps<typeof HappierPressable>['onPress']>[0]) => void;
    rowInsetStyle?: InvocationRowInset;
    compact?: boolean;
    testIDPrefix: string;
    theme: ReturnType<typeof useUnistyles>['theme'];
}>) {
    const { entry, testIDPrefix, theme } = props;
    usePreferredLanguage();
    const selected = useIsInvocationSelected(props.selectedStore, entry.invocation.id);
    const { day, nextSameDay } = entry;
    return <WorkflowActivityInvocation invocation={entry.invocation} presentation={props.presentation}>{row => {
        const invocation = row.invocation;
        const blockKind = row.blockKind;
        const presentation = { ...describeWorkflowInvocationLifecycle(invocation.lifecycle, { ...props.invocationStatusContext, blockKind }), ...row.statusPresentation };
        const stateLabel = presentation.label;
        // Finished work is said by its glyph alone; only work that is not finished takes a word.
        const finished = invocation.lifecycle === 'completed';
        const speaks = presentation.variant !== 'neutral';
        const attempt = describeWorkflowInvocationAttempt(invocation.attempt);
        const displayLabel = row.label ?? t('workflows.contentUnavailable');
        const occurrenceLabel = row.occurrence;
        const recordedAt = Date.parse(invocation.createdAt);
        const recordedTime = formatAsOfTime(recordedAt);
        const elapsed = row.elapsed;
        // A failed step is said by its rose glyph too: the Run's outcome already says "Failed", once per surface.
        const word = row.statusPresentation?.named === false
            || row.statusPresentation === undefined && (finished || invocation.lifecycle === 'failed'
                || props.invocationStatusContext?.inAttentionWindow !== false && workflowLifecycleAwaitsDecision(invocation.lifecycle)) ? null : (
            <Text testID={`${testIDPrefix}-word-${invocation.id}`} numberOfLines={1} style={[styles.word, speaks ? styles.wordSpeaking : null,
                { color: speaks ? theme.colors.state[presentation.variant].textForeground : theme.colors.text.secondary }]}>
                {stateLabel}
            </Text>
        );
        return (
            <>
            {day === null ? null : <Text testID={`${testIDPrefix}-day-${invocation.id}`} style={[styles.day, props.rowInsetStyle]}>{day}</Text>}
            <HappierPressable
                testID={`${testIDPrefix}-row-${invocation.id}`}
                accessibilityRole="button"
                current={selected ? 'page' : undefined}
                accessibilityLabel={t('workflows.a11y.flowNode', {
                    node: [displayLabel, occurrenceLabel, attempt.retried ? attempt.label : null, recordedTime]
                        .filter((part) => part !== null).join(' · '),
                    state: stateLabel,
                })}
                onPress={(event) => props.onSelectInvocation(invocation.id, event)}
                style={(state) => [styles.row, props.rowInsetStyle, selected ? styles.rowSelected : null, state.pressed ? { opacity: HAPPIER_PRESS_FEEDBACK_V1.opacitySubtle } : null, focusRingStyle({ focused: state.focused, color: theme.colors.border.focus })]}
            >
                <View style={styles.marker}>
                    <View testID={day === null ? `${testIDPrefix}-spine-in-${invocation.id}` : undefined}
                        style={day === null ? styles.markerSpine : styles.markerSpineGap} />
                    <WorkflowLifecycleStatus
                        testID={`${testIDPrefix}-state-${invocation.id}`}
                        lifecycle={invocation.lifecycle}
                        presentation={row.statusPresentation}
                        blockKind={blockKind}
                        context={props.invocationStatusContext}
                        markerOnly
                    />
                    <View style={nextSameDay ? styles.markerSpine : styles.markerSpineGap} />
                </View>
                <View style={styles.identity}>
                    <Text style={[styles.label, finished ? styles.labelFinished : null, selected ? styles.labelSelected : null]} numberOfLines={1}>
                        {displayLabel}
                    </Text>
                    {occurrenceLabel === null ? null : (
                        <Text testID={`${testIDPrefix}-occurrence-${invocation.id}`} style={styles.occurrence}>
                            {occurrenceLabel}
                        </Text>
                    )}
                    {props.compact === true ? word : null}
                </View>
                {props.compact === true ? null : word}
                <View style={styles.trailing}>
                    {attempt.retried ? (
                        <Text testID={`${testIDPrefix}-attempt-${invocation.id}`} style={styles.ordinal}>
                            {attempt.label}
                        </Text>
                    ) : null}
                    {elapsed === null ? null : (
                        <Text testID={`${testIDPrefix}-elapsed-${invocation.id}`} style={styles.ordinal}>{elapsed}</Text>
                    )}
                    <Text testID={`${testIDPrefix}-time-${invocation.id}`} style={styles.ordinal}>
                        {formatAsOfTime(recordedAt, recordedAt)}
                    </Text>
                </View>
            </HappierPressable>
            </>
        );
    }}</WorkflowActivityInvocation>;
});

export function WorkflowInvocationList(props: WorkflowInvocationListProps): React.ReactElement {
    const { theme } = useUnistyles();
    const language = usePreferredLanguage();
    const testIDPrefix = props.testIDPrefix ?? 'workflow-invocations';
    const onSelectInvocation = useEventCallback(props.onSelectInvocation);
    const [selectedStore] = React.useState(() => createInvocationSelectionStore(props.selectedInvocationId));
    React.useLayoutEffect(() => {
        selectedStore.setSelected(props.selectedInvocationId);
    }, [props.selectedInvocationId, selectedStore]);
    const previousEntriesRef = React.useRef<readonly InvocationRowEntry[]>([]);
    const [previousEntriesByIdRef] = React.useState<{ current: ReadonlyMap<string, InvocationRowEntry> }>(() => ({ current: new Map() }));
    const rowEntries = React.useMemo(() => {
        const prevArray = previousEntriesRef.current;
        const prevById = previousEntriesByIdRef.current;
        let sameArray = prevArray.length === props.invocations.length;
        const nextById = new Map<string, InvocationRowEntry>();
        const todayKey = localDayKey(Date.now());
        const timestamps = props.invocations.map((invocation) => Date.parse(invocation.createdAt));
        const dayKeys = timestamps.map(localDayKey);
        const nextEntries = props.invocations.map((invocation, index) => {
            const recordedAt = timestamps[index]!;
            const dayKey = dayKeys[index]!;
            const prevDayKey = index > 0 ? dayKeys[index - 1]! : Number.NaN;
            const nextDayKey = index + 1 < dayKeys.length ? dayKeys[index + 1]! : Number.NaN;
            const day = index > 0 && prevDayKey === dayKey ? null : formatDayLabel(recordedAt, todayKey);
            const nextSameDay = index + 1 < dayKeys.length && nextDayKey === dayKey;
            const existing = prevById.get(invocation.id);
            const entry = existing !== undefined
                && existing.invocation === invocation
                && existing.day === day
                && existing.nextSameDay === nextSameDay
                ? existing : { invocation, day, nextSameDay };
            if (entry !== prevArray[index]) sameArray = false;
            nextById.set(invocation.id, entry);
            return entry;
        });
        const published = sameArray ? prevArray : nextEntries;
        previousEntriesRef.current = published;
        previousEntriesByIdRef.current = nextById;
        return published;
    }, [props.invocations, language]);
    const keyExtractor = React.useCallback((entry: InvocationRowEntry) => entry.invocation.id, []);
    const extraData = React.useMemo(() => ({
        invocationStatusContext: props.invocationStatusContext,
        presentation: props.presentation,
        rowInsetStyle: props.rowInsetStyle,
        compact: props.compact,
        theme,
    }), [props.invocationStatusContext, props.presentation, props.rowInsetStyle, props.compact, theme]);
    const renderInvocation = React.useCallback(({ item: entry }: { item: InvocationRowEntry }) => (
        <WorkflowInvocationRow
            entry={entry}
            selectedStore={selectedStore}
            presentation={props.presentation}
            invocationStatusContext={props.invocationStatusContext}
            onSelectInvocation={onSelectInvocation}
            rowInsetStyle={props.rowInsetStyle}
            compact={props.compact}
            testIDPrefix={testIDPrefix}
            theme={theme}
        />
    ), [onSelectInvocation, props.compact, props.invocationStatusContext, props.presentation, props.rowInsetStyle, selectedStore, testIDPrefix, theme]);

    const pagingFooter = React.useMemo(() => (props.onLoadMore === undefined ? null : (
        <View style={styles.footer}>
            {props.loadMoreFailed === true ? (
                // The rows above are unaffected; only this page is missing. The one shared inline notice
                // (OWNER-UI-1115B A2), announced because it appears after the rows.
                <SurfaceStateCard
                    testID={`${testIDPrefix}-load-more-error`}
                    size="line"
                    kind="error"
                    title={t('workflows.loadFailedBody')}
                    accessibilitySemantics="alert"
                    action={{
                        label: t('workflows.retry'),
                        onPress: props.onLoadMore,
                        disabled: props.loadingMore === true,
                        testID: `${testIDPrefix}-load-more-retry`,
                    }}
                />
            ) : props.loadingMore === true ? (
                <Text testID={`${testIDPrefix}-loading-more`} style={styles.footerNote}>
                    {t('common.loading')}
                </Text>
            ) : (
                <HappierPressable
                    testID={`${testIDPrefix}-load-more`}
                    accessibilityRole="button"
                    onPress={props.onLoadMore}
                    style={(state) => [styles.footerTarget, state.pressed ? { opacity: HAPPIER_PRESS_FEEDBACK_V1.opacitySubtle } : null, focusRingStyle({ focused: state.focused, color: theme.colors.border.focus })]}
                >
                    <Text style={styles.footerAction}>{t('workflows.run.loadMore')}</Text>
                </HappierPressable>
            )}
        </View>
    )), [props.loadMoreFailed, props.loadingMore, props.onLoadMore, styles.footer, styles.footerAction, styles.footerNote, styles.footerTarget, testIDPrefix, theme.colors.border.focus]);

    const contentContainerStyle = React.useMemo(
        () => [props.contentContainerStyle, styles.list],
        [props.contentContainerStyle, styles.list],
    );
    const listHeader = React.useMemo(
        () => (props.ListHeaderComponent === null || props.ListHeaderComponent === undefined
            ? null
            : <View style={styles.listHeader}>{props.ListHeaderComponent}</View>),
        [props.ListHeaderComponent, styles.listHeader],
    );
    const listEmpty = React.useMemo(
        () => (props.loaded ? (
            <Text testID={`${testIDPrefix}-empty`} style={[styles.empty, props.rowInsetStyle]}>
                {t('workflows.problem.executionNotStarted')}
            </Text>
        ) : (
            <WorkflowInvocationLoading testID={`${testIDPrefix}-loading`} rowInsetStyle={props.rowInsetStyle} />
        )),
        [props.loaded, props.rowInsetStyle, styles.empty, testIDPrefix],
    );
    const listFooter = React.useMemo(
        () => (pagingFooter === null && props.ListFooterComponent === null
            ? null
            : (
                <>
                    {pagingFooter}
                    {props.ListFooterComponent === null || props.ListFooterComponent === undefined
                        ? null
                        : <View style={styles.listFooter}>{props.ListFooterComponent}</View>}
                </>
            )),
        [pagingFooter, props.ListFooterComponent, styles.listFooter],
    );

    return (
        <View accessibilityRole="list" style={styles.scroll}>
            <VirtualizedList
                ref={props.listRef}
                testID={testIDPrefix}
                style={styles.scroll}
                data={rowEntries}
                keyExtractor={keyExtractor}
                renderItem={renderInvocation}
                extraData={extraData}
                contentContainerStyle={contentContainerStyle}
                onScroll={props.onScroll}
                scrollEventThrottle={32}
                ListHeaderComponent={listHeader}
                // A first page still in flight says so; it must not read as a
                // Run with no history. Once loaded, no rows means nothing has
                // started yet in this Run — not the collection's empty copy.
                ListEmptyComponent={listEmpty}
                ListFooterComponent={listFooter}
            />
        </View>
    );
}
