import type { WorkflowReviewResultSourceV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { resolveAccountActorOwnName } from '@/sync/domains/account/accountActorPresentation';
import { t } from '@/text';
import { useWorkflowSourcePeople } from '../useWorkflowSourcePeople';

/**
 * Who answered a Wait or review, in one quiet line beside the completed answer.
 *
 * Only a human-accepted result names a person. The name comes from the Account display-name owner and
 * from the shared, authorized People projection, decided as the Run's header decides its starter: an Account the
 * Home says is gone is a former member. One it couldn't tell us about stays anonymous rather than being guessed
 * from the Run's starter or a Team grant.
 */
export function resolveAnsweredByLabel(input: Readonly<{
    resultSource: WorkflowReviewResultSourceV1 | undefined;
    viewerAccountId: string | null;
    actor: Parameters<typeof resolveAccountActorOwnName>[0];
}>): string | null {
    const source = input.resultSource;
    if (source?.kind !== 'human') return null;
    if (source.accountId === input.viewerAccountId) return t('workflows.run.answeredByYou');
    const name = resolveAccountActorOwnName(input.actor);
    return name ? t('workflows.run.answeredBy', { name }) : t('workflows.run.answeredByPerson');
}

export function useAnsweredByLabel(
    resultSource: WorkflowReviewResultSourceV1 | undefined,
    lifetime?: ServerAccountScopeLifetime | null,
): string | null {
    const accountId = resultSource?.kind === 'human' ? resultSource.accountId : undefined;
    const people = useWorkflowSourcePeople(accountId ? [{ kind: 'person', accountId }] : [], lifetime);
    const viewerAccountId = people.viewerAccountId;
    const actor = people.profiles.get(accountId ?? '');
    if (accountId && accountId !== viewerAccountId && people.status === 'loading') return null;
    return resolveAnsweredByLabel({ resultSource, viewerAccountId, actor });
}
