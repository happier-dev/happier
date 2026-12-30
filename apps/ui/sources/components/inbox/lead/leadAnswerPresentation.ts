import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';

import type { LeadAnswerHandler, LeadAnswerProject, LeadAnswerRule, LeadAnswers } from '@/activity/leadAnswers/leadAnswerTypes';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';

export const LEAD_ANSWER_KINDS = ['wording', 'pictures'] as const satisfies readonly LeadAnswerRule['kinds'][number][];

/** Opens a sentence; `turnOn`, `theirs` and `promise` have their own words for a lead without a known Agent. */
export function leadAnswerName(handler: LeadAnswerHandler | null): string {
    return handler?.name ?? t('inbox.work.lead.yourLead');
}

export function describeLeadAnswerKinds(rule: LeadAnswerRule): string {
    return joinList(LEAD_ANSWER_KINDS.filter(kind => rule.kinds.includes(kind)).map(kind => t(`inbox.work.lead.kind.${kind}`)));
}

/** Up to two Projects by name; more are counted, so the sentence stays a sentence. */
export function describeLeadAnswerProjects(rule: LeadAnswerRule, projects: readonly LeadAnswerProject[]): string {
    const names = rule.projectIds.map(id => projects.find(project => project.id === id)?.name).filter((name): name is string => Boolean(name));
    return names.length === rule.projectIds.length && names.length <= 2 ? joinList(names)
        : t('inbox.work.lead.projectCount', { count: rule.projectIds.length });
}

/** The owner's refusal in the App's own words for it. */
export function describeLeadAnswerFailure(failure: ActionExecuteFailure | undefined): string {
    return resolveActionExecutionFailureMessage(failure, t('inbox.work.lead.failed')) ?? t('inbox.work.lead.failed');
}

/** Why a changed rule didn't take. Changing one switches it off first, so a change that fails on the way can leave it off. */
export function describeLeadAnswerSaveFailure(failure: ActionExecuteFailure, offNow: boolean): string {
    if (!offNow) return describeLeadAnswerFailure(failure);
    return failure.errorCode === 'currentness_conflict' ? t('inbox.work.lead.changedElsewhere')
        : `${t('inbox.work.lead.offNow')} ${describeLeadAnswerFailure(failure)}`;
}

/** The rule in force as one sentence; null while it is off. */
export function describeLeadAnswerRule(lead: LeadAnswers): string | null {
    return lead.rule && t('inbox.work.lead.inForce', {
        name: leadAnswerName(lead.handler), kinds: describeLeadAnswerKinds(lead.rule), projects: describeLeadAnswerProjects(lead.rule, lead.projects),
    });
}
