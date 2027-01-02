import * as React from 'react';
import { EXECUTION_RUN_PERMISSION_RESPOND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ExecutionRunPermissionRespondInputSchema } from '@happier-dev/protocol/actions/specs/executionRuns';
import type { ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import type { ExecutionRunGetResponse } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { isExecutionRunTerminalStatus } from '@happier-dev/protocol/execution/runs/waitForTerminal';

import { readWorkspaceExecutionRun } from '@/components/sessions/runs/readWorkspaceExecutionRun';
import { resolveExecutionRunTitle } from '@/components/sessions/runs/resolveExecutionRunTitle';
import { formatPermissionRequestDisplayHeadline, formatPermissionRequestDisplaySummary } from '@/components/tools/shell/permissions/presentation/permissionRequestDisplaySummary';
import { subscribeExecutionRunActivity } from '@/sync/runtime/executionRuns/executionRunActivityBus';
import { t } from '@/text';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';

import { describeApprovalAgent } from './approvalRequesterLabels';
import { useMountedActionExecution } from './useMountedActionExecution';

/** An Agent's wish to answer a permission question of its own helper, in the person's words. */
export type HelperQuestionApproval = Readonly<{
    /** The question is gone: nothing is left to approve, so the surfaces only offer to close the request. */
    closed: boolean;
    title: string;
    /** The helper's question itself, or why nothing is left to do. */
    text: string;
}>;

function readHelperQuestionSubject(request: ApprovalRequest | null) {
    if (request?.status !== 'open' || request.v !== 2 || request.actionId !== EXECUTION_RUN_PERMISSION_RESPOND_ACTION_ID_V1) return null;
    const input = ExecutionRunPermissionRespondInputSchema.safeParse(request.actionArgs).data;
    const origin = request.executionOriginV1;
    const machineId = origin?.target?.kind === 'machine' ? origin.target.machineId : origin?.machineId;
    return input && !('answers' in input) && machineId ? { input, machineId } : null;
}

function presentHelperQuestion(
    input: NonNullable<ReturnType<typeof readHelperQuestionSubject>>['input'],
    { run, permissionOffers }: ExecutionRunGetResponse,
    agentId: string | null | undefined,
): HelperQuestionApproval | null {
    const names = {
        agent: describeApprovalAgent(agentId) ?? t('sessionRemotePermissionGrants.consent.agentFallback'),
        helper: resolveExecutionRunTitle(run, 'recipient'),
    };
    const closed = (text: string) => ({ closed: true, title: t('approvals.helperQuestion.closedTitle', names), text });
    if (isExecutionRunTerminalStatus(run.status)) return closed(t('approvals.helperQuestion.ended'));
    if (run.status === 'running' && run.lifecycle?.state === 'current' && !run.attention?.requestIds.includes(input.requestId)) {
        return closed(t('approvals.helperQuestion.answered'));
    }
    const offer = permissionOffers?.find(offer => offer.requestId === input.requestId);
    if (!offer) return null;
    const tool = { toolName: offer.tool, toolInput: offer.arguments, mcpTool: offer.mcpTool };
    const text = formatPermissionRequestDisplayHeadline({ ...tool, metadata: null }) ?? formatPermissionRequestDisplaySummary(tool);
    if ('approved' in input) {
        return { closed: false, text, title: t(input.approved ? 'approvals.helperQuestion.allowTitle' : 'approvals.helperQuestion.denyTitle', names) };
    }
    const offered = run.attention?.requests?.find(request => request.requestId === input.requestId)?.nativeChoices;
    const choice = offered?.requirementId === input.nativeChoice.requirementId
        ? offered.choices.find(choice => choice.id === input.nativeChoice.choiceId)?.label : undefined;
    return choice ? { closed: false, text, title: t('approvals.helperQuestion.chooseTitle', { ...names, choice }) } : null;
}

/**
 * Reads the helper's Run where it lives, again on each of its changes. Null while it is not read, can't be reached or
 * is not live on its computer: only a Run that answered says its question is gone, and until then the request keeps
 * its stored words and its Approve.
 */
export function useHelperQuestionApproval(request: ApprovalRequest | null, serverId: string | null): HelperQuestionApproval | null {
    const language = usePreferredLanguage(request !== null);
    const subject = React.useMemo(() => readHelperQuestionSubject(request), [request]);
    const machineId = subject?.machineId;
    const runId = subject?.input.runId;
    const { binding, execute, ready } = useMountedActionExecution(subject ? serverId : null);
    const accountId = binding?.scope.accountId;
    // Activity is published under the Home's own scope, not under the address a request was stored with.
    const scopeServerId = binding?.scope.serverId;
    const [snapshot, setSnapshot] = React.useState<Readonly<{ accountId: string; machineId: string; response: ExecutionRunGetResponse }> | null>(null);
    React.useEffect(() => {
        if (!accountId || !ready || !scopeServerId || !machineId || !runId) return;
        let pending: AbortController | null = null;
        const read = () => {
            pending?.abort();
            const controller = new AbortController();
            pending = controller;
            void readWorkspaceExecutionRun(execute, { runId, includeStructured: true, includeLatestToolResult: false }, {
                signal: controller.signal, executionRunTargetMachineId: machineId,
                externalActionTarget: { kind: 'machine', machineId },
            }).then(result => {
                if (controller.signal.aborted) return;
                setSnapshot(result.ok && result.run.runId === runId ? { accountId, machineId, response: result } : null);
            });
        };
        const release = subscribeExecutionRunActivity({ serverId: scopeServerId, machineId }, notification => {
            if (notification.runId === null || notification.runId === runId) read();
        });
        read();
        return () => { pending?.abort(); release(); };
    }, [accountId, execute, machineId, ready, runId, scopeServerId]);
    const response = ready && snapshot?.accountId === accountId && snapshot?.machineId === machineId && snapshot?.response.run.runId === runId
        ? snapshot?.response : undefined;
    const agentId = request?.createdBy.agentId;
    return React.useMemo(() => subject && response ? presentHelperQuestion(subject.input, response, agentId) : null,
        [agentId, language, response, subject]);
}

/** While this person's own answer is on its way, the helper's question closes because of it: keep what was answered. */
export function useSteadyHelperQuestion(question: HelperQuestionApproval | null, answering: boolean): HelperQuestionApproval | null {
    const shown = React.useRef(question);
    if (!answering) shown.current = question;
    return shown.current;
}
