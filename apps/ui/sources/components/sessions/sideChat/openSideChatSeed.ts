import type { SessionNewSessionSeedOutcome } from '@happier-dev/protocol/plugins/ui';
import { v5 as uuidv5 } from 'uuid';

import { serverAccountScopedResourceKey, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { stableJsonStringify } from '@/utils/json/stableJsonStringify';
import type { SessionAuthoringPresentation } from '../new/newSessionSeedNavigation';
import type { SideChatTarget, useSideChat } from './SideChatProvider';
import type { CurrentUiContextRecordRef } from '@/components/appShell/currentUiContext/currentUiContextModel';

type OpenFailure = Extract<SessionNewSessionSeedOutcome, { kind: 'stale' }>
    | Readonly<{ kind: 'unavailable'; reason: 'aborted' }>;

/** Reuse the listed draft for this source and record before admitting a fresh seed. */
export async function openSideChatSeed<Outcome extends { kind: string }>(input: Readonly<{
    sideChat: NonNullable<ReturnType<typeof useSideChat>>;
    scope: ServerAccountScope;
    sourceId: string;
    seed: unknown;
    recordRef?: CurrentUiContextRecordRef;
    onCreated?: (target: SideChatTarget) => void;
    isCurrent: () => boolean;
    signal?: AbortSignal;
    openSeed: (presentation: SessionAuthoringPresentation) => Promise<Outcome>;
    resumed: (draftId: string) => Outcome;
}>): Promise<Outcome | OpenFailure> {
    const { sideChat, scope, recordRef, onCreated } = input;
    const { buildNewSessionSeedRoute } = await import('../new/newSessionSeedNavigation');
    const draftId = recordRef ? uuidv5(serverAccountScopedResourceKey(scope, 'happier.side-chat-seed.v1',
        input.sourceId, recordRef.kind, recordRef.id, stableJsonStringify(input.seed)), uuidv5.URL) : undefined;
    if (draftId) {
        const { bindNewSessionDraftRecord, readNewSessionDraftProjectionFromRepository } = await import('../composer/newSessionDraftRepositoryAdapter');
        if (!input.isCurrent()) return { kind: 'stale', reason: 'host_retired' };
        if (input.signal?.aborted) return { kind: 'unavailable', reason: 'aborted' };
        const draft = readNewSessionDraftProjectionFromRepository({ scope, draftId, listedOnly: true })?.draft;
        if (draft) {
            if (recordRef && !draft.recordAssociation) bindNewSessionDraftRecord({ scope, draftId, record: recordRef });
            if (sideChat.resumeDraft?.(scope, draftId)) return input.resumed(draftId);
            const params = { draftId, draftServerId: scope.serverId, draftAccountId: scope.accountId,
                ...(draft.selectedMachineId && draft.selectedPath ? {
                    machineId: draft.selectedMachineId, path: draft.selectedPath,
                } : {}) };
            return sideChat.openDraft(scope, { params, recordRef, onCreated })
                ? input.resumed(draftId) : { kind: 'stale', reason: 'host_retired' };
        }
    }
    let accepted = false;
    const result = await input.openSeed({
        ...(draftId ? { createDraftId: () => draftId } : {}),
        ...(recordRef ? { recordAssociation: recordRef } : {}),
        navigateToNewSession: entry => {
            accepted = sideChat.openDraft(scope, { params: buildNewSessionSeedRoute(entry, scope).params, recordRef, onCreated });
        },
    });
    return result.kind === 'opened' && !accepted ? { kind: 'stale', reason: 'host_retired' } : result;
}
