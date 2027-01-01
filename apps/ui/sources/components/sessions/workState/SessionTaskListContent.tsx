import { Typography } from '@/constants/Typography';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useOpenAppSection } from '@/components/appShell/workspace/destinationRoute';
import { TodoChecklist } from '@/components/todos/TodoChecklist';
import { Text } from '@/components/ui/text/Text';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { isSessionPlanItem, selectSessionPlanItems } from '@/sync/domains/session/workState/selectSessionPlanItems';
import type { SessionWorkStateItem, SessionWorkStateSnapshot } from '@/sync/domains/session/workState/sessionWorkStateTypes';
import { createFrontDoorUiActionExecutor } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { useActiveServerAccountScope } from '@/sync/store/hooks';
import { t } from '@/text';

import { groupSessionWorkStateItems } from './sessionWorkStatePresentation';
import { makeSessionStepTask } from './makeSessionStepTask';

function WorkStateGroup(props: Readonly<{
    title: string;
    items: readonly SessionWorkStateItem[];
    primaryItemId?: string | null;
    testID: string;
    onMakeTask?: (step: SessionWorkStateItem) => void;
    making?: ReadonlySet<string>;
}>) {
    const { theme } = useUnistyles();
    if (props.items.length === 0) return null;
    const makeTask = props.onMakeTask;
    return (
        <View testID={props.testID} style={styles.group}>
            <Text style={[styles.groupTitle, { color: theme.colors.text.secondary }]}>{props.title}</Text>
            <TodoChecklist
                items={props.items.map((item) => ({
                    id: item.id,
                    ...(makeTask && isSessionPlanItem(item) && item.status !== 'complete' && item.status !== 'cancelled' ? { onMakeTask: () => makeTask(item), makingTask: props.making?.has(item.id) === true } : {}),
                    title: item.title,
                    status: item.status,
                    selected: item.id === props.primaryItemId,
                    testID: `session-work-state-item-${item.id.replace(/[^a-zA-Z0-9_-]+/g, '-')}`,
                }))}
                {...(makeTask ? { makeTaskLabel: t('taskFromStep.makeTask') } : {})}
                surface="plain"
                size="compact"
            />
        </View>
    );
}

export function SessionTaskListContent(props: Readonly<{
    snapshot: SessionWorkStateSnapshot | null;
    primaryItemId?: string | null;
    session?: Readonly<{ sessionId: string; serverId: string | null }>;
}>) {
    const sessionId = props.session?.sessionId;
    const { snapshot } = props;
    const scope = useActiveServerAccountScope(props.session?.serverId ?? null, sessionId !== undefined);
    const open = useOpenAppSection();
    const [making, setMaking] = React.useState<ReadonlySet<string>>(() => new Set());
    const onMakeTask = React.useCallback((step: SessionWorkStateItem) => {
        if (!scope || sessionId === undefined || snapshot === null) return;
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime || !areServerAccountScopesEqual(lifetime.scope, scope)) return;
        const execute = createFrontDoorUiActionExecutor(undefined, { serverId: scope.serverId, expectedAccountId: scope.accountId });
        setMaking((steps) => new Set([...steps, step.id]));
        void makeSessionStepTask({ scope, sessionId, step, plan: selectSessionPlanItems(snapshot), execute, open, isCurrent: lifetime.isCurrent })
            .finally(() => setMaking((steps) => new Set([...steps].filter((id) => id !== step.id))));
    }, [open, scope, sessionId, snapshot]);
    const groupProps = { primaryItemId: props.primaryItemId, ...(scope ? { onMakeTask, making } : {}) };
    const groups = groupSessionWorkStateItems(snapshot);
    return (
        <View style={styles.root}>
            <WorkStateGroup title={t('session.workState.group.active')} items={groups.active} {...groupProps} testID="session-work-state-group-active" />
            <WorkStateGroup title={t('session.workState.group.pending')} items={groups.pending} {...groupProps} testID="session-work-state-group-pending" />
            <WorkStateGroup title={t('session.workState.group.blockedPaused')} items={groups.blockedPaused} {...groupProps} testID="session-work-state-group-blocked-paused" />
            <WorkStateGroup title={t('common.unknown')} items={groups.unknown} {...groupProps} testID="session-work-state-group-unknown" />
            <WorkStateGroup title={t('session.workState.group.done')} items={groups.done} {...groupProps} testID="session-work-state-group-done" />
        </View>
    );
}

const styles = StyleSheet.create(() => ({
    root: {
        gap: 12,
    },
    group: {
        gap: 7,
    },
    groupTitle: {
        ...Typography.variant('micro', 'semiBold'),
        textTransform: 'uppercase',
    },
}));
