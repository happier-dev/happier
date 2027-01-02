import * as React from 'react';

import { InboxPluginAvailability } from '@/components/inbox/InboxPluginAvailability';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';

import type { AuthoredWorkflowAction } from './useAuthoredWorkflowAction';

/** What a saved plugin Action still needs before its settings show, with the way to it: a computer, or its plugin turned on. */
export function WorkflowActionMissingNotice({ action, onChooseComputer, testID }: Readonly<{
    action: AuthoredWorkflowAction;
    /** Leads to the workflow's own computer choice; absent where this surface has none. */
    onChooseComputer?: () => void;
    testID: string;
}>): React.ReactElement | null {
    if (action.state === 'needsComputer') return (
        <SurfaceStateCard testID={testID} kind="empty" size="line" title={t('workflows.page.blocks.actionNeedsComputer')}
            {...(onChooseComputer === undefined ? {} : { action: {
                label: t('session.collaboration.discussion.controls.startChooseComputer'), onPress: onChooseComputer } })} />
    );
    if (action.state !== 'pluginOff' || action.plugin === null || action.serverId === null) return null;
    return <InboxPluginAvailability serverId={action.serverId} pluginId={action.plugin.id}
        title={t('workflows.page.blocks.actionPluginOff', { plugin: action.plugin.name ?? t('inbox.pluginFallback') })} />;
}
