import * as React from 'react';

import { presentTaskShareFailure } from '@/components/sharing/tasks/taskShareFailure';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

import type { PlanStepFailure } from './planStepAssignments';
import type { PlanCardStep } from './planCardModel';

/** The mark of everybody who isn't an Agent; those bring their own. */
export const PLAN_STEP_WHO_ICON = { atStart: 'sparkle', bot: 'robot', person: 'user-circle' } as const satisfies Record<string, IconName>;

export function readPlanStepAgent(step: PlanCardStep, leadMark?: React.ReactNode) {
    const who = step.who;
    if (!who || who.kind === 'loading') return { label: undefined, mark: undefined };
    const label = 'name' in who ? who.name
        : t(who.kind === 'lead' ? 'session.planOutput.thisChat' : 'session.planOutput.chosenAtStart');
    const mark = who.kind === 'agent' || (who.kind === 'bot' && who.mark) ? who.mark : who.kind === 'lead' ? leadMark
        : React.createElement(Icon, { name: PLAN_STEP_WHO_ICON[who.kind], size: 16 });
    return { label, mark };
}

function refusalReason(name: string, reason: string, fallback: string, failure?: PlanStepFailure): string {
    switch (reason) {
        case 'task_version_conflict': return t('session.planOutput.saveConflict');
        case 'task_claimed': return t('session.planOutput.stepTaken');
        case 'task_not_ready': return t('session.planOutput.stepNotReady');
        case 'session_input_unauthorized': return t('session.planOutput.stepCantWrite', { name });
        case 'task_share_required':
        case 'task_access_forbidden':
        case 'task_subject_not_found':
        case 'task_subject_ineligible': return presentTaskShareFailure(reason === 'task_share_required' ? 'task_subject_ineligible' : reason).message;
        default: return resolveActionExecutionErrorMessage({ code: reason, ...failure }, fallback);
    }
}

/** Somebody else was given this step and doesn't have it yet, so the person may have something to do. */
export const isPlanStepOutstanding = (step: PlanCardStep) => step.assignment?.kind !== 'given' && readPlanStepAssignment(step) !== null;

/** What became of a step that somebody else was given, in one line on its row. */
export function readPlanStepAssignment({ who, assignment, retryAssignment }: PlanCardStep): Readonly<{ words: string; failed: boolean; openTask?: boolean }> | null {
    if (assignment?.kind === 'blocked' && assignment.reason === 'blocker_not_terminal') {
        return { failed: false, openTask: true, words: t('session.planOutput.stepWaits') };
    }
    if (!who || !('name' in who)) return null;
    const { name } = who;
    const person = who.kind === 'person';
    if (!assignment) {
        if (!retryAssignment) return null;
        if (person) return { failed: false, words: t('session.planOutput.stepNotAsked', { name }) };
        if (who.kind === 'bot') return { failed: false, words: name };
        return null;
    }
    switch (assignment.kind) {
        case 'given': return person && who.self ? null
            : { failed: false, words: t(person && !assignment.held ? 'session.planOutput.stepAsked' : 'session.planOutput.stepHasIt', { name }) };
        case 'returned': return { failed: false, words: `${t('sessionWork.cameBack.person.cameBack')} ${t('sessionWork.cameBack.person.from', { name })}` };
        // Nothing starts it later, so the row names the one way that does.
        case 'blocked': return { failed: false, openTask: true, words: assignment.reason === 'task_claimed' ? t('session.planOutput.stepTaken')
            : t('session.planOutput.stepNotReady') };
        case 'refused':
        case 'uncertain': {
            if (person && who.self) return assignment.kind === 'refused'
                ? { failed: true, words: refusalReason(name, assignment.reason, t('errors.operationFailed')) }
                : { failed: false, words: t('session.planOutput.saveUnsure') };
            const what = assignment.kind === 'refused'
                ? `${t(person ? 'session.planOutput.stepNotAsked' : 'session.planOutput.stepNotBegun', { name })} ${refusalReason(name, assignment.grantReason ?? assignment.reason, t(person ? 'session.planOutput.stepNotShared' : 'errors.operationFailed'), assignment.failure)}`
                : t(person ? 'session.planOutput.stepAskUnsure' : 'session.planOutput.stepHasItUnsure', { name });
            return { failed: assignment.kind === 'refused', openTask: assignment.reason === 'task_not_ready', words: assignment.grantApplied ? `${what} ${t('session.planOutput.stepCanOpen', { name })}` : what };
        }
    }
}
