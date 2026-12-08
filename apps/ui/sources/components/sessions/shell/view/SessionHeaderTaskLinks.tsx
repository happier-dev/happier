import * as React from 'react';
import { View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HAPPIER_BADGE_METRICS, HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { readHappierVisibleLayoutWidth } from '@happier-dev/plugin-ui/presentation/pageMetrics';
import { buildWorkBoardItemKeyV1, type BoardItemRefV1 } from '@happier-dev/protocol/boards/workBoardV1';

import { useAppShellPluginUiProjection } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useBoardTaskItems } from '@/components/boards/model/useBoardTaskItems';
import { buildPluginAppPageRoutePath } from '@/components/plugins/pages/pluginPageRoute';
import { useOptionalSessionScreenTestId } from '@/components/sessions/shell/sessionScreenTestIds';
import { useOptionalSessionSurfacePresenceSignal } from '@/components/sessions/shell/sessionSurfacePresence';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { StatusPill } from '@/components/ui/status/StatusPill';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

const NO_PICKED_TASKS: readonly BoardItemRefV1[] = Object.freeze([]);
const NO_PRESENCE_SUBSCRIPTION = () => () => {};

export type SessionHeaderTaskSession = Readonly<{ sessionId: string; scope: ServerAccountScope }>;
export type SessionHeaderTaskLink = Readonly<{ key: string; title: string; href: string }>;
export const NO_SESSION_HEADER_TASK_LINKS: readonly SessionHeaderTaskLink[] = Object.freeze([]);
const SessionHeaderTaskLinksContext = React.createContext(NO_SESSION_HEADER_TASK_LINKS);

/** Menu row ids for linked Tasks folded into the header's ⋯ (a phone header): `header.task:<item key>`. */
export const SESSION_HEADER_TASK_MENU_ID_PREFIX = 'header.task:';

/**
 * The canonical Tasks linked to one presented Session, each with its owning plugin page. Discovered through
 * the same live Work Items owner as Boards; the header chip and the folded ⋯ rows both read this, only while
 * the Session is presented (outside a Session view it reads nothing).
 */
function usePresentedSessionTaskLinks(taskSession: SessionHeaderTaskSession | undefined): readonly SessionHeaderTaskLink[] {
    const presence = useOptionalSessionSurfacePresenceSignal();
    const readPresented = () => presence?.get().presented === true;
    const enabled = React.useSyncExternalStore(presence?.subscribe ?? NO_PRESENCE_SUBSCRIPTION, readPresented, readPresented);
    const scope = taskSession?.scope;
    const serverId = scope?.serverId ?? null;
    const sessionId = taskSession?.sessionId;
    const inAppScope = useAppShellPluginUiProjection(view => scope !== undefined && areServerAccountScopesEqual(view.accountLifetime?.scope, scope), enabled);
    const sessions = React.useMemo<readonly BoardItemRefV1[]>(() => serverId && sessionId ? [
        { kind: 'session', qualifiedId: { id: sessionId, serverId } },
    ] : NO_PICKED_TASKS, [serverId, sessionId]);
    const tasks = useBoardTaskItems(serverId, NO_PICKED_TASKS, sessions, enabled && inAppScope && sessionId !== undefined);
    return React.useMemo(() => tasks.linkedRefs.length === 0 ? NO_SESSION_HEADER_TASK_LINKS : tasks.linkedRefs.flatMap((ref): SessionHeaderTaskLink[] => {
        if (ref.kind !== 'task') return [];
        const key = buildWorkBoardItemKeyV1(ref);
        const task = tasks.items.get(key);
        if (!task?.page) return [];
        return [{ key, title: task.title, href: buildPluginAppPageRoutePath({
            pluginId: ref.pluginId, localId: task.page.pageId, subPath: task.page.subPath,
        }) }];
    }), [tasks.items, tasks.linkedRefs]);
}

export function SessionHeaderTaskLinksProvider({ taskSession, children }: React.PropsWithChildren<Readonly<{
    taskSession: SessionHeaderTaskSession | undefined;
}>>) {
    const links = usePresentedSessionTaskLinks(taskSession);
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
