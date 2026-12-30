import * as React from 'react';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { applySessionDraftComposerTransaction, readMountedComposerPresentationSnapshot, readSessionDraftComposerSnapshot } from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import { useStorage } from '@/sync/domains/state/storageStore';
import { appendDraftText, appendMountedComposerDraft } from '@/sync/ops/actions/appendMountedComposerDraft';
import { buildWorkflowAgentAuthoringSeed } from '@/sync/domains/workflows/workflowAgentAuthoringSeed';
import { useWorkflowsAvailability } from '../gating/workflowsAvailability';
import type { WorkflowDefinitionCaptureResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { storeWorkflowDefinitionDraftSeed } from '@/sync/domains/workflows/workflowDefinitionDraftSeed';

/** Discussion capture extends the same draft-only authoring intent through the ordinary editor intake. */
export function prepareWorkflowCaptureEditorEntry(draft: WorkflowDefinitionCaptureResultV1, accountLifetime: ServerAccountScopeLifetime) {
    if (draft.status !== 'ready' || !draft.definition || !accountLifetime.isCurrent()
        || !areServerProfileIdentifiersEquivalent(draft.provenance.discussion.serverId, accountLifetime.scope.serverId)) return null;
    const definitionDraftSeedId = storeWorkflowDefinitionDraftSeed({ name: draft.name, definition: draft.definition,
        captureProvenance: draft.provenance }, accountLifetime);
    return { pathname: '/workflows/[id]' as const, params: { id: 'new', definitionDraftSeedId, serverId: accountLifetime.scope.serverId } };
}

type RepeatableSource = Readonly<{
    sessionId: string;
    serverId: string | null | undefined;
    message?: Readonly<{ id: string; text: string }>;
    /** The caller brings the chat forward: while its composer isn't on screen (a phone's other pages), write the draft it opens with. */
    revealsChat?: boolean;
}>;

/** Both entry points append to this Session's mounted editable composer; pressing never sends. */
export function useWorkflowMakeRepeatable(source: RepeatableSource) {
    const workflows = useWorkflowsAvailability({ scopeKind: 'spawn', serverId: source.serverId ?? undefined });
    const profileScope = useStorage((state) => state.profileScope);
    const available = workflows.available && areServerProfileIdentifiersEquivalent(profileScope?.serverId, source.serverId);
    const openRepeatable = React.useCallback(async () => {
        const lifetime = captureActiveServerAccountScopeLifetime();
        // A Session from another Home must not disclose its context into this draft.
        if (!available || !source.serverId || !lifetime || !areServerProfileIdentifiersEquivalent(lifetime.scope.serverId, source.serverId)) return;
        const seed = buildWorkflowAgentAuthoringSeed({ kind: 'repeatable', sessionId: source.sessionId,
            serverId: source.serverId, ...(source.message ? { message: source.message } : {}),
        });
        const request = { scope: lifetime.scope, ref: { kind: 'session' as const, sessionId: source.sessionId } };
        const mounted = readMountedComposerPresentationSnapshot(request);
        // The same request already waits in the message box: once is enough.
        if (mounted?.text.includes(seed.prompt)) return true;
        if (!source.revealsChat || mounted) {
            return appendMountedComposerDraft({ ...request, text: seed.prompt });
        }
        const draft = readSessionDraftComposerSnapshot(request.ref, request.scope);
        if (draft?.text.includes(seed.prompt)) return true;
        return draft !== null && applySessionDraftComposerTransaction({ ...request, transaction: {
            expectedRevision: draft.revision, operations: appendDraftText(draft, seed.prompt),
        } }).status === 'applied';
    }, [available, source.sessionId, source.serverId, source.message, source.revealsChat]);
    return { available, openRepeatable };
}
