import { buildTaskAddressKeyV1 } from '@happier-dev/protocol/todos/taskResourceV1';

import { formatAgentNameListFolded } from '@/components/capabilities/identity/agentNameList';
import type { WorkPiece } from '@/components/sessions/work/workPieces';
import type { WorkProjection } from '@/components/sessions/work/workProjection';
import { resolveCurrentGoalItem } from '@/components/sessions/workState/sessionGoalSelectors';
import { readSessionWorkStateFromMetadata } from '@/sync/domains/session/workState/readSessionWorkState';
import { t } from '@/text';

export type HandOverHelper = Readonly<{ key: string; title: string }>;

/** What there is to hand over. Every part comes from who already keeps it; an empty one isn't drawn. */
export type HandOverFacts = Readonly<{
    helpers: readonly HandOverHelper[];
    goal: string | null;
    back: readonly WorkPiece[];
    todo: readonly WorkPiece[];
    /** Whose new work is paused. */
    paused: readonly string[];
    /** Who waits for an answer, and what the first of them asks where that is known. */
    asking: readonly string[];
    question: string | null;
    /** The chat of the first who waits. */
    asker: string | null;
}>;

/** Only direct helpers move individually. Work started by a Run follows its Run. */
export function readHandOverHelpers(projection: WorkProjection | null | undefined): readonly HandOverHelper[] {
    return projection?.sessions.flatMap(({ title, open, parentKey, startedByRun }) =>
        parentKey === null && !startedByRun && open.kind === 'session' ? [{ key: open.sessionId, title }] : []) ?? [];
}

export function readAsker(projection: WorkProjection | null): string | null {
    const asker = projection?.sessions.find(({ status, open }) => status.attentionType === 'decision' && open.kind === 'session');
    return asker?.open.kind === 'session' ? asker.open.sessionId : null;
}

export function readHandOverFacts({ projection, metadata, question }: Readonly<{
    projection: WorkProjection | null; metadata: unknown; question: string | null;
}>): HandOverFacts {
    const pieces = projection?.pieces ?? [];
    return {
        helpers: readHandOverHelpers(projection),
        goal: resolveCurrentGoalItem(readSessionWorkStateFromMetadata(metadata))?.title.trim() || null,
        back: pieces.filter(({ group }) => group === 'done'),
        todo: pieces.filter(({ group }) => group !== 'done'),
        paused: projection?.workflows.flatMap(({ title, workflowPause }) => workflowPause?.action === 'resume' ? [title] : []) ?? [],
        asking: projection?.sessions.flatMap(({ title, status }) => status.attentionType === 'decision' ? [title] : []) ?? [],
        question,
        asker: readAsker(projection),
    };
}

/** Only the selected job's parts. A chat with several jobs can't attribute its goal, pauses or questions to one job. */
export function readJobFacts(facts: HandOverFacts, tasks: ReadonlySet<string>, { includeChatContext }: Readonly<{ includeChatContext: boolean }>): HandOverFacts {
    const inJob = ({ ref }: WorkPiece) => ref.kind === 'task' && tasks.has(buildTaskAddressKeyV1(ref));
    const context = includeChatContext ? facts : { helpers: facts.helpers, goal: null, paused: [], asking: [], question: null, asker: null };
    return { ...context, back: facts.back.filter(inJob), todo: facts.todo.filter(inJob) };
}

/** What the new lead, or the person asked, is told before the person changes a word of it. */
export function describeHandOverSummary({ facts, title, names, forPerson = false }: Readonly<{ facts: HandOverFacts; title: string; names: string; forPerson?: boolean }>): string {
    const { asking, back, goal, paused, question, todo } = facts;
    const total = back.length + todo.length;
    return [
        // A person can't open this chat, so they aren't sent to read it.
        forPerson ? t('stayInCharge.handMessagePerson', { title }) : names ? t('stayInCharge.handMessage', { title, names }) : t('stayInCharge.handMessageJob', { title }),
        goal ? t('stayInCharge.sumGoal', { goal }) : null,
        back.length ? t('stayInCharge.sumDone', { done: back.length, total }) : null,
        todo.length ? t('stayInCharge.sumToDo', { names: formatAgentNameListFolded(todo.map(piece => piece.title), 12) }) : null,
        paused.length ? t('stayInCharge.sumPaused', { names: formatAgentNameListFolded(paused, 6) }) : null,
        asking.length ? t('stayInCharge.sumOpen', { names: formatAgentNameListFolded(asking, 3), question: question ?? '' }) : null,
    ].filter((line): line is string => line !== null).join('\n');
}
