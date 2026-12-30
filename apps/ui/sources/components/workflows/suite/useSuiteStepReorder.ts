import type { EntityDragScopeV1 } from '@happier-dev/protocol/plugins/ui';
import type { AnchoredListPositionV1 } from '@happier-dev/protocol/actions/anchoredListOrderV1';
import * as React from 'react';

import { entityReorderPreview, entityReorderRefused, type EntityFlatReorderBinding } from '@/components/ui/treeDragDrop/ui/EntityFlatReorder';
import { workflowBlockCardName } from '@/sync/domains/workflows/workflowBlockLabel';
import { moveSuiteMomentStep, type SuiteMoment, type SuiteStartingState } from '@/sync/domains/workflows/workflowSuiteStartingState';
import { t } from '@/text';

import type { SuiteSheetTarget } from './SuiteSheet';

const MOVE_STEP = 'workflows.suite.step.move';
type Move = Readonly<{ blockId: string; moment: SuiteMoment; index: number }>;

/** Dragging a step within its moment or into another one; it takes the moment of the step it is dropped beside. */
export function useSuiteStepReorder(target: SuiteSheetTarget, state: SuiteStartingState, scope: EntityDragScopeV1 | null): EntityFlatReorderBinding {
    const id = React.useId();
    return React.useMemo(() => {
        const shared = state.availableMoments.flatMap(moment => state.moments.filter(step => step.moment === moment && !step.test));
        const items = shared.filter(step => !step.held).map(({ block }) => ({ id: block.id, title: workflowBlockCardName(block) }));
        const draftId = `suite-steps:${id}`;
        const admitted = new WeakMap<object, Move>();
        const place = (sourceId: string, { anchorId, placement }: AnchoredListPositionV1): Move | null => {
            const moment = shared.find(({ block }) => block.id === anchorId)?.moment;
            if (moment === undefined) return null;
            const ids = shared.filter(step => step.moment === moment).map(({ block }) => block.id);
            const index = ids.findIndex(known => known === anchorId) + (placement === 'after' ? 1 : 0);
            const own = ids.indexOf(sourceId);
            return own >= 0 && (index === own || index === own + 1) ? null : { blockId: sourceId, moment, index };
        };
        return {
            scope, kind: 'workflow-block', items,
            getItem: blockId => scope && items.some(item => item.id === blockId) ? { kind: 'workflow-block', scope, draftId, blockId } : null,
            getSourceId: item => item.kind === 'workflow-block' && item.draftId === draftId ? item.blockId : null,
            resolve: (sourceId, position) => {
                const move = place(sourceId, position);
                if (move === null) return entityReorderRefused('same-position');
                const effect = { actionId: MOVE_STEP, input: { ...move }, preview: entityReorderPreview(position, items) };
                admitted.set(effect, move);
                return { status: 'allowed', effect };
            },
            execute: async effect => {
                const move = admitted.get(effect);
                const draft = target.draftStore.get();
                const next = move ? moveSuiteMomentStep(draft, move.blockId, move.moment, move.index) : draft;
                if (next === draft) return { status: 'refused', reason: { code: 'reorder_target_gone', message: t('entityDragDrop.reasons.gone') } };
                target.onChange(next);
                return { status: 'applied' };
            },
        };
    }, [id, scope, state, target]);
}
