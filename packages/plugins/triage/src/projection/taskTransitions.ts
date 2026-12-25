import { pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';
import type { TriageEntryStateV1, TriageTaskCapabilitiesV1 } from '@happier-dev/triage-protocol/v1';

type TaskTransition = NonNullable<TriageTaskCapabilitiesV1['transitions']>[number];

/** The transition that leads where the Task already is: its status word, or its exact state. No surface offers it as a change. */
export function isCurrentTriageTaskTransitionV1(
  transition: Pick<TaskTransition, 'label'> & Partial<Pick<TaskTransition, 'state'>>,
  current: Readonly<{ label: string | null; state?: TriageEntryStateV1 }>,
): boolean {
  return (current.label !== null && transition.label === current.label)
    || (transition.state !== undefined && current.state !== undefined && pluginJsonValuesEqual(transition.state, current.state));
}
