import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import type { ServerAccountScopeLifetime, ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { CreatedSessionFollowUpContext } from './hooks/useCreateNewSession';

type FollowUp = (created: CreatedSessionFollowUpContext) => Promise<void>;
const pending = new Map<string, Readonly<{ binding: ServerAccountScopeLifetime; run: FollowUp }>>();

export function registerNewSessionFolderLeadFollowUp(draftId: string, binding: ServerAccountScopeLifetime, run: FollowUp) {
    const entry = { binding, run };
    pending.set(draftId, entry);
    const retirement = binding.onRetire(() => {
        if (pending.get(draftId) === entry) pending.delete(draftId);
    });
    return () => {
        retirement.dispose();
        if (pending.get(draftId) === entry) pending.delete(draftId);
    };
}

export function readNewSessionFolderLeadFollowUp(draftId: string, scope: ServerAccountScope): FollowUp | undefined {
    const entry = pending.get(draftId);
    if (!entry?.binding.isCurrent() || !areServerProfileIdentifiersEquivalent(entry.binding.scope.serverId, scope.serverId) || entry.binding.scope.accountId !== scope.accountId) return;
    return async created => {
        if (!entry.binding.isCurrent() || pending.get(draftId) !== entry
            || !areServerProfileIdentifiersEquivalent(created.sessionTarget.serverId, scope.serverId) || created.sessionTarget.accountId !== scope.accountId) return;
        pending.delete(draftId);
        await entry.run(created);
    };
}
