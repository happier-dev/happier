import type { ExecutionRunError } from '@happier-dev/protocol/execution/runs/responseSchemas';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';

import { describeSessionLastTurnFailure, presentExecutionRunFailureSummary, presentSessionRuntimeIssue, readUnexplainedTurnReason } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { resolveWorkflowRunProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';

import type { WorkManagedRunSource } from './workProjection';

/** Why something failed: `key` is equal for everybody the same thing stopped, and `summary` says it once for all. */
export type WorkFailureCause = Readonly<{
    key: string;
    summary: string;
    reset?: string;
}>;

function issueKey(issue: SessionRuntimeIssueV1 | null | undefined) {
    const credential = issue?.teamCredential;
    if (credential) return ['team_credential', credential.resourceId, credential.reasonCode];
    const limit = issue?.usageLimit;
    return [
        issue?.code, issue?.failureCause?.code, issue?.failureCause?.failureReason,
        ...(limit ? [
            issue?.agentId, limit.connectedService?.serviceId, limit.connectedService?.profileId,
            limit.connectedService?.groupId, limit.quotaScope, limit.providerLimitId, limit.effectiveMeterId,
            limit.recoverability, limit.resetAtMs,
        ] : []),
    ];
}

function causeKey(source: string, code: string, issue?: SessionRuntimeIssueV1 | null, diagnosticCode?: string | null): string | undefined {
    if (issue?.teamCredential) return JSON.stringify(issueKey(issue));
    // A generic saved-secret refusal supplies no identity for the particular key.
    if (!code || code === 'unknown' || code === 'saved_secret_unavailable') return undefined;
    return JSON.stringify([source, code, diagnosticCode, ...issueKey(issue)]);
}

export function readWorkSessionFailure(issue: SessionRuntimeIssueV1, diagnostic?: SessionRuntimeIssueV1): WorkFailureCause | undefined {
    const key = causeKey('session_turn', issue.code, issue);
    if (!key) return undefined;
    const presented = presentSessionRuntimeIssue(issue, { sessionRestart: 'unavailable' });
    const reason = diagnostic?.code === issue.code && diagnostic.occurredAt === issue.occurredAt
        ? readUnexplainedTurnReason(presented, diagnostic) : null;
    const { summary, reset } = presented;
    return {
        key: reason ? JSON.stringify([key, reason]) : key,
        summary: reason || (summary ?? describeSessionLastTurnFailure(issue)),
        ...(reset ? { reset } : {}),
    };
}

export function readWorkExecutionRunFailure(error: ExecutionRunError): WorkFailureCause | undefined {
    const key = causeKey('execution_run', error.code, error.runtimeIssueV1, error.failureCause?.errorCode);
    if (!key) return undefined;
    const { summary, reset } = presentExecutionRunFailureSummary(error);
    return { key, summary, ...(reset ? { reset } : {}) };
}

export function readWorkWorkflowRunFailure(run: WorkManagedRunSource['run']): WorkFailureCause | undefined {
    const code = run.errorCode;
    if (!code) return undefined;
    const key = causeKey('workflow_run', code);
    const problem = key ? resolveWorkflowRunProblemPresentation({ state: run.state, errorCode: code }) : null;
    return key && problem ? { key, summary: problem.message } : undefined;
}
