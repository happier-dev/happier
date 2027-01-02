import type { EntityDragScopeV1 } from '@happier-dev/protocol/plugins/ui';
import * as React from 'react';

import { entityReorderPreview, entityReorderRefused, type EntityFlatReorderBinding } from '@/components/ui/treeDragDrop/ui/EntityFlatReorder';

import type { PlanSharedStep } from './planSharedWorkflow';

const PLACE_STEP = 'plans.sharedStep.place';
type Place = Readonly<{ blockId: string; index: number }>;

/** Dragging a step to another place in the row; without a scope the row only stands there. */
export function usePlanSharedStepReorder(rows: readonly PlanSharedStep[], scope: EntityDragScopeV1 | null, axis: 'horizontal' | 'vertical',
    onPlace: (blockId: string, index: number) => void): EntityFlatReorderBinding {
    const id = React.useId();
    return React.useMemo(() => {
        const items = rows.map(({ id, name }) => ({ id, title: name }));
        const draftId = `plan-shared-steps:${id}`;
        const admitted = new WeakMap<object, Place>();
        return {
            scope, kind: 'workflow-block', items,
            getItem: blockId => scope && items.some(item => item.id === blockId) ? { kind: 'workflow-block', scope, draftId, blockId } : null,
            getSourceId: item => item.kind === 'workflow-block' && item.draftId === draftId ? item.blockId : null,
            resolve: (sourceId, position) => {
                const anchor = items.findIndex(item => item.id === position.anchorId);
                const own = items.findIndex(item => item.id === sourceId);
                const index = anchor + (position.placement === 'after' ? 1 : 0);
                if (anchor < 0 || own < 0 || index === own || index === own + 1) return entityReorderRefused('same-position');
                const place = { blockId: sourceId, index };
                const effect = { actionId: PLACE_STEP, input: { ...place }, preview: entityReorderPreview(position, items, axis) };
                admitted.set(effect, place);
                return { status: 'allowed', effect };
            },
            execute: async effect => {
                const place = admitted.get(effect);
                if (place) onPlace(place.blockId, place.index);
                return { status: 'applied' };
            },
        };
    }, [axis, id, onPlace, rows, scope]);
}
