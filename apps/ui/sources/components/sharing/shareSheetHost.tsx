import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { ShareSheetHost, SharePrincipalPresentation } from '@happier-dev/plugin-ui/components';
import { SelectionList, createDefaultDynamicSectionCache } from '@/components/ui/selectionList';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Item } from '@/components/ui/lists/Item';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { PageHeaderMenu } from '@/components/ui/layout/PageHeaderEntityParts';
import { useChromeSafeAreaInsets } from '@/components/ui/layout/useChromeSafeAreaInsets';
import { useBottomFooterReport } from '@/modal/components/card/bottomFooterExtent';
import { useClipboardWrite } from '@/hooks/ui/useClipboardWrite';
import { useDeviceType } from '@/utils/platform/responsive';
import { resolvePublicShareApplicationBaseUrl } from '@/components/sessions/sharing/publicShareApplicationUrl';
import { announceAccessibilityMessage } from '@/components/ui/accessibility/announceAccessibilityMessage';
import { useDestinationRouter } from '@/components/appShell/workspace/DestinationInstanceHost';
import { Modal } from '@/modal';
import { t } from '@/text';
import { useSharePresentationHost, useShareGrantRowPresentation, ShareSheetButton } from './sharePresentationHost';
const styles = StyleSheet.create(theme => ({
    helpLine: { color: theme.colors.text.secondary },
    description: { color: theme.colors.text.secondary, paddingHorizontal: theme.space.s16, paddingBottom: theme.space.s16 },
    // The tabs belong to the sheet's head: a hairline parts them from the pane under them.
    tabs: { paddingHorizontal: theme.space.s16, paddingBottom: theme.space.s12,
        borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.border.subtle },
    // The navigation row under both panes, parted from them by the sheet's hairline.
    navigationRow: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.subtle },
    headerActions: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4 },
}));
/** The share card's head: Copy link as its glyph, then the sheet's rare operations behind ⋯. */
function ShareSheetHeaderActions(props: React.ComponentProps<ShareSheetHost['HeaderActions']>) {
    const { copyLink, menu } = props;
    const actions = React.useMemo(() => menu.map(item => ({ id: item.id, title: item.title, testID: item.testID,
        onSelect: item.onSelect })), [menu]);
    return <View style={styles.headerActions}>
        {copyLink ? <IconButton testID={copyLink.testID} iconName="link" variant="plain" accessibilityLabel={copyLink.label}
            tooltip={copyLink.label} onPress={copyLink.onPress} /> : null}
        {actions.length ? <PageHeaderMenu testID={props.menuTestID} actions={actions} /> : null}
    </View>;
}
function ShareSheetTabs(props: React.ComponentProps<ShareSheetHost['Tabs']>) {
    return <View style={styles.tabs}>
        <SegmentedTabBar accessibilityLabel={props.accessibilityLabel} activeTabId={props.value} segmentSizing="equal"
            tabs={props.tabs.map(tab => ({ id: tab.key, label: tab.label, testID: tab.testID, ...(tab.detail ? { count: tab.detail } : {}) }))}
            onSelectTab={props.onChange} />
    </View>;
}
function ShareSheetNavigationRow(props: React.ComponentProps<ShareSheetHost['NavigationRow']>) {
    const { theme } = useUnistyles();
    return <View style={styles.navigationRow}>
        <Item testID={props.testID} title={props.title} subtitle={props.subtitle} subtitleLines={0} onPress={props.onPress}
            icon={<Icon name="storefront" size={ICON_SIZE.lg} color={theme.colors.text.secondary} />} />
    </View>;
}
function SharePrincipalVisual(props: Readonly<{ principal: SharePrincipalPresentation; testID: string; size?: number }>): React.ReactElement {
    const { principal } = props;
    const { theme } = useUnistyles();
    const size = props.size ?? ICON_SIZE.lg;
    return <View testID={props.testID} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        {principal.ref.kind === 'account'
            ? <Avatar id={principal.avatar?.id ?? principal.key} size={size} imageUrl={principal.avatar?.imageUrl ?? null} />
            // A Team is drawn with its own mark, as the Teams directory and the Team sign-in page draw it: the avatar
            // owner derives its letter and accent from the immutable Team id, with the Team's logo when it has one.
            : principal.ref.kind === 'team'
                ? <Avatar id={principal.ref.teamId} square size={size} monogram={principal.displayName}
                    imageUrl={principal.avatar?.imageUrl ?? null} />
                : <Icon name="users" size={size} color={theme.colors.text.secondary} />}
    </View>;
}

/** The sheet's glyphs: a line's size, except people as a directory row's leading mark. */
function ShareSheetIcon(props: React.ComponentProps<ShareSheetHost['Icon']>): React.ReactElement {
    const { theme } = useUnistyles();
    const rowMark = props.name === 'users' && props.size !== 'line';
    // Live: what everyone with access sees is the item itself, kept in sync.
    return <Icon name={props.name === 'live' ? 'arrows-clockwise' : props.name} size={rowMark ? ICON_SIZE.lg : ICON_SIZE.sm}
        color={theme.colors.text.secondary} />;
}

function SharePublicLinkState(props: Readonly<{ stateLabel: string; opens?: boolean }>): React.ReactElement {
    const { theme } = useUnistyles();
    return <View style={{ flexDirection: 'row', alignItems: 'center', gap: PAGE_LIST_METRICS.groupHeadingGapPx }}>
        <Text style={styles.helpLine}>{props.stateLabel}</Text>
        {props.opens ? <Icon name="caret-right" size={ICON_SIZE.sm} color={theme.colors.text.secondary} /> : null}
    </View>;
}

function ShareSheetList(props: React.ComponentProps<ShareSheetHost['List']>) {
    // Private candidate rows and action closures must not enter the list's process-wide default cache.
    const [dynamicSectionCache] = React.useState(createDefaultDynamicSectionCache);
    // The People composition is a roster: a hairline parts its sections (people, the signed-in link, the folder).
    return <SelectionList {...props} roster={props.inputPlacement === 'field'} dynamicSectionCache={dynamicSectionCache} />;
}
function ConnectedPeoplePrompt(props: React.ComponentProps<ShareSheetHost['ConnectedPeoplePrompt']>) {
    const router = useDestinationRouter();
    return <SurfaceStateCard testID={props.testID} kind="empty" size="line" title={props.title}
        action={{ label: props.actionLabel, testID: `${props.testID}-find-friends`, onPress: () => router.push('/friends') }} />;
}
export const SHARE_SHEET_HOST: ShareSheetHost = {
    usePresentation() {
        const phone = useDeviceType() === 'phone';
        const { bottom } = useChromeSafeAreaInsets();
        // On a phone the sheet owns the window's bottom edge; its own footer reports as the card frame's does.
        const onFooterLayout = useBottomFooterReport(phone ? bottom : null);
        return { host: useSharePresentationHost(), phone, writeClipboard: useClipboardWrite(), onFooterLayout };
    },
    useSharePresentation: useSharePresentationHost,
    useGrantRowPresentation: useShareGrantRowPresentation,
    text: key => t(key),
    suggestions: kind => t('shareSheet.suggestions', { kind }),
    noMatchingPeople: query => t('shareSheet.noMatchingPeople', { query }),
    PrincipalVisual: SharePrincipalVisual,
    Icon: ShareSheetIcon,
    SecondaryText: props => <Text style={styles.helpLine}>{props.children}</Text>,
    Description: props => <Text variant="body" style={styles.description}>{props.children}</Text>,
    PublicLinkState: SharePublicLinkState,
    Tabs: ShareSheetTabs,
    NavigationRow: ShareSheetNavigationRow,
    HeaderActions: ShareSheetHeaderActions,
    Button: ShareSheetButton,
    List: ShareSheetList,
    ConnectedPeoplePrompt,
    copyLinkFailed: () => Modal.alert(t('common.error'), t('shareSheet.copyLinkFailed')),
    applicationBaseUrl: resolvePublicShareApplicationBaseUrl,
    announce: announceAccessibilityMessage,
    announceRemoval: principal => announceAccessibilityMessage(t('shareSheet.removedAnnouncement', { name: principal.displayName })),
};
