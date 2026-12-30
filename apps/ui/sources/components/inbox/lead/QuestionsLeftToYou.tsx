import * as React from 'react';
import type { SessionPendingRequest } from '@happier-dev/session-core/pending';

import { useWaitingLeadAnswers, type WaitingLeadQuestion } from '@/activity/leadAnswers/useWaitingLeadAnswers';
import type { InboxWorkGroup } from '@/activity/presentation/buildInboxWorkGroups';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { t } from '@/text';

type LeftToYou = ReadonlyMap<SessionPendingRequest, string>;

const NOTHING: LeftToYou = new Map();
const LeftToYouContext = React.createContext<LeftToYou>(NOTHING);

/** Why the lead left a question to the person, in one sentence; null without a reason its rule gave. */
export function useWhyQuestionsLeftToYou(): (request: SessionPendingRequest) => string | null {
    const left = React.useContext(LeftToYouContext);
    return request => left.get(request) ?? null;
}

/** Around a list of waiting work: one read of this Home's rule says why its questions stayed with the person. */
export function QuestionsLeftToYou(props: Readonly<{ serverId: string | null | undefined; groups: readonly Pick<InboxWorkGroup, 'items'>[]; children: React.ReactNode }>) {
    const { serverId, groups } = props;
    const questions = React.useMemo(() => groups.flatMap(group => group.items).flatMap((item): (WaitingLeadQuestion & Readonly<{ request: SessionPendingRequest }>)[] => {
        if (item.kind !== 'session') return [];
        const { candidate, pendingUserActions } = item.entry;
        if ((candidate.address?.serverId ?? candidate.serverId) !== serverId) return [];
        return pendingUserActions.map(request => ({ request, projectId: candidate.session.projectKey ?? undefined }));
    }), [groups, serverId]);
    const { binding } = useServerCredentialAccountScopeBinding(questions.length > 0 ? serverId : null);
    const reasons = useWaitingLeadAnswers(binding?.scope ?? null, questions).map(left => left && (left.name
        ? t(`inbox.work.lead.leftToYou.${left.because}`, { name: left.name }) : t(`inbox.work.lead.leftToYouUnnamed.${left.because}`)));
    const known = reasons.join('\n');
    const value = React.useMemo<LeftToYou>(() => {
        const words = known.split('\n');
        return new Map(questions.flatMap(({ request }, index) => words[index] ? [[request, words[index]] as const] : []));
    }, [known, questions]);
    return <LeftToYouContext.Provider value={value}>{props.children}</LeftToYouContext.Provider>;
}
