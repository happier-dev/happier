import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { InboxModelBoundary, useInboxModel } from '@/hooks/inbox/useInboxModel';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import type { FloatingOverlayScrollProps } from '@/components/ui/overlays/FloatingOverlay';

const LazyInboxContentList = retryableLazy<React.ComponentProps<typeof import('./InboxContent')['InboxContentList']>>(
    () => import('./InboxContent').then((module) => ({ default: module.InboxContentList })),
);
import { inboxViewHref } from './inboxItemFocus';
import { countInbox } from './inboxCounts';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

/**
 * The Inbox as the rail's popover (lab `inbox-I2`): it names itself and its count, "Open Inbox" is its
 * header's one quiet action, and below are the grouped needs-you rows with inline answers. The rail's
 * popover owner (`SidebarFooterPopoverButton`) draws the floating surface and mounts this only while
 * open, so a closed rail icon holds no Inbox model.
 */
export const InboxPopoverContent = React.memo(function InboxPopoverContent(props: Readonly<{
    close: () => void;
    onOpenInbox: (href?: ReturnType<typeof inboxViewHref>) => void;
    scrollProps?: FloatingOverlayScrollProps;
}>) {
    return (
        <InboxModelBoundary>
            <OpenInboxPopoverContent {...props} />
        </InboxModelBoundary>
    );
});

const OpenInboxPopoverContent = React.memo(function OpenInboxPopoverContent(props: Readonly<{
    close: () => void;
    onOpenInbox: (href?: ReturnType<typeof inboxViewHref>) => void;
    scrollProps?: FloatingOverlayScrollProps;
}>) {
    const { theme } = useUnistyles();
    const model = useInboxModel();
    const { close, onOpenInbox } = props;
    const openInbox = React.useCallback(() => { close(); onOpenInbox(); }, [close, onOpenInbox]);
    const openUpdates = React.useCallback(() => { close(); onOpenInbox(inboxViewHref('updates')); }, [close, onOpenInbox]);
    // Everything in the Inbox, once its first read no longer adds to it.
    const inboxCount = !model.needsYouLoading && model.artifactSource.phase === 'current' ? countInbox(model) : null;
    const header = (
        <View style={styles.header}>
            <Text accessibilityRole="header" style={styles.title}>{t('tabs.inbox')}</Text>
            {inboxCount !== null && inboxCount > 0 ? <Text testID="inbox.popover.count" style={styles.count}>{String(inboxCount)}</Text> : null}
            <View style={styles.grow} />
            <HappierPressable testID="inbox.popover.open" accessibilityRole="button" accessibilityLabel={t('inbox.openInbox')} onPress={openInbox} style={({ pressed }) => [styles.openAction, pressed ? styles.openActionPressed : null]}>
                <Text style={styles.openLabel}>{t('inbox.openInbox')}</Text>
                <Icon name="caret-right" size={14} color={theme.colors.text.tertiary} />
            </HappierPressable>
        </View>
    );
    return (
        <React.Suspense fallback={header}>
            <LazyInboxContentList model={model} onBeforeNavigate={close} onOpenInbox={openUpdates} presentation="popover"
                testID="inbox.popover.list" scrollProps={props.scrollProps} header={header} />
        </React.Suspense>
    );
});

const styles = StyleSheet.create((theme) => ({
    header: {
        minHeight: 44,
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s6,
        paddingLeft: theme.space.s16,
        paddingRight: theme.space.s12,
        paddingTop: theme.space.s6,
    },
    title: { ...Typography.variant('label', 'semiBold'),   color: theme.colors.text.primary },
    count: { ...Typography.variant('body'),   color: theme.colors.text.tertiary, fontVariant: ['tabular-nums'] },
    grow: { flex: 1 },
    openAction: {
        minHeight: 32,
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s4,
    },
    openActionPressed: { opacity: motionTokens.press.opacity },
    openLabel: { ...Typography.variant('body'),   color: theme.colors.text.secondary },
}));
