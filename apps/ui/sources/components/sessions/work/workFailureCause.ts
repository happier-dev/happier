import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import type { ExecutionRunError } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { isSessionRuntimeIssueSignInFailure, readSessionRuntimeIssueNativeAuthAgentId, type SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { WORKFLOW_RUN_PRESET_LIMIT_WAIT_V1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { summarizeQuestion } from '@/activity/presentation/questionSummary';
import { machinePageHref } from '@/components/machines/page/machinePageHref';
import { createSessionAgentSignInRoute } from '@/components/sessions/presentation/sessionAgentAuthRequiredPresentation';
import { describeSessionLastTurnFailure, presentExecutionRunFailureSummary, presentSessionRuntimeIssue, readUnexplainedTurnReason } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import type { SessionConnectedAccount } from '@/components/sessions/transcript/events/ConnectedAccountReconnect';
import { isWorkStatusNeedsYou, type WorkStatusPresentation } from '@/components/work/status/resolveWorkStatusTone';
import { presentWorkflowRunMachineWait } from '@/components/work/status/workflowWorkStatusFacts';
import { resolveWorkflowRunProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { resolveQualifiedConnectedAccountServiceKey } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import { t } from '@/text';

import type { WorkManagedRunSource, WorkReportSessionSource } from './workProjection';

/** Where the one thing that holds several up is dealt with: a page, the agent or Run that asks, or the piece they wait for. */
export type WorkCauseRepair =
    | Readonly<{ kind: 'sign_in' | 'open'; href: string }>
    | Readonly<{ kind: 'preset'; serverId: string; presetId: string }>
    | Readonly<{ kind: 'item' | 'piece'; key: string }>;

/**
 * Why something failed or waits: `key` is equal for everybody the same thing stopped, and `summary` says it once for
 * all. It names that thing itself (the computer, the account and its limit, the question), never only a state.
 */
export type WorkFailureCause = Readonly<{
    key: string;
    summary: string;
    reset?: string;
    /** It holds the work up; nothing failed. */
    waits?: true;
    /** The name of what those who wait could go on without. */
    source?: string;
    repair?: WorkCauseRepair;
    /** The connected account whose sign-in it waits for. */
    account?: SessionConnectedAccount;
    /** A refusal that needs a person even when this helper has no piece of work. */
    standing?: WorkStatusPresentation;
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

type CauseHome = Readonly<{
    machineId?: string | null;
    serverId?: string | null;
    sessionId?: string;
    /** The account works again, so nothing is left to sign in and what failed reads as any other failure. */
    isAccountSignedInAgain?: (account: SessionConnectedAccount) => boolean;
}>;

/** Work that ran on a connected account waits for that account's sign-in, on whichever computer or Agent it ran. */
function readConnectedAccountSignIn(issue: SessionRuntimeIssueV1 | null | undefined, { serverId, sessionId }: CauseHome): WorkFailureCause | undefined {
    const used = issue?.usageLimit?.connectedService;
    if (!issue || !used || issue.teamCredential
        || !(isSessionRuntimeIssueSignInFailure(issue) || readSessionRuntimeIssueNativeAuthAgentId(issue))) return undefined;
    const { groupId, profileId, serviceId } = used;
    return {
        // Somebody else's account is withheld: only its own Session is known to wait for it.
        ...wait(['connected_account', resolveQualifiedConnectedAccountServiceKey(serviceId) ?? serviceId, profileId, profileId ? null : groupId ?? sessionId],
            t('connectedServices.diagnostics.status.connected_service_credential_reconnect_required')),
        standing: {
            state: 'action_required', bucket: 'needs_you', tone: 'attention', attentionType: 'blocked',
            word: t('sessionWork.workerUpdate.state.needsYou'),
        },
        ...(profileId && sessionId ? { account: { sessionId, serverId, serviceId, accountId: profileId,
            ...(issue.usageLimit?.limitCategory === 'auth_invalid' ? { refusedAtMs: issue.occurredAt } : {}),
        } } : {}),
    };
}

/** The connected account whose refusal stopped it, where its Session may name that account. */
export const readRefusedConnectedAccount = (issue: SessionRuntimeIssueV1 | null | undefined, home: CauseHome): SessionConnectedAccount | undefined =>
    readConnectedAccountSignIn(issue, home)?.account;

const isOver = ({ account }: WorkFailureCause, home: CauseHome) => account !== undefined && home.isAccountSignedInAgain?.(account) === true;

export function readWorkSessionFailure(issue: SessionRuntimeIssueV1, diagnostic?: SessionRuntimeIssueV1, home: CauseHome = {}): WorkFailureCause | undefined {
    const account = readConnectedAccountSignIn(issue, home);
    if (account) return isOver(account, home) ? undefined : account;
    const generalKey = causeKey('session_turn', issue.code, issue);
    if (!generalKey) return undefined;
    // An Agent's own sign-in is one for each Agent and computer.
    const signedOut = issue.teamCredential ? null : readSessionRuntimeIssueNativeAuthAgentId(issue);
    const signIn = createSessionAgentSignInRoute(issue, home.machineId, home.serverId);
    const key = signedOut ? JSON.stringify(['sign_in', signedOut, home.machineId ?? null, signIn]) : generalKey;
    const presented = presentSessionRuntimeIssue(issue, { sessionRestart: 'unavailable' });
    const reason = diagnostic?.code === issue.code && diagnostic.occurredAt === issue.occurredAt
        ? readUnexplainedTurnReason(presented, diagnostic) : null;
    const { summary, reset } = presented;
    return {
        key: reason ? JSON.stringify([key, reason]) : key,
        summary: reason || (summary ?? describeSessionLastTurnFailure(issue)),
        ...(reset ? { reset } : {}),
        // Nothing is wrong with the work itself: it waits for the person to sign in.
        ...(signedOut ? { waits: true } : {}),
        ...(signIn ? { repair: { kind: 'sign_in', href: signIn } } : {}),
    };
}

const wait = (key: readonly (string | null | undefined)[], summary: string, repair?: WorkCauseRepair): WorkFailureCause =>
    ({ key: JSON.stringify(key), summary, waits: true, ...(repair ? { repair } : {}) });

const openMachine = (machineId: string, serverId: string | null | undefined): WorkCauseRepair | undefined =>
    serverId ? { kind: 'open', href: machinePageHref({ door: 'rail', target: { machineId, serverId } }) } : undefined;

/** What a Session waits for: its question, its account's limit, or the computer it runs on. */
export function readWorkSessionWait(source: WorkReportSessionSource, itemKey: string, status: WorkStatusPresentation, serverId: string | null | undefined): WorkFailureCause | undefined {
    const { limitIssue, machineId, machineName, statusFacts } = source;
    const request = statusFacts.currentRequestRef;
    if (isWorkStatusNeedsYou(status)) {
        const asked = statusFacts.currentRequest?.kind === 'user_action' ? summarizeQuestion(statusFacts.currentRequest).prompt : '';
        return request ? wait(['question', source.sessionId, request.requestId],
            asked || joinHappierFacts(source.title, source.activity ?? status.word), { kind: 'item', key: itemKey }) : undefined;
    }
    if (limitIssue?.usageLimit) {
        const { connectedService, effectiveMeterId, providerLimitId, quotaScope } = limitIssue.usageLimit;
        // An Agent's own account is known only by the computer it is signed in on.
        const account = connectedService?.profileId ?? connectedService?.groupId ?? machineId;
        if (!account) return undefined;
        const { summary, reset } = presentSessionRuntimeIssue(limitIssue, { sessionRestart: 'unavailable' });
        return {
            ...wait(['limit', limitIssue.agentId, connectedService?.serviceId, account, quotaScope, providerLimitId, effectiveMeterId],
                summary ?? status.word, { kind: 'item', key: itemKey }),
            ...(reset ? { reset } : {}),
        };
    }
    return source.stalled && machineId && machineName
        ? wait(['machine_off', machineId], t('workflows.run.waitsForMachineOnline', { machine: machineName }), openMachine(machineId, serverId)) : undefined;
}

/** What a Workflow Run waits for: a step a person decides, its computer, or a free place in its preset. */
export function readWorkWorkflowRunWait({ machineName, machineReachable, run, title }: WorkManagedRunSource, itemKey: string, serverId: string | null | undefined): WorkFailureCause | undefined {
    if (run.heldStep) return wait(['step', run.heldStep.invocationId], joinHappierFacts(title, run.heldStep.label), { kind: 'item', key: itemKey });
    const machineId = run.machineId ?? run.where?.machineId;
    const summary = presentWorkflowRunMachineWait(run.state, { reachable: machineReachable, name: machineName }, run.startWaitReason);
    if (machineId && summary) return wait([run.state === 'running' ? 'machine_start' : 'machine_off', machineId], summary, openMachine(machineId, serverId));
    const placement = run.where?.sessionPlacement;
    return run.state === 'queued' && run.errorCode === WORKFLOW_RUN_PRESET_LIMIT_WAIT_V1 && placement?.kind === 'preset'
        ? wait(['preset', placement.homeId, placement.presetId], t('workflows.run.waitsForPresetRoom'), serverId ? { kind: 'preset', serverId, presetId: placement.presetId } : undefined)
        : undefined;
}

export const readWorkPieceWait = (key: string, name: string): WorkFailureCause =>
    ({ ...wait(['piece', key], t('sessionWork.pieces.waitsFor', { name }), { kind: 'piece', key }), source: name });

export function readWorkExecutionRunFailure(error: ExecutionRunError, home: CauseHome = {}): WorkFailureCause | undefined {
    const account = readConnectedAccountSignIn(error.runtimeIssueV1, home);
    if (account) return isOver(account, home) ? undefined : account;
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
