import type { BrowserBridgeTabGroupSummaryV1 } from '@happier-dev/protocol/actions/browserBridgeActions';
import * as React from 'react';
import { Image, Pressable, View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useFirstFrameSize } from '@/components/browser/adapters/BrowserStreamedTarget';
import { useRelativeTime } from '@/components/sessions/agents/presentation/agentActivityClock';
import { GlassSurface } from '@/components/ui/glass/GlassSurface';
import { Icon } from '@/components/ui/icons/Icon';
import { PageHeader, type PageHeaderMetaFact } from '@/components/ui/layout/PageHeader';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { StatusDot } from '@/components/ui/status/StatusDot';
import { StatusPill } from '@/components/ui/status/StatusPill';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

import { TabGroupSwatch } from './TabGroupSwatch';
import {
    presentBrowserTabGroupActivity,
    presentBrowserTabGroupName,
    readBrowserTabGroupStatus,
    type BrowserTabGroupStatus,
} from './tabGroupPresentation';
import { presentBrowserBridgeCaptureOnly, type BrowserBridgePresentation, type BrowserBridgeStatus } from './useBrowserBridgeStatus';

/** What was left out, most useful first: each tab the person can still share, then one tab for each reason that needs nothing. */
function presentSkippedTabs(groups: readonly BrowserBridgeTabGroupSummaryV1[]) {
    const all = groups.flatMap(group => (group.skippedTabs ?? []).map(tab => ({ ...tab, key: `${group.browserSessionId}:${tab.tabId}`,
        description: t(tab.reason === 'browser_page' ? 'browserPresence.tabGroups.skippedPage'
            : tab.reason === 'policy' ? 'browserPresence.tabGroups.skippedPolicy'
            // A group ends with its last tab, so a lone one has no group left to be dragged back into.
            : group.tabCount === 1 ? 'browserPresence.tabGroups.skippedUnavailableAlone' : 'browserPresence.tabGroups.skippedUnavailable') })));
    return [
        ...all.filter(tab => tab.reason === 'daemon_unavailable'),
        ...(['browser_page', 'policy'] as const).flatMap(reason => all.find(tab => tab.reason === reason) ?? []),
    ];
}

/** The page's one column (lab 1208): which Chrome this is, what needs the person, then a card for each tab group. */
export function BrowserTabGroupsView(props: Readonly<{
    bridge: BrowserBridgeStatus | null;
    automationAvailable: boolean;
    presentation: BrowserBridgePresentation;
    machineName: string;
    /** The groups Chrome has, or while it is away the last ones it had. */
    groups: readonly BrowserBridgeTabGroupSummaryV1[];
    renderGroup: (group: BrowserBridgeTabGroupSummaryV1) => React.ReactNode;
    /** The page around it already has its own head (the Machine page's): which Chrome this is then leads the column. */
    underPageHead?: boolean;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const { bridge, groups, machineName: machine, presentation } = props;
    const offline = presentation.kind !== 'connected';
    const skipped = offline ? [] : presentSkippedTabs(groups);
    const recovery = presentation.recovery;
    const action = recovery ? {
        label: recovery.label, onPress: recovery.onPress,
        testID: recovery.kind === 'install' ? 'browser-tab-groups-connect' : 'browser-tab-groups-retry',
        // Connecting for the first time is the page's one step; every other way forward stays quiet.
        invitation: presentation.kind === 'not_installed',
    } : undefined;

    let body: React.ReactNode;
    if (groups.length > 0) {
        body = <>
            {offline ? <AttentionBanner testID="browser-tab-groups-offline" placement="inline" title={presentation.label}
                description={presentation.kind === 'disconnected' ? t('browserPresence.tabGroups.offlineLastSeen', { machine }) : presentation.reason}
                action={action} /> : null}
            {skipped.map(tab => <AttentionBanner key={tab.key} testID="browser-tab-groups-skipped" placement="inline" tone="danger"
                title={t('browserPresence.tabGroups.skippedTitle', { tab: tab.title })} description={tab.description} />)}
            {groups.map(group => <React.Fragment key={group.browserSessionId}>{props.renderGroup(group)}</React.Fragment>)}
            <View style={styles.note}>
                <View style={styles.noteIcon}><Icon name="shield-check" size={14} color={theme.colors.text.tertiary} /></View>
                <Text style={styles.noteText}>{t('browserPresence.tabGroups.note')}</Text>
            </View>
        </>;
    } else if (presentation.kind === 'loading') {
        body = <SurfaceStateCard testID="browser-tab-groups-loading" kind="loading" title={presentation.label} />;
    } else if (offline) {
        const failed = presentation.kind === 'failed';
        body = <SurfaceStateCard testID={failed ? 'browser-tab-groups-failed' : 'browser-tab-groups-unavailable'}
            kind={failed ? 'error' : 'unavailable'} iconName="browsers"
            title={presentation.label} action={action}
            reason={presentation.kind === 'disconnected' ? t('browserPresence.tabGroups.offlineBody', { machine }) : presentation.reason} />;
    } else {
        body = props.automationAvailable
            ? <SurfaceStateCard testID="browser-tab-groups-empty" kind="empty" iconName="browsers"
                title={t('browserPresence.tabGroups.emptyTitle')} reason={t('browserPresence.tabGroups.emptyBody', { machine })} />
            : null;
    }

    const source: PageHeaderMetaFact | null = bridge ? {
        key: 'source',
        testID: 'browser-tab-groups-source',
        mark: <StatusDot color={offline ? theme.colors.text.tertiary : theme.colors.state.success.foreground} />,
        text: offline ? machine : [
            bridge.browserName ? t('browserPresence.tabGroups.pageIn', { browser: bridge.browserName, machine }) : machine,
            t('browserPresence.tabGroups.attachedCount', { count: bridge.attachedTabCount }),
        ].join(' · '),
    } : null;

    return <>
        {props.underPageHead ? null : <PageHeader title={t('browserPresence.tabGroups.title')} meta={source ? [source] : undefined} alwaysShowBack />}
        <ItemGroup surface="none"><View style={styles.column}>
            {props.underPageHead && source && !offline ? <View style={styles.source}>
                {source.mark}<Text style={styles.noteText} testID={source.testID}>{source.text}</Text>
            </View> : null}
            {!offline && !props.automationAvailable
                ? <Text style={styles.noteText} testID="browser-tab-groups-capture-only">{presentBrowserBridgeCaptureOnly(bridge?.browserName)}</Text>
                : null}
            {body}
        </View></ItemGroup>
    </>;
}

/** One group: its live page, then the swatch, Session and state the person knows from Chrome's own strip. */
export const TabGroupCardView = React.memo(function TabGroupCardView(props: Readonly<{
    group: BrowserBridgeTabGroupSummaryV1;
    /** When Chrome last described this group; null while it is connected. */
    seenAtMs: number | null;
    pictureUrl: string | null;
    cardRef?: React.Ref<View>;
    onLayout?: (event: LayoutChangeEvent) => void;
    /** Opens the group's Session; absent for a group no Session owns. */
    onOpen?: () => void;
}>) {
    const { theme } = useUnistyles();
    const { group } = props;
    const stale = props.seenAtMs !== null;
    const page = useFirstFrameSize(props.pictureUrl, 'playing');
    // The age's own clock re-renders this card at each minute, which is also when a step stops being the current one.
    const age = useRelativeTime(props.seenAtMs ?? group.lastStep?.at ?? 0);
    const status = readBrowserTabGroupStatus(group, Date.now());
    const name = presentBrowserTabGroupName(group.title);
    const activity = stale
        ? [t('browserPresence.tabGroups.tabCount', { count: group.tabCount }), t('browserPresence.tabGroups.lastSeen', { time: age })].join(' · ')
        : presentBrowserTabGroupActivity(group, status, age);
    return <GlassSurface surfaceGroup="card" nested finishRole="card" style={styles.card}>
        <Pressable
            ref={props.cardRef}
            accessibilityRole={props.onOpen ? 'button' : undefined}
            accessibilityLabel={`${name}, ${activity}`}
            disabled={!props.onOpen}
            onLayout={props.onLayout}
            onPress={props.onOpen}
            style={({ pressed }) => [styles.cardBody, pressed ? styles.pressed : null]}
            testID={`browser-tab-group:${group.browserSessionId}`}
        >
            <View style={styles.picture}>
                {props.pictureUrl
                    ? <Image accessibilityElementsHidden importantForAccessibility="no" source={{ uri: props.pictureUrl }} resizeMode="cover"
                        style={[styles.frame, page ? { aspectRatio: page.width / page.height } : styles.wholeFrame, stale ? styles.staleFrame : null]} testID={`browser-tab-group-picture:${group.browserSessionId}`} />
                    : <Icon name="browsers" size={24} color={theme.colors.text.tertiary} />}
            </View>
            <View style={styles.facts}>
                <TabGroupSwatch color={group.color} stale={stale} />
                <View style={styles.words}>
                    <Text numberOfLines={1} style={styles.name}>{name}</Text>
                    <Text numberOfLines={1} style={styles.activity}>{activity}</Text>
                </View>
                {stale ? null : <TabGroupStatusWord status={status} skippedCount={group.skippedTabs?.length ?? 0} />}
            </View>
        </Pressable>
    </GlassSurface>;
});

function TabGroupStatusWord(props: Readonly<{ status: BrowserTabGroupStatus; skippedCount: number }>): React.ReactElement {
    switch (props.status) {
        case 'paused': return <StatusPill variant="attention" label={t('browserPresence.tabGroups.paused')} />;
        case 'skipped': return <StatusPill variant="danger" label={t('browserPresence.tabGroups.skippedCount', { count: props.skippedCount })} />;
        case 'working': return <StatusPill variant="success" chrome="plain" label={t('settingsSession.sessionList.layoutRecentActivityTitle')} />;
        case 'idle': return <StatusPill variant="neutral" chrome="plain" hideDot label={t('browserPresence.tabGroups.idle')} />;
    }
}

const styles = StyleSheet.create((theme) => ({
    column: { gap: theme.space.s12 },
    source: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, paddingHorizontal: theme.space.s4 },
    card: { borderRadius: theme.borderRadius.xl, overflow: 'hidden', borderWidth: 1, borderColor: theme.colors.border.default },
    cardBody: { gap: theme.space.s8, padding: theme.space.s10 },
    pressed: { opacity: 0.8 },
    picture: {
        height: 150, alignItems: 'center', justifyContent: 'center', overflow: 'hidden',
        borderRadius: theme.borderRadius.lg, backgroundColor: theme.colors.surface.inset,
    },
    // A page reads from its top, so a tall one is cut at the bottom only.
    frame: { position: 'absolute', top: 0, left: 0, right: 0, minHeight: '100%' },
    wholeFrame: { bottom: 0 },
    staleFrame: { opacity: 0.45 },
    facts: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s10, paddingHorizontal: theme.space.s4 },
    words: { flex: 1, minWidth: 0 },
    name: { ...Typography.variant('body', 'semiBold'), color: theme.colors.text.primary },
    activity: { ...Typography.variant('meta'), color: theme.colors.text.secondary },
    note: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s8, paddingHorizontal: theme.space.s4 },
    noteIcon: { marginTop: 2 },
    noteText: { ...Typography.variant('meta'), color: theme.colors.text.secondary, flex: 1 },
}));
