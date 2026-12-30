import * as React from 'react';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { Platform, ScrollView, View } from 'react-native';
import Animated, { FadeIn, ZoomIn } from 'react-native-reanimated';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
    HAPPIER_COLLECTION_LIST_METRICS,
    HAPPIER_COLLECTION_LIST_TEXT,
    HAPPIER_WIDGET_FRAME_METRICS,
    HappierPressable,
    HappierSkeletonBlock,
    happierPageTextMetrics,
} from '@happier-dev/plugin-ui/presentation';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { PoliteAccessibilityStatus } from '@/components/ui/accessibility/PoliteAccessibilityStatus';
import { CompactSearchField } from '@/components/ui/forms/CompactSearchField';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { KeyHint } from '@/components/ui/keyboard/KeyHint';
import { EmptySlot } from '@/components/ui/empty/EmptySlot';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { MENU_ROW_METRICS } from '@/components/ui/lists/itemDensityMetrics';
import { ItemRowActions } from '@/components/ui/lists/ItemRowActions';
import { useRevealSelectedRow } from '@/components/ui/lists/collection/useRevealSelectedRow';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import { Popover } from '@/components/ui/popover';
import { useScrollEdgeFades } from '@/components/ui/scroll/useScrollEdgeFades';
import { resolveVerticalScrollEdgeMaskStyle } from '@/components/ui/scroll/resolveScrollEdgeMaskStyle';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { useRetainedPlacement } from '@/modal/components/RetainedModalFrame';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import { WidgetFlowHeightBoundContext, WidgetFlowPanel, WidgetPreviewWell } from '@/components/widgets/flow/WidgetFlowPanel';
import { WidgetFlowStep, WidgetSheetDone, WidgetSheetShell } from '@/components/widgets/flow/WidgetFlowShell';

import { InstalledPluginMarkById } from '@/components/plugins/shared/InstalledPluginMarkById';
import { WidgetSetupStep } from './WidgetSetupStep';
import type { WidgetSetupOpenOutcome, WidgetSetupSubmitResult } from './widgetSetupModel';
import {
    filterWidgetAddSections,
    matchesWidgetAddAsk,
    stepWidgetAddSelection,
    type WidgetAddAsk,
    type WidgetAddEntry,
    type WidgetAddSection,
} from './widgetAddModel';
import { HAPPIER_RADIUS_V1 } from '@happier-dev/plugin-ui/environment';

/**
 * The Add surface's one composition per width (lab `widget-add` wsplit A, wpop B): a fixed surface
 * that never changes size while you browse. Wide enough for the list beside the widget, it splits;
 * narrower (a small window, a Companion column), the list pushes the same pane.
 */
export const WIDGET_ADD_SURFACE_PX = Object.freeze({
    width: 960,
    narrowWidth: 600,
    height: 624,
    listWidth: 316,
    splitMinWidth: 880,
    /** The room kept beside the surface and the window's sides. */
    marginX: 24,
    /**
     * The room kept above and below it: the lab's surface floats clear of the window's bottom edge (about
     * 130 px at 1440 x 900), so a surface slid down by a low trigger still keeps a calm band under it and
     * its height is capped to the window minus this.
     */
    marginY: 64,
});

const ASK_ID = 'ask';
/** The nothing-selected sketch: a small Home of three cards and its Add slot. */
const WIDGET_ADD_SKETCH_PX = Object.freeze({ width: 280, gap: 8, cardHeight: 54, slotHeight: 40 });
const LIST_FADE_EDGES = { top: true, bottom: true } as const;
/** A plugin section's mark sits on its label's line. */
const GROUP_MARK_PX = HAPPIER_COLLECTION_LIST_TEXT.groupTitle.lineHeight - 2;

/** A list text step (the Collection list's type rhythm) in core's own family for its weight. */
function listText(role: keyof typeof HAPPIER_COLLECTION_LIST_TEXT) {
    const step = HAPPIER_COLLECTION_LIST_TEXT[role];
    return { ...Typography.default(step.weight), fontSize: step.fontSize, lineHeight: step.lineHeight };
}

export type WidgetAddPanelProps = Readonly<{
    title: string;
    /** Who sees what you add ("Everyone here sees what you add"). */
    hint?: string;
    searchPlaceholder: string;
    sections: readonly WidgetAddSection[];
    /**
     * Sections still being read (Your widgets): only they say so; what is already here is searched and shown at once.
     * A section whose read was refused carries `retry` and says so instead of reading "Loading…". One the person
     * cannot retry here carries its `reason`.
     */
    pendingSections?: readonly Readonly<{ id: string; title: string; retry?: () => void; reason?: string }>[];
    ask?: WidgetAddAsk;
    /** Where an entry without its own setup goes ("Add to Home"). */
    addLabel: string;
    /** A choice of where the widget goes, under the title (a dashboard's main or side area). */
    destination?: React.ReactNode;
    /** `split`: list beside the selected widget; `push`: the list pushes the widget's pane. */
    composition: 'split' | 'push';
    /** Phones: the sheet's Done closes, and the pane recomposes for the phone. */
    phone?: boolean;
    /** Opened on a widget chosen elsewhere (Add to board's list). */
    initialEntryId?: string;
    /** That widget's Add from there, when it still needs the person (waiting for approval, refused). */
    initialOutcome?: WidgetSetupOpenOutcome;
    onRequestClose: () => void;
    /** Exact Home/session identity for the pane's option reads. */
    serverId?: string | null;
    sessionId?: string | null;
    testID: string;
}>;

/**
 * What became of the last Add, kept on its row and on the pane's line (never a line that pushes the
 * list down): added — its count ticks and a check lands; waiting for someone's approval; or refused.
 */
type AddFeedback = Readonly<{ entryId: string; kind: 'added' | 'pending' | 'failed'; message: string }>;

type WidgetAddRowFields = Pick<WidgetAddEntry, 'id' | 'title' | 'subtitle' | 'icon' | 'added' | 'count' | 'actions'>;

function widgetAddEntryAccessibilityLabel(entry: Pick<WidgetAddRowFields, 'title' | 'subtitle' | 'added' | 'count'>): string {
    return [entry.title, entry.subtitle ?? null, entry.added ? t('widgetAdd.added') : entry.count ?? null].filter(Boolean).join(', ');
}

function widgetAddOptionId(listboxId: string, entryId: string): string {
    return `${listboxId}.option.${encodeURIComponent(entryId)}`;
}

function feedbackFor(entry: Readonly<{ id: string; title: string }>, result: WidgetSetupSubmitResult): AddFeedback {
    if (!result.ok) return { entryId: entry.id, kind: 'failed', message: result.message };
    return result.approvalPending
        ? { entryId: entry.id, kind: 'pending', message: t('widgetAdd.areaApprovalPending') }
        : { entryId: entry.id, kind: 'added', message: t('widgetAdd.justAdded', { widget: entry.title }) };
}

/**
 * The one Add surface for widgets on every placement: Home, a WorkBoard, a Session Board, the
 * Companion and plugin areas. Anchored to the control that opened it on desktop, the app's bottom
 * sheet on a phone. Mounted only while open, so a closed Add reads and previews nothing.
 */
export function WidgetAddSurface(props: Omit<WidgetAddPanelProps, 'composition' | 'phone'> & Readonly<{
    open: boolean;
    /** The control that opened it; focus returns here. */
    anchorRef: React.RefObject<unknown>;
    /**
     * The band the surface centres on, when the control sits inside a wider bar that spans the page's
     * content column (Home's Customize bar): the surface then sits centred in that column.
     */
    regionRef?: React.RefObject<View | null>;
    placement?: 'top' | 'bottom';
}>): React.ReactElement | null {
    const phone = useDeviceType() === 'phone';
    if (!props.open) return null;
    return <OpenWidgetAddSurface {...props} phone={phone} />;
}

function OpenWidgetAddSurface(props: React.ComponentProps<typeof WidgetAddSurface> & Readonly<{ phone: boolean }>): React.ReactElement {
    const { open: _open, anchorRef, regionRef, placement, phone, ...panel } = props;
    const retained = useRetainedPlacement<Readonly<{ height: number | null; composition: 'split' | 'push' }>>(args => (
        <WidgetFlowHeightBoundContext.Provider value={args.height}>
            <WidgetAddPanel {...panel} composition={args.composition} phone={phone} />
        </WidgetFlowHeightBoundContext.Provider>
    ));
    return <>
        {phone ? (
            <WidgetSheetShell title={props.title} onRequestClose={props.onRequestClose} testID={`${props.testID}.sheet`}>
                <WidgetAddBodySlot mount={retained.mount} composition="push" />
            </WidgetSheetShell>
        ) : <AnchoredWidgetAddSurface {...props} renderPanel={composition => <WidgetAddBodySlot mount={retained.mount} composition={composition} />} />}
        {retained.body}
    </>;
}

function WidgetAddBodySlot(props: Readonly<{
    mount: (args: Readonly<{ height: number | null; composition: 'split' | 'push' }>) => React.ReactElement;
    composition: 'split' | 'push';
}>): React.ReactElement {
    return props.mount({ height: React.useContext(WidgetFlowHeightBoundContext), composition: props.composition });
}

function AnchoredWidgetAddSurface(props: React.ComponentProps<typeof WidgetAddSurface> & Readonly<{
    renderPanel: (composition: 'split' | 'push') => React.ReactElement;
}>): React.ReactElement {
    const { anchorRef, regionRef, placement } = props;
    return (
        <Popover
            open
            anchorRef={regionRef ?? anchorRef}
            focusReturnRef={anchorRef}
            placement={placement ?? 'bottom'}
            gap={8}
            maxHeightCap={WIDGET_ADD_SURFACE_PX.height}
            maxWidthCap={WIDGET_ADD_SURFACE_PX.width}
            fit="shift"
            edgePadding={{ vertical: WIDGET_ADD_SURFACE_PX.marginY, horizontal: WIDGET_ADD_SURFACE_PX.marginX }}
            containerStyle={{ paddingHorizontal: 0 }}
            portal={{ web: true, native: true, matchAnchorWidth: false, anchorAlign: 'center' }}
            onRequestClose={props.onRequestClose}
            backdrop={{ effect: 'none', closeOnPan: true }}
        >
            {({ maxHeight, maxWidth }) => <AnchoredWidgetAddContent panel={props.renderPanel} maxHeight={maxHeight} maxWidth={maxWidth} />}
        </Popover>
    );
}

/**
 * The anchored surface's one composition, decided by the room the Popover first finds and then kept
 * for as long as it is open: the surface never changes shape while you browse, and a later
 * remeasure cannot move the selected widget's pane (and its draft) to another place in the tree.
 */
function AnchoredWidgetAddContent(props: Readonly<{
    panel: (composition: 'split' | 'push') => React.ReactElement;
    maxHeight: number;
    maxWidth: number;
}>): React.ReactElement {
    const [split, setSplit] = React.useState(() => props.maxWidth >= WIDGET_ADD_SURFACE_PX.splitMinWidth);
    // The first room can be the window's, before a page column's boundary is measured; when the real
    // room turns out too narrow to split, the surface settles once on the pushed composition (never
    // back), so a pane-sized boundary never crushes the list and the widget into one row.
    const fitsSplit = props.maxWidth >= WIDGET_ADD_SURFACE_PX.splitMinWidth;
    React.useLayoutEffect(() => {
        if (split && !fitsSplit) setSplit(false);
    }, [fitsSplit, split]);
    const width = Math.min(props.maxWidth, split ? WIDGET_ADD_SURFACE_PX.width : WIDGET_ADD_SURFACE_PX.narrowWidth);
    const height = Math.min(props.maxHeight, WIDGET_ADD_SURFACE_PX.height);
    return (
        <View style={{ alignSelf: 'center', width }}>
            <FloatingOverlay maxHeight={height} scrollEnabled={false} keyboardShouldPersistTaps="always">
                <View style={{ height }}>
                    {props.panel(split ? 'split' : 'push')}
                </View>
            </FloatingOverlay>
        </View>
    );
}

/**
 * The surface's content (lab wsplit A): a grouped, searchable list — Built in, each plugin by its
 * own name, Your widgets — and the selected widget's pane: who it is, inputs first, its real body at
 * its real size with the declared sizes under it, and one footer with Add (⌘↵). Only the selected
 * widget mounts a live body, and it opens with nothing selected, so opening Add reads nothing.
 *
 * The surface owns no data and no write path: a widget's Add is its setup's canonical Action, and
 * any other entry's Add is the placement's own `onPick`. It stays open after an Add so another can
 * follow, unless the entry hands the focus elsewhere.
 */
export function WidgetAddPanel(props: WidgetAddPanelProps): React.ReactElement {
    const styles = stylesheet;
    const [query, setQuery] = React.useState('');
    const [selection, setSelection] = React.useState<Readonly<{ id: string; reveal: boolean; callerContext?: ActionExecutorContext }> | null>(
        props.initialEntryId === undefined ? null : { id: props.initialEntryId, reveal: true });
    // Until another choice is made, the pane is the one that Add led to.
    const [openedSelection] = React.useState(selection);
    const selectedId = selection?.id ?? null;
    // The narrow composition shows the list or the selected widget's pane, one at a time.
    const [pushed, setPushed] = React.useState(props.initialEntryId !== undefined);
    const [direction, setDirection] = React.useState<'none' | 'forward' | 'backward'>('none');
    const [feedback, setFeedback] = React.useState<AddFeedback | null>(() => {
        const entry = props.initialOutcome && props.sections.flatMap(section => section.entries).find(({ id }) => id === props.initialEntryId);
        return entry ? feedbackFor(entry, props.initialOutcome!.result) : null;
    });
    const panelId = React.useId();
    const listboxId = `widget-add-${panelId}.listbox`;

    const sections = React.useMemo(() => filterWidgetAddSections(props.sections, query), [props.sections, query]);
    // Asking the agent is the way forward when a search finds nothing, so it stays offered then (lab A4).
    const ask = props.ask && (matchesWidgetAddAsk(props.ask, query) || sections.length === 0) ? props.ask : null;
    const askEntry = React.useMemo<WidgetAddEntry | null>(() => (props.ask ? {
        id: ASK_ID, title: props.ask.title, subtitle: props.ask.note, icon: 'sparkle', closesOnPick: true,
        actionLabel: t('widgetAdd.askAction'), onPick: props.ask.onPick,
    } : null), [props.ask]);
    const visibleIds = React.useMemo(() => [
        ...sections.flatMap((section) => section.entries.map((entry) => entry.id)),
        ...(ask ? [ASK_ID] : []),
    ], [ask, sections]);
    // The selection survives a search that hides its row: the pane keeps showing what was chosen.
    const selected = React.useMemo(() => (selectedId === ASK_ID ? askEntry
        : props.sections.flatMap((section) => section.entries).find((entry) => entry.id === selectedId) ?? null), [askEntry, props.sections, selectedId]);
    // A hidden selection still owns the preview, but cannot be a search's active descendant.
    const activeId = selectedId !== null && visibleIds.includes(selectedId) ? selectedId : null;

    const split = props.composition === 'split';
    // On a phone the sheet keeps one height while you browse, search and set up (its ceiling), so it
    // never jumps between the list, a short search and a widget's setup; each step fills it.
    const sheetHeight = React.useContext(WidgetFlowHeightBoundContext);
    const phoneFixed = props.phone === true && sheetHeight !== null;
    const fill = props.phone !== true || phoneFixed;
    const [busy, setBusy] = React.useState(false);
    const close = props.onRequestClose;
    const pickEntry = React.useCallback((entry: WidgetAddEntry) => {
        const run = entry.onPick;
        if (busy || entry.added || !run) return;
        setFeedback(null);
        const result = run();
        if (result) {
            setBusy(true);
            void result.then(
                (outcome) => setFeedback(feedbackFor(entry, outcome)),
                () => setFeedback(feedbackFor(entry, { ok: false, message: t('widgetAdd.addFailed') })),
            ).finally(() => setBusy(false));
        }
        if (entry.closesOnPick) close();
    }, [busy, close]);
    const commands = useCurrentUiContextLocalCommands([
        { key: 'search', title: props.searchPlaceholder, invoke: value => { if (typeof value !== 'string') return false; setQuery(value); } },
        ...[...sections.flatMap(section => section.entries), ...(ask && askEntry ? [askEntry] : [])].map(entry => ({
            key: `entry:${entry.id}`, title: entry.title, invoke: (push?: import('@happier-dev/protocol/plugins/ui').PluginUiJsonValueV1, callerContext?: ActionExecutorContext) => {
                // Nothing to set up or show (a note, the plugin catalog): choosing it opens it, without an empty page first.
                if (push !== false && entry.id !== ASK_ID && entry.closesOnPick && !entry.renderPreview && !entry.added) { pickEntry(entry); return; }
                setSelection({ id: entry.id, reveal: push === false, callerContext });
                // The selected desktop pane remains the open pane when the list folds onto a phone.
                if (split || push !== false) { setPushed(true); if (!split) setDirection('forward'); }
            },
        })),
        ...(pushed ? [{ key: 'back', title: `${t('common.back')}: ${props.title}`, invoke: () => { setPushed(false); setDirection('backward'); } }] : []),
        { key: 'another', title: `${t('widgetAdd.addAnother')}: ${props.title}`, invoke: () => {
            setPushed(false);
            if (split) setSelection(null); else setDirection('backward');
        } },
    ], { unbound: 'local' });
    const select = React.useCallback((id: string) => { void commands.invoke(`entry:${id}`); }, [commands]);
    const back = React.useCallback(() => { void commands.invoke('back'); }, [commands]);
    // "Add another" returns to the picker: the split list stays beside an empty stage, a phone pops to the list.
    const addAnother = React.useCallback(() => { void commands.invoke('another'); }, [commands]);

    // The selected widget's Add, for ⌘↵ and ↵: its setup registers its own submit.
    const commandRef = React.useRef<(() => void) | null>(null);
    const addSelected = React.useCallback(() => {
        if (!selected) return;
        if (selected.setup) commandRef.current?.();
        else pickEntry(selected);
    }, [pickEntry, selected]);

    const onSearchKey = React.useCallback((event: Readonly<{ nativeEvent: { key: string }; preventDefault?: () => void }>) => {
        const key = event.nativeEvent.key;
        if (key === 'ArrowDown' || key === 'ArrowUp') {
            event.preventDefault?.();
            const next = stepWidgetAddSelection(visibleIds, selectedId, key === 'ArrowDown' ? 1 : -1);
            if (next) void commands.invoke(`entry:${next}`, false);
            return;
        }
        if (key === 'Enter' && activeId !== null) {
            event.preventDefault?.();
            if (split) addSelected();
            else select(activeId);
            return;
        }
        if (key === 'Escape' && query.length > 0) {
            event.preventDefault?.();
            void commands.invoke('search', '');
        }
    }, [activeId, addSelected, commands, query.length, select, selectedId, split, visibleIds]);
    // ⌘↵ / Ctrl+↵ adds from anywhere in the surface once the selected widget is ready.
    const onKeyDown = React.useCallback((event: Readonly<{ key: string; metaKey?: boolean; ctrlKey?: boolean; preventDefault?: () => void }>) => {
        if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return;
        event.preventDefault?.();
        addSelected();
    }, [addSelected]);

    const onDone = React.useCallback((entry: WidgetAddEntry, result: WidgetSetupSubmitResult) => setFeedback(feedbackFor(entry, result)), []);
    const list = (
        <WidgetAddList
            {...props}
            query={query}
            onQueryChange={value => { void commands.invoke('search', value); }}
            onSearchKey={onSearchKey}
            sections={sections}
            askEntry={ask ? askEntry : null}
            selectedId={selectedId}
            revealSelection={selection?.reveal ?? false}
            listboxId={listboxId}
            activeId={activeId}
            feedback={feedback}
            onSelect={select}
            fill={fill}
        />
    );
    const detail = (
        <WidgetAddDetail
            entry={selected}
            callerContext={selection?.callerContext}
            ask={selectedId === ASK_ID ? props.ask ?? null : null}
            addLabel={props.addLabel}
            phone={props.phone === true}
            fill={fill}
            feedback={feedback?.entryId === selected?.id ? feedback : null}
            busy={busy}
            commandRef={commandRef}
            onPick={pickEntry}
            {...(props.initialOutcome && selection === openedSelection ? { openOutcome: props.initialOutcome } : {})}
            onDone={onDone}
            onAddAnother={addAnother}
            {...(split ? { onClose: close } : { onBack: back })}
            {...(props.serverId ? { serverId: props.serverId } : {})}
            {...(props.sessionId ? { sessionId: props.sessionId } : {})}
            emptyTestID={`${props.testID}.empty`}
            testID={`${props.testID}.detail`}
        />
    );
    const retainedDetail = useRetainedPlacement<null>(() => detail, { retireWithoutShell: true });
    return (
        <View
            testID={props.testID}
            accessibilityLabel={props.title}
            style={[styles.root, split ? styles.rootSplit : null, phoneFixed ? { height: sheetHeight, flexGrow: 0, flexShrink: 0, flexBasis: 'auto' } : null]}
            {...(Platform.OS === 'web' ? { onKeyDown } : {})}
        >
            <PoliteAccessibilityStatus
                statusTestID={`${props.testID}.status`}
                transitionKey={feedback ? `outcome:${feedback.entryId}:${feedback.kind}` : 'idle'}
                announcement={feedback?.message ?? ''}
            />
            {Platform.OS !== 'web' ? <PoliteAccessibilityStatus
                statusTestID={`${props.testID}.selectionStatus`}
                transitionKey={`selection:${activeId ?? ''}`}
                announcement={activeId !== null && selected ? widgetAddEntryAccessibilityLabel(selected) : ''}
            /> : null}
            {retainedDetail.body}
            {split ? (
                <>
                    <View style={styles.listColumn}>{list}</View>
                    <View style={styles.detailColumn}>{retainedDetail.mount(null)}</View>
                </>
            ) : pushed && selected ? (
                <WidgetFlowStep key={`detail:${selected.id}`} direction={direction} fill={fill}>{retainedDetail.mount(null)}</WidgetFlowStep>
            ) : (
                <WidgetFlowStep key="list" direction={direction} fill={fill}>{list}</WidgetFlowStep>
            )}
        </View>
    );
}

/** The left column: title and who sees it, search, then the sections as rows. */
function WidgetAddList(props: WidgetAddPanelProps & Readonly<{
    query: string;
    onQueryChange: (query: string) => void;
    onSearchKey: (event: Readonly<{ nativeEvent: { key: string }; preventDefault?: () => void }>) => void;
    askEntry: WidgetAddEntry | null;
    selectedId: string | null;
    revealSelection: boolean;
    listboxId: string;
    activeId: string | null;
    feedback: AddFeedback | null;
    onSelect: (id: string) => void;
    /** The list takes its step's whole height and scrolls inside it (desktop, and a phone sheet of one height). */
    fill: boolean;
}>): React.ReactElement {
    const styles = stylesheet;
    const split = props.composition === 'split';
    const selectedRef = useRevealSelectedRow(props.selectedId, props.activeId !== null, props.revealSelection);
    const setSelectedRef = React.useCallback<NonNullable<React.ComponentProps<typeof HappierPressable>['controlRef']>>((node) => {
        selectedRef.current = node;
    }, [selectedRef]);
    // An unresolved inventory cannot establish absence. Once it settles, a search without matches
    // says so even when the ask is offered under it; an empty list with no search is the ask alone.
    const nothing = props.sections.length === 0 && !props.pendingSections?.length && (!props.askEntry || props.query.trim().length > 0);
    // Rows that run past the surface fade at the cut edge, so the list never ends mid-row (web).
    const fades = useScrollEdgeFades({ enabledEdges: LIST_FADE_EDGES });
    const fadeMask = Platform.OS === 'web' && !props.phone ? resolveVerticalScrollEdgeMaskStyle(fades.visibility) : null;
    const row = (entry: WidgetAddEntry) => (
        <WidgetAddRow key={entry.id} id={entry.id} title={entry.title} subtitle={entry.subtitle} icon={entry.icon}
            added={entry.added} count={entry.count} actions={entry.actions} selected={props.selectedId === entry.id}
            controlRef={props.selectedId === entry.id ? setSelectedRef : undefined}
            nativeID={widgetAddOptionId(props.listboxId, entry.id)}
            feedback={props.feedback?.entryId === entry.id ? props.feedback : null}
            onSelect={props.onSelect} testID={`${props.testID}.entry.${entry.id}`} />
    );
    return (
        <View style={props.fill ? styles.fill : null}>
            <View style={styles.listHeader}>
                <View style={styles.titleBlock}>
                    <Text style={styles.title} accessibilityRole="header" numberOfLines={1}>{props.title}</Text>
                    {props.hint ? <Text style={styles.hint} numberOfLines={2}>{props.hint}</Text> : null}
                </View>
                {props.phone ? (
                    <WidgetSheetDone testID={`${props.testID}.done`} onPress={props.onRequestClose} />
                ) : !split ? (
                    <IconButton testID={`${props.testID}.close`} iconName="x" variant="plain" accessibilityLabel={t('common.close')} onPress={props.onRequestClose} />
                ) : null}
            </View>
            {props.destination ? <View style={styles.destination}>{props.destination}</View> : null}
            <CompactSearchField
                value={props.query}
                onChangeText={props.onQueryChange}
                placeholder={props.searchPlaceholder}
                testID={`${props.testID}.search`}
                style={styles.search}
                onKeyPress={props.onSearchKey}
                {...(Platform.OS === 'web' ? {
                    role: 'combobox' as const,
                    'aria-autocomplete': 'list' as const,
                    'aria-controls': props.listboxId,
                    'aria-expanded': true,
                    'aria-activedescendant': props.activeId === null ? undefined : widgetAddOptionId(props.listboxId, props.activeId),
                } : {})}
                {...(Platform.OS === 'web' && !props.phone ? { autoFocus: true } : {})}
            />
            {/* RN's role union omits RNW's standard listbox role; the web-only role is tested in the DOM. */}
            {/* @ts-expect-error React Native typings omit the supported React Native Web listbox role. */}
            <ScrollView nativeID={props.listboxId} accessibilityLabel={props.searchPlaceholder}
                {...(Platform.OS === 'web' ? { role: 'listbox' as const } : {})}
                onLayout={fades.onViewportLayout} onContentSizeChange={fades.onContentSizeChange} onScroll={fades.onScroll} scrollEventThrottle={16}
                style={!props.fill ? null : [styles.fill, fadeMask ? { maskImage: fadeMask.maskImage, WebkitMaskImage: fadeMask.WebkitMaskImage } as object : null]}
                contentContainerStyle={styles.listContent} keyboardShouldPersistTaps="always">
                {props.sections.map((section) => (
                    <View key={section.id} style={styles.section} accessibilityLabel={section.title}>
                        <View style={styles.sectionHeader}>
                            {section.pluginId ? <InstalledPluginMarkById pluginId={section.pluginId} size={GROUP_MARK_PX} testID={`${props.testID}.section.${section.id}.mark`} /> : null}
                            <Text style={styles.sectionTitle} accessibilityRole="header" numberOfLines={1}>{section.title}</Text>
                            {section.hint ? <Text style={styles.sectionHint} numberOfLines={1}>{section.hint}</Text> : null}
                        </View>
                        {section.entries.map(row)}
                    </View>
                ))}
                {nothing ? (
                    // A search that finds nothing is never a dead end: it says so on one quiet line and
                    // clears in place (lab wsplit A4), keeping the list column's size.
                    <SurfaceStateCard
                        testID={`${props.testID}.noMatch`}
                        size="line"
                        kind="empty"
                        accessibilitySemantics="status"
                        title={t('widgetAdd.noMatch', { query: props.query.trim() })}
                        action={{ testID: `${props.testID}.clearSearch`, label: t('selectionList.clearInput'), onPress: () => props.onQueryChange('') }}
                    />
                ) : null}
                {props.pendingSections?.map((section) => (
                    <View key={section.id} style={styles.section} accessibilityLabel={section.title} testID={`${props.testID}.pending.${section.id}`}>
                        <View style={styles.sectionHeader}>
                            <Text style={styles.sectionTitle} accessibilityRole="header" numberOfLines={1}>{section.title}</Text>
                            {section.retry || section.reason ? null : <Text style={styles.sectionHint} numberOfLines={1}>{t('common.loading')}</Text>}
                        </View>
                        {section.retry || section.reason ? <View style={styles.pendingLine}>{section.retry ? (
                            <SurfaceStateCard kind="error" size="line" title={t('widgetAdd.yoursFailed')} testID={`${props.testID}.pending.${section.id}.failed`}
                                action={{ testID: `${props.testID}.pending.${section.id}.retry`, label: t('common.retry'), onPress: section.retry }} />
                        ) : (
                            <SurfaceStateCard kind="unavailable" size="line" title={section.reason!} testID={`${props.testID}.pending.${section.id}.reason`} />
                        )}</View> : null}
                    </View>
                ))}
                {props.askEntry ? <View style={styles.section}>{row(props.askEntry)}</View> : null}
            </ScrollView>
        </View>
    );
}

/** One row: the widget's mark, its name and one line of purpose, and a trailing fact or outcome. */
const WidgetAddRow = React.memo(function WidgetAddRow(props: WidgetAddRowFields & Readonly<{
    selected: boolean;
    controlRef?: React.ComponentProps<typeof HappierPressable>['controlRef'];
    feedback: AddFeedback | null;
    onSelect: (id: string) => void;
    testID: string;
    nativeID: string;
}>): React.ReactElement {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const { id, title, subtitle, icon, added, count, actions, feedback } = props;
    const row = (
        <HappierPressable
            testID={props.testID}
            nativeID={props.nativeID}
            controlRef={props.controlRef}
            accessibilityRole="option"
            selected={props.selected}
            accessibilityLabel={widgetAddEntryAccessibilityLabel(props)}
            onPress={() => props.onSelect(id)}
            style={(state) => [
                styles.row,
                actions?.length ? styles.rowPick : null,
                props.selected ? styles.rowSelected : state.hovered || state.pressed ? styles.rowHover : null,
                focusRingStyle({ focused: state.focused, color: theme.colors.border.focus }),
            ]}
        >
            <View style={styles.rowMark}>
                <Icon name={icon} size={ICON_SIZE.sm} color={props.selected ? theme.colors.text.primary : theme.colors.text.secondary} />
            </View>
            <View style={styles.rowText}>
                <View style={styles.rowTop}>
                    <Text style={[styles.rowTitle, props.selected ? styles.rowTitleSelected : null, added ? styles.rowTitleAdded : null]} numberOfLines={1}>{title}</Text>
                    <RowTrailing count={count} added={added} feedback={feedback} testID={props.testID} />
                </View>
                {subtitle ? <Text style={styles.rowSubtitle} numberOfLines={2}>{subtitle}</Text> : null}
            </View>
        </HappierPressable>
    );
    return actions?.length ? (
        <View style={styles.rowWithActions}>
            {row}
            <ItemRowActions title={title} actions={actions} overflowOnly currentUiContext overflowTriggerTestID={`${props.testID}.actions`} />
        </View>
    ) : row;
});

/** The glyph for an Add's outcome, landing with a small zoom (a fade under reduced motion). */
function OutcomeGlyph(props: Readonly<{ name: IconName; color: string; testID: string }>): React.ReactElement {
    const reducedMotion = useReducedMotionPreference();
    return (
        <Animated.View
            testID={props.testID}
            entering={reducedMotion ? FadeIn.duration(motionTokens.successMoment.reducedCrossFadeMs) : ZoomIn.duration(motionTokens.successMoment.checkMs)}
        >
            <Icon name={props.name} size={ICON_SIZE.xs} color={props.color} />
        </Animated.View>
    );
}

/**
 * A row's trailing slot: "2 on Home" (a new count arrives in place after an Add), "Added" for a
 * widget a second copy of which would be the same, and the last Add's outcome glyph.
 */
function RowTrailing(props: Pick<WidgetAddRowFields, 'count' | 'added'> & Readonly<{ feedback: AddFeedback | null; testID: string }>): React.ReactElement | null {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const reducedMotion = useReducedMotionPreference();
    const { count, added, feedback } = props;
    if (!count && !added && !feedback) return null;
    return (
        <View style={styles.trailing}>
            {count ? (
                <Animated.View key={count} {...(feedback?.kind === 'added' ? { entering: FadeIn.duration(reducedMotion
                    ? motionTokens.successMoment.reducedCrossFadeMs : motionTokens.durationMs.fast) } : {})}>
                    <Text style={styles.count} numberOfLines={1}>{count}</Text>
                </Animated.View>
            ) : null}
            {added && feedback?.kind !== 'added' ? (
                <>
                    <Icon name="check" size={ICON_SIZE.xs} color={theme.colors.text.tertiary} />
                    <Text style={styles.addedText}>{t('widgetAdd.added')}</Text>
                </>
            ) : null}
            {feedback?.kind === 'added' ? <OutcomeGlyph name="check" color={theme.colors.text.secondary} testID={`${props.testID}.added`} /> : null}
            {feedback?.kind === 'pending' ? <OutcomeGlyph name="clock" color={theme.colors.text.tertiary} testID={`${props.testID}.pending`} /> : null}
            {feedback?.kind === 'failed' ? <OutcomeGlyph name="warning" color={theme.colors.state.danger.foreground} testID={`${props.testID}.failed`} /> : null}
        </View>
    );
}

/**
 * The right side: nothing selected (what Add will show, and its keys), a widget's setup pane, or the
 * pane of an entry without one (a note, a pane link, the ask).
 */
function WidgetAddDetail(props: Readonly<{
    entry: WidgetAddEntry | null;
    callerContext?: ActionExecutorContext;
    ask: WidgetAddAsk | null;
    addLabel: string;
    phone: boolean;
    fill: boolean;
    feedback: AddFeedback | null;
    busy: boolean;
    commandRef: React.MutableRefObject<(() => void) | null>;
    onPick: (entry: WidgetAddEntry) => void;
    openOutcome?: WidgetSetupOpenOutcome;
    onDone: (entry: WidgetAddEntry, result: WidgetSetupSubmitResult) => void;
    onAddAnother: () => void;
    onBack?: () => void;
    onClose?: () => void;
    serverId?: string;
    sessionId?: string;
    emptyTestID: string;
    testID: string;
}>): React.ReactElement {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const { entry } = props;
    // Built when its entry is selected; a new selection is a new pane with its own draft.
    const setup = React.useMemo(() => entry?.setup?.() ?? null, [entry]);
    const keys = Platform.OS === 'web' && !props.phone ? <ShortcutHint /> : null;
    const nav = { ...(props.onBack ? { onBack: props.onBack } : {}), ...(props.onClose ? { onClose: props.onClose } : {}) };
    if (entry && setup) {
        return (
            <WidgetSetupStep
                key={entry.id}
                setup={setup}
                callerContext={props.callerContext}
                phone={props.phone}
                presentation="pane"
                {...nav}
                {...(props.onBack && props.phone ? { backLabel: t('widgetAdd.backToWidgets') } : {})}
                notice={props.feedback && props.feedback.kind !== 'failed' ? props.feedback.message : null}
                blockedReason={entry.added ? t('widgetAdd.added') : null}
                footerAccessory={keys}
                commandRef={props.commandRef}
                {...(props.openOutcome ? { openOutcome: props.openOutcome } : {})}
                announceCompletion={false}
                onDone={(result) => props.onDone(entry, result)}
                onAddAnother={props.onAddAnother}
                onRefused={(message) => props.onDone(entry, { ok: false, message })}
                {...(props.serverId ? { serverId: props.serverId } : {})}
                {...(props.sessionId ? { sessionId: props.sessionId } : {})}
                testID={props.testID}
            />
        );
    }
    if (entry) {
        const preview = props.ask ? (
            <View style={styles.askDraft}>
                <Text style={styles.askDraftText}>{props.ask.draft}<Text style={styles.askDraftEllipsis}>…</Text></Text>
            </View>
        ) : entry.renderPreview ? (
            <WidgetPreviewWell testID={`${props.testID}.preview`} caption={t('widgetAdd.preview')}>{entry.renderPreview()}</WidgetPreviewWell>
        ) : null;
        return (
            <WidgetFlowPanel
                key={entry.id}
                testID={props.testID}
                phone={props.phone}
                fill={props.fill}
                mark={entry.icon}
                title={entry.title}
                hint={entry.subtitle ?? null}
                {...nav}
                {...(props.onBack && props.phone ? { backLabel: t('widgetAdd.backToWidgets') } : {})}
                noteTestID={`${props.testID}.why`}
                error={props.feedback?.kind === 'failed' ? props.feedback.message : null}
                note={entry.added ? t('widgetAdd.added') : props.feedback?.message ?? null}
                {...(keys && !entry.added ? { footerAccessory: keys } : {})}
                primary={{
                    testID: `${props.testID}.submit`,
                    label: entry.actionLabel ?? props.addLabel,
                    ...(entry.actionLabel ? {} : { icon: 'plus' as const }),
                    onPress: () => props.onPick(entry),
                    disabled: entry.added === true,
                    busy: props.busy,
                    busyNote: t('widgetAdd.adding'),
                }}
            >
                {preview}
            </WidgetFlowPanel>
        );
    }
    return (
        <WidgetFlowPanel
            testID={props.testID}
            phone={props.phone}
            fill={props.fill}
            title=""
            {...(props.onClose ? { onClose: props.onClose } : {})}
            noteTestID={`${props.testID}.why`}
            note={t('widgetAdd.pickNote')}
            primary={{ testID: `${props.testID}.submit`, label: props.addLabel, icon: 'plus', onPress: () => {}, disabled: true }}
        >
            <View testID={props.emptyTestID} style={styles.empty}>
                {props.phone ? <Icon name="squares-four" size={ICON_SIZE.lg} color={theme.colors.text.tertiary} /> : <AddInvitation />}
                <Text style={styles.emptyTitle}>{t('widgetAdd.pickTitle')}</Text>
                <Text style={styles.emptyBody}>{t('widgetAdd.pickHint')}</Text>
                {Platform.OS === 'web' && !props.phone ? <KeyLegend testID={`${props.emptyTestID}.keys`} /> : null}
            </View>
        </WidgetFlowPanel>
    );
}

/**
 * Nothing selected yet (lab wsplit A0): the shape of the surface the widget will land on — two cards,
 * a wide one, and the dashed slot where the new one goes — drawn still, from the skeleton and the one
 * empty slot. It teaches what Add does without reading anything.
 */
function AddInvitation(): React.ReactElement {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const card = (wide: boolean) => (
        <View style={[styles.sketchCard, wide ? null : styles.sketchCardHalf]}>
            <HappierSkeletonBlock color={theme.colors.border.strong} width="45%" height={6} animationEnabled={false} style={styles.sketchLine} />
            <HappierSkeletonBlock color={theme.colors.border.default} width={wide ? '70%' : '80%'} height={6} animationEnabled={false} style={styles.sketchLine} />
        </View>
    );
    return (
        <View style={styles.sketch} accessible={false} importantForAccessibility="no-hide-descendants">
            <View style={styles.sketchRow}>{card(false)}{card(false)}</View>
            {card(true)}
            <EmptySlot icon="plus" minHeight={WIDGET_ADD_SKETCH_PX.slotHeight} />
        </View>
    );
}

/** ⌘↵ beside Add, drawn with the app's one keycap (menus, the palette, settings). */
function ShortcutHint(): React.ReactElement {
    const styles = stylesheet;
    return (
        <View style={styles.keys} accessible={false} importantForAccessibility="no-hide-descendants">
            <KeyHint label="⌘" />
            <KeyHint label="↵" />
        </View>
    );
}

/** Nothing selected yet: the keys that drive the surface (lab wsplit A0), quiet under the promise. */
function KeyLegend(props: Readonly<{ testID: string }>): React.ReactElement {
    const styles = stylesheet;
    const item = (keys: readonly string[], label: string) => (
        <View style={styles.legendItem}>
            {keys.map((key) => <KeyHint key={key} label={key} />)}
            <Text style={styles.legendLabel}>{label}</Text>
        </View>
    );
    return (
        <View testID={props.testID} style={styles.legend} accessible={false} importantForAccessibility="no-hide-descendants">
            {item(['↑', '↓'], t('widgetAdd.keysBrowse'))}
            {item(['↵'], t('widgetAdd.keysAdd'))}
            {item(['esc'], t('widgetAdd.keysClose'))}
        </View>
    );
}

const stylesheet = StyleSheet.create((theme) => ({
    root: { flex: 1, minHeight: 0 },
    rootSplit: { flexDirection: 'row' },
    fill: { flex: 1, minHeight: 0 },
    listColumn: {
        width: WIDGET_ADD_SURFACE_PX.listWidth,
        borderRightWidth: StyleSheet.hairlineWidth,
        borderRightColor: theme.colors.border.default,
    },
    detailColumn: { flex: 1, minWidth: 0, minHeight: 0, paddingHorizontal: theme.space.s8, paddingTop: theme.space.s6 },
    destination: { paddingHorizontal: HAPPIER_COLLECTION_LIST_METRICS.contentInset - 4, paddingBottom: theme.space.s8 },
    listHeader: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, paddingLeft: HAPPIER_COLLECTION_LIST_METRICS.contentInset - 4, paddingRight: theme.space.s10, paddingTop: HAPPIER_COLLECTION_LIST_METRICS.headerPaddingTop + 4, paddingBottom: theme.space.s8 },
    titleBlock: { flex: 1, minWidth: 0, gap: 1 },
    title: { ...listText('title'), color: theme.colors.text.primary },
    // Panel glass lets the page show through at a heavy coat; the faint ink here is the secondary role, which takes
    // the stronger backed step over a picture (tertiary would sink into it).
    hint: { ...Typography.default(), ...happierPageTextMetrics('meta'), color: theme.colors.text.secondary },
    search: { marginHorizontal: theme.space.s10, marginBottom: theme.space.s4 },
    // The Collection list's column geometry and type rhythm (`HAPPIER_COLLECTION_LIST_*`).
    listContent: { paddingHorizontal: HAPPIER_COLLECTION_LIST_METRICS.rowInset - 4, paddingBottom: theme.space.s10 },
    section: { paddingTop: HAPPIER_COLLECTION_LIST_METRICS.groupLabelFirstPaddingTop },
    sectionHeader: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s6,
        paddingLeft: HAPPIER_COLLECTION_LIST_METRICS.contentInset - HAPPIER_COLLECTION_LIST_METRICS.rowInset,
        paddingRight: theme.space.s8,
        paddingTop: HAPPIER_COLLECTION_LIST_METRICS.groupLabelPaddingTop - HAPPIER_COLLECTION_LIST_METRICS.groupLabelFirstPaddingTop,
        paddingBottom: HAPPIER_COLLECTION_LIST_METRICS.groupLabelPaddingBottom,
    },
    sectionTitle: { ...listText('groupTitle'), color: theme.colors.text.secondary, flexShrink: 0 },
    /** A state line brings the page's full text inset; the rows here stand one row inset further left. */
    pendingLine: { marginLeft: -HAPPIER_COLLECTION_LIST_METRICS.rowInset },
    sectionHint: { ...listText('groupCount'), color: theme.colors.text.tertiary, flexShrink: 1 },
    row: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: HAPPIER_COLLECTION_LIST_METRICS.rowGlyphGap,
        paddingVertical: theme.space.s6,
        paddingHorizontal: HAPPIER_COLLECTION_LIST_METRICS.contentInset - HAPPIER_COLLECTION_LIST_METRICS.rowInset,
        borderRadius: HAPPIER_COLLECTION_LIST_METRICS.rowRadius,
    },
    rowHover: { backgroundColor: theme.colors.surface.hover },
    rowWithActions: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    rowPick: { flex: 1, minWidth: 0 },
    rowSelected: { backgroundColor: theme.colors.surface.selected },
    // The mark sits on the title's line.
    rowMark: { width: HAPPIER_COLLECTION_LIST_METRICS.rowGlyphBox, height: HAPPIER_COLLECTION_LIST_TEXT.rowTitle.lineHeight, alignItems: 'center', justifyContent: 'center' },
    rowText: { flex: 1, minWidth: 0 },
    rowTop: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    rowTitle: { ...listText('rowTitle'), color: theme.colors.text.primary, flex: 1, minWidth: 0 },
    rowTitleSelected: listText('rowTitleSelected'),
    rowTitleAdded: { color: theme.colors.text.secondary },
    // A row's purpose line is the list's description ink (the Collection list's muted step), so it
    // takes the stronger faint ink on glass with a picture behind it.
    rowSubtitle: { ...listText('groupCount'), color: theme.colors.text.secondary },
    trailing: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4, height: HAPPIER_COLLECTION_LIST_TEXT.rowTitle.lineHeight, flexShrink: 0 },
    count: { ...listText('groupCount'), color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
    addedText: { ...listText('groupCount'), color: theme.colors.text.tertiary },
    empty: { flex: 1, minHeight: 200, alignItems: 'center', justifyContent: 'center', gap: theme.space.s6, paddingHorizontal: theme.space.s32 },
    emptyTitle: { ...Typography.default('semiBold'), ...happierPageTextMetrics('sectionTitle'), color: theme.colors.text.primary, textAlign: 'center' },
    emptyBody: { ...Typography.default(), ...happierPageTextMetrics('rowDescription'), color: theme.colors.text.secondary, textAlign: 'center', maxWidth: 340 },
    keys: { flexDirection: 'row', alignItems: 'center', gap: 3 },
    sketch: { width: WIDGET_ADD_SKETCH_PX.width, gap: WIDGET_ADD_SKETCH_PX.gap, marginBottom: theme.space.s16 },
    sketchRow: { flexDirection: 'row', gap: WIDGET_ADD_SKETCH_PX.gap },
    sketchCard: {
        height: WIDGET_ADD_SKETCH_PX.cardHeight,
        justifyContent: 'center',
        gap: theme.space.s6,
        paddingHorizontal: theme.space.s12,
        borderRadius: HAPPIER_WIDGET_FRAME_METRICS.cardRadiusPx,
        // A card standing on the floating glass (lab `.wa-mini i`): the page's own surface and the strong ink
        // edge, so it reads as a card, faint but legible, where a bare outline would vanish on the glass.
        backgroundColor: theme.colors.surface.base,
        borderWidth: 1,
        borderColor: theme.colors.border.strong,
    },
    // The still skeleton draws at the pulse's low opacity; these lines are the sketch's ink, so they keep
    // their full ink.
    sketchLine: { opacity: 1 },
    sketchCardHalf: { flex: 1, minWidth: 0 },
    legend: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12, marginTop: theme.space.s12 },
    legendItem: { flexDirection: 'row', alignItems: 'center', gap: 3 },
    legendLabel: { ...Typography.default(), ...happierPageTextMetrics('meta'), color: theme.colors.text.secondary, marginLeft: 3 },
    askDraft: {
        borderRadius: HAPPIER_RADIUS_V1.sm,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: theme.colors.border.default,
        backgroundColor: theme.colors.surface.base,
        paddingVertical: theme.space.s10,
        paddingHorizontal: theme.space.s12,
    },
    askDraftText: { ...Typography.default(), ...happierPageTextMetrics('rowDescription'), color: theme.colors.text.primary },
    askDraftEllipsis: { color: theme.colors.text.tertiary },
}));
