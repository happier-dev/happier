import * as React from 'react';
import { View } from 'react-native';
import { resolveDetailPhoneNavigationItem } from '@/components/appShell/rightSidebar/detailNavigationItems';
import { useUnistyles } from 'react-native-unistyles';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { RightSidebarActionRail } from '@/components/appShell/rightSidebar/RightSidebarActionRail';
import { PageBarFoldedChrome, useClaimPhoneBottomForPageBar } from '@/components/navigation/mobile/chrome/PageBarFoldedChrome';
import { PhonePageStripView } from '@/components/navigation/mobile/chrome/bars/PhonePageStrip';
import { CockpitTabBar } from '@/components/navigation/mobile/chrome/bars/CockpitTabBar';
import { detailNavigationTab, useDetailPhoneBarPresentation, useDetailPhonePlacement } from '@/components/navigation/mobile/chrome/bars/detailPhoneNavigation';
import type { DetailNavigationCustomizerProps } from '@/components/ui/navigation/NavigationPlacementCustomizer';
import { resolveNavigationVisitor } from '@/sync/domains/settings/navigationPlacement';
import { useSetting } from '@/sync/store/settingsReadHooks';
import { Modal } from '@/modal';
import { t } from '@/text';
import { workflowNavigationAddress, type WorkflowNavigationModel, type useWorkflowNavigation } from './workflowNavigation';

export function workflowNavigationCustomizer(model: WorkflowNavigationModel, device: 'desktop' | 'phone'): DetailNavigationCustomizerProps {
    return { pageKind: model.pageKind, pageTitle: t('workflows.title'), device,
        desktop: [
            { id: 'pages', address: workflowNavigationAddress(model.pageKind, 'desktop'), title: t('navigationPlacement.topTabs'),
                description: t('navigationPlacement.topTabsDescription'), items: model.items.filter(item => item.navigation.kind !== 'companion') },
            { id: 'companions', address: workflowNavigationAddress(model.pageKind, 'desktop', 'companions'), title: t('navigationPlacement.rail'),
                description: t('navigationPlacement.railDescription'), items: model.items.filter(item => item.navigation.kind !== 'page') },
        ],
        phone: [{ id: 'items', address: workflowNavigationAddress(model.pageKind, 'phone'), title: t('navigationPlacement.phoneBar'),
            description: t('navigationPlacement.phoneBarDescription'), items: model.items.map(resolveDetailPhoneNavigationItem), placementLabels: { pinned: t('navigationPlacement.bar') } }],
        phonePageTabs: true, testID: `${model.pageKind}-navigation-customizer` };
}
export async function openWorkflowNavigationCustomizer(model: WorkflowNavigationModel) {
    const { DetailNavigationCustomizer } = await import('@/components/ui/navigation/NavigationPlacementCustomizer');
    Modal.show({ component: DetailNavigationCustomizer, props: workflowNavigationCustomizer(model, 'desktop') });
}

/**
 * What the page navigation shows: the phone strip of pages placed on top, the page tabs, or nothing.
 * The one decision both the navigation and a row that holds it read, so an empty row never keeps its space.
 */
function useWorkflowPageNavigationContent(navigation: ReturnType<typeof useWorkflowNavigation>, phone: boolean, inPage = false) {
    const experience = useSetting('mobileWorkspaceExperienceV1');
    const { model } = navigation;
    const placement = useDetailPhonePlacement(model.items, workflowNavigationAddress(model.pageKind, 'phone'), model.pageKind);
    if (phone && !inPage && experience === 'cockpit') return placement.topPages.length ? { kind: 'strip' as const, topPages: placement.topPages } : null;
    if (navigation.pages.length <= 1) return null;
    return { kind: 'tabs' as const, pages: phone ? navigation.pages : navigation.placements.pinned };
}

export function useWorkflowPageNavigationShown(navigation: ReturnType<typeof useWorkflowNavigation>, phone: boolean, inPage = false): boolean {
    return useWorkflowPageNavigationContent(navigation, phone, inPage) !== null;
}

export const WorkflowPageNavigation = React.memo(function WorkflowPageNavigation(props: Readonly<{
    navigation: ReturnType<typeof useWorkflowNavigation>; phone: boolean; onSelect: (id: string) => void; testIDPrefix: string;
    /** On a phone without its own bar the pages stand in the page. */
    inPage?: boolean;
    /**
     * `band`: the editor's tool band carries the views as a compact segmented switch among its actions (lab
     * workflow-canvas-v2 `wc-eh`); `tabs` (default): the page's own row of tabs; `words`: a phone's pages as one
     * filled bar of words that shows each of them (lab agents-at-work `7-f-day-390`).
     */
    presentation?: 'tabs' | 'band' | 'words';
}>) {
    const { theme } = useUnistyles();
    const { model, placements } = props.navigation;
    const content = useWorkflowPageNavigationContent(props.navigation, props.phone, props.inPage);
    if (content === null) return null;
    if (props.presentation === 'words' && props.phone) {
        const words = <SegmentedTabBar segmentSizing="equal-or-label" overflow={{ label: t('common.more') }} testIDPrefix={props.testIDPrefix} accessibilityLabel={t('navigationPlacement.pageTabsTitle')}
            tabs={(content.kind === 'strip' ? content.topPages : content.pages).map(item => ({ id: item.id, label: item.title,
                disabled: Boolean(item.disabledReason), unavailableReason: item.disabledReason ?? undefined }))}
            activeTabId={model.activeId} onSelectTab={props.onSelect} />;
        return content.kind === 'strip' && model.pageKind === 'workflowEditor' ? <WorkflowEditorPhoneViewStrip>{words}</WorkflowEditorPhoneViewStrip> : words;
    }
    if (content.kind === 'strip') {
        const strip = <PhonePageStripView tabs={content.topPages.map(detailNavigationTab)}
            activeId={model.activeId} onSelect={props.onSelect} testID={props.testIDPrefix} />;
        return model.pageKind === 'workflowEditor' ? <WorkflowEditorPhoneViewStrip>{strip}</WorkflowEditorPhoneViewStrip> : strip;
    }
    const tab = (item: WorkflowNavigationModel['items'][number]) => ({ id: item.id, label: item.title,
        // Within a phone's page the words need the width.
        ...(props.inPage ? {} : { icon: <Icon name={item.icon} size={ICON_SIZE.sm} color={theme.colors.text.secondary} /> }),
        disabled: Boolean(item.disabledReason), unavailableReason: item.disabledReason ?? undefined });
    const band = props.presentation === 'band';
    const visitor = band ? resolveNavigationVisitor(content.pages, placements.overflow, item => item.id === model.activeId) : null;
    const pages = visitor === null ? content.pages : [...content.pages, visitor];
    return <SegmentedTabBar {...(band ? { presentation: 'segmented' as const, compact: true, trackAlign: 'end' as const } : { presentation: 'plain' as const })}
        segmentSizing="content" iconPlacement="leading"
        testIDPrefix={props.testIDPrefix} accessibilityLabel={t('navigationPlacement.pageTabsTitle')}
        tabs={pages.map(tab)} activeTabId={model.activeId} onSelectTab={props.onSelect}
        {...(props.phone || band ? {} : { overflow: { label: t('common.more'), items: placements.overflow.map(tab), orderedIds: placements.ordered.map(item => item.id),
            actions: [{ id: 'customize', label: t('navigationPlacement.customizeTabs'), onPress: () => { void openWorkflowNavigationCustomizer(model); } }] } })} />;
});

function WorkflowEditorPhoneViewStrip({ children }: Readonly<{ children: React.ReactNode }>) {
    useClaimPhoneBottomForPageBar();
    return <View style={PHONE_VIEW_STRIP_STYLE}>
        <View style={PHONE_VIEW_STRIP_TABS_STYLE}>{children}</View>
        <PageBarFoldedChrome />
    </View>;
}

const PHONE_VIEW_STRIP_STYLE = { flexDirection: 'row', alignItems: 'center' } as const;
const PHONE_VIEW_STRIP_TABS_STYLE = { flex: 1, minWidth: 0 } as const;

export function WorkflowCompanionNavigation(props: Readonly<{ model: WorkflowNavigationModel; onSelect: (id: string) => void }>) {
    const { model } = props;
    return <RightSidebarActionRail surfaceId={workflowNavigationAddress(model.pageKind, 'desktop', 'companions')}
        testIDPrefix={`${model.pageKind}-companion`} onOpenCustomizer={() => { void openWorkflowNavigationCustomizer(model); }}
        actions={model.items.filter(item => item.navigation.kind !== 'page' && !(item.navigation.kind === 'both' && item.id === model.activeId)).map(item => ({
            id: item.id, label: item.title, icon: item.icon, active: model.sideIds.includes(item.id),
            disabled: Boolean(item.disabledReason), disabledReason: item.disabledReason ?? undefined,
            defaultPlacement: item.defaultPlacement, allowedPlacements: item.allowedPlacements, onPress: () => props.onSelect(item.id),
        }))} />;
}

export type WorkflowCockpitTabBarProps = Readonly<{ model: WorkflowNavigationModel; onSelect: (id: string) => void }>;
export function useWorkflowCockpitBarPresentation(props: WorkflowCockpitTabBarProps, native = false) {
    const { model } = props;
    const address = workflowNavigationAddress(model.pageKind, 'phone');
    const placement = useDetailPhonePlacement(model.items, address, model.pageKind);
    const customizer = React.useMemo(() => workflowNavigationCustomizer(model, 'phone'), [model.items, model.pageKind]);
    return useDetailPhoneBarPresentation({ items: model.items, placement, address, pageKind: model.pageKind,
        activeId: model.sideId ?? model.activeId, select: props.onSelect, customizer, native });
}
export function WorkflowCockpitTabBar(props: WorkflowCockpitTabBarProps) {
    const presentation = useWorkflowCockpitBarPresentation(props);
    return <CockpitTabBar activeSurface={props.model.sideId ?? props.model.activeId} barTestId={`${props.model.pageKind}-cockpit-tabbar`}
        tabs={presentation.shown.map(detailNavigationTab)} tabTestIdPrefix={`${props.model.pageKind}-cockpit-tab-`}
        layout={presentation.layout} onSurfacePress={props.onSelect} onTabLongPress={presentation.onTabLongPress} trailing={presentation.menu} />;
}
