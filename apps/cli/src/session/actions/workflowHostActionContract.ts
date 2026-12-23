import { randomUUID } from 'node:crypto';
import type { ActionExecuteResult } from '@happier-dev/protocol';
import { freezeWorkflowActionContractV1, readCompleteActionSpecV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';

import { dispatchOriginalAccountAction } from '@/api/externalActionExecutionAuthorization';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { CliActionDepsParams } from './cliActionDeps/types';
import type { WorkflowMaterializationHostDeps } from './workflowMaterializationHost';

type ReadHostActionContract = NonNullable<WorkflowMaterializationHostDeps['readHostActionContract']>;
type ReadActionSpecPage = (
  input: Parameters<Parameters<typeof readCompleteActionSpecV1>[0]['read']>[0],
) => Promise<ActionExecuteResult>;
type CompleteActionSpec = Awaited<ReturnType<typeof readCompleteActionSpecV1>>;
/** One installed contract, with every schema page answered by the same admitted runtime. */
export type ReadLocalWorkflowActionSpec = (
  actionId: string,
  target: Parameters<ReadHostActionContract>[1],
  complete: (readPage: ReadActionSpecPage) => Promise<CompleteActionSpec>,
) => Promise<{ ok: true; result: CompleteActionSpec } | Extract<ActionExecuteResult, { ok: false }> | null>;

/** Native contracts come from the exact installed host, using Home for remote delivery. */
export function createWorkflowHostActionContractReader(
  params: CliActionDepsParams & { credentials: NonNullable<CliActionDepsParams['credentials']> },
  readLocalActionSpec: ReadLocalWorkflowActionSpec,
): ReadHostActionContract {
  const serverHttpBaseUrl = params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl();
  return async (actionId, target) => {
    const disabledContract = new Error('action_disabled');
    // The host already decided availability; absence is the materializer's
    // typed unavailable contract, while all other failures still propagate.
    const refuse = (failure: Extract<ActionExecuteResult, { ok: false }>): never => {
      if (failure.errorCode === 'action_disabled') throw disabledContract;
      throw createActionExecuteFailureError(failure);
    };
    const complete = (readPage: ReadActionSpecPage) => readCompleteActionSpecV1({ actionId,
      ...(target.signal ? { signal: target.signal } : {}),
      read: async input => {
        const result = await readPage(input);
        return result.ok ? result.result : refuse(result);
      },
    });
    try {
      const local = await readLocalActionSpec(actionId, target, complete);
      const action = local ? local.ok ? local.result : refuse(local)
        : await complete(input => dispatchOriginalAccountAction({
          actionId: 'action.spec.get', input, requestId: randomUUID(), credentials: params.credentials,
          serverHttpBaseUrl, serverIdentityId: params.serverIdentityId, authority: 'account_automation',
          target: { kind: 'machine', machineId: target.machineId,
            project: { machineId: target.machineId, directory: target.directory } },
          ...(params.isCredentialCurrent ? { isCurrent: params.isCredentialCurrent } : {}),
          ...(target.signal ? { signal: target.signal } : {}),
        }));
      if (action.executionPlacement === 'account') {
        if (action.automation?.workflowStep !== true) return null;
        return freezeWorkflowActionContractV1({ ...action, outputSchema: action.outputSchema ?? {} });
      }
      return freezeWorkflowActionContractV1(action);
    } catch (error) {
      target.signal?.throwIfAborted();
      if (error === disabledContract) return null;
      throw error;
    }
  };
}
