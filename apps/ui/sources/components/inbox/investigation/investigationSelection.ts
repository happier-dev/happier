import { pendingRequestOccurrenceFacts } from '@happier-dev/session-core/pending';

import { normalizeAskUserQuestionInput } from '@/components/tools/renderers/workflow/askUserQuestionContent';
import { questionSetExclusion } from '@/components/tools/renderers/workflow/questionSet';
import { randomUUID } from '@/platform/randomUUID';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import type { InboxItem } from '../inboxItems';
import type { InboxQuestion } from '../questions/inboxQuestions';
import type { InvestigationSource } from './investigation';

/** Snapshot only the picked occurrences in the investigator's Home. Show these words before launch. */
export function projectInvestigationSelection(
    items: readonly InboxItem[], selected: ReadonlySet<string>, questions: readonly InboxQuestion[],
    lifetime: ServerAccountScopeLifetime, recipientName: (sessionId: string) => string | null,
): readonly InvestigationSource[] {
    if (!lifetime.isCurrent()) return [];
    const result = new Map<string, InvestigationSource>();
    const questionRows = new Map<string, InboxQuestion[]>();
    for (const question of questions) {
        if (!selected.has(question.itemKey)) continue;
        const row = questionRows.get(question.itemKey);
        if (row) row.push(question);
        else questionRows.set(question.itemKey, [question]);
    }

    for (const item of items) {
        if (!selected.has(item.key) || item.type === 'approval'
            || !areServerProfileIdentifiersEquivalent(item.focus.serverId, lifetime.scope.serverId)) continue;

        const name = item.author?.name || item.source.displayName || item.title || item.focus.id;
        const base = { id: item.key, name, evidence: item.excerpt || item.context || item.title, route: item.pageRoute };
        const candidates = questionRows.get(item.key);
        if (candidates?.length) {
            for (const { member } of candidates) {
                if (questionSetExclusion(member.request)) continue;
                if (!areServerProfileIdentifiersEquivalent(member.address.serverId, lifetime.scope.serverId)) continue;
                const question = normalizeAskUserQuestionInput(member.request.arguments);
                if (!question) continue;
                const evidence = question.questions.map(part => [
                    part.question, ...part.options.map(option => option.label),
                ].join('\n')).join('\n\n');
                const picture = question.questions.find(part => part.picture)?.picture;
                result.set(member.key, { ...base, kind: 'question', id: member.key, itemKey: item.key, name: member.sessionTitle || name, evidence, ...(picture ? { picture } : {}),
                    sessionId: member.address.sessionId, requestId: member.request.id, facts: pendingRequestOccurrenceFacts(member.request) });
            }
            continue;
        }
        // A decision with no answerable question includes excluded questions and permission requests.
        if (item.type === 'decision') continue;
        if (item.focus.kind === 'discussion' && item.discussion?.accountId === lifetime.scope.accountId) {
            result.set(item.key, { ...base, kind: 'discussion', discussionId: item.focus.id,
                messageId: item.discussion.messageRef.messageId, postLocalId: randomUUID() });
        } else if (item.focus.kind === 'session' && item.addressedInput) {
            const { requestLocalId, text, recipientId } = item.addressedInput;
            const recipient = recipientName(recipientId) ?? recipientId;
            result.set(item.key, { ...base, kind: 'addressed', sessionId: item.focus.id, requestLocalId,
                evidence: text, name: recipient, recipient });
        } else if (item.focus.kind === 'notice') {
            result.set(item.key, { ...base, kind: 'notice', noticeId: item.focus.id });
        } else {
            result.set(item.key, { ...base, kind: 'evidence' });
        }
    }
    return [...result.values()];
}
