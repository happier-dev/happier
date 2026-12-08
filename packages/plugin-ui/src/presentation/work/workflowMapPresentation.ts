import type { HappierWorkMapNodePresentation } from './WorkMapView.js';

const CARD = { appearance: 'card' } as const;
const LANE = { appearance: 'lane' } as const;
const FRAME = { appearance: 'frame' } as const;
const GROUP = { appearance: 'group', childLayout: 'lanes' } as const;
const OBSERVED_PHASE = { appearance: 'group' } as const;

/** A Workflow's authored grammar, shared by its in-app map and read-only viewer. */
export function resolveHappierWorkflowMapNodePresentation(
  node: Readonly<{ kind: string; childNodeIds: readonly string[] }>,
  labels: Readonly<{ or: () => string; allLanesFinish: (count: number) => string }>,
): HappierWorkMapNodePresentation {
  switch (node.kind) {
    case 'workflow':
    case 'group':
    case 'loop':
    case 'groupAlways':
    case 'stepFailure':
    case 'onRunFailure':
    case 'alwaysAtEnd': return FRAME;
    case 'branch':
    case 'thenBranch':
    case 'otherwiseBranch': return LANE;
    case 'observedPhase': return OBSERVED_PHASE;
    case 'parallel': return node.childNodeIds.length > 1
      ? { ...GROUP, join: labels.allLanesFinish(node.childNodeIds.length) }
      : GROUP;
    case 'if': return { ...GROUP, alternatives: labels.or() };
    default: return CARD;
  }
}
