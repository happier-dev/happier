import * as React from 'react';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowTriggerFixedReadReviewV1, WorkflowTriggerListRequestV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { buildTriggerDefinition, readDeviceTimeZone, readScheduleWhen } from '@/components/workflows/triggers/sessionTriggerForm';
import { useProposedScheduleOccurrence } from '@/components/workflows/triggers/useProposedScheduleOccurrence';
import { useWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSets';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { addWorkflowTrigger, listWorkflowTriggerPage, updateWorkflowTrigger, writeAccountTriggerEnabled } from '@/sync/domains/workflows/workflowTriggerActions';
import { t } from '@/text';
import { buildWaysScheduleWrite, createWaysWhen, findWaysSchedule, isWaysScheduleOn, type WaysSchedule, type WaysWhen } from './waysToHelpSchedule';
import { buildWaysToHelpTarget } from './waysToHelpRun';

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
function useWaysReview(asked: boolean, sessionId: string, target: ReturnType<typeof buildWaysToHelpTarget> | null, lifetime: ServerAccountScopeLifetime | null) {
    const [answer, setAnswer] = React.useState<Readonly<{ of: object; review?: WorkflowTriggerFixedReadReviewV1; problem?: string }> | null>(null);
    React.useEffect(() => {
        if (!asked || !target || !lifetime) return;
        const asking = new AbortController();
        listWorkflowTriggerPage({ fixedReadReview: { lifetimeSession: { sessionId }, target: { kind: 'inline', definition: target.definition }, inputs: target.inputs } },
            { accountLifetime: lifetime, signal: asking.signal }).then(
            ({ fixedReadReview }) => { if (!asking.signal.aborted) setAnswer(fixedReadReview ? { of: target, review: fixedReadReview } : { of: target, problem: t('waysToHelp.failedBody') }); },
            error => { if (!asking.signal.aborted) setAnswer({ of: target, problem: resolveWorkflowProblemPresentation(error).message }); });
        return () => asking.abort();
    }, [asked, lifetime, sessionId, target]);
    return answer?.of === target ? answer : null;
}

/** When it looks again: chosen here, held by the ordinary schedule. */
export function useWaysSchedule(input: Readonly<{
    asked: boolean;
    sessionId: string;
    target: ReturnType<typeof buildWaysToHelpTarget> | null;
    lifetime: ServerAccountScopeLifetime | null;
    onDone: () => void;
}>) {
    const { asked, sessionId, target, lifetime, onDone } = input;
    const { schedule: existing, loading, acknowledge, turnOff } = useWaysScheduleRead(sessionId);
    const [edited, setEdited] = React.useState<WaysWhen | null>(null);
    const saved = React.useMemo(() => existing ? readScheduleWhen(existing.trigger.schedule) : createWaysWhen(readDeviceTimeZone() ?? 'UTC'), [existing]);
    const when = edited ?? saved;
    const on = existing !== null && isWaysScheduleOn(existing);
    const definition = React.useMemo(() => buildTriggerDefinition({ when, enabled: true, sessionId: null }), [when]);
    const next = useProposedScheduleOccurrence(asked && definition?.kind === 'schedule' ? definition.schedule : null, lifetime);
    const answer = useWaysReview(asked, sessionId, target, lifetime);
    const [pending, setPending] = React.useState<'save' | 'off' | null>(null);
    const [problem, setProblem] = React.useState<string | null>(null);
    const act = async (kind: 'save' | 'off', run: () => Promise<void>) => {
        setPending(kind);
        setProblem(null);
        try { await run(); onDone(); } catch (error) { setProblem(resolveWorkflowProblemPresentation(error).message); } finally { setPending(null); }
    };
    const review = answer?.review;
    const write = review && target && !loading ? buildWaysScheduleWrite({ sessionId, name: t('waysToHelp.find'), target, when, review, existing }) : null;
    return {
        existing, on, when, review: review ?? null, pending,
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
