import * as React from 'react';

import { InboxPluginAvailability } from '@/components/inbox/InboxPluginAvailability';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';

import type { AuthoredWorkflowAction } from './useAuthoredWorkflowAction';

/** What a saved plugin Action still needs before its settings show, with the way to it: a computer that answers, or its plugin turned on. */
export function WorkflowActionMissingNotice({ action, onChooseComputer, onRetry, testID }: Readonly<{
    action: AuthoredWorkflowAction;
    /** Leads to the workflow's own computer choice; absent where this surface has none. */
    onChooseComputer?: () => void;
    /** Asks the chosen computer again; what a surface without a computer choice offers. */
    onRetry?: () => void;
    testID: string;
}>): React.ReactElement | null {
    if (action.state === 'needsComputer') return (
        <SurfaceStateCard testID={testID} kind="empty" size="line" title={t('workflows.page.blocks.actionNeedsComputer')}
            {...(onChooseComputer === undefined ? {} : { action: {
                label: t('session.collaboration.discussion.controls.startChooseComputer'), onPress: onChooseComputer } })} />
    );
    if (action.state === 'computerUnreachable') {
        const next = onChooseComputer !== undefined
            ? { label: t('session.collaboration.discussion.controls.startChooseComputer'), onPress: onChooseComputer }
            : onRetry === undefined ? undefined : { label: t('common.retry'), onPress: onRetry };
        return <SurfaceStateCard testID={testID} kind="unavailable" size="line" title={t('workflows.page.blocks.actionComputerUnreachable')}
            {...(next === undefined ? {} : { action: next })} />;
    }
    if (action.state !== 'pluginOff' || action.plugin === null || action.serverId === null) return null;
    return <InboxPluginAvailability serverId={action.serverId} pluginId={action.plugin.id}
        title={t('workflows.page.blocks.actionPluginOff', { plugin: action.plugin.name ?? t('inbox.pluginFallback') })} />;
}
