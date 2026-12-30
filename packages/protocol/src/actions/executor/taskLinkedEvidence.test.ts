import { describe, expect, it } from 'vitest';

import {
  DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1,
  DEPLOYMENT_RECEIPT_GET_ACTION_ID_V1,
  DEPLOYMENT_RECEIPT_LIST_ACTION_ID_V1,
} from '../../deployments/deploymentActionIdsV1.js';
import {
  DeploymentEnvironmentGetResultV1Schema,
  DeploymentReceiptGetResultV1Schema,
  DeploymentReceiptListResultV1Schema,
} from '../../deployments/deploymentActionsV1.js';
import { ScmLogListResponseSchema } from '../../scm/index.js';
import { ScmNativeOperationRefusalSchema } from '../../scm/operationError.js';
import { ScmPullRequestGetResponseSchema } from '../../scm/pullRequests.js';
import { createDeploymentEnvironmentHeaderV1, createDeploymentReceiptHeaderV1 } from '../../testing/deploymentHeaderFixturesV1.js';
import type { ActionId } from '../actionIds.js';
import type { ActionExecuteResult } from '../actionExecutionResult.js';
import { readPullRequestDeploymentEvidenceV1 } from './taskLinkedEvidence.js';

const mergeSha = 'a'.repeat(40);
const headSha = 'b'.repeat(40);
const laterSha = 'c'.repeat(40);
const input = {
  serverId: 'home', environmentId: 'environment-staging', projectSourceId: 'source-app',
  sessionId: 'builder', prRef: { url: 'https://forge.example.test/group/app/pull/42' },
};
const old = createDeploymentReceiptHeaderV1();
const newer = createDeploymentReceiptHeaderV1({ id: 'release-b', requestedAtMs: 2000, startedAtMs: 2001, settledAtMs: 2002 });
const failed = { ...newer, state: 'failed' } as const;
const rollback = { ...newer, operation: 'rollback', rollbackOfDeploymentId: old.id } as const;
const running = createDeploymentReceiptHeaderV1({ state: 'running', settledAtMs: undefined });
const reason = { phase: 'build', code: 'build_rejected' };
type Receipt = typeof old;

function fixture(options: {
  /** Newest first, as Home lists them. */
  receipts: Receipt[];
  serving?: Receipt;
  sha?: string;
  shas?: Record<string, string>;
  sourceId?: string;
  contentGone?: boolean;
  prState?: 'open' | 'merged';
  relation?: 'forward' | 'diverged' | 'shallow' | 'missing';
  refusal?: unknown;
  logRefusal?: ReturnType<typeof ScmNativeOperationRefusalSchema.parse>;
}) {
  const compared = options.prState === 'open' ? headSha : mergeSha;
  const shaOf = (id: string) => options.shas?.[id] ?? options.sha ?? mergeSha;
  return (actionId: ActionId, args: unknown, sessionId?: string): Promise<ActionExecuteResult> => {
    const ok = (result: unknown) => Promise.resolve({ ok: true as const, result });
    switch (actionId) {
      case DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1:
        return ok(DeploymentEnvironmentGetResultV1Schema.parse(options.refusal ?? {
          ok: true, environment: createDeploymentEnvironmentHeaderV1(),
          targetLinks: [{
            v: 1, id: 'target-link', environmentId: input.environmentId, revision: 1, role: 'runtime',
            source: { kind: 'host', id: 'ownServer' }, targetKind: 'ownServer',
            state: options.serving ? 'deployed' : 'configured', activeDeploymentId: options.serving?.id,
            machines: [], members: [], createdByAccountId: 'owner', createdAtMs: 1, updatedAtMs: 1,
            contentArtifactId: 'target-artifact', contentHeaderVersion: 1, contentBodyVersion: 1,
          }],
        }));
      case DEPLOYMENT_RECEIPT_LIST_ACTION_ID_V1: {
        const { limit } = args as { limit: number };
        return ok(DeploymentReceiptListResultV1Schema.parse({
          ok: true, items: options.receipts.slice(0, limit), nextCursor: options.receipts.length > limit ? 'next' : null,
        }));
      }
      case DEPLOYMENT_RECEIPT_GET_ACTION_ID_V1: {
        const receipt = options.receipts.find(row => row.id === (args as { deploymentId: string }).deploymentId);
        return ok(DeploymentReceiptGetResultV1Schema.parse({
          ok: true, deployment: receipt,
          ...(options.contentGone ? {} : { investigation: {
            source: { kind: 'repository', projectSourceId: options.sourceId ?? input.projectSourceId, sourceRevision: 1, sha: shaOf(receipt!.id) },
            sourceLabel: { kind: 'repository', sha: shaOf(receipt!.id) },
          } }),
          ...(receipt?.state === 'failed' ? { failureSummary: reason } : {}),
        }));
      }
      case 'scm.pullRequest.get':
        return ok(ScmPullRequestGetResponseSchema.parse({
          success: true, pullRequest: {
            provider: { id: 'forge', kind: 'github', displayName: 'Forge', baseUrl: 'https://forge.example.test' }, title: 'Address rounding', url: input.prRef.url, state: options.prState ?? 'merged',
            baseBranch: 'main', headBranch: 'fix/rounding', mergeCommitSha: options.prState === 'open' ? undefined : mergeSha, headSha,
          },
        }));
      case 'scm.log.list': {
        expect(sessionId).toBe(input.sessionId);
        const { headOid } = (args as { revisionRange: { headOid: string } }).revisionRange;
        expect(args).toEqual({ limit: 1, revisionRange: { kind: 'revisionRange', baseOid: compared, headOid } });
        if (options.logRefusal) return ok(options.logRefusal);
        return ok(ScmLogListResponseSchema.parse(options.relation === 'missing'
          ? { success: false, errorCode: 'COMMAND_FAILED' }
          : { success: true, revisionRange: { kind: 'revisionRange', baseOid: compared, headOid,
            historyComplete: options.relation !== 'shallow', graphRelation: options.relation === 'shallow' ? undefined : options.relation } }));
      }
      default:
        throw new Error(`Unexpected action ${actionId}`);
    }
  };
}

describe('pull request deployment evidence', () => {
  it('reads the live release behind a newer attempt and carries the newer failure alongside it', async () => {
    const read = fixture({ receipts: [failed, old], serving: old, sha: laterSha, relation: 'forward' });
    await expect(readPullRequestDeploymentEvidenceV1(read, input)).resolves.toMatchObject({
      kind: 'deployed', receipt: { id: old.id }, commitSha: laterSha,
      comparedCommitSha: mergeSha, comparedCommitKind: 'merge', relation: 'later',
      newerFailure: { receipt: { id: failed.id }, reason },
    });
  });

  it.each([
    { name: 'a rollback', serving: rollback },
    { name: 'a newer deployment of another branch', serving: newer },
  ])('says not deployed once $name serves a release without the commit', async ({ serving }) => {
    const read = fixture({ receipts: [serving, old], serving, shas: { [serving.id]: laterSha }, relation: 'diverged' });
    await expect(readPullRequestDeploymentEvidenceV1(read, input)).resolves.toEqual({ kind: 'not_deployed' });
  });

  it('stays deployed when a rollback serves a release that contains the commit', async () => {
    const read = fixture({ receipts: [rollback, old], serving: rollback });
    await expect(readPullRequestDeploymentEvidenceV1(read, input)).resolves.toMatchObject({
      kind: 'deployed', receipt: { id: rollback.id }, commitSha: mergeSha, relation: 'exact',
    });
  });

  it.each([failed, { ...newer, state: 'running', settledAtMs: undefined } as const])('does not blame the pull request for another branch\'s $state attempt', async attempt => {
    for (const serving of [undefined, old]) {
      const read = fixture({ receipts: [attempt, old], serving, sha: laterSha, relation: 'diverged' });
      await expect(readPullRequestDeploymentEvidenceV1(read, input)).resolves.toEqual({ kind: 'not_deployed' });
    }
  });

  it('says it cannot compare when the live receipt no longer has its content', async () => {
    const read = fixture({ receipts: [old], serving: old, contentGone: true });
    await expect(readPullRequestDeploymentEvidenceV1(read, input)).resolves.toMatchObject({ kind: 'cannot_compare', receipt: { id: old.id } });
  });

  it('identifies an unmerged head as the exact deployed commit', async () => {
    const read = fixture({ receipts: [old], serving: old, sha: headSha, prState: 'open' });
    await expect(readPullRequestDeploymentEvidenceV1(read, input)).resolves.toMatchObject({
      kind: 'deployed', comparedCommitSha: headSha, comparedCommitKind: 'head', commitSha: headSha, relation: 'exact',
    });
  });

  it.each(['missing', 'shallow'] as const)('leaves %s history unconfirmed', async relation => {
    const read = fixture({ receipts: [old], serving: old, sha: laterSha, relation });
    await expect(readPullRequestDeploymentEvidenceV1(read, input)).resolves.toMatchObject({
      kind: 'cannot_compare', receipt: { id: old.id }, comparedCommitSha: mergeSha,
    });
  });

  it('does not infer deployment from the same commit in a different Project source', async () => {
    const read = fixture({ receipts: [old], serving: old, sourceId: 'another-source' });
    await expect(readPullRequestDeploymentEvidenceV1(read, input)).resolves.toMatchObject({ kind: 'not_deployed' });
  });

  it.each([
    { receipt: running, outcome: { kind: 'running' } },
    { receipt: failed, outcome: { kind: 'failed', reason } },
  ])('returns an unsettled or failed attempt with its receipt', async ({ receipt, outcome }) => {
    const read = fixture({ receipts: [receipt] });
    await expect(readPullRequestDeploymentEvidenceV1(read, input)).resolves.toMatchObject({ ...outcome, receipt: { id: receipt.id } });
  });

  it('preserves a native Git admission refusal during ancestry comparison', async () => {
    const logRefusal = ScmNativeOperationRefusalSchema.parse({
      success: false, errorCode: 'BACKEND_UNAVAILABLE', actionErrorCode: 'agent_isolation_unavailable',
      effectAttempted: false,
    });
    const read = fixture({ receipts: [newer], serving: newer, sha: laterSha, logRefusal });
    await expect(readPullRequestDeploymentEvidenceV1(read, input)).resolves.toEqual(logRefusal);
  });

  it('passes through the Environment owner refusal and the executor approval result', async () => {
    const refusal = DeploymentEnvironmentGetResultV1Schema.parse({ ok: false, error: 'deployment_access_denied' });
    const read = fixture({ receipts: [], refusal });
    await expect(readPullRequestDeploymentEvidenceV1(read, input)).resolves.toEqual(refusal);
    const approval = { kind: 'approval_request_created', artifactId: 'ask', actionId: DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1 };
    await expect(readPullRequestDeploymentEvidenceV1(async () => ({ ok: true, result: approval }), input)).resolves.toEqual(approval);
  });
});
