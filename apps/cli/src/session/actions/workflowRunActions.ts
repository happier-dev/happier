import { randomBytes as nodeRandomBytes } from 'node:crypto';
import { createWorkflowAccountRunActionOwner } from '@happier-dev/protocol/actions/executor/workflowRunActions';
import type { ActionExecutorContext, WorkflowAccountRunActionDeps } from '@happier-dev/protocol';

import { resolveCanonicalAbsolutePath } from '@/utils/path/expandHomeDirPath';
import { selectHostRequesterExecutionIdentity } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import type { WorkflowApprovedOperationNativeAccountV1 } from '@happier-dev/protocol/actions/executor/workflowRunActions';
import {
  confirmSessionWorkflowWorkCapacityV1,
  requestSessionWorkflowWorkCapacityV1,
} from '@happier-dev/protocol/sessions/work/workCapacityV1';
import { editLiveWorkflowWorkCapacityShare } from '@/daemon/workflows/production';
import { matchesWorkflowChangedPaths } from '@/daemon/workflows/deploymentPushFilter';

/** CLI path and randomness effects for the shared admission owner. */
export function createWorkflowRunActionOwner(deps: Omit<WorkflowAccountRunActionDeps,
  'normalizeAbsolutePath' | 'randomBytes'> & Readonly<{
    randomBytes?: (length: number) => Uint8Array;
    nativeAccount?: WorkflowApprovedOperationNativeAccountV1;
    serverIdentityId?: string;
    hostExecutionTarget?: Readonly<{ machineId: string; installationId: string }>;
    canLiftWorkCapacityShare?: (input: Readonly<{ accountId: string; originSessionId: string; context: ActionExecutorContext }>) => Promise<boolean>;
    updateWorkCapacityMetadata?: (input: Readonly<{ accountId: string; originSessionId: string; context: ActionExecutorContext;
      update: (metadata: Record<string, unknown>) => Record<string, unknown>;
    }>) => Promise<boolean>;
  }>): ReturnType<typeof createWorkflowAccountRunActionOwner> {
  const { nativeAccount, serverIdentityId, hostExecutionTarget, canLiftWorkCapacityShare, updateWorkCapacityMetadata, ...ownerDeps } = deps;
  return createWorkflowAccountRunActionOwner({
    ...ownerDeps,
    editWorkCapacityShare: async ({ context, accountId, runId, originSessionId, workCapacityShare }) => {
      const serverId = serverIdentityId ?? context.serverIdentityId ?? context.serverId;
      if (!serverId) throw Object.assign(new Error('target_unavailable'), { code: 'target_unavailable' });
      const edit = { runId, workCapacityShare };
      const result = await editLiveWorkflowWorkCapacityShare({ serverId, accountId, runId, originSessionId }, workCapacityShare,
        canLiftWorkCapacityShare && (() => canLiftWorkCapacityShare({ accountId, originSessionId, context })),
        updateWorkCapacityMetadata && workCapacityShare !== null
          ? async () => {
              const staged = await updateWorkCapacityMetadata({ accountId, originSessionId, context,
                update: metadata => requestSessionWorkflowWorkCapacityV1(metadata, { runId, workCapacityShare }),
              });
              if (!staged) throw Object.assign(new Error('target_unavailable'), { code: 'target_unavailable', effectAttempted: false });
            }
          : undefined);
      try {
        await updateWorkCapacityMetadata?.({ accountId, originSessionId, context,
          update: metadata => confirmSessionWorkflowWorkCapacityV1(metadata, edit),
        });
      } catch {
        // The Run already retained its share. Leave the lead's pending request for Try again.
      }
      return result;
    },
    matchesChangedPaths: matchesWorkflowChangedPaths,
    resolveSubjectServerId: async () => serverIdentityId ?? null,
    resolveLocalAuthenticatedStarter: async context => {
      if (!nativeAccount || !serverIdentityId || !hostExecutionTarget
        || context.externalActionExecutionAuthorization
        || context.serverId !== nativeAccount.serverId || context.runtimeAccountId !== nativeAccount.accountId) return undefined;
      const identity = selectHostRequesterExecutionIdentity({ actionContext: context,
        hostHomeServerIdentityId: serverIdentityId, hostCustodianAccountId: nativeAccount.accountId,
        hostExecutionTarget });
      if (identity.kind !== 'owner_person' || !await nativeAccount.isCurrent()) return undefined;
      const requestRef = context.actionRequestId?.trim();
      return requestRef ? { requestRef, requester: {
        serverId: identity.requester.serverId, accountId: identity.requester.accountId,
      } } : undefined;
    },
    randomBytes: deps.randomBytes ?? ((length) => nodeRandomBytes(length)),
    normalizeAbsolutePath: (directory) => resolveCanonicalAbsolutePath(directory)?.path ?? null,
  });
}
