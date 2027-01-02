import * as React from 'react';

import { useReturnedResults, type ReturnedResultRow } from '@/components/results/useReturnedResults';
import { useWorkflowRunDetailRead } from '@/components/workflows/run/useOpenedWorkflowRunDetail';
import { createWorkflowRunDetailActions } from '@/sync/domains/workflows/workflowRunDetailActions';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { findRepeatResultTurn, readRepeatMadeRunIds, readRepeatResultMonths, readRepeatRunPrompt, readRepeatTurnPrompt, type RepeatResultSession } from './repeatResult';
import { readRepeatResultSources, type RepeatResultSource } from './repeatResultSources';

export type RepeatResultOrigin = Readonly<{ sources: readonly RepeatResultSource[]; coveredMonth: string | null; prompt: string }>;
const NO_MONTHS: readonly string[] = Object.freeze([]);
const UNKNOWN: RepeatResultOrigin = Object.freeze({ sources: Object.freeze([]), coveredMonth: null, prompt: '' });

/** The Run that made this result, in the background or in the conversation; null where nobody started one. */
export function readRepeatResultRunId(row: ReturnedResultRow, session: RepeatResultSession): string | null {
    const { by } = row.returned;
    return by.kind === 'workflow_run' ? by.id : findRepeatResultTurn(row, session)?.workflowInvocation?.runId ?? null;
}

/**
 * What made this result, as its own record says it: the words, files and connections it was given, and the month it is about.
 * A Run is read once, also when it worked in the conversation; a turn somebody asked for is what this device already holds. Nothing recorded stays unsaid.
 */
export function useRepeatResultOrigin(row: ReturnedResultRow, readSession: () => RepeatResultSession): RepeatResultOrigin & Readonly<{ runId: string | null }> {
    const accountLifetime = useActiveServerAccountScopeLifetime();
    const { runId, held } = React.useMemo((): Readonly<{ runId: string | null; held: RepeatResultOrigin }> => {
        const session = readSession();
        const turn = findRepeatResultTurn(row, session);
        return { runId: readRepeatResultRunId(row, session),
            held: turn ? { sources: readRepeatResultSources({ kind: 'session_turn', turn, messages: session.messages }), coveredMonth: null, prompt: readRepeatTurnPrompt(turn, session) } : UNKNOWN };
    }, [readSession, row]);
    // The same read the Use again menu and the Run's own page keep. The window says less without it; making the next one doesn't need it.
    const { detail } = useWorkflowRunDetailRead(runId, accountLifetime);
    const read = React.useMemo((): RepeatResultOrigin => {
        if (!detail || runId === null) return UNKNOWN;
        return { sources: readRepeatResultSources({ kind: 'workflow_run', run: detail }), coveredMonth: readRepeatResultMonths([detail], [runId])[0] ?? null, prompt: readRepeatRunPrompt(detail) };
    }, [detail, runId]);
    return { ...(runId === null ? held : read), runId };
}

/** The other months this conversation has made, as each Run's own dates say. */
export function useRepeatMadeMonths(readSession: () => RepeatResultSession, openedRunId: string | null): readonly string[] {
    const accountLifetime = useActiveServerAccountScopeLifetime();
    const session = React.useMemo(() => readSession(), [readSession]);
    const { serverId, sessionId } = session;
    const { rows } = useReturnedResults({ kind: 'session', serverId, sessionId }, { enabled: true });
    const runIds = React.useMemo(() => readRepeatMadeRunIds(session, rows).filter(id => id !== openedRunId), [session, rows, openedRunId]);
    const [months, setMonths] = React.useState<readonly string[]>(NO_MONTHS);
    React.useEffect(() => {
        if (runIds.length === 0) {
            setMonths(NO_MONTHS);
            return;
        }
        const asking = new AbortController();
        const actions = createWorkflowRunDetailActions({ accountLifetime });
        // One that can't be read is offered again; its card is only a second one of the same month.
        void Promise.all(runIds.map(runId => actions.getRun(runId, asking.signal, { includeUsage: false }).then(run => [run], () => [])))
            .then(runs => { if (!asking.signal.aborted) setMonths(readRepeatResultMonths(runs.flat(), runIds)); });
        return () => asking.abort();
    }, [accountLifetime, runIds]);
    return months;
}
