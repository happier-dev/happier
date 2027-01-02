import { useCallback, useId } from 'react';
import type { EntityDragItemV1 } from '@happier-dev/protocol/plugins/ui';
import { useSessionListMoveSheet } from '@/components/sessions/shell/move-sheet/useSessionListMoveSheet';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { useEntityDragDropRuntime } from './entityDragDropHooks';
import { isComposerEntityDropDestination, isMuteComposerDestination } from './useEntityDragChooser';

export function useMountedEntityComposerMention() {
    const runtime = useEntityDragDropRuntime();
    const { openMoveSheet } = useSessionListMoveSheet();
    return useCallback((sourceId: string, signal: AbortSignal) => {
        const source = runtime.describeSource(sourceId);
        if (!source) return Promise.resolve(null);
        // A chooser without one message to choose says nothing. The page that asks knows what to say.
        if (!runtime.getDestinations(sourceId).some(entry => isComposerEntityDropDestination(entry) && !isMuteComposerDestination(entry))) {
            return Promise.resolve({ status: 'refused' as const, reason: { code: 'composerUnavailable', message: t('entityDragDrop.composer.unavailable') } });
        }
        return openMoveSheet({ runtime, sourceLabel: source.title, composerOnly: true, signal,
            prepareSource: () => ({ sourceId, dispose: () => {} }) });
    }, [openMoveSheet, runtime]);
}

/** Row-menu adapter to the same staged chooser and composer target used by pointer/keyboard carries. */
export function useEntityComposerMention() {
    const runtime = useEntityDragDropRuntime();
    const sourceId = useId();
    const { openMoveSheet } = useSessionListMoveSheet();
    return useCallback((item: EntityDragItemV1, title: string) => openMoveSheet({
        runtime, sourceLabel: title, composerOnly: true,
        prepareSource: () => ({ sourceId, dispose: runtime.registerSource({ id: sourceId, scope: item.scope,
            getItem: () => item, describe: () => ({ title }),
            isCurrent: () => areServerAccountScopesEqual(item.scope, getActiveServerAccountScope()),
        }) }),
    }), [openMoveSheet, runtime, sourceId]);
}
