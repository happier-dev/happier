import { pendingRequestOccurrenceFacts } from '@happier-dev/session-core/pending';

import { openAskSomebody } from '@/components/questions/askSomebody/openAskSomebody';
import { normalizeAskUserQuestionInput } from '@/components/tools/renderers/workflow/askUserQuestionContent';
import type { QuestionSetMember } from '@/components/tools/renderers/workflow/questionSet';
import { readCurrentServerCredentialAccountScopeLifetime } from '@/sync/domains/scope/serverCredentialAccountScope';

/** Opens Ask somebody… for Inbox questions of one Home: one row's, or the picked rows'. */
export function askAboutQuestions(members: readonly QuestionSetMember[]): void {
    const first = members[0];
    const scope = first && readCurrentServerCredentialAccountScopeLifetime(first.address.serverId)?.scope;
    if (!scope) return;
    openAskSomebody({ scope, items: members.map(member => ({
        occurrence: { serverId: scope.serverId, sessionId: member.address.sessionId, accountId: scope.accountId,
            requestId: member.request.id, ...pendingRequestOccurrenceFacts(member.request) },
        questions: normalizeAskUserQuestionInput(member.request.arguments)?.questions ?? [],
    })) });
}
