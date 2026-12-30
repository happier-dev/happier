import { DEPLOYMENT_RECEIPT_GET_ACTION_ID_V1 } from '../../deployments/deploymentActionIdsV1.js';
import { DeploymentReceiptGetResultV1Schema } from '../../deployments/deploymentActionsV1.js';
import { deploymentSettledReceiptStateV1 } from '../../deployments/deploymentStateV1.js';
import { ScmLogListResponseSchema } from '../../scm/index.js';
import { ScmPullRequestGetResponseSchema } from '../../scm/pullRequests.js';
import type { TodoLinkedEvidenceReaderV1 } from '../../todos/todoLinkedTaskV1.js';
import type { ActionId } from '../actionIds.js';
import { ActionApprovalRequestCreatedResultSchema, type ActionExecuteResult } from '../actionExecutionResult.js';

function refuse(code: string): never {
  throw Object.assign(new Error(code), { code });
}

function unwrap(result: ActionExecuteResult): unknown {
  if (!result.ok) return refuse(result.errorCode);
  if (ActionApprovalRequestCreatedResultSchema.safeParse(result.result).success) {
    return refuse('task_evidence_approval_required');
  }
  return result.result;
}

export function createTodoLinkedEvidenceReaderV1(
  execute: (actionId: ActionId, input: unknown, sessionId?: string) => Promise<ActionExecuteResult>,
): TodoLinkedEvidenceReaderV1 {
  return {
    async readPullRequest({ sessionId, prRef }) {
      const output = unwrap(await execute('scm.pullRequest.get', { sessionId, prReference: { url: prRef.url } }));
      const parsed = ScmPullRequestGetResponseSchema.safeParse(output);
      if (!parsed.success) return refuse('invalid_action_output');
      if (!parsed.data.success) return refuse(parsed.data.errorCode ?? 'task_pr_unavailable');
      return parsed.data.pullRequest;
    },
    async readDeployment(address) {
      const output = unwrap(await execute(DEPLOYMENT_RECEIPT_GET_ACTION_ID_V1, { ...address, projection: 'investigation' }));
      const parsed = DeploymentReceiptGetResultV1Schema.safeParse(output);
      if (!parsed.success) return refuse('invalid_action_output');
      if (!parsed.data.ok) return refuse(parsed.data.error);
      const { deployment, investigation } = parsed.data;
      const source = investigation?.source;
      const sourceLabel = investigation?.sourceLabel;
      const { id, environmentId, operation } = deployment;
      const state = deploymentSettledReceiptStateV1(deployment.state);
      if (operation !== 'deploy' || (state !== 'succeeded' && state !== 'failed')
        || source?.kind !== 'repository' || sourceLabel?.kind !== 'repository') return null;
      return { deploymentId: id, environmentId, projectSourceId: source.projectSourceId, state, sha: sourceLabel.sha };
    },
    async readCommitRange({ sessionId, baseOid, headOid }) {
      const output = await execute('scm.log.list', {
        revisionRange: { kind: 'revisionRange', baseOid, headOid }, limit: 1,
      }, sessionId);
      if (!output.ok) return undefined;
      const parsed = ScmLogListResponseSchema.safeParse(output.result);
      const range = parsed.success && parsed.data.success ? parsed.data.revisionRange : undefined;
      if (!range?.historyComplete || range.baseOid !== baseOid || range.headOid !== headOid) return undefined;
      return range.graphRelation === 'equal' ? undefined : range.graphRelation;
    },
  };
}
