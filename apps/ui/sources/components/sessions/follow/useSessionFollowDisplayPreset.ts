import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { readSessionFollowHeaderPreset } from './sessionFollowHeaderPreset';
import { useSessionFollowDefaultPreferences } from './useSessionFollowDefaultPreferences';
import { useSessionMatchedFollowPolicies } from './useSessionMatchedFollowPolicies';

export function useSessionFollowDisplayRules(
    serverId: string | null, sessionId: string,
    session: Parameters<typeof useSessionMatchedFollowPolicies>[3],
) {
    const { binding } = useServerCredentialAccountScopeBinding(serverId);
    const defaults = useSessionFollowDefaultPreferences(serverId);
    const matches = useSessionMatchedFollowPolicies(serverId, sessionId, binding?.scope.accountId, session);
    return { defaults, matchedPolicy: matches?.[0] };
}

export function useSessionFollowDisplayPreset(
    serverId: string | null, sessionId: string,
    session: Parameters<typeof useSessionMatchedFollowPolicies>[3],
) {
    const { defaults, matchedPolicy } = useSessionFollowDisplayRules(serverId, sessionId, session);
    return session ? readSessionFollowHeaderPreset(session, defaults, matchedPolicy) : null;
}
