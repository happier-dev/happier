import { maybeParseJson } from '@happier-dev/protocol/activity/parseJson';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { CHANGED_PLAN_OPENING } from '@happier-dev/protocol/sessions/permissions/respondRpcParamsV1';

function readChangedPlan(answer: unknown): Readonly<Record<string, unknown>> | null {
    const fields = isChangedPlanMessage(answer) ? answer.slice(answer.indexOf('{')) : answer;
    const changed = readRecord(maybeParseJson(fields));
    return typeof changed.plan === 'string' && changed.plan.trim().length > 0 ? changed : null;
}

/** Whether an answer is the person's changed plan. Earlier answers are the plan's fields without words, and the other readers get only the opening. */
export function isChangedPlan(answer: unknown): boolean {
    return answer === CHANGED_PLAN_OPENING || readChangedPlan(answer) !== null;
}

function isChangedPlanMessage(text: unknown): text is string {
    return typeof text === 'string' && text.startsWith(CHANGED_PLAN_OPENING);
}

/**
 * Some Agents get the changed plan as a message in the chat. A person reads what it says, without what was added for
 * the Agent. Null for every other message, also one that only begins like it.
 */
export function readChangedPlanWords(text: string): string | null {
    const changed = isChangedPlanMessage(text) ? readChangedPlan(text) : null;
    if (!changed) return null;
    const line = (...words: readonly unknown[]) => words.filter(word => typeof word === 'string' && word.trim()).join(': ');
    const rows = (value: unknown) => Array.isArray(value) ? value : [];
    return [
        changed.plan,
        rows(changed.tasks).map((task, index) => `${index + 1}. ${line(readRecord(task).title, readRecord(task).details)}`).join('\n'),
        rows(changed.watchOut).map(risk => `- ${line(risk)}`).join('\n'),
        rows(changed.checks).map(check => `- ${line(readRecord(check).name, readRecord(check).measure)}`).join('\n'),
    ].filter(Boolean).join('\n\n');
}
