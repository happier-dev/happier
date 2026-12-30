import type { StoredCredentials } from '@/persistence';
import { createCliApprovalsArtifactStore } from '@/session/actions/approvals/artifactStore';
import { getSharedBlockingApprovalCoordinator } from '@happier-dev/protocol/actions/blockingApprovalCoordinator';
import { StoredApprovalRequestSchema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { createCliReviewCommentActionExecutorFromCredentials } from '@/agent/reviews/comments/executor';
import type { ReviewCommentCreateBatchExecutorV1 } from '@happier-dev/protocol/reviews/comments/transport';
import { createReviewRecordPortV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { createAcknowledgedAccountArtifactTransport, createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';

import type { ExecutionRunRpcApprovalDeps } from './dispatchExecutionRunRpcAction';
import { observeAccountChanges } from '@/api/observeAccountChanges';
import { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';

export function createExecutionRunRpcApprovalDeps(params: Readonly<{
  readCredentials: () => Promise<StoredCredentials | null>;
  isApprovalExecutionOriginCurrent?: ExecutionRunRpcApprovalDeps['isApprovalExecutionOriginCurrent'];
}>): ExecutionRunRpcApprovalDeps {
  const coordinator = getSharedBlockingApprovalCoordinator();

  const resolveStore = async () => {
    const credentials = await params.readCredentials();
    if (!credentials) throw new Error('approval_credentials_unavailable');
    return createCliApprovalsArtifactStore({ credentials });
  };
  const reviewRecords = createReviewRecordPortV1({
    read: async (...args) => (await resolveReviewTransport()).read(...args),
    create: async input => (await resolveReviewTransport()).create(input),
    update: async input => (await resolveReviewTransport()).update(input),
    withUpdate: async (...args) => (await resolveReviewTransport()).withUpdate(...args),
  });
  async function resolveReviewTransport() {
    const credentials = await params.readCredentials();
    if (!credentials) throw Object.assign(new Error('Artifact content is unavailable'), { code: 'artifact_content_unavailable' });
    const store = createCredentialedAccountArtifactStore(credentials);
    return { ...createAcknowledgedAccountArtifactTransport(store), withUpdate: store.withUpdate };
  }
  async function resolveReviewCommentExecutor() {
    const credentials = await params.readCredentials();
    if (!credentials) throw new Error('review_comment_credentials_unavailable');
    return createCliReviewCommentActionExecutorFromCredentials({ credentials });
  }

  return {
    reviewRecords: () => reviewRecords,
    ...(params.isApprovalExecutionOriginCurrent
      ? { isApprovalExecutionOriginCurrent: params.isApprovalExecutionOriginCurrent }
      : {}),
    reviewCommentAction: Object.assign(async ({ actionId, input, reviewCommentPrincipal, checkedFinding, signal }: Parameters<NonNullable<ExecutionRunRpcApprovalDeps['reviewCommentAction']>>[0]) => {
      const execute = await resolveReviewCommentExecutor();
      return await execute(actionId, input, {
        ...(reviewCommentPrincipal ? { principal: reviewCommentPrincipal } : {}),
        ...(checkedFinding ? { checkedFinding } : {}),
        ...(signal ? { signal } : {}),
      });
    }, { createBatch: async (...[items, options]: Parameters<ReviewCommentCreateBatchExecutorV1>) =>
      (await resolveReviewCommentExecutor()).createBatch!(items, options),
    }),
    approvalsList: async (args) => {
      const store = await resolveStore();
      return await store.approvalsList(args);
    },
    approvalsCreate: async (args) => {
      const store = await resolveStore();
      const result = await store.approvalsCreate(args);
      coordinator.notifyApprovalUpdated({
        artifactId: result.artifactId,
        request: result.request ?? args.request,
      });
      return result;
    },
    approvalsGet: async (args) => {
      const store = await resolveStore();
      return await store.approvalsGet(args);
    },
    approvalsUpdate: async (args) => {
      const store = await resolveStore();
      const result = await store.approvalsUpdate(args);
      if (result.ok) {
        coordinator.notifyApprovalUpdated({
          artifactId: args.artifactId,
          request: args.request,
        });
      }
      return result;
    },
    approvalsResolveBlockingDecision: async (args) =>
      await coordinator.resolveBlockingDecision({
        artifactId: args.artifactId,
        request: args.request,
        decision: args.decision,
        decisionAuthority: args.decisionAuthority,
      }),
    approvalsWaitForDecision: async (args) => {
      const credentials = await params.readCredentials();
      if (!credentials) throw new Error('approval_credentials_unavailable');
      const store = createCliApprovalsArtifactStore({ credentials });
      const serverUrl = resolveServerHttpBaseUrl();
      const result = await coordinator.waitForDecision({
        artifactId: args.artifactId,
        request: args.request,
        serverId: args.serverId,
        signal: args.signal,
        subscribeChanges: (onChange, onError) => observeAccountChanges({
          token: credentials.token,
          serverUrl,
          entityId: args.artifactId,
        }, { onChange, onError }),
        readRequest: async () => {
          return await runWithServerHttpBaseUrl(serverUrl, () => store.approvalsGet({
            artifactId: args.artifactId,
            serverId: args.serverId ?? null,
          }));
        },
      });
      return { ...result, request: StoredApprovalRequestSchema.parse(result.request) };
    },
  };
}
