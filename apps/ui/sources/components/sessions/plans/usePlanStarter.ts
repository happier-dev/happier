import { resolveAccountActorWrittenName } from '@/sync/domains/account/accountActorPresentation';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useSessionCommittedInputActor } from '@/sync/store/hooks';
import { t } from '@/text';

/** Who started a plan, as far as its start message in the loaded transcript says it. */
export function usePlanStarter(sessionId: string, serverId: string | null | undefined, startMessageId: string | undefined): string | undefined {
    const actor = useSessionCommittedInputActor(sessionId, serverId, startMessageId);
    const { resolution } = useServerCredentialAccountScopeBinding(actor ? serverId : null);
    if (!actor || resolution.kind !== 'bound') return undefined;
    // The message is this Session's own, so both Accounts are of the same Home.
    if (actor.accountId === resolution.scope.accountId) return t('session.planOutput.startedByYou');
    const name = resolveAccountActorWrittenName(actor);
    return name ? `${t('session.planOutput.youStarted')} · ${name}` : undefined;
}
