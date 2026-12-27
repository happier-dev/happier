import * as React from 'react';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { sync } from '@/sync/sync';

import { readWorkflowPrivateEventFacts } from './workflowEventFacts';

type OccurrenceReference = Readonly<{ automationId: string; runId: string }>;
/** `locked`: recorded, but its content doesn't open on this device. `unavailable`: not read, or nothing was kept. */
export type WorkflowFolderArrival =
  | Readonly<{ kind: 'opened'; file: string; name: string; size: string | null }>
  | Readonly<{ kind: 'loading' | 'locked' | 'unavailable' }>;

const LOADING: WorkflowFolderArrival = Object.freeze({ kind: 'loading' });
const LOCKED: WorkflowFolderArrival = Object.freeze({ kind: 'locked' });
const UNAVAILABLE: WorkflowFolderArrival = Object.freeze({ kind: 'unavailable' });

/**
 * An arrival never changes, so the Events rows, the event's page and a trigger's History open each one once per Account
 * lifetime and share it. Only an opened arrival stays; anything else is read again by the next row that shows it.
 */
const arrivals = new WeakMap<ServerAccountScopeLifetime, Map<string, WorkflowFolderArrival | Promise<WorkflowFolderArrival>>>();

async function openArrival({ automationId, runId }: OccurrenceReference, lifetime: ServerAccountScopeLifetime): Promise<WorkflowFolderArrival> {
  const { privateContent: { event } } = await sync.getAutomationRunDetailInspection(automationId, runId, { accountLifetime: lifetime, eventOnly: true });
  if (event === undefined) return UNAVAILABLE;
  if (event.kind !== 'available') return event.reason === 'currentnessUnavailable' ? UNAVAILABLE : LOCKED;
  const facts = new Map(readWorkflowPrivateEventFacts(event.evidence).map(({ key, value }) => [key, value]));
  const file = facts.get('file');
  return file ? { kind: 'opened', file, name: file.split(/[\\/]/).pop() || file, size: facts.get('size') ?? null } : UNAVAILABLE;
}

function readArrival(key: string, reference: OccurrenceReference, lifetime: ServerAccountScopeLifetime): Promise<WorkflowFolderArrival> {
  const held = arrivals.get(lifetime) ?? new Map<string, WorkflowFolderArrival | Promise<WorkflowFolderArrival>>();
  arrivals.set(lifetime, held);
  const known = held.get(key);
  if (known !== undefined) return Promise.resolve(known);
  const request = openArrival(reference, lifetime).catch(() => UNAVAILABLE).then(arrival => {
    if (arrival.kind === 'opened') held.set(key, arrival);
    else held.delete(key);
    return arrival;
  });
  held.set(key, request);
  return request;
}

/** Which file a "file arrived in folder" occurrence brought; `null` for any other event. */
export function useWorkflowFolderArrival(
  reference: OccurrenceReference | null,
  lifetime: ServerAccountScopeLifetime | null,
  active: boolean,
): WorkflowFolderArrival | null {
  const automationId = reference?.automationId ?? null;
  const runId = reference?.runId ?? null;
  const key = automationId === null || runId === null ? null : JSON.stringify([automationId, runId]);
  const [read, setRead] = React.useState<Readonly<{ key: string; lifetime: ServerAccountScopeLifetime; arrival: WorkflowFolderArrival }> | null>(null);
  React.useEffect(() => {
    if (!active || key === null || automationId === null || runId === null || !lifetime?.isCurrent()) return;
    let mounted = true;
    void readArrival(key, { automationId, runId }, lifetime).then(arrival => {
      if (mounted) setRead(previous => previous?.key === key && previous.lifetime === lifetime && previous.arrival === arrival
        ? previous : { key, lifetime, arrival });
    });
    return () => { mounted = false; };
  }, [active, key, automationId, runId, lifetime]);
  if (key === null) return null;
  if (!lifetime?.isCurrent()) return UNAVAILABLE;
  const held = arrivals.get(lifetime)?.get(key);
  if (held !== undefined && !(held instanceof Promise)) return held;
  return read?.key === key && read.lifetime === lifetime ? read.arrival : LOADING;
}
