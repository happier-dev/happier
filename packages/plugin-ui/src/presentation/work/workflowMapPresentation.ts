import type { HappierWorkMapNodePresentation } from './WorkMapView.js';

const CARD = { appearance: 'card' } as const;
const END = { appearance: 'card', ends: true } as const;
const LANE = { appearance: 'lane' } as const;
const FRAME = { appearance: 'frame' } as const;
/** A step's own "If it fails": on the editable Canvas it stands beside its step, on a rose ground. */
const STEP_FAILURE = { appearance: 'frame', beside: true, failurePath: true } as const;
const RUN_FAILURE = { appearance: 'frame', failurePath: true } as const;
const GROUP = { appearance: 'group', childLayout: 'lanes' } as const;
const OBSERVED_PHASE = { appearance: 'group' } as const;

/** A Workflow's authored grammar, shared by its in-app map and read-only viewer. */
export function resolveHappierWorkflowMapNodePresentation(
  node: Readonly<{ kind: string; childNodeIds: readonly string[]; endsRun?: true }>,
  labels: Readonly<{ or: () => string; allLanesFinish: (count: number) => string; afterTheRun: () => string }>,
): HappierWorkMapNodePresentation {
  switch (node.kind) {
    case 'workflow':
    case 'group':
    case 'loop':
    case 'groupAlways': return FRAME;
    case 'stepFailure': return STEP_FAILURE;
    // What runs once the run's steps are done stands after them on the editable Canvas (lab `After the run`).
    case 'onRunFailure': return { ...RUN_FAILURE, afterRun: labels.afterTheRun() };
    case 'alwaysAtEnd': return { ...FRAME, afterRun: labels.afterTheRun() };
    case 'branch':
    case 'thenBranch':
    case 'otherwiseBranch': return LANE;
    case 'observedPhase': return OBSERVED_PHASE;
    case 'parallel': return node.childNodeIds.length > 1
      ? { ...GROUP, join: labels.allLanesFinish(node.childNodeIds.length) }
      : GROUP;
    case 'if': return { ...GROUP, alternatives: labels.or() };
    case 'finish': return node.endsRun === true ? END : CARD;
    default: return CARD;
  }
}
