import { pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';
import type { TriageEntryStateV1, TriageTaskCapabilitiesV1 } from '@happier-dev/triage-protocol/v1';
import type { TriageTransitionTaskActionInputV1 } from '../actions/tasksProtocol.js';

type TaskTransition = NonNullable<TriageTaskCapabilitiesV1['transitions']>[number];

/** All status controls send the same addressed native transition to the Action. */
export function buildTriageTaskTransitionV1(
  address: Pick<TriageTransitionTaskActionInputV1, 'entryRef' | 'sourceInstanceId' | 'lastKnownLocator' | 'expectedVersion'>,
  transitionId: string,
  fieldValues?: TriageTransitionTaskActionInputV1['fieldValues'],
): TriageTransitionTaskActionInputV1 {
  return { v: 1, entryRef: address.entryRef, sourceInstanceId: address.sourceInstanceId, transitionId,
    ...(address.lastKnownLocator === undefined ? {} : { lastKnownLocator: address.lastKnownLocator }),
    ...(address.expectedVersion === undefined ? {} : { expectedVersion: address.expectedVersion }),
    ...(fieldValues === undefined ? {} : { fieldValues }) };
}

/** The transition that leads where the Task already is: its status word, or its exact state. No surface offers it as a change. */
export function isCurrentTriageTaskTransitionV1(
  transition: Pick<TaskTransition, 'label'> & Partial<Pick<TaskTransition, 'state'>>,
  current: Readonly<{ label: string | null; state?: TriageEntryStateV1 }>,
): boolean {
  return (current.label !== null && transition.label === current.label)
    || (transition.state !== undefined && current.state !== undefined && pluginJsonValuesEqual(transition.state, current.state));
}
