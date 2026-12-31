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
}>;

/** The helpers that answer to this chat itself; who works under one of them goes along with it. A step of a Workflow answers to its run and stays. */
export function readHandOverHelpers(projection: WorkProjection | null | undefined): readonly HandOverHelper[] {
    return projection?.sessions.flatMap(({ title, open, parentKey, runStep }) =>
        parentKey === null && !runStep && open.kind === 'session' ? [{ key: open.sessionId, title }] : []) ?? [];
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
    };
}

/** What the new lead is told before the person changes a word of it. */
export function describeHandOverSummary({ facts, title, names }: Readonly<{ facts: HandOverFacts; title: string; names: string }>): string {
    const { asking, back, goal, paused, question, todo } = facts;
    const total = back.length + todo.length;
    return [
        names ? t('stayInCharge.handMessage', { title, names }) : t('stayInCharge.handMessageJob', { title }),
        goal ? t('stayInCharge.sumGoal', { goal }) : null,
        back.length ? t('stayInCharge.sumDone', { done: back.length, total }) : null,
        todo.length ? t('stayInCharge.sumToDo', { names: formatAgentNameListFolded(todo.map(piece => piece.title), 12) }) : null,
        paused.length ? t('stayInCharge.sumPaused', { names: formatAgentNameListFolded(paused, 6) }) : null,
        asking.length ? t('stayInCharge.sumOpen', { names: formatAgentNameListFolded(asking, 3), question: question ?? '' }) : null,
    ].filter((line): line is string => line !== null).join('\n');
}
