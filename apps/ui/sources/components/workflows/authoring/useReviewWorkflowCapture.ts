import { useCallback } from 'react';
import type { WorkflowReviewCaptureRequestV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { captureReviewWorkflowDefinitions } from '@/sync/domains/workflows/workflowDefinitionActions';
import { storeWorkflowDefinitionDraftSeed } from '@/sync/domains/workflows/workflowDefinitionDraftSeed';

/** The caller displays open steps and chooses which unsaved draft to open. */
export function useReviewWorkflowCapture(serverId: string) {
    return useCallback(async (request: Omit<WorkflowReviewCaptureRequestV1, 'kind'>, signal?: AbortSignal) => {
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime || !areServerProfileIdentifiersEquivalent(serverId, lifetime.scope.serverId)) return null;
        const { drafts } = await captureReviewWorkflowDefinitions({ kind: 'review', ...request }, lifetime, signal);
        if (signal?.aborted || !lifetime.isCurrent()) return null;

        return {
            drafts,
            /** `edited` carries what the person already named and decided; without it the captured draft opens as it is. */
            prepareEditorEntry(index: number, edited?: Parameters<typeof storeWorkflowDefinitionDraftSeed>[0]) {
                const draft = drafts[index];
                if (!draft?.definition || signal?.aborted || !lifetime.isCurrent()) return null;
                const definitionDraftSeedId = storeWorkflowDefinitionDraftSeed(edited ?? { name: draft.name, definition: draft.definition }, lifetime);
                return { pathname: '/workflows/[id]' as const, params: { id: 'new', definitionDraftSeedId, serverId: lifetime.scope.serverId } };
            },
        };
    }, [serverId]);
}
