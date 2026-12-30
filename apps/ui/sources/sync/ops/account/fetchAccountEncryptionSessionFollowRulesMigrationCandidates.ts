import { withHomeDomainReadRefusal } from '@/sync/api/home/homeDomainHttpFailure';
import { SessionFollowRuleErrorResponseV1Schema, type ListSessionFollowRulesResponseV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowRuleV1';
import type { AccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';
import { readSessionFollowRuleCensus, type OpenedSessionFollowRule } from '@/sync/api/session/sessionFollowRulesApi';

export function fetchAccountEncryptionSessionFollowRulesMigrationCandidates(params: Readonly<{
    storage: AccountScopedStorageContext;
    inventory?: ListSessionFollowRulesResponseV1;
    request(path: string, init?: RequestInit): Promise<Response>;
    assertCurrent(): void;
}>): Promise<readonly OpenedSessionFollowRule[]> {
    const { storage, request, ...transport } = params;
    return readSessionFollowRuleCensus({ ...transport, ...storage,
        request: withHomeDomainReadRefusal(request, 'Session Follow rule migration census is unavailable',
            { routeSchema: SessionFollowRuleErrorResponseV1Schema, assertCurrent: params.assertCurrent }),
    });
}
