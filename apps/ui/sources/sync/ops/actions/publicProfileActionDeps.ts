import { bindPublicProfileActionPorts, type PublicProfileActionPorts } from '@happier-dev/protocol/actions/executor/publicProfileActions';
import { ScmHostingRepositoryGetResponseV1Schema, type ScmHostingRepositoryGetRequestV1 } from '@happier-dev/protocol/scm/repositoryClone';
import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { LazyActionAccountContext } from './actionAccountContext';
import type { UsageActionPorts } from '@happier-dev/protocol/actions/executor/usageActions';
import { buildPublicProfileSnapshot } from '@happier-dev/protocol/account/publicProfileSnapshot';
import { readProjectSourceAddressMachines } from '@/components/projects/sources/projectSourceAddressMachines';
import { selectProjectSourceMachine } from '@/components/projects/sources/resolveProjectSourceAddress';
import { throwIfAborted } from '@/utils/runtime/abortSignals';

/** Account custody and the incumbent SCM/Usage ports are the UI's only responsibilities. */
export function createUiPublicProfileActionPorts(account: LazyActionAccountContext,
  homeDomainAction: NonNullable<ActionExecutorDeps['homeDomainAction']>, usage: UsageActionPorts,
  executeScmAction: (actionId: 'scm.hostingRepository.get', input: ScmHostingRepositoryGetRequestV1,
    context: ActionExecutorContext) => Promise<ActionExecuteResult>): PublicProfileActionPorts {
  return bindPublicProfileActionPorts({ homeDomainAction, usage, buildSnapshot: buildPublicProfileSnapshot,
    assertCurrent: context => { throwIfAborted(context.signal); account.assertCurrent(); },
    resolveRepositoryContext: context => {
      const machineId = context.externalActionTarget?.kind === 'machine'
        ? context.externalActionTarget.machineId
        : context.defaultSessionMachineId ?? selectProjectSourceMachine(account.accountOnlyLifetime.scope,
          readProjectSourceAddressMachines(account.serverId))?.id;
      return machineId ? { ...context, serverId: account.serverId, externalActionTarget: { kind: 'machine', machineId } } : null;
    },
    getRepository: async (selector, context) => {
      const execution = await executeScmAction('scm.hostingRepository.get', { selector }, context);
      account.assertCurrent();
      throwIfAborted(context.signal);
      if (!execution.ok) return execution;
      const parsed = ScmHostingRepositoryGetResponseV1Schema.safeParse(execution.result);
      return parsed.success ? parsed.data : { success: false, kind: 'failed', code: 'repository_unavailable' };
    },
  });
}
