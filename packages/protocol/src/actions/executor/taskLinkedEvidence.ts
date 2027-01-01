import { ActionApprovalRequestCreatedResultAnswerSchema } from '../actionApprovalRequestCreatedResultV1.js';
import * as z from 'zod/v4-mini';

import {
  DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1,
  DEPLOYMENT_RECEIPT_GET_ACTION_ID_V1,
  DEPLOYMENT_RECEIPT_LIST_ACTION_ID_V1,
} from '../../deployments/deploymentActionIdsV1.js';
import {
  decodeDeploymentReceiptHistoryPageV1,
  DeploymentEnvironmentGetResultV1Schema,
  DeploymentReceiptGetResultV1Schema,
  DeploymentReceiptListResultV1Schema,
} from '../../deployments/deploymentActionsV1.js';
import type { DeploymentReceiptHeaderV1 } from '../../deployments/deploymentHeadersV1.js';
import { deploymentInProgressStates, deploymentSettledReceiptStateV1 } from '../../deployments/deploymentStateV1.js';
import { SCM_OPERATION_ERROR_CODES, ScmLogListResponseSchema } from '../../scm/index.js';
import { ScmCommitOidSchema } from '../../scm/commitPublication.js';
import { ScmNativeOperationRefusalSchema } from '../../scm/operationError.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { ScmPullRequestGetResponseSchema } from '../../scm/pullRequests.js';
import type { TodoLinkedEvidenceReaderV1 } from '../../todos/todoLinkedTaskV1.js';
import type { ActionId } from '../actionIds.js';
import {
  type ActionApprovalRequestCreatedResult,
  type ActionExecuteFailure,
  type ActionExecuteResult,
} from '../actionExecutionResult.js';

type ExecuteEvidenceAction = (actionId: ActionId, input: unknown, sessionId?: string) => Promise<ActionExecuteResult>;
type EnvironmentAddress = Readonly<{ serverId: string; environmentId: string }>;
export type PullRequestDeploymentEvidenceInputV1 = EnvironmentAddress & Readonly<{
  sessionId: string;
  prRef: { url: string };
  projectSourceId: string;
}>;

type ReceiptResult = ReturnType<typeof DeploymentReceiptGetResultV1Schema.parse>;
type FailureSummary = NonNullable<Extract<ReceiptResult, { ok: true }>['failureSummary']>;
type FailedReceipt = Readonly<{ receipt: DeploymentReceiptHeaderV1; reason: FailureSummary | 'deployment_failed' }>;
type ComparedCommit = Readonly<{ comparedCommitSha: string; comparedCommitKind: 'merge' | 'head' }>;
type EvidenceInterruption = ActionExecuteFailure | ActionApprovalRequestCreatedResult
  | Extract<ReturnType<typeof DeploymentEnvironmentGetResultV1Schema.parse>, { ok: false }>
  | Extract<ReturnType<typeof decodeDeploymentReceiptHistoryPageV1>, { ok: false }>
  | Extract<ReturnType<typeof ScmPullRequestGetResponseSchema.parse>, { success: false }>
  | ReturnType<typeof ScmNativeOperationRefusalSchema.parse>
  | (ReturnType<typeof ScmLogListResponseSchema.parse> & { success: false });

export type PullRequestDeploymentEvidenceV1 =
  | { kind: 'not_deployed' }
  | { kind: 'running'; receipt: DeploymentReceiptHeaderV1 }
  | ({ kind: 'failed' } & FailedReceipt)
  | ({ kind: 'deployed'; receipt: DeploymentReceiptHeaderV1; commitSha: string; relation: 'exact' | 'later';
      newerFailure?: FailedReceipt } & ComparedCommit)
  | ({ kind: 'cannot_compare'; receipt: DeploymentReceiptHeaderV1 } & Partial<ComparedCommit>)
  | EvidenceInterruption;

const invalidOutput = { ok: false, errorCode: 'invalid_action_output', error: 'invalid_action_output' } as const;

async function readAction<T>(
  output: Promise<ActionExecuteResult>,
  schema: { safeParse: (value: unknown) => { success: true; data: T } | { success: false } },
): Promise<{ kind: 'read'; value: T } | { kind: 'interrupted'; value: ActionExecuteFailure | ActionApprovalRequestCreatedResult }> {
  const result = await output;
  if (!result.ok) return { kind: 'interrupted', value: result };
  const approval = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result);
  if (approval.success) return { kind: 'interrupted', value: approval.data };
  const parsed = schema.safeParse(result.result);
  return parsed.success ? { kind: 'read', value: parsed.data } : { kind: 'interrupted', value: invalidOutput };
}

function refuse(code: string): never {
  throw Object.assign(new Error(code), { code });
}

function refuseForTask(result: EvidenceInterruption, fallback: string): never {
  if ('actionErrorCode' in result && typeof result.actionErrorCode === 'string') return refuse(result.actionErrorCode);
  if ('kind' in result && result.kind === 'approval_request_created') return refuse('task_evidence_approval_required');
  return refuse('errorCode' in result && typeof result.errorCode === 'string' ? result.errorCode : fallback);
}

function unwrapForTask<T>(result: Awaited<ReturnType<typeof readAction<T>>>): T {
  if (result.kind === 'read') return result.value;
  return refuseForTask(result.value, 'invalid_action_output');
}

const pullRequestResultSchema = lazyZodSchema(() => z.union([ScmNativeOperationRefusalSchema, ScmPullRequestGetResponseSchema]));
const commitRangeResultSchema = lazyZodSchema(() => z.union([ScmNativeOperationRefusalSchema, ScmLogListResponseSchema]));

function readPullRequest(execute: ExecuteEvidenceAction, { sessionId, prRef, returnedHeadSha }: Parameters<TodoLinkedEvidenceReaderV1['readPullRequest']>[0]) {
  const pin = ScmCommitOidSchema.safeParse(returnedHeadSha).data;
  return readAction(execute('scm.pullRequest.get', {
    sessionId, prReference: { url: prRef.url }, ...(pin === undefined ? {} : { returnedHeadSha: pin }),
  }, sessionId), pullRequestResultSchema);
}

function readReceipt(execute: ExecuteEvidenceAction, address: EnvironmentAddress & { deploymentId: string }) {
  return readAction(execute(DEPLOYMENT_RECEIPT_GET_ACTION_ID_V1, { ...address, projection: 'investigation' }), DeploymentReceiptGetResultV1Schema);
}

function repositoryRevision(receipt: Extract<ReceiptResult, { ok: true }>) {
  const { source, sourceLabel } = receipt.investigation ?? {};
  return source?.kind === 'repository' && sourceLabel?.kind === 'repository'
    ? { projectSourceId: source.projectSourceId, sha: sourceLabel.sha } : null;
}

type CommitComparison = 'equal' | 'forward' | 'diverged' | undefined;
async function compareCommit(execute: ExecuteEvidenceAction, { sessionId, baseOid, headOid }: {
  sessionId: string; baseOid: string; headOid: string;
}): Promise<CommitComparison | EvidenceInterruption> {
  if (baseOid === headOid) return 'equal';
  const reply = await readAction(execute('scm.log.list', {
    revisionRange: { kind: 'revisionRange', baseOid, headOid }, limit: 1,
  }, sessionId), commitRangeResultSchema);
  if (reply.kind === 'interrupted') return reply.value;
  const { value } = reply;
  if ('actionErrorCode' in value) return value;
  if (!value.success) {
    // The Git range owner uses COMMAND_FAILED when an exact endpoint is absent.
    if (value.errorCode === SCM_OPERATION_ERROR_CODES.COMMAND_FAILED) return undefined;
    return { ...value, success: false };
  }
  const range = value.revisionRange;
  if (!range?.historyComplete || range.baseOid !== baseOid || range.headOid !== headOid) return undefined;
  return range.graphRelation === 'equal' ? undefined : range.graphRelation;
}

/** Says whether the Environment's live release contains the pull request, or how the newest attempt to ship it went. */
export async function readPullRequestDeploymentEvidenceV1(
  execute: ExecuteEvidenceAction, input: PullRequestDeploymentEvidenceInputV1,
): Promise<PullRequestDeploymentEvidenceV1> {
  const { serverId, environmentId, projectSourceId, sessionId } = input;
  const address = { serverId, environmentId };
  const environmentRead = await readAction(execute(DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1, address), DeploymentEnvironmentGetResultV1Schema);
  if (environmentRead.kind === 'interrupted') return environmentRead.value;
  const environmentResult = environmentRead.value;
  if (!environmentResult.ok) return environmentResult;
  const { environment, targetLinks } = environmentResult;
  if (environment.projectSourceId !== projectSourceId) return { kind: 'not_deployed' };
  const activeId = targetLinks.find(link => link.id === environment.runtimeTargetLinkId)?.activeDeploymentId;

  // History is newest first. The target link already names the live release, so only the newest attempt is needed.
  const history = await readAction(execute(DEPLOYMENT_RECEIPT_LIST_ACTION_ID_V1, { ...address, attemptsOnly: true, limit: 1 }),
    DeploymentReceiptListResultV1Schema);
  if (history.kind === 'interrupted') return history.value;
  const page = decodeDeploymentReceiptHistoryPageV1(history.value, environmentId);
  if (!page.ok) return page;
  const newest = page.items[0];
  const attempt = newest && newest.operation !== 'teardown'
    && (newest.state === 'failed' || deploymentInProgressStates().includes(newest.state)) ? newest : undefined;
  if (!activeId && !attempt) return { kind: 'not_deployed' };

  const pr = await readPullRequest(execute, input);
  if (pr.kind === 'interrupted') return pr.value;
  const prResult = pr.value;
  if (!prResult.success) return prResult;
  const { pullRequest } = prResult;
  const comparedCommitKind = pullRequest?.state === 'merged' ? 'merge' as const : 'head' as const;
  const oid = ScmCommitOidSchema.safeParse(comparedCommitKind === 'merge' ? pullRequest?.mergeCommitSha : pullRequest?.headSha);
  const compared = oid.success ? { comparedCommitSha: oid.data, comparedCommitKind } : undefined;
  const compareReceipt = async (receipt: Extract<ReceiptResult, { ok: true }>) => {
    const source = receipt.investigation?.source;
    if (source && (source.kind !== 'repository' || source.projectSourceId !== projectSourceId)) return 'diverged';
    const revision = repositoryRevision(receipt);
    return compared && revision
      ? compareCommit(execute, { sessionId, baseOid: compared.comparedCommitSha, headOid: revision.sha }) : undefined;
  };
  const cannotCompare = (receipt: DeploymentReceiptHeaderV1): PullRequestDeploymentEvidenceV1 =>
    ({ kind: 'cannot_compare', receipt, ...(pullRequest ? { comparedCommitKind, ...compared } : {}) });

  const newestRead = attempt ? await readReceipt(execute, { ...address, deploymentId: attempt.id }) : undefined;
  if (newestRead?.kind === 'interrupted') return newestRead.value;
  const newestResult = newestRead?.value;
  if (newestResult && !newestResult.ok) return newestResult;
  const failed = newestResult?.deployment.state === 'failed'
    ? { receipt: newestResult.deployment, reason: newestResult.failureSummary ?? 'deployment_failed' as const } : undefined;

  if (activeId && activeId !== attempt?.id) {
    const live = await readReceipt(execute, { ...address, deploymentId: activeId });
    if (live.kind === 'interrupted') return live.value;
    const liveResult = live.value;
    if (!liveResult.ok) return liveResult;
    const receipt = liveResult.deployment;
    const relation = await compareReceipt(liveResult);
    if (typeof relation === 'object') return relation;
    const revision = repositoryRevision(liveResult);
    if (relation !== 'diverged') {
      if (relation === undefined || !compared || !revision) return cannotCompare(receipt);
      return { kind: 'deployed', receipt, commitSha: revision.sha, ...compared,
        relation: relation === 'equal' ? 'exact' : 'later', ...(failed ? { newerFailure: failed } : {}) };
    }
  }
  if (!newestResult) return { kind: 'not_deployed' };
  // Somebody else's attempt says nothing about this pull request.
  const relation = await compareReceipt(newestResult);
  if (typeof relation === 'object') return relation;
  if (relation === undefined) return cannotCompare(newestResult.deployment);
  if (relation === 'diverged') return { kind: 'not_deployed' };
  return failed ? { kind: 'failed', ...failed } : { kind: 'running', receipt: newestResult.deployment };
}

export function createTodoLinkedEvidenceReaderV1(execute: ExecuteEvidenceAction): TodoLinkedEvidenceReaderV1 {
  return {
    async readPullRequest(input) {
      const result = unwrapForTask(await readPullRequest(execute, input));
      if (!result.success) return refuseForTask(result, 'task_pr_unavailable');
      return result.pullRequest;
    },
    async readDeployment(address) {
      const result = unwrapForTask(await readReceipt(execute, address));
      if (!result.ok) return refuse(result.error);
      const { id, environmentId, operation } = result.deployment;
      const state = deploymentSettledReceiptStateV1(result.deployment.state);
      const revision = repositoryRevision(result);
      if (operation !== 'deploy' || (state !== 'succeeded' && state !== 'failed') || !revision) return null;
      return { deploymentId: id, environmentId, state, ...revision };
    },
    async compareCommit(input) {
      const relation = await compareCommit(execute, input);
      return typeof relation === 'object' ? refuseForTask(relation, 'task_pr_unavailable') : relation;
    },
  };
}

/** Share PR reads and exact commit comparisons within one release, under each building Session. */
export function createDeploymentReleaseVersionEvidenceReaderV1(execute: ExecuteEvidenceAction, releaseSha: string) {
  const evidence = createTodoLinkedEvidenceReaderV1(execute);
  const pullRequests = new Map<string, ReturnType<typeof evidence.readPullRequest>>();
  const comparisons = new Map<string, ReturnType<typeof evidence.compareCommit>>();
  return {
    async read({ sessionId, pullRequestUrl }: { sessionId: string; pullRequestUrl: string }): Promise<CommitComparison> {
      try {
        const pullRequestKey = JSON.stringify([sessionId, pullRequestUrl]);
        let pullRequest = pullRequests.get(pullRequestKey);
        if (!pullRequest) {
          pullRequest = evidence.readPullRequest({ sessionId, prRef: { url: pullRequestUrl } });
          pullRequests.set(pullRequestKey, pullRequest);
        }
        const pr = await pullRequest;
        if (pr?.state !== 'merged' || !pr.mergeCommitSha) return undefined;
        const compareKey = JSON.stringify([sessionId, pr.mergeCommitSha]);
        let comparison = comparisons.get(compareKey);
        if (!comparison) {
          comparison = evidence.compareCommit({ sessionId, baseOid: pr.mergeCommitSha, headOid: releaseSha });
          comparisons.set(compareKey, comparison);
        }
        return await comparison;
      } catch {
        return undefined;
      }
    },
  };
}
