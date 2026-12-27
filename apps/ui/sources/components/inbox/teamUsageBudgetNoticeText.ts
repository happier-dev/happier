import type { TeamUsageBudgetNoticeV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';

import { teamUsageBudgetMoney } from '@/components/settings/teams/usage/teamUsageBudgetMoney';
import { formatUsageCalendarDate } from '@/sync/domains/usage/usageCalendarPresentation';
import { t } from '@/text';

/** A budget notice in the reader's language; the Home's stored title is English. */
export function teamUsageBudgetNoticeText({ about, teamName: team, memberName, month, monthlyUsd, incompleteHistory }: TeamUsageBudgetNoticeV1): Readonly<{ title: string; body: string | null }> {
    // The Team asks for its own sign-in first. The page then names the budget.
    if (monthlyUsd === undefined) return { title: t('teams.usage.budget.notice.unnamed', { team }), body: null };
    const body = t('teams.usage.budget.notice.body', { amount: teamUsageBudgetMoney(monthlyUsd),
        month: formatUsageCalendarDate(Date.parse(`${month}-01`), 0, { month: 'long', year: 'numeric' }) });
    return {
        title: about === 'team' ? t('teams.usage.budget.notice.team', { team })
            : about === 'self' ? t('teams.usage.budget.notice.self', { team })
                : t('teams.usage.budget.notice.member', { team, member: memberName ?? t('teams.usage.budget.notice.someMember') }),
        body: incompleteHistory ? `${t('usage.board.page.coverageReason_incomplete_history')}. ${body}` : body,
    };
}
