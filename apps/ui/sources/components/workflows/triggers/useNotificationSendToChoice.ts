import * as React from 'react';
import { parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { presentNotificationDestinationSelection } from '@/components/plugins/actions/presentNotificationDestinationSelection';
import { useActiveServerAccountScopeLifetime } from '@/sync/domains/state/storage';
import { resolveUiAccountActionFallbackMachineId } from '@/sync/ops/actions/accountActionDeps';

import { useWorkflowAccountLifetime } from '../workflowAccountScope';
import type { NotificationSendTo } from './sessionTriggerForm';

/** A chosen channel in words: its name, then who receives it. */
export function formatNotificationSendTo(label: string, destination: NotificationSendTo['destination']): string {
    return joinHappierFacts(label, destination?.endpoint.label ?? destination?.endpoint.id);
}

/** Adds or removes one Send to channel; adding one that a plugin provides first asks who receives it. */
export function useNotificationSendToChoice(props: Readonly<{
    selected: readonly NotificationSendTo[];
    onChange: (selected: readonly NotificationSendTo[]) => void;
    /** The Machine that sends, and so lists the recipients; any connected one when none is chosen yet. */
    machineId: string | null;
}>): Readonly<{ toggle: (channelId: string) => Promise<void>; recipientsUnavailable: boolean }> {
    const [recipientsUnavailable, setRecipientsUnavailable] = React.useState(false);
    const addressedLifetime = useWorkflowAccountLifetime();
    const activeLifetime = useActiveServerAccountScopeLifetime();
    const lifetime = addressedLifetime === undefined ? activeLifetime : addressedLifetime;
    const current = React.useRef(props);
    current.current = props;
    const toggle = async (channelId: string) => {
        setRecipientsUnavailable(false);
        if (props.selected.some(entry => entry.channelId === channelId)) {
            props.onChange(props.selected.filter(entry => entry.channelId !== channelId));
            return;
        }
        // A channel a plugin adds sends to a chosen conversation or address; Channels owns that choice.
        if (parseQualifiedPluginContributionKey(channelId) === null) {
            props.onChange([...props.selected, { channelId }]);
            return;
        }
        if (!lifetime) {
            setRecipientsUnavailable(true);
            return;
        }
        try {
            const picked = await presentNotificationDestinationSelection({ channelId, isCurrent: () => lifetime.isCurrent(),
                host: { serverId: lifetime.scope.serverId, accountLifetime: lifetime,
                    machineId: props.machineId ?? resolveUiAccountActionFallbackMachineId(lifetime.scope) } });
            if (picked.kind === 'notificationDestination') current.current.onChange([...current.current.selected, picked.channel]);
            else if (picked.kind === 'unavailable') setRecipientsUnavailable(true);
        } catch {
            setRecipientsUnavailable(true);
        }
    };
    return { toggle, recipientsUnavailable };
}
