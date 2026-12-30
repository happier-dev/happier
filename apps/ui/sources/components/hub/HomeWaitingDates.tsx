import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { SessionBotFace } from '@/components/sessions/bots/face/SessionBotFace';
import { readSessionBotFaceFacts } from '@/components/sessions/bots/face/sessionBotFaceFacts';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { HOME_WIDGET_BODY_ROWS } from '@/components/widgets/frame/WidgetFrame';
import { formatWorkflowRunDisplayName, resolveWorkflowRunDisplayName } from '@/components/workflows/presentation/workflowRunDisplayName';
import { useWorkflowRunSourceTitles } from '@/components/workflows/presentation/useWorkflowRunSourceTitles';
import { useWaitingDates, type WaitingDate } from '@/components/workflows/run/useWaitingDates';
import { resolveTriggerEditorHref, type TriggerEditorHref } from '@/components/workflows/triggers/triggerEditorDestination';
import { WORKFLOWS_RUNS_ROUTE } from '@/components/workflows/workflowsRoutes';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import { useSessionListRenderableWithServerScope } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { getSessionName } from '@/utils/sessions/sessionUtils';

import { useHasHomeArrived } from './homeArrival';

/** As in "Done while you were away": the Bot's face at its largest still list size. */
const FACE_SIZE = 32;

/**
 * Home's quiet line for a repeated date whose computer is off: whose date it is, since when it waits and for which
 * computer. It opens where the date can run somewhere else or be skipped, rings nowhere and is absent when nothing waits.
 */
export const HomeWaitingDates = React.memo(function HomeWaitingDates() {
    const arrived = useHasHomeArrived();
    const presented = useLayoutPresentationActive();
    const isSessionVisible = useSessionRecordingVisibility();
    const { dates, serverId } = useWaitingDates({ demanded: arrived && presented });
    const router = useRouter();
    const open = React.useCallback((href: TriggerEditorHref | string) => router.push(href as never), [router]);
    // One line per Bot or schedule, with its oldest date.
    const first = React.useMemo(() => {
        const byOwner = new Map<string, WaitingDate>();
        for (const date of dates) {
            const { sessionId, automationId } = readOwner(date);
            if (sessionId && serverId && !isSessionVisible({ serverId, sessionId })) continue;
            const key = sessionId ?? automationId;
            if (key && !byOwner.has(key)) byOwner.set(key, date);
        }
        return [...byOwner.entries()];
    }, [dates, isSessionVisible, serverId]);
    if (first.length === 0 || serverId === null) return null;
    return (
        <ItemGroup testID="home.waiting-dates">
            {first.slice(0, HOME_WIDGET_BODY_ROWS).map(([key, date]) => <HomeWaitingDateRow key={key} date={date} serverId={serverId} onOpen={open} />)}
            {first.length > HOME_WIDGET_BODY_ROWS ? (
                <SectionActionButton testID="home.waiting-dates.more" title={t('homeWidgets.yourHomeMore', { count: first.length - HOME_WIDGET_BODY_ROWS })}
                    destination onPress={() => open(WORKFLOWS_RUNS_ROUTE)} />
            ) : null}
        </ItemGroup>
    );
});

function readOwner({ row }: WaitingDate): Readonly<{ sessionId: string | null; automationId: string | null }> {
    const summary = row.summary;
    return { sessionId: summary?.automationScopeSessionId ?? null,
        automationId: summary?.origin.kind === 'automation' ? summary.origin.automationId : null };
}

const HomeWaitingDateRow = React.memo(function HomeWaitingDateRow(props: Readonly<{ date: WaitingDate; serverId: string; onOpen: (href: TriggerEditorHref | string) => void }>) {
    const { date, serverId, onOpen } = props;
    const { sessionId, automationId } = readOwner(date);
    const summary = date.row.summary;
    const session = useSessionListRenderableWithServerScope(serverId, sessionId ?? '');
    const face = React.useMemo(() => session ? readSessionBotFaceFacts(session, serverId) : null, [serverId, session]);
    const rows = React.useMemo(() => [date.row], [date.row]);
    const sourceTitle = useWorkflowRunSourceTitles(rows, !session)(date.row);
    const ownName = resolveWorkflowRunDisplayName(date.row.metadata);
    const title = session ? getSessionName(session)
        : ownName.kind === 'name' ? ownName.value : sourceTitle ?? formatWorkflowRunDisplayName({ kind: 'unknown' });
    const triggerId = summary?.origin.kind === 'automation' && summary.origin.cause?.kind === 'trigger' ? summary.origin.cause.triggerId : undefined;
    const testID = `home.waiting-dates.${sessionId ?? automationId}`;
    return <Item testID={testID} title={title} titleLines={1}
        detail={date.waiting.since} subtitle={date.waiting.detail} subtitleLines={2} subtitleTestID={`${testID}.subtitle`}
        leftElement={face ? <SessionBotFace facts={face} size={FACE_SIZE} motion="interaction" />
            : <View style={styles.mark}><Icon name="timer" size={ICON_SIZE.md} /></View>}
        onPress={automationId ? () => onOpen(resolveTriggerEditorHref({ automationId, triggerId, serverId, scopeSessionId: sessionId, view: 'history' })) : undefined} showChevron />;
});

const styles = StyleSheet.create({
    // A schedule's mark takes the face's column, so every line starts on one edge.
    mark: { width: FACE_SIZE, alignItems: 'center' },
});
