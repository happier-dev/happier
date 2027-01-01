import { describePieceGroup } from '@/components/work/status/workStatusBuckets';
import { t } from '@/text';

import { hasWorkFlow } from './workFlow';
import type { WorkPiece, WorkPiecePhase } from './workPieces';
import type { WorkProjection } from './workProjection';

type Step = 'working' | 'decide' | 'done';
const STEPS: readonly Step[] = ['working', 'decide', 'done'];

const stepOf = ({ group }: WorkPiece): Step => group === 'done' || group === 'canceled' ? 'done'
    : group === 'needs_you' || group === 'ready_for_review' || group === 'failed' || group === 'stopped' ? 'decide' : 'working';

/** What Flow shows where nothing waits for anything else: how far each one has come. */
export type WorkFlowSteps = Readonly<{ projection: WorkProjection; title: string; words: string; closed: ReadonlySet<string> }>;

/** The Sessions of a folder don't wait for each other, so Flow puts each at the step it has reached. Null when some do wait. */
export function readFolderWorkSteps(projection: WorkProjection): WorkFlowSteps | null {
    if (hasWorkFlow(projection) || projection.pieces.length === 0) return null;
    const phases: Record<Step, WorkPiecePhase> = {
        working: { key: 'step:working', title: describePieceGroup('working') },
        decide: { key: 'step:decide', title: t('sessionWork.folder.youDecide') },
        done: { key: 'step:done', title: describePieceGroup('done') },
    };
    const pieces = projection.pieces.map(piece => ({ ...piece, phase: phases[stepOf(piece)] }));
    const reached = STEPS.filter(step => pieces.some(({ phase }) => phase === phases[step])).map(step => phases[step]);
    const waiting = pieces.filter(({ phase }) => phase === phases.decide).length;
    return {
        projection: { ...projection, pieces, flowPhases: reached, phaseDependencyEdges: reached.slice(1).map(({ key }, index) => ({ from: reached[index]!.key, to: key })) },
        title: t('sessionWork.folder.waitForYou', { count: waiting }),
        words: t('sessionWork.folder.stepReached'),
        closed: new Set([phases.done.key]),
    };
}
