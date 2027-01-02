import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import { connectedFlagShare } from './connectedFlagWords';
import type { ConnectedReleaseRow, ConnectedReleaseSnapshot } from './connectedReleaseRead';
import { ShareBar } from './ShareBar';

export type ConnectedFlagsView = Readonly<{
    /** The Environment the PostHog project was chosen for. Another one has nothing to say about these flags. */
    environment: Readonly<{ id: string; name: string; production: boolean }>;
    read: ConnectedReleaseSnapshot;
    onMore: () => void;
    onRetry: () => void;
    onConnect: () => void;
    onOpen: (row: ConnectedReleaseRow) => void;
}>;

/** The flags that stand in PostHog, under one's own: the same rows, without anything to press but opening one. */
export const ConnectedFlags = React.memo(function ConnectedFlags({ connected, environments, phone, mayChange, columnPx, appPx, actionPx }: Readonly<{
    connected: ConnectedFlagsView;
    /** The columns of the list above. */
    environments: readonly Readonly<{ id: string; name: string }>[];
    phone: boolean;
    mayChange: boolean;
    columnPx: number;
    /** A long list has one column for who gets it, after the one for the app. */
    appPx: number | null;
    actionPx: number;
}>) {
    const { environment, read, onMore, onRetry, onConnect, onOpen } = connected;
    if (read.status === 'none') return null;
    const sentence = read.status === 'notConnected' ? t('visitorVersions.connectedNotConnected')
        : read.status === 'noAccess' ? t('visitorVersions.connectedNoAccess', { project: read.projectName })
        : t(mayChange ? 'visitorVersions.connectedChange' : 'visitorVersions.connectedLook');
    const row = (flag: ConnectedReleaseRow) => {
        const { share, words } = connectedFlagShare(flag);
        const bar = <>
            {share === null ? null : <ShareBar share={share} />}
            <Text variant="meta" style={[styles.quiet, share === null ? null : styles.who]} numberOfLines={2}>{words}</Text>
        </>;
        return (
            <View key={flag.id} style={[styles.row, phone ? styles.rowPhone : null]}>
                <Pressable testID={`visitor-flags.posthog.${flag.id}`} accessibilityRole="button"
                    accessibilityLabel={`${flag.title}. ${environment.name}: ${words}. ${t('visitorVersions.connectedDecidedThere')}`} onPress={() => onOpen(flag)}
                    style={({ hovered }: { pressed: boolean; hovered?: boolean }) => [styles.press, hovered ? styles.hovered : null]} />
                <View pointerEvents="none" style={styles.main}>
                    <Text variant="heading" emphasis="semiBold" style={styles.name} numberOfLines={2}>{flag.title}</Text>
                    {phone ? <View style={styles.barsPhone}><Text variant="meta" style={styles.quiet} numberOfLines={1}>{environment.name}</Text>{bar}</View> : null}
                </View>
                {phone ? null : <View pointerEvents="none" style={styles.bars}>
                    {appPx === null ? null : <View style={{ width: appPx }} />}
                    {appPx === null ? environments.map(({ id }) => <View key={id} testID={`visitor-flags.posthog.${flag.id}.${id}`} style={{ width: columnPx }}>{id === environment.id ? bar : null}</View>)
                        : <View style={{ width: columnPx }}>{bar}</View>}
                </View>}
                <View pointerEvents="none" style={phone ? null : [styles.action, { width: actionPx }]}><Text variant="body" style={styles.quiet} numberOfLines={1}>{t('visitorVersions.connectedDecidedThere')}</Text></View>
            </View>
        );
    };
    return (
        <View testID="visitor-flags.posthog" style={styles.section}>
            <View style={styles.head}>
                <Text accessibilityRole="header" variant="heading" emphasis="semiBold" style={styles.title}>{t('visitorVersions.connectedTitle')}</Text>
                <Text testID="visitor-flags.posthog.sentence" variant="body" style={styles.quiet}>{sentence}</Text>
            </View>
            {read.status === 'notConnected' ? <View style={styles.connect}><RoundButton testID="visitor-flags.posthog.connect" size="small" display="secondary" title={t('visitorVersions.posthogConnect')} onPress={onConnect} /></View> : null}
            {read.rows.length > 0 ? <View>{read.rows.map(row)}</View> : null}
            {read.status === 'loading' && read.rows.length === 0 ? <SurfaceStateCard testID="visitor-flags.posthog.loading" size="line" kind="loading" title={t('common.loading')} /> : null}
            {read.status === 'ready' && read.rows.length === 0 && !read.hasMore ? <Text testID="visitor-flags.posthog.empty" variant="body" style={styles.quiet}>{t('visitorVersions.connectedEmpty')}</Text> : null}
            {read.status === 'unavailable' ? <SurfaceStateCard testID="visitor-flags.posthog.unavailable" size="line" kind="unavailable" title={t('visitorVersions.posthogSilent')} diagnosticCode={read.failure.code}
                action={{ label: t('visitorVersions.tryAgain'), testID: 'visitor-flags.posthog.retry', onPress: onRetry }} /> : null}
            {read.status === 'ready' && read.hasMore ? <View style={styles.more}><TextLinkButton testID="visitor-flags.posthog.more" label={t('common.loadMore')} disabled={read.readingMore} onPress={onMore} /></View> : null}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    section: { marginTop: theme.space.s16, gap: theme.space.s8 },
    head: { gap: theme.space.s2 },
    title: { color: theme.colors.text.primary, fontSize: 20, lineHeight: 26, letterSpacing: -0.3 },
    name: { color: theme.colors.text.primary, fontSize: 16, lineHeight: 22, letterSpacing: -0.2 },
    quiet: { color: theme.colors.text.secondary },
    who: { marginTop: theme.space.s6 },
    row: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s20, paddingVertical: theme.space.s14, borderRadius: theme.borderRadius.lg },
    rowPhone: { flexDirection: 'column', alignItems: 'stretch', gap: theme.space.s8 },
    press: { ...StyleSheet.absoluteFill, borderRadius: theme.borderRadius.lg },
    hovered: { backgroundColor: theme.colors.surface.hover },
    main: { flex: 1, minWidth: 0 },
    bars: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s20 },
    barsPhone: { gap: theme.space.s4, marginTop: theme.space.s8 },
    action: { flexDirection: 'row', justifyContent: 'flex-end' },
    connect: { flexDirection: 'row', marginTop: theme.space.s4 },
    more: { alignItems: 'flex-start', paddingVertical: theme.space.s8 },
}));
