import * as React from 'react';
import { View } from 'react-native';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import type { DetailsTab } from '@/components/appShell/panes/model/appPaneReducer';
import { useOptionalDetailsTabOpener } from '@/components/appShell/panes/hooks/useAppPaneScope';
import { useDestinationPaneScopeId } from '@/components/appShell/workspace/DestinationInstanceHost';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { artifactViewRoute } from '@/components/artifacts/artifactViewRoute';
import { buildDeploymentEnvironmentHref } from '@/components/projects/deployments/deploymentNavigation';
import { allResultsRoute } from '@/components/results/allResultsRoute';
import { useReturnedResults } from '@/components/results/useReturnedResults';
import { createSessionPaneScopeId } from '@/components/sessions/panes/sessionPaneScopeId';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { useLayoutMaxWidthStyle } from '@/components/ui/layout/layout';
import { Text } from '@/components/ui/text/Text';
import { useSessionSelector } from '@/sync/store/hooks';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { useSessionWorkSources, type SessionWorkSources } from './sessionWorkSources';
import { describeWorkHappened, hasOpenGoal, isWorkJobDone, useWorkDeployTarget } from './workHappened';

export const SESSION_WORK_HAPPENED_TAB_KIND = 'sessionWorkHappened';

/** A job read back on one page. One tab per lead Session. */
export function createSessionWorkHappenedTab(sessionId: string): DetailsTab {
    return {
        key: `${SESSION_WORK_HAPPENED_TAB_KIND}:${sessionId}`, kind: SESSION_WORK_HAPPENED_TAB_KIND, title: t('stepIn.happened.title'), subtitle: null,
        resource: { kind: SESSION_WORK_HAPPENED_TAB_KIND, sessionId },
    };
}

export function isSessionWorkHappenedResource(value: unknown): value is Readonly<{ kind: typeof SESSION_WORK_HAPPENED_TAB_KIND; sessionId: string }> {
    if (!value || typeof value !== 'object') return false;
    const candidate = value as { kind?: unknown; sessionId?: unknown };
    return candidate.kind === SESSION_WORK_HAPPENED_TAB_KIND && typeof candidate.sessionId === 'string';
}

const NO_PIECES: SessionWorkSources['projection']['pieces'] = [];

type Address = Readonly<{ sessionId: string; serverId?: string | null }>;

/** Under the lead's last words once the whole job is done: the way to the page that tells how it went. */
export const SessionWorkHappenedCard = React.memo(function SessionWorkHappenedCard(props: Address) {
    const sources = useSessionWorkSources();
    return sources?.sessionId === props.sessionId && isWorkJobDone(sources) ? <HappenedCard {...props} sources={sources} /> : null;
});

function HappenedCard({ sessionId, serverId, sources }: Address & Readonly<{ sources: SessionWorkSources }>) {
    const { theme } = useUnistyles();
    const goalOpen = useSessionSelector(sessionId, serverId, hasOpenGoal);
    const startedAtMs = useSessionSelector(sessionId, serverId, session => session?.createdAt ?? null);
    const openTab = useOptionalDetailsTabOpener(useDestinationPaneScopeId(createSessionPaneScopeId(sessionId, serverId ?? null)));
    // The transcript's own column, so the words stand on the message text's edge.
    const column = useLayoutMaxWidthStyle();
    if (goalOpen || !openTab) return null;
    const { title, line } = describeWorkHappened(sources.projection, startedAtMs, Date.now());
    return (
        <View style={styles.row}>
            <View style={[styles.column, column]}>
                <HappierPressable testID="session-work-happened" accessibilityRole="link" accessibilityLabel={`${title}. ${line}`}
                    onPress={() => openTab(createSessionWorkHappenedTab(sessionId), { intent: 'pinned' })}
                    style={({ hovered, pressed }) => [styles.card, pressed ? styles.pressed : hovered ? styles.hovered : null]}>
                    <View style={styles.words}>
                        <Text variant="label" style={styles.title}>{title}</Text>
                        <Text variant="body" style={styles.line}>{line}</Text>
                    </View>
                    <Icon name="caret-right" size={15} color={theme.colors.text.primary} />
                </HappierPressable>
            </View>
        </View>
    );
}

/** What to do with a finished job: look at what it gave back, and put it online where its Tasks say it goes. Undefined when there is neither. */
export function useSessionWorkHappenedActions({ sessionId, serverId, sources }: Readonly<{ sessionId: string; serverId: string | null; sources: SessionWorkSources | null }>): React.ReactNode {
    const { theme } = useUnistyles();
    const router = useRouter();
    const phone = useDeviceType() === 'phone';
    const scope = React.useMemo(() => ({ kind: 'session' as const, serverId: serverId ?? '', sessionId }), [serverId, sessionId]);
    const { rows } = useReturnedResults(scope, { enabled: serverId !== null });
    const target = useWorkDeployTarget(sources?.operationBinding, sources?.projection.pieces ?? NO_PIECES);
    const [first] = rows;
    if (serverId === null || (!first && !target)) return undefined;
    const grow = phone ? styles.grow : null;
    const size = phone ? 'normal' : 'small';
    return (
        <View style={[styles.actions, phone ? styles.actionsPhone : null]}>
            {first ? <View style={grow}><RoundButton testID="session-work-happened-look" size={size} display="secondary" title={t('stepIn.happened.look')}
                onPress={() => router.push((rows.length === 1
                    ? artifactViewRoute(first.key, { serverId: first.serverId, bodyVersion: first.returnedVersion })
                    : allResultsRoute({ serverId, sessionId })) as never)} /></View> : null}
            {target?.online ? <View testID="session-work-happened-online" style={styles.online}>
                <Icon name="check-circle" size={18} color={theme.colors.state.success.foreground} />
                <Text variant="body" emphasis="semiBold" style={styles.title}>{t('stepIn.happened.online')}</Text>
            </View> : target ? <View style={grow}><RoundButton testID="session-work-happened-deploy" size={size} title={t('stepIn.happened.putOnline')}
                onPress={() => router.push(buildDeploymentEnvironmentHref({ serverId, projectSourceId: target.projectSourceId, environmentId: target.environmentId }) as never)} /></View> : null}
        </View>
    );
}

const styles = StyleSheet.create(theme => ({
    row: { flexDirection: 'row', justifyContent: 'center' },
    column: { flexGrow: 1, flexBasis: 0, minWidth: 0, paddingHorizontal: theme.space.s16 },
    card: {
        flexDirection: 'row', alignItems: 'center', gap: theme.space.s14, marginTop: theme.space.s10,
        paddingVertical: theme.space.s12, paddingHorizontal: theme.space.s14, borderRadius: theme.borderRadius.lg,
    },
    hovered: { backgroundColor: theme.colors.surface.pressed },
    pressed: { backgroundColor: theme.colors.surface.selected },
    words: { flex: 1, minWidth: 0 },
    title: { color: theme.colors.text.primary },
    line: { color: theme.colors.text.secondary },
    actions: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    actionsPhone: { alignSelf: 'stretch' },
    grow: { flex: 1 },
    online: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6 },
}));
