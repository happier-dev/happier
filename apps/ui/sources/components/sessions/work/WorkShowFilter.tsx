import * as React from 'react';

import { SelectionListFilterChip } from '@/components/ui/selectionList/SelectionListFilterChips';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { selectWorkPieces, type WorkPiece, type WorkPieceFilter } from './workPieces';
import type { WorkProjection } from './workProjection';
import { useWorkShowPreference } from './workViewPreference';

const PIECE_NOUN = { session: 'sessions', task: 'tasks', source: 'issues', workflow_item: 'pieces', assignment: 'pieces' } as const;

/** The job's own word for its pieces; a mixed job has only the general one. */
export function readWorkPieceNoun(pieces: readonly WorkPiece[]): 'sessions' | 'tasks' | 'issues' | 'pieces' {
    const nouns = new Set(pieces.map(({ ref }) => PIECE_NOUN[ref.kind]));
    const [only] = nouns;
    return nouns.size === 1 && only ? only : 'pieces';
}

export function describeWorkPieces(pieces: readonly WorkPiece[]): string {
    const noun = readWorkPieceNoun(pieces);
    // A folder's Sessions are its own agents, so Show is never offered for them.
    return t(`sessionWork.show.${noun === 'sessions' ? 'pieces' : noun}`);
}

/** Show: everything, only the work, or only the agents. Offered where a job has both; every view keeps it. */
export function useWorkShow(projection: WorkProjection | null, scope: ServerAccountScope | null, sessionId: string): Readonly<{
    show: WorkPieceFilter; filter: React.ReactNode;
    /** What there is of both, for the line the filter stands on beside the chat. */
    count: string | null;
}> {
    const [chosen, choose] = useWorkShowPreference(scope, sessionId);
    const agentCount = projection === null || projection.pieces.length === 0 ? 0 : selectWorkPieces(projection, 'agents').agentCount;
    if (projection === null || agentCount === 0) return { show: 'everything', filter: null, count: null };
    return {
        show: chosen,
        count: `${t('stepIn.flow.pieces', { count: projection.pieces.length })}, ${t('sessionWork.board.agents', { count: agentCount })}`,
        filter: <SelectionListFilterChip appearance="plain" filter={{
            id: 'show',
            label: t('sessionWork.show.label'),
            options: [
                { id: 'everything', label: t('sessionWork.show.everything'), subtitle: t('stepIn.show.everything') },
                { id: 'work', label: describeWorkPieces(projection.pieces), subtitle: t('stepIn.show.work') },
                { id: 'agents', label: t('sessionWork.show.agents'), subtitle: t('stepIn.show.agents', { count: agentCount }) },
            ],
            selectedId: chosen,
            onChange: id => choose(id as WorkPieceFilter),
            testID: 'session-work-show',
        }} />,
    };
}
