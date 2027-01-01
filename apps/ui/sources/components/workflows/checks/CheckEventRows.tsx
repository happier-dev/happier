import * as React from 'react';

import { useWorkflowTriggerEventOptions } from '@/components/workflows/triggers/useWorkflowTriggerEventOptions';
import type { WorkflowTriggerEventOption } from '@/components/workflows/triggers/workflowTriggerStarts';
import { useOfficeComputerChoice } from '@/components/workspaces/files/file/useOfficeComputerChoice';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { CheckSourceGroup, CheckSourceRow } from './CheckSourceRows';
import { isFollowedEvent } from './eventCheck';

type EventRef = WorkflowTriggerEventOption['eventRef'];
/** Something a service or an MCP server tells about, and the computer that knows it. */
export type CheckedEvent = Readonly<{ eventRef: EventRef; title: string; machineId: string | null }>;
type ListedEvent = CheckedEvent & Readonly<{ service: string | null }>;

const NO_EVENTS: readonly WorkflowTriggerEventOption[] = Object.freeze([]);
const eventKey = ({ pluginId, localId }: EventRef) => `${pluginId}/${localId}`;

/** Reads what the services of one computer tell about. A computer that can't be reached offers nothing. */
function ComputerEvents(props: Readonly<{ machineId: string; lifetime: ServerAccountScopeLifetime;
    onEvents: (machineId: string, events: readonly WorkflowTriggerEventOption[]) => void }>) {
    const { machineId, lifetime, onEvents } = props;
    const { status, events } = useWorkflowTriggerEventOptions({ machineId, serverId: lifetime.scope.serverId, enabled: true, accountLifetime: lifetime });
    React.useEffect(() => { if (status === 'ready' || status === 'unavailable') onEvents(machineId, events); }, [machineId, status, events, onEvents]);
    return null;
}

/** What the connected services and MCP servers can tell about. Listing them asks no service for anything. */
export function CheckEventRows(props: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    /** What the person searches for, in lower case. */
    wanted: string;
    onCount: (shown: number) => void;
    onPick: (event: CheckedEvent) => void;
}>) {
    const { lifetime, wanted, onCount } = props;
    const computers = useOfficeComputerChoice({ scope: lifetime.scope, away: '' }).filter(({ ownerName }) => ownerName === null);
    const [known, setKnown] = React.useState<ReadonlyMap<string, readonly WorkflowTriggerEventOption[]>>(() => new Map());
    const onEvents = React.useCallback((machineId: string, events: readonly WorkflowTriggerEventOption[]) =>
        setKnown(previous => (previous.get(machineId) ?? NO_EVENTS) === events ? previous : new Map(previous).set(machineId, events)), []);
    // The same service on two computers is one thing to follow; who watches it is chosen next.
    const events = new Map<string, ListedEvent>();
    for (const { machineId } of computers) for (const { eventRef, title, pluginName } of known.get(machineId) ?? NO_EVENTS) {
        if (isFollowedEvent(eventRef) && !events.has(eventKey(eventRef))) events.set(eventKey(eventRef), { eventRef, title, machineId, service: pluginName });
    }
    const shown = [...events.values()].filter(({ title, service }) => `${title}\n${service ?? ''}`.toLocaleLowerCase().includes(wanted));
    React.useEffect(() => { onCount(shown.length); }, [onCount, shown.length]);
    return <>
        {computers.map(({ machineId }) => <ComputerEvents key={machineId} machineId={machineId} lifetime={lifetime} onEvents={onEvents} />)}
        {shown.length > 0 ? <CheckEventGroup events={shown} onPick={props.onPick} /> : null}
    </>;
}

export function CheckEventGroup({ events, onPick }: Readonly<{ events: readonly ListedEvent[]; onPick: (event: CheckedEvent) => void }>) {
    return <CheckSourceGroup title={t('projects.deployments.monitoring.metric.pickServices')} testID="check-number.events">
        {events.map(({ service, ...event }) => <CheckSourceRow key={eventKey(event.eventRef)} testID={`check-number.event.${eventKey(event.eventRef)}`} title={event.title}
            icon="lightning" subtitle={service ?? undefined} onPress={() => onPick(event)} />)}
    </CheckSourceGroup>;
}
