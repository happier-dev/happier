import type { TriageEntryLocatorV1 } from './identity.js';
import type { TriageEntryStateV1, TriageSourceEntrySnapshotV1 } from './observations.js';
import { projectTriageDisplayTextV1 } from './text.js';
import { TRIAGE_TASK_STATE_WORDS_V1 } from './statusWords.js';

export const INTERNAL_TASK_SOURCE_LABEL_V1 = 'Happier tasks';

type InternalTaskStatePresentation = TriageEntryStateV1 & Readonly<{ nativeLabel: string }>;
const TASK_STATE_PRESENTATION = {
  backlog: { presentation: 'active', stage: 'backlog', nativeLabel: TRIAGE_TASK_STATE_WORDS_V1.backlog },
  unstarted: { presentation: 'active', stage: 'unstarted', nativeLabel: TRIAGE_TASK_STATE_WORDS_V1.unstarted },
  started: { presentation: 'active', stage: 'started', nativeLabel: TRIAGE_TASK_STATE_WORDS_V1.started },
  ready_for_review: { presentation: 'active', stage: 'started', nativeLabel: TRIAGE_TASK_STATE_WORDS_V1.ready_for_review },
  completed: { presentation: 'resolved', completionReason: 'completed', nativeLabel: TRIAGE_TASK_STATE_WORDS_V1.completed },
  canceled: { presentation: 'closed', completionReason: 'canceled', nativeLabel: TRIAGE_TASK_STATE_WORDS_V1.canceled },
} as const satisfies Record<string, InternalTaskStatePresentation>;
export const INTERNAL_TASK_STATES_V1 = Object.keys(TASK_STATE_PRESENTATION) as (keyof typeof TASK_STATE_PRESENTATION)[];
export function internalTaskStateV1(state: keyof typeof TASK_STATE_PRESENTATION): InternalTaskStatePresentation {
  return TASK_STATE_PRESENTATION[state];
}

export function projectInternalTaskSessionDisplayV1(taskId: string, title: string) {
  const displayTitle = title || taskId;
  return {
    locator: { v: 1 as const, displayPath: displayTitle, routingToken: taskId },
    snapshot: { title: displayTitle, scopeLabel: INTERNAL_TASK_SOURCE_LABEL_V1 },
  };
}

type InternalTaskObservationContentV1 = Readonly<{
  locator: TriageEntryLocatorV1;
  snapshot: Pick<TriageSourceEntrySnapshotV1, 'title' | 'scopeLabel' | 'state' | 'facts' | 'projectionTruncated'>;
  body: string;
}>;

/** The display fields and notes from an already authorized internal Task. */
export function projectInternalTaskObservationContentV1(task: Readonly<{
  id: string;
  title: string;
  state: keyof typeof TASK_STATE_PRESENTATION;
  notes?: string | undefined;
}>): InternalTaskObservationContentV1 {
  const title = projectTriageDisplayTextV1(task.title);
  const display = projectInternalTaskSessionDisplayV1(task.id, title.value);
  return {
    locator: display.locator,
    snapshot: { ...display.snapshot, state: internalTaskStateV1(task.state), facts: [],
      ...(title.truncated ? { projectionTruncated: true } : {}) },
    body: task.notes ?? '',
  };
}
