import * as React from 'react';
import type { EntityDragKindV1 } from '@happier-dev/protocol/plugins/ui';
import { useEntityDragDropRuntime, useEntityDragSource } from '@/components/ui/treeDragDrop/entityDragDropHooks';
import type { EntityDragDropRuntime } from '@/components/ui/treeDragDrop/entityDragDropTypes';
import { createArtifactBrowserDragSource, createArtifactBrowserDropTarget, type ArtifactBrowserDropTargetInput } from './artifactBrowserDragDrop';

const ARTIFACT_BROWSER_ACCEPTED_KINDS: readonly EntityDragKindV1[] = Object.freeze(['artifact', 'artifact-folder'] as const);

/** Registration reads live callbacks; pointer feedback subscriptions belong in visual leaves. */
export function useArtifactBrowserDragSource(input: Parameters<typeof createArtifactBrowserDragSource>[0]): { runtime: EntityDragDropRuntime; sourceId: string } {
    const runtime = useEntityDragDropRuntime();
    const source = createArtifactBrowserDragSource(input);
    useEntityDragSource(runtime, source);
    return { runtime, sourceId: source.id };
}

export function useArtifactBrowserDropTarget(input: ArtifactBrowserDropTargetInput): { runtime: EntityDragDropRuntime; targetId: string } {
    const runtime = useEntityDragDropRuntime();
    const target = createArtifactBrowserDropTarget(input);
    const latest = React.useRef(target);
    latest.current = target;
    const targetId = target.id;
    const scopeServerId = input.scope.serverId;
    const scopeAccountId = input.scope.accountId;
    React.useEffect(() => runtime.registerTarget({
        id: targetId,
        scope: { serverId: scopeServerId, accountId: scopeAccountId },
        acceptedKinds: ARTIFACT_BROWSER_ACCEPTED_KINDS,
        getBounds: () => latest.current.getBounds(),
        measureBounds: pointer => latest.current.measureBounds?.(pointer) ?? Promise.resolve(),
        autoscroll: point => latest.current.autoscroll?.(point),
        isCurrent: () => latest.current.isCurrent?.() !== false,
        getDestinationKey: (context, admission) => latest.current.getDestinationKey?.(context, admission) ?? null,
        listDestinations: item => latest.current.listDestinations ? latest.current.listDestinations(item) : [],
        resolve: context => latest.current.resolve(context),
        execute: (effect, context) => latest.current.execute(effect, context),
    }), [runtime, scopeAccountId, scopeServerId, targetId]);
    return { runtime, targetId };
}
