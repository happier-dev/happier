import * as React from 'react';
import { View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HAPPIER_BADGE_METRICS, HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { readHappierVisibleLayoutWidth } from '@happier-dev/plugin-ui/presentation/pageMetrics';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useOptionalSessionScreenTestId } from '@/components/sessions/shell/sessionScreenTestIds';
import {
    NO_SESSION_TASK_LINKS, readTaskWorkedFor, type SessionTaskLink, usePresentedSessionTaskItems, useSharedSessionTaskItems,
} from '@/components/sessions/work/sessionWorkTaskItems';
import { useSessionWorkSources } from '@/components/sessions/work/sessionWorkSources';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { StatusPill } from '@/components/ui/status/StatusPill';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

const NO_REPORTS: readonly string[] = Object.freeze([]);

export type SessionHeaderTaskSession = Readonly<{ sessionId: string; scope: ServerAccountScope }>;
export type SessionHeaderTaskLink = SessionTaskLink;
export const NO_SESSION_HEADER_TASK_LINKS = NO_SESSION_TASK_LINKS;
const SessionHeaderTaskLinksContext = React.createContext(NO_SESSION_HEADER_TASK_LINKS);

/** Menu row ids for linked Tasks folded into the header's ⋯ (a phone header): `header.task:<item key>`. */
export const SESSION_HEADER_TASK_MENU_ID_PREFIX = 'header.task:';

export function SessionHeaderTaskLinksProvider({ taskSession, children }: React.PropsWithChildren<Readonly<{
    taskSession: SessionHeaderTaskSession | undefined;
}>>) {
    const scope = taskSession?.scope;
    const sessionId = taskSession?.sessionId;
    const hasWorkSourcesOwner = useSessionWorkSources() !== null;
    const shared = useSharedSessionTaskItems(scope, sessionId);
    const standalone = usePresentedSessionTaskItems(scope, sessionId, NO_REPORTS, !!taskSession && !shared && !hasWorkSourcesOwner);
    // Only a chat that shares this read begins with its Task; a header reading for itself has no such line beside it.
    const links = React.useMemo(() => {
        const inTheChat = shared && readTaskWorkedFor(shared.links);
        return inTheChat ? shared.links.filter(link => link !== inTheChat) : (shared ?? standalone)?.links ?? NO_SESSION_HEADER_TASK_LINKS;
    }, [shared, standalone]);
    return <SessionHeaderTaskLinksContext.Provider value={links}>{children}</SessionHeaderTaskLinksContext.Provider>;
}

export function useSessionHeaderTaskLinks(): readonly SessionHeaderTaskLink[] {
    return React.useContext(SessionHeaderTaskLinksContext);
}

/**
 * The chips in the facts line. Folded (the header's fit), they draw nothing and the ⋯ lists them; drawn, they
 * report their whole width so the header can judge the fit. Width is reported only from a visible layout.
 */
export const SessionHeaderTaskLinks = React.memo(function SessionHeaderTaskLinks({ folded, onWidth }: Readonly<{
    folded: boolean;
    onWidth: (widthPx: number) => void;
}>) {
    const links = useSessionHeaderTaskLinks();
    const testID = useOptionalSessionScreenTestId('session-header-task-links');
    const onLayout = (event: LayoutChangeEvent) => {
        const width = readHappierVisibleLayoutWidth(event.nativeEvent.layout.width);
        if (width !== null) onWidth(Math.ceil(width));
    };
    return links.length > 0 && !folded ? <View testID={testID} style={styles.links} onLayout={onLayout}>{links.map(link => (
        <TaskLinkChip key={link.key} itemKey={link.key} title={link.title} href={link.href} />
    ))}</View> : null;
});

function TaskLinkChip({ itemKey, title, href }: Readonly<{ itemKey: string; title: string; href: string }>) {
    const { theme } = useUnistyles();
    const router = useRouter();
    const testID = useOptionalSessionScreenTestId(`session-header-task-chip:${itemKey}`);
    return <HappierPressable testID={testID} accessibilityRole="link" accessibilityLabel={title}
        onPress={() => router.push(href as never)} style={({ focused }) => [styles.chip,
            focusRingStyle({ focused, color: theme.colors.border.focus })]}>
        <StatusPill variant="neutral" label={title} labelVariant="phrase" labelNumberOfLines={1}
            leading={<Icon name="check-square" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />} style={styles.chip} />
    </HappierPressable>;
}

const styles = StyleSheet.create(theme => ({
    // Whole width, never squeezed: the folder gives way, and where the chips would not fit they fold into ⋯.
    links: { flexDirection: 'row', flexShrink: 0, gap: theme.space.s6 },
    chip: { flexShrink: 1, minWidth: 0, borderRadius: HAPPIER_BADGE_METRICS.radius },
}));
