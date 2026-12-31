import * as React from 'react';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowTriggerListRequestV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { buildTriggerDefinition, readDeviceTimeZone, readScheduleWhen } from '@/components/workflows/triggers/sessionTriggerForm';
import { useProposedScheduleOccurrence } from '@/components/workflows/triggers/useProposedScheduleOccurrence';
import { useWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSets';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { addWorkflowTrigger, listWorkflowTriggerPage, updateWorkflowTrigger, writeAccountTriggerEnabled } from '@/sync/domains/workflows/workflowTriggerActions';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { t } from '@/text';
import { buildWaysScheduleWrite, createWaysWhen, findWaysSchedule, isWaysScheduleOn, type WaysSchedule, type WaysWhen } from './waysToHelpSchedule';
import { describeWaysReviewRefusal } from './waysRefusal';
import { reviewWaysChoice, type WaysChoice, type WaysReview } from './waysToHelpReview';

/** The saved look of one conversation: the ordinary trigger read, nothing of its own. */
export function useWaysScheduleRead(sessionId: string) {
    const read = useWorkflowTriggerSets(React.useMemo((): WorkflowTriggerListRequestV1 => ({ lifetimeSession: { sessionId } }), [sessionId]));
    const schedule = React.useMemo(() => findWaysSchedule(read.sets, sessionId), [read.sets, sessionId]);
    const { acknowledge } = read;
    const turnOff = React.useCallback(async (shown: WaysSchedule, lifetime: ServerAccountScopeLifetime | null) => {
        acknowledge((await writeAccountTriggerEnabled(shown.set, shown.trigger.id, false, lifetime)).set);
    }, [acknowledge]);
    return { schedule, loading: read.status === 'loading', acknowledge, turnOff };
}

/** What the coming looks may read, as the Home answers it for exactly these places. Nothing is read or saved by asking. */
function useWaysReview(asked: boolean, sessionId: string, choice: WaysChoice | null, lifetime: ServerAccountScopeLifetime | null, attempt: number) {
    const [answer, setAnswer] = React.useState<Readonly<{ of: object; attempt: number; reviewed?: WaysReview; problem?: string }> | null>(null);
    React.useEffect(() => {
        if (!asked || !choice || !lifetime) return;
        const asking = new AbortController();
        reviewWaysChoice(choice, async target => {
            const { fixedReadReview } = await listWorkflowTriggerPage({ fixedReadReview: { lifetimeSession: { sessionId }, target: { kind: 'inline', definition: target.definition }, inputs: target.inputs } },
                { accountLifetime: lifetime, signal: asking.signal });
            if (!fixedReadReview) throw new WorkflowActionError({ message: 'content_unavailable', rawCode: null });
            return fixedReadReview;
        }).then(
            reviewed => { if (!asking.signal.aborted) setAnswer({ of: choice, attempt, reviewed }); },
            error => { if (!asking.signal.aborted) setAnswer({ of: choice, attempt, problem: resolveWorkflowProblemPresentation(error).message }); });
        return () => asking.abort();
    }, [asked, attempt, choice, lifetime, sessionId]);
    return answer?.of === choice && answer.attempt === attempt ? answer : null;
}

/** When it looks again: chosen here, held by the ordinary schedule. */
export function useWaysSchedule(input: Readonly<{
    asked: boolean;
    sessionId: string;
    choice: WaysChoice | null;
    lifetime: ServerAccountScopeLifetime | null;
    onDone: () => void;
}>) {
    const { asked, sessionId, choice, lifetime, onDone } = input;
    const { schedule: existing, loading, acknowledge, turnOff } = useWaysScheduleRead(sessionId);
    const [edited, setEdited] = React.useState<WaysWhen | null>(null);
    const saved = React.useMemo(() => existing ? readScheduleWhen(existing.trigger.schedule) : createWaysWhen(readDeviceTimeZone() ?? 'UTC'), [existing]);
    const when = edited ?? saved;
    const on = existing !== null && isWaysScheduleOn(existing);
    const definition = React.useMemo(() => buildTriggerDefinition({ when, enabled: true, sessionId: null }), [when]);
    const next = useProposedScheduleOccurrence(asked && definition?.kind === 'schedule' ? definition.schedule : null, lifetime);
    const [attempt, setAttempt] = React.useState(0);
    const answer = useWaysReview(asked, sessionId, choice, lifetime, attempt);
    const [pending, setPending] = React.useState<'save' | 'off' | null>(null);
    const [problem, setProblem] = React.useState<string | null>(null);
    const act = async (kind: 'save' | 'off', run: () => Promise<void>) => {
        setPending(kind);
        setProblem(null);
        try { await run(); onDone(); } catch (error) { setProblem(resolveWorkflowProblemPresentation(error).message); } finally { setPending(null); }
    };
    const reviewed = answer?.reviewed;
    const refused = React.useMemo(() => new Map([...reviewed?.refused ?? []].map(([id, error]) => [id, describeWaysReviewRefusal(error)])), [reviewed]);
    // What is saved is exactly what was reviewed: a refused place isn't in it.
    const write = reviewed && !loading ? buildWaysScheduleWrite({ sessionId, name: t('waysToHelp.find'), target: reviewed.target, when, review: reviewed.review, existing }) : null;
    return {
        existing, on, when, review: reviewed?.review ?? null, pending,
        /** Why a place can't be read by itself, by its Session or source id; asking again is the person's press on it. */
        refused, onAskAgain: () => setAttempt(current => current + 1),
        nextRunAt: next?.status === 'ready' ? next.nextRunAt : null,
        problem: problem ?? answer?.problem ?? (definition === null || next?.status === 'invalid_schedule' ? t('workflows.triggers.popover.invalidSchedule') : next?.status === 'failed' ? next.message : null),
        onChangeWhen: (value: WaysWhen) => { setProblem(null); setEdited(current => sameStrictJsonValue(current, value) ? current : value); },
        onSave: write && next?.status === 'ready' ? () => void act('save', async () => {
            const options = lifetime ? { accountLifetime: lifetime } : {};
            const { set } = write.kind === 'add' ? await addWorkflowTrigger(write.request, options) : await updateWorkflowTrigger(write.request, options);
            acknowledge(set.enabled ? set : (await writeAccountTriggerEnabled(set, null, true, lifetime)).set);
        }) : null,
        onTurnOff: existing && on ? () => void act('off', () => turnOff(existing, lifetime)) : null,
    };
}
