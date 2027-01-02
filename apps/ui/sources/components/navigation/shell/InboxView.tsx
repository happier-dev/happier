import * as React from 'react';
import { useWindowFontScale } from '@/utils/platform/useWindowFontScale';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { Platform, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierListDetailLayout, useHappierMaterialColorResolver } from '@happier-dev/plugin-ui/presentation';

import { Stack, useLocalSearchParams, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useInboxOtherHomeApprovalDemand } from '@/hooks/inbox/useInboxArtifactSource';
import type { InboxView as InboxContentView } from '@/components/inbox/InboxContent';
import { createInboxItemRoute, hasInboxItemOwnPage, readInboxView, resolveInboxItemPageRoute, type InboxItemDetailContext, type InboxItemFocus } from '@/components/inbox/inboxItemFocus';
import { findInboxItemForFocus, readInboxItemSelectionKey } from '@/components/inbox/inboxItemNavigation';
import { AppShellTailContext } from './appShellTail';
import { PaneLoadingFallback } from '@/components/ui/panels/PaneLoadingFallback';
import { countInboxMentions, countInboxNeedsYou, countInboxNeedsYouByKind, countInboxUpdates, readInboxNeedsYouSummaryKinds } from '@/components/inbox/inboxCounts';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TITLE_ROW_HEADER_CONTROL, useHeaderControlMetrics } from '@/components/ui/icons/iconButtonGlyphSize';
import { Icon } from '@/components/ui/icons/Icon';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { DefaultBackButton, Header } from '@/components/navigation/Header';
import { NavigationTitleChromeProvider, PageHeader } from '@/components/ui/layout/PageHeader';
import { NavigationLargeTitleProvider, useNavigationTitleChromePublisher } from '@/components/ui/layout/navigationTitleChrome';
import { PageColumnProvider } from '@/components/ui/lists/listPresentation';
import { useCollectionRailWidth } from '@/components/ui/lists/collection/useCollectionRailWidth';
import {
    InboxModelBoundary,
    useInboxModel,
    type InboxModel,
} from '@/hooks/inbox/useInboxModel';
import { t } from '@/text';
import { useIsTablet } from '@/utils/platform/responsive';
import { useInboxItemNavigation } from '@/hooks/inbox/useInboxItemNavigation';
import { InboxHeaderControls } from '@/components/inbox/InboxHeaderControls';
import { InboxKeyHints } from '@/components/inbox/InboxKeyHints';
import { InboxShowFirstMenu } from '@/components/inbox/InboxShowFirstMenu';
import { selectInboxItemsForView, type InboxItem } from '@/components/inbox/inboxItems';
import { createInboxItemTriageActions } from '@/components/inbox/inboxItemTriage';
import { useDestinationFocus, useDestinationVisibility } from '@/components/appShell/workspace/DestinationInstanceHost';

const styles = StyleSheet.create((theme) => ({
    container: {
        flex: 1,
        backgroundColor: theme.colors.surface.base,
    },
    phoneTabsControl: { flex: 1, minWidth: 0 },
    phoneActions: { flexDirection: 'row', alignItems: 'center' },
    phoneTabs: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
        paddingHorizontal: theme.space.s16,
        paddingTop: theme.space.s8,
        paddingBottom: theme.space.s4,
    },
}));

// The detail draws a session, a run page or an approval page: loaded when something is selected, so
// the Inbox list (and a phone, which never shows the pane) does not carry those screens.
const InboxItemDetail = retryableLazy<React.ComponentProps<typeof import('@/components/inbox/detail/InboxItemDetail')['InboxItemDetail']>>(() => import('@/components/inbox/detail/InboxItemDetail')
    .then((module) => ({ default: module.InboxItemDetail })));
const LazyInboxContentList = retryableLazy<React.ComponentProps<typeof import('@/components/inbox/InboxContent')['InboxContentList']>>(() => import('@/components/inbox/InboxContent')
    .then((module) => ({ default: module.InboxContentList })));

/**
 * Beside the detail the list keeps room for a row's title, its line and its inline answer; the
 * detail keeps room for an approval page's decision row and a transcript's messages. Below their
 * sum the Inbox is the list alone and rows open their item's own page.
 */
const INBOX_DETAIL_MIN_WIDTH_PX = 440;
/** The list is the wider pane (lab P4: share 0.6, minimum 400): a row's title and its inline answer must not truncate. */
const INBOX_LIST_MIN_WIDTH_PX = 400;
const INBOX_LIST_PREFERRED_RATIO = 0.6;

const InboxViewContent = React.memo(function InboxViewContent(props: Readonly<{
    focusedItem?: InboxItemFocus | null;
    routedView: InboxContentView | null;
}>) {
    const { theme } = useUnistyles();
    const materialColor = useHappierMaterialColorResolver();
    const model = useInboxModel();
    const router = useRouter();
    // Lab `phone-P4`: on a phone the page carries the Inbox's large title itself (the Home hub's hero
    // step), with the view control under it and no purpose line; the tabs and groups say what it holds.
    // Wide layouts have no navigation title either: the page header carries it beside the control.
    const phone = !useIsTablet();
    const headerControl = useHeaderControlMetrics(TITLE_ROW_HEADER_CONTROL);
    // `/inbox?item=` (a Boards card) classifies the selected row; where the list is
    // the whole page, the item's own page opens instead (`OpenFocusedItemPage`).
    const focusedItem = props.focusedItem ?? null;
    const { routedView } = props;
    const view = routedView ?? 'needs_you';
    useInboxOtherHomeApprovalDemand(view === 'needs_you');
    const setView = React.useCallback((next: InboxContentView) => {
        router.setParams({ view: next });
    }, [router]);
    const selectionRouteKey = readInboxItemSelectionKey(focusedItem);
    const selected = React.useMemo(() => findInboxItemForFocus(model.items, focusedItem),
        // eslint-disable-next-line react-hooks/exhaustive-deps -- the selection is identified by its key, not its object.
        [model.items, selectionRouteKey]);
    React.useEffect(() => {
        // Classify a new deep link once its owner is ready. A retained route
        // keeps its view even if opening/answering removed that item on Back.
        if (selectionRouteKey && selected && routedView === null) {
            setView(selected.view);
        }
    }, [selectionRouteKey, selected?.view, routedView, setView]);
    // An item opened from the list is one step after it, and moving to another item stays on that step, so
    // Back and Close both return to the list. A linked item has no list before it: Close puts one in its place.
    const itemOpen = focusedItem !== null;
    const openedFromView = React.useRef<InboxContentView | null>(null);
    React.useEffect(() => { if (!itemOpen) openedFromView.current = null; }, [itemOpen]);
    const select = React.useCallback((focus: InboxItemFocus) => {
        const route = createInboxItemRoute(focus, view) as never;
        if (itemOpen) return router.replace(route);
        openedFromView.current = view;
        router.push(route);
    }, [itemOpen, router, view]);
    const close = React.useCallback(() => {
        if (openedFromView.current === view) router.back();
        else router.replace({ pathname: '/inbox', params: { view } } as never);
    }, [router, view]);
    const open = React.useCallback((route: string) => { router.push(route as never); }, [router]);
    // While the Inbox is read for the first time its rows arrive, and no number grows with them.
    const needsYouCount = model.needsYouLoading ? 0 : countInboxNeedsYou(model);
    const updatesCount = countInboxUpdates(model);
    const mentionsCount = countInboxMentions(model);
    const mentionsBadge = model.discussionAttention.coverage === 'partial' ? `${mentionsCount}+` : String(mentionsCount);
    // Needs you names each kind that waits ("1 decision · 3 failed actions"), from the count the tab shows, when more than
    // one kind waits; one kind is said by the tab's count and its section heading.
    const needsYouKinds = needsYouCount > 0 ? readInboxNeedsYouSummaryKinds(countInboxNeedsYouByKind(model)) : null;
    const needsYouSummary = needsYouKinds ? t('inbox.work.needsYouSummary', needsYouKinds) : null;
    // Lab P4: what needs you, what changed and who mentioned you, as three views of one Inbox.
    // `beneathTitle`: a phone, or the narrow list beside an open item, where the control has the
    // column to itself and fits it: counts drop before a name is cut, then More takes the rest.
    const renderTabs = (beneathTitle: boolean) => (
        <SegmentedTabBar
            testIDPrefix="inbox.view"
            accessibilityLabel={t('inbox.work.tabs.a11y')}
            // A phone's control spans the width as a thumb target (lab `phone-P4`); the header's hugs its
            // labels beside the title at the control step (lab `inbox-I1`), not the compact one.
            segmentSizing={phone ? undefined : 'content'}
            overflow={beneathTitle ? { label: t('common.more'), testID: 'inbox.view:more' } : undefined}
            tabs={[
                { id: 'needs_you' as const, label: t('inbox.work.tabs.needsYou'), ...(needsYouCount > 0 ? { count: String(needsYouCount) } : {}) },
                { id: 'updates' as const, label: t('inbox.work.tabs.updates'), ...(updatesCount > 0 ? { count: String(updatesCount) } : {}) },
                { id: 'mentions' as const, label: t('inbox.work.tabs.mentions'), ...(mentionsCount > 0 ? { count: mentionsBadge } : {}) },
            ]}
            activeTabId={view}
            onSelectTab={setView}
        />
    );

    const hasRows = React.useMemo(() => selectInboxItemsForView(model.items, view).length > 0, [model.items, view]);
    const renderList = (onSelectItem: ((focus: InboxItemFocus) => void) | undefined) => {
        // Beside an open item the list is a narrow column and the header puts the control under the title.
        const tabs = renderTabs(phone || (onSelectItem !== undefined && focusedItem !== null));
        // Only Needs you has an order to choose; Updates and Mentions read newest first.
        const showFirst = view === 'needs_you' ? <InboxShowFirstMenu phone={phone} /> : null;
        // Earlier answers stay one press away, whatever still waits.
        const history = phone ? (
            <IconButton testID="inbox.open-history" iconName="clock-counter-clockwise" variant="plain" size={headerControl.sizePx} iconSize={headerControl.glyphPx}
                accessibilityLabel={t('inbox.work.history.open')} tooltip={t('inbox.work.history.open')} onPress={() => open('/inbox/history')} />
        ) : (
            <RoundButton testID="inbox.open-history" size="small" display="ghost" title={t('inbox.work.history.open')}
                leading={<Icon name="clock-counter-clockwise" size={16} color={theme.colors.text.secondary} />}
                onPress={() => open('/inbox/history')} />
        );
        const header = (
            <>
                <NavigationLargeTitleProvider largeTitle={phone}>
                    <PageHeader
                        title={t('tabs.inbox')}
                        description={phone ? undefined : view === 'needs_you' && needsYouSummary ? needsYouSummary : t('inbox.work.pageDescription')}
                        actions={phone ? undefined : <InboxHeaderControls before={history} tabs={tabs} after={showFirst} />}
                    />
                </NavigationLargeTitleProvider>
                {phone ? <View style={styles.phoneTabs}><View style={styles.phoneTabsControl}>{tabs}</View><View style={styles.phoneActions}>{history}{showFirst}</View></View> : null}
            </>
        );
        return (
        <NavigationTitleChromeProvider showsTitle={false}>
            {/* A page of work rows with their inline answers (lab `inbox-I1`): the wide column. */}
            {/* Windowed: only the rows near the viewport mount, however many approvals wait. */}
            <React.Suspense fallback={<PageColumnProvider value="wide"><View testID="inbox.screen" style={{ flex: 1 }}>{header}<PaneLoadingFallback /></View></PageColumnProvider>}>
                <LazyInboxContentList testID="inbox.screen" pageColumn="wide" model={model} presentation="screen" view={view}
                    focusedItem={focusedItem} onSelectItem={onSelectItem} header={header} />
            </React.Suspense>
            {/* The keys run only beside the detail pane (`InboxKeyboardNavigation`), and only over rows to move through. */}
            {phone || onSelectItem === undefined || !hasRows ? null : <InboxKeyHints itemOpen={focusedItem !== null} />}
        </NavigationTitleChromeProvider>
        );
    };

    return (
        <View style={[styles.container, { backgroundColor: materialColor(theme.colors.surface.base, 'transparent') }]}>
            {/* A phone's bar belongs to the tab shell (`MainView`) and a web page's top edge to the shell's title strip;
                a second empty band would push the title down from where every other page has it. */}
            {phone || Platform.OS === 'web' ? null : (
                <Header
                    title={null}
                    headerLeft={() => null}
                    headerRight={() => null}
                    headerShadowVisible={false}
                    headerTransparent
                />
            )}
            {phone ? (
                <FocusedItemPage focus={focusedItem} list={renderList(undefined)} close={close} />
            ) : <InboxListDetail focusedItem={focusedItem} renderList={renderList} select={select} close={close}
                keyboard={{ model, view, open, selectedItem: selected }} />}
        </View>
    );
});

/**
 * Arrow keys, Return and Escape through the list. Answered details stay until the person moves on. Only
 * where the item opens beside the list (`InboxListDetail`, split): a selection there is a pane, whereas where
 * the list is the whole page a selection would open the item's own page, so the keys would walk away from it.
 */
const InboxKeyboardNavigation = React.memo(function InboxKeyboardNavigation(props: Readonly<{
    model: InboxModel; view: InboxContentView; focusedItem: InboxItemFocus | null;
    selectedItem: InboxItem | undefined;
    select: (focus: InboxItemFocus) => void; close: () => void; open: (route: string) => void;
}>) {
    const { model, focusedItem } = props;
    const focused = useDestinationFocus();
    const visible = useDestinationVisibility();
    const enabled = focused && visible;
    useInboxItemNavigation({ items: model.items, focus: focusedItem, view: props.view, enabled,
        select: props.select, close: props.close, open: props.open, markOpened: model.markItemOpened,
        triageActions: enabled ? createInboxItemTriageActions(props.selectedItem, model) : undefined });
    return null;
});

/**
 * Where the list is the whole page (a phone, or a window too narrow for the detail beside it), the
 * selected item opens its own page. A notice that points nowhere is its own content, so the Inbox is
 * its page: the notice replaces the list, and Back returns to it (lab P4 phone notice). So is a shared cause, and so
 * are several returned Tasks about one issue.
 */
function FocusedItemPage(props: Readonly<{ focus: InboxItemFocus | null; list: React.ReactNode; close: () => void }>) {
    const model = useInboxModel();
    const phone = !useIsTablet();
    const focus = props.focus;
    const notice = focus?.kind === 'notice' ? model.accountNotices.find(entry => entry.artifact.id === focus.id)?.header
        ?? model.openUsageNotices.find(entry => entry.artifact.id === focus.id)?.header ?? null : null;
    const awaitsNotice = focus?.kind === 'notice' && notice === null && model.isLoading;
    if (focus && !awaitsNotice && !hasInboxItemOwnPage(focus, notice)) {
        const page = (
            <React.Suspense fallback={<PaneLoadingFallback />}>
                <InboxItemDetail focus={focus} onClose={props.close} asPage={phone} />
            </React.Suspense>
        );
        return phone ? <PhoneItemPage close={props.close}>{page}</PhoneItemPage> : page;
    }
    return (
        <>
            {props.list}
            {focus ? <OpenFocusedItemPage focus={focus} notice={notice} /> : null}
        </>
    );
}

/**
 * The Inbox list heads itself, so its route draws no bar. An item that takes the list's place on a phone is a page
 * under it: it has the bar every pushed page has, with Back at its start and the page's own actions in its "…".
 */
function PhoneItemPage(props: Readonly<{ close: () => void; children: React.ReactNode }>) {
    const { close } = props;
    const publisher = useNavigationTitleChromePublisher() ?? undefined;
    const options = React.useMemo(() => ({
        headerShown: true,
        headerTitle: '',
        headerLeft: () => <DefaultBackButton testID="inbox.detail.back" onPress={close} />,
    }), [close]);
    return (
        <>
            <Stack.Screen options={options} />
            <NavigationTitleChromeProvider showsTitle publisher={publisher}>{props.children}</NavigationTitleChromeProvider>
        </>
    );
}

/**
 * A link to an item (`/inbox?item=`, from a Boards card or Artifacts) lands on that item's own page,
 * the same place a tapped row pushes. Replacing the Inbox entry keeps Back on the page the link came from.
 */
function OpenFocusedItemPage(props: Readonly<{ focus: InboxItemFocus; notice: InboxItemDetailContext['notice'] }>) {
    const router = useRouter();
    const model = useInboxModel();
    const notice = props.notice;
    const href = resolveInboxItemPageRoute(props.focus, { notice });
    React.useEffect(() => {
        if (props.focus.kind === 'notice' && !notice && model.isLoading) return;
        router.replace(href as never);
    }, [href, router, props.focus.kind, notice, model.isLoading]);
    return null;
}

/**
 * Lab `inbox-I1`: the list beside the selected item, selection held by the route's `item` parameter
 * so a link, Back and a reload all land on the same item. Where both panes do not fit, the list is
 * the page and a row opens its item's own page, as on a phone (DESIGN.md, Collections).
 *
 * With nothing selected the list is the whole page: no empty pane beside it. The Inbox does not land
 * on a first item, because opening an item is reading it (a session marks itself seen), and the Inbox
 * must not settle what the person has not looked at.
 */
const InboxListDetail = React.memo(function InboxListDetail(props: Readonly<{
    focusedItem: InboxItemFocus | null;
    select: (focus: InboxItemFocus) => void;
    close: () => void;
    renderList: (onSelectItem: ((focus: InboxItemFocus) => void) | undefined) => React.ReactNode;
    keyboard: Readonly<{ model: InboxModel; view: InboxContentView; open: (route: string) => void; selectedItem: InboxItem | undefined }>;
}>) {
    const { theme } = useUnistyles();
    const fontScale = useWindowFontScale();
    const railWidth = useCollectionRailWidth('inbox');
    const scale = Math.max(1, fontScale);
    return (
        <HappierListDetailLayout
            testID="inbox.layout"
            listTestID="inbox.list-pane"
            detailTestID="inbox.detail-pane"
            minListWidth={INBOX_LIST_MIN_WIDTH_PX * scale}
            minDetailWidth={INBOX_DETAIL_MIN_WIDTH_PX * scale}
            listWidthPx={railWidth.widthPx}
            onListWidthCommit={railWidth.commit}
            onListWidthReset={railWidth.reset}
            preferredListRatio={INBOX_LIST_PREFERRED_RATIO}
            labels={{
                resize: t('ui.resizableDockedPane.resizeA11y'),
                resizeHint: t('ui.resizableDockedPane.resizeHint'),
                resizeValue: (px) => t('ui.resizableDockedPane.resizeValue', { px }),
            }}
            stackedPane="list"
            // The hairline separates the list from an open item; a list alone has nothing to separate from.
            listStyle={props.focusedItem ? { borderRightWidth: 1, borderRightColor: theme.colors.border.default } : undefined}
            list={(layout) => (
                <>
                    {layout?.mode === 'split' ? (
                        <InboxKeyboardNavigation {...props.keyboard} focusedItem={props.focusedItem} select={props.select} close={props.close} />
                    ) : null}
                    <FocusedItemPage focus={layout?.mode === 'stacked' ? props.focusedItem : null}
                        list={props.renderList(layout?.mode === 'split' ? props.select : undefined)} close={props.close} />
                </>
            )}
            // One pane of a split, never the page sheet: a page shown in it budgets the pane's width, not the window's.
            detail={props.focusedItem ? (
                <AppShellTailContext.Provider value={null}>
                    <React.Suspense fallback={<PaneLoadingFallback />}>
                        <InboxItemDetail focus={props.focusedItem} onClose={props.close} needsYou={props.keyboard.view === 'needs_you'} />
                    </React.Suspense>
                </AppShellTailContext.Provider>
            ) : null}
        />
    );
});

/**
 * The app shell owns the model in production. The boundary keeps isolated
 * stories/tests functional without mounting a second owner beneath the shell.
 */
export const InboxView = React.memo(function InboxView(props: Readonly<{
    /** The item the person came to see, from the route's `item` parameter. */
    focusedItem?: InboxItemFocus | null;
}>) {
    const params = useLocalSearchParams<{ view?: string | string[] }>();
    const routedView = readInboxView(params.view);
    return (
        <InboxModelBoundary readAutomationEventTitles={routedView === 'updates'}>
            <InboxViewContent focusedItem={props.focusedItem ?? null} routedView={routedView} />
        </InboxModelBoundary>
    );
});
