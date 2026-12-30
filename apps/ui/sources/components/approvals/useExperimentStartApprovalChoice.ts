import * as React from 'react';
import type { ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN } from '@happier-dev/protocol/workflows/workflowStarterOriginV1';

import { ExperimentStartWindow, type ExperimentStartWindowInput } from '@/components/experiments/ExperimentStartWindow';
import type { ExperimentStartDraft } from '@/components/experiments/experimentStartDraft';
import { readExperimentStart, writeExperimentStartInputs } from '@/components/experiments/experimentStartInputs';
import { useWorkflowCardModal } from '@/components/workflows/run/useWorkflowCardModal';
import { t } from '@/text';

type Proposal = Readonly<{ actionArgs: Readonly<Record<string, unknown>>; inputs: Readonly<Record<string, unknown>> }>
    & NonNullable<ReturnType<typeof readExperimentStart>>;

export type ExperimentStartApprovalChoice = Readonly<{
    /** The experiment this request proposes; null for every other request. */
    proposal: Proposal | null;
    /** Approve opens the window: its Start is the answer, with the person's choices in the same Run request. */
    choose: () => void;
}>;

function record(value: unknown): Readonly<Record<string, unknown>> | null {
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : null;
}

/** A request to run the experiments starter, by its catalog name or as its own definition. */
export function readExperimentStartApproval(request: Readonly<{ actionId: string; actionArgs: unknown }> | null | undefined): Proposal | null {
    if (request?.actionId !== 'workflow.run.start') return null;
    const actionArgs = record(request.actionArgs);
    const source = record(actionArgs?.source);
    const origin = source?.kind === 'catalog' ? source.workflow : source?.kind === 'inline' ? record(source.definition)?.starterOrigin : null;
    const inputs = record(actionArgs?.inputs);
    if (!actionArgs || !inputs || origin !== IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN) return null;
    const start = readExperimentStart(inputs);
    return start && { ...start, actionArgs, inputs };
}

/** The person's side of an agent's proposed experiment, for the chat card and the approval page. */
export function useExperimentStartApprovalChoice(input: Readonly<{
    request: ApprovalRequest | null | undefined;
    /** Approves this request through the surface's own decision path. */
    answer: (options: Readonly<{ narrowedInput: unknown }>) => void;
}>): ExperimentStartApprovalChoice {
    const { request, answer } = input;
    const proposal = React.useMemo(() => {
        const answered = request?.v === 2 && request.status !== 'open' && request.decision?.kind === 'approve' ? request.decision.narrowedInput : undefined;
        return readExperimentStartApproval(request && { actionId: request.actionId, actionArgs: answered ?? request.actionArgs });
    }, [request]);
    const [open, setOpen] = React.useState(false);
    // What the person chose stays theirs: when their answer is refused, Approve opens the window as they left it.
    const [given, setGiven] = React.useState<ExperimentStartDraft | null>(null);
    const props = React.useMemo((): ExperimentStartWindowInput | null => proposal && {
        subject: proposal.subject, draft: given ?? proposal.draft, problem: given === null ? null : t('experiments.startRefused'),
        onStart: (draft) => {
            setGiven(draft);
            setOpen(false);
            answer({ narrowedInput: { ...proposal.actionArgs, inputs: writeExperimentStartInputs(proposal.subject, draft, proposal.inputs) } });
            return false;
        },
    }, [answer, given, proposal]);
    useWorkflowCardModal({
        // Somebody else can answer while the window stands open.
        open: open && request?.status === 'open', component: ExperimentStartWindow, props, title: proposal?.subject.heading ?? '', testID: 'experiment-start-window',
        webPlacement: 'top', onRequestClose: () => setOpen(false),
        chrome: { kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto', dimensions: { size: 'md' }, testID: 'experiment-start-window' },
    });
    return { proposal, choose: React.useCallback(() => setOpen(true), []) };
}
