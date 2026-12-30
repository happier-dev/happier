import * as React from 'react';

import { SelectionListFilterChip } from '@/components/ui/selectionList/SelectionListFilterChips';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { selectWorkPieces, type WorkPiece, type WorkPieceFilter } from './workPieces';
import type { WorkProjection } from './workProjection';
import { useWorkShowPreference } from './workViewPreference';

const PIECE_NOUN = { task: 'tasks', source: 'issues', workflow_item: 'pieces', assignment: 'pieces' } as const;

/** The job's own word for its pieces; a mixed job has only the general one. */
export function readWorkPieceNoun(pieces: readonly WorkPiece[]): 'tasks' | 'issues' | 'pieces' {
    const nouns = new Set(pieces.map(({ ref }) => PIECE_NOUN[ref.kind]));
    const [only] = nouns;
    return nouns.size === 1 && only ? only : 'pieces';
}

export function describeWorkPieces(pieces: readonly WorkPiece[]): string {
    return t(`sessionWork.show.${readWorkPieceNoun(pieces)}`);
}

/** Show: everything, only the work, or only the agents. Offered where a job has both; every view keeps it. */
export function useWorkShow(projection: WorkProjection | null, scope: ServerAccountScope | null, sessionId: string): Readonly<{
    show: WorkPieceFilter; filter: React.ReactNode;
}> {
    const [chosen, choose] = useWorkShowPreference(scope, sessionId);
    const offered = projection !== null && projection.pieces.length > 0 && selectWorkPieces(projection, 'agents').agentCount > 0;
    if (!offered) return { show: 'everything', filter: null };
    return {
        show: chosen,
        filter: <SelectionListFilterChip filter={{
            id: 'show',
            label: t('sessionWork.show.label'),
            options: [
                { id: 'everything', label: t('sessionWork.show.everything') },
                { id: 'work', label: describeWorkPieces(projection.pieces) },
                { id: 'agents', label: t('sessionWork.show.agents') },
            ],
            selectedId: chosen,
            onChange: id => choose(id as WorkPieceFilter),
            testID: 'session-work-show',
        }} />,
    };
}
