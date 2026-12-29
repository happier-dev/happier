import * as React from 'react';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { sync } from '@/sync/sync';

import { readWorkflowPrivateEventFacts } from './workflowEventFacts';

type OccurrenceReference = Readonly<{ automationId: string; runId: string }>;
type RetainedEventUnavailable = Readonly<{ kind: 'loading' | 'locked' | 'unavailable' }>;
type WorkflowRetainedEvent = Readonly<{ kind: 'opened'; facts: ReadonlyArray<ReturnType<typeof readWorkflowPrivateEventFacts>[number]> }> | RetainedEventUnavailable;
export type WorkflowFolderArrival =
  | Readonly<{ kind: 'opened'; file: string; name: string; size: string | null }>
  | RetainedEventUnavailable;

const LOADING = Object.freeze({ kind: 'loading' } as const);
const LOCKED = Object.freeze({ kind: 'locked' } as const);
const UNAVAILABLE = Object.freeze({ kind: 'unavailable' } as const);

// Events and trigger History share the displayable facts for the current Account lifetime.
const retainedEvents = new WeakMap<ServerAccountScopeLifetime, Map<string, WorkflowRetainedEvent | Promise<WorkflowRetainedEvent>>>();

async function openRetainedEvent({ automationId, runId }: OccurrenceReference, lifetime: ServerAccountScopeLifetime): Promise<WorkflowRetainedEvent> {
  const { privateContent: { event } } = await sync.getAutomationRunDetailInspection(automationId, runId, { accountLifetime: lifetime, eventOnly: true });
  if (event === undefined) return UNAVAILABLE;
  if (event.kind !== 'available') return event.reason === 'currentnessUnavailable' ? UNAVAILABLE : LOCKED;
  return { kind: 'opened', facts: readWorkflowPrivateEventFacts(event.evidence) };
}

function readRetainedEvent(key: string, reference: OccurrenceReference, lifetime: ServerAccountScopeLifetime): Promise<WorkflowRetainedEvent> {
  const held = retainedEvents.get(lifetime) ?? new Map<string, WorkflowRetainedEvent | Promise<WorkflowRetainedEvent>>();
  retainedEvents.set(lifetime, held);
  const known = held.get(key);
  if (known !== undefined) return Promise.resolve(known);
  const request = openRetainedEvent(reference, lifetime).catch(() => UNAVAILABLE).then(arrival => {
    if (arrival.kind === 'opened') held.set(key, arrival);
    else held.delete(key);
    return arrival;
  });
  held.set(key, request);
  return request;
}

/** Open the authorized Event evidence. Absent evidence and evidence that cannot be opened are distinct. */
export function useWorkflowRetainedEvent(
  reference: OccurrenceReference | null,
  lifetime: ServerAccountScopeLifetime | null,
  active: boolean,
): WorkflowRetainedEvent | null {
  const automationId = reference?.automationId ?? null;
  const runId = reference?.runId ?? null;
  const key = automationId === null || runId === null ? null : JSON.stringify([automationId, runId]);
  const [read, setRead] = React.useState<Readonly<{ key: string; lifetime: ServerAccountScopeLifetime; arrival: WorkflowRetainedEvent }> | null>(null);
  React.useEffect(() => {
    if (!active || key === null || automationId === null || runId === null || !lifetime?.isCurrent()) return;
    let mounted = true;
    void readRetainedEvent(key, { automationId, runId }, lifetime).then(arrival => {
      if (mounted) setRead(previous => previous?.key === key && previous.lifetime === lifetime && previous.arrival === arrival
        ? previous : { key, lifetime, arrival });
    });
    return () => { mounted = false; };
  }, [active, key, automationId, runId, lifetime]);
  if (key === null) return null;
  if (!lifetime?.isCurrent()) return UNAVAILABLE;
  const held = retainedEvents.get(lifetime)?.get(key);
  if (held !== undefined && !(held instanceof Promise)) return held;
  return read?.key === key && read.lifetime === lifetime ? read.arrival : LOADING;
}

/** Which file a "file arrived in folder" occurrence brought. */
export function useWorkflowFolderArrival(
  reference: OccurrenceReference | null,
  lifetime: ServerAccountScopeLifetime | null,
  active: boolean,
): WorkflowFolderArrival | null {
  const event = useWorkflowRetainedEvent(reference, lifetime, active);
  return React.useMemo(() => {
    if (event?.kind !== 'opened') return event;
    const file = event.facts.find(({ key }) => key === 'file')?.value;
    if (!file) return UNAVAILABLE;
    const size = event.facts.find(({ key }) => key === 'size')?.value ?? null;
    return { kind: 'opened', file, name: file.split(/[\\/]/).pop() || file, size };
  }, [event]);
}
