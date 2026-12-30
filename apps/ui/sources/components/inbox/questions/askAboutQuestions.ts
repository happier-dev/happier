import { pendingRequestOccurrenceFacts, type PendingRequestOccurrence } from '@happier-dev/session-core/pending';

import { openAskSomebody } from '@/components/questions/askSomebody/openAskSomebody';
import { normalizeAskUserQuestionInput } from '@/components/tools/renderers/workflow/askUserQuestionContent';
import type { QuestionSetMember } from '@/components/tools/renderers/workflow/questionSet';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readCurrentServerCredentialAccountScopeLifetime } from '@/sync/domains/scope/serverCredentialAccountScope';

export function questionSetOccurrence(scope: ServerAccountScope, member: QuestionSetMember): PendingRequestOccurrence {
    return { serverId: scope.serverId, sessionId: member.address.sessionId, accountId: scope.accountId,
        requestId: member.request.id, ...pendingRequestOccurrenceFacts(member.request) };
}

/** Opens Ask somebody… for Inbox questions of one Home: one row's, or the picked rows'. */
export function askAboutQuestions(members: readonly QuestionSetMember[], line?: string, approvalsStay?: boolean): void {
    const first = members[0];
    const scope = first && readCurrentServerCredentialAccountScopeLifetime(first.address.serverId)?.scope;
    if (!scope) return;
    openAskSomebody({ scope, line, approvalsStay, items: members.map(member => ({
        occurrence: questionSetOccurrence(scope, member),
        questions: normalizeAskUserQuestionInput(member.request.arguments)?.questions ?? [],
        request: member.request,
    })) });
}
