import * as React from 'react';
import { isReturnedItemReferenceV1 } from '@happier-dev/protocol/artifacts/returnedItemArtifactV1';
import type { AgentTextMessage } from '@happier-dev/session-core/messages';
import type { SessionUpdatePostInputV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';

import type { UnkeptStepFile } from '@/components/results/returnedResult';
import { WorkerDeliverables, WorkerReportNotes } from '@/components/sessions/work/WorkerUpdateCard';
import { isAgentTextMessageActivelyStreamingForSelection } from '@/components/sessions/transcript/messageSelection/resolveSelectableMessageText';
import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { StructuredFindMessageProvider } from '@/components/sessions/transcript/structured/structuredFindText';
import { isTerminalWorkflowInvocationLifecycle, isTerminalWorkflowRunState } from '@/components/work/status/resolveWorkStatusTone';
import { useWorkflowRunResults } from '@/components/workflows/run/WorkflowRunCameBack';
import { useStorage } from '@/sync/domains/state/storage';
import { isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { workflowRunStoreKey } from '@/sync/store/domains/workflowRuns';

import { readWorkflowStepOfAnswer, readWorkflowStepReport, readWorkflowStepReportWords, resolveKeptDeliverables } from './workflowStepReport';

export type WorkflowStepAnswerReport = Readonly<{
    /** What a person copies. */
    words: string;
    /** What stands under the summary. */
    details: React.ReactNode;
}>;

/**
 * Draws an answer that begins like a Workflow step's report. While the step still writes it, the conversation's own
 * working line stands for it; then its summary is the message and the rest of the report stands below. Any other text,
 * and one the step left unfinished, stays as it was written.
 */
export function WorkflowStepAnswer(props: Readonly<{
    message: AgentTextMessage;
    serverId: string | null | undefined;
    children: (message: AgentTextMessage, report?: WorkflowStepAnswerReport) => React.ReactElement;
}>): React.ReactElement | null {
    const { message } = props;
    const source = useSessionTranscriptSource();
    const ids = source.useMessageIdsOldestFirst();
    const messagesById = source.useMessagesById({ textUpdates: false });
    const turns = source.useSessionTurns?.();
    const step = React.useMemo(() => readWorkflowStepOfAnswer(ids.lastIndexOf(message.id), ids.length, index => messagesById[ids[index]!]),
        [ids, message.id, messagesById]);
    const runId = step?.runId;
    const recordId = step?.invocationRecordId;
    // A computer that went away leaves its last text open; the turn then says that it is over.
    const writing = step !== null && isAgentTextMessageActivelyStreamingForSelection(message)
        && turns?.slice().reverse().find(turn => turn.workflowInvocation?.runId === runId && turn.workflowInvocation?.invocationRecordId === recordId)?.terminalAt === undefined;
    const report = runId !== undefined && !writing ? readWorkflowStepReport(message) : null;
    const hasLinks = report?.deliverables?.some(isReturnedItemReferenceV1) === true;
    const shown = React.useMemo(() => report === null || runId === undefined ? null : {
        message: { ...message, text: report.summary },
        report: { words: readWorkflowStepReportWords(report), details: <WorkflowStepReportDetails messageId={message.id}
            answeredAt={message.createdAt} hasLinks={hasLinks} report={report} runId={runId} recordId={recordId} sessionId={source.sessionId} serverId={props.serverId ?? source.serverId} /> },
    }, [hasLinks, message, props.serverId, recordId, report, runId, source.serverId, source.sessionId]);
    if (writing) return null;
    return shown ? props.children(shown.message, shown.report) : props.children(message);
}

/**
 * Whether the Run is done with this step's files, as far as this device already knows: it keeps them before the step ends
 * or waits for a review. Only the Session's owner has the entries, so for anybody else nothing is said.
 */
function useStepSettled(runId: string, recordId: string | undefined, sessionId: string): boolean {
    const key = workflowRunStoreKey(runId);
    return useStorage(state => {
        const session = state.sessions[sessionId];
        if (!session || !isSessionAccessOwner(session.access, session.accessLevel)) return false;
        const lifecycle = recordId === undefined ? undefined : state.workflowRunInvocationsByRunId[key]?.factsById[recordId]?.lifecycle;
        if (lifecycle !== undefined) return lifecycle === 'waiting_for_review' || isTerminalWorkflowInvocationLifecycle(lifecycle);
        const run = state.workflowRunsById[key]?.summary?.state;
        return run !== undefined && isTerminalWorkflowRunState(run);
    }, { sessions: [sessionId], workflowRunInvocationsByRunId: [key], workflowRunsById: [key] });
}

function WorkflowStepReportDetails(props: Readonly<{
    messageId: string;
    answeredAt: number;
    hasLinks: boolean;
    report: SessionUpdatePostInputV1;
    runId: string;
    recordId: string | undefined;
    sessionId: string;
    serverId: string | null;
}>) {
    const { answeredAt, hasLinks, report, runId, serverId, sessionId } = props;
    const { rows: results, loaded } = useWorkflowRunResults({ serverId: serverId ?? '', runId, enabled: serverId !== null }, hasLinks ? true : undefined);
    const { deliverables, keptLinks } = React.useMemo(
        () => resolveKeptDeliverables(report.deliverables ?? [], results, answeredAt, sessionId),
        [answeredAt, report.deliverables, results, sessionId]);
    const stepFile: UnkeptStepFile = useStepSettled(runId, props.recordId, props.sessionId) && loaded ? 'not_kept' : 'settling';
    return <StructuredFindMessageProvider messageId={props.messageId}>
        <WorkerReportNotes deviations={report.deviations} nextStep={report.nextStep} />
        {deliverables.length ? <WorkerDeliverables deliverables={deliverables} serverId={serverId} enabled stepFile={stepFile} keptLinks={keptLinks} /> : null}
    </StructuredFindMessageProvider>;
}
