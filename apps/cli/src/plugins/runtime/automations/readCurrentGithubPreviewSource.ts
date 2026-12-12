import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { AutomationEventAdmitDefinitionSelectorV1Schema, type AutomationEventAdmitDefinitionSelectorV1 } from '@happier-dev/protocol/automations/automationActionSpecsV1';
import type { ScmHostingPullRequestLifecycleV1 } from '@happier-dev/protocol/scm/pullRequestLifecycleV1';
import { arePluginMachineMaterializationRefsEqual } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import { GITHUB_BROKER_WATCHER_V1 } from '@happier-dev/protocol/providers/brokerRouteGrantV1';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readRequesterAccountActionTransportContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import type { StoredCredentials } from '@/persistence';
import { logger } from '@/ui/logger';
import { projectActionActivationFailure, readActionActivationFailure } from '../invocation/actions/executeContributedAction';
import {
  acquireExecutableAuthoritativePluginRuntimeRegistryLease,
  PluginDaemonRuntimeUnavailableError,
} from '../reload/runtimeLease';
import type { PluginRuntimeRegistryLease } from '../reload/controller';
import {
  AutomationEventStoredDefinitionsConflictError,
  createAutomationEventStoredDefinitionsHttpTransportV1,
  readAutomationEventPreviewEnrollmentForHost,
} from './automationEventAdoptedDefinitionSetHost';

const refuse = (code: string): never => {
  throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code });
};

/** The finite host keeps the original requester and the installed Source publisher separate. */
export async function readCurrentGithubPreviewSourceForHost(input: Readonly<{
  credentials: StoredCredentials;
  serverHttpBaseUrl: string;
  templateRef: Readonly<{ serverId: string; environmentId: string }>;
  enrollment?: AutomationEventAdmitDefinitionSelectorV1;
  pullRequest: Readonly<{ id: string; number: number }>;
  context?: ActionExecutorContext;
  acquirePluginRuntimeRegistryLease?: () => Promise<PluginRuntimeRegistryLease>;
  signal?: AbortSignal;
}>): Promise<Readonly<{
  enrollment: AutomationEventAdmitDefinitionSelectorV1;
  current: ScmHostingPullRequestLifecycleV1 | null;
}>> {
  const authorization = input.context?.externalActionExecutionAuthorization;
  const requester = readRequesterAccountActionTransportContext(authorization);
  if (authorization && !requester) return refuse('credential_scope_denied');
  const signal = input.signal ?? input.context?.signal ?? new AbortController().signal;
  const context = { ...input.context, signal };
  const requesterOperation = authorization ? { authorizationToken: authorization.token, requestId: authorization.binding.requestId } : undefined;
  return await runWithServerHttpBaseUrl(requester?.serverHttpBaseUrl ?? input.serverHttpBaseUrl, async () => {
    const lease = await (input.acquirePluginRuntimeRegistryLease?.()
      ?? acquireExecutableAuthoritativePluginRuntimeRegistryLease({ signal })).catch(error => {
      if (error instanceof PluginDaemonRuntimeUnavailableError) return refuse(error.code);
      throw error;
    });
    try {
      const { service, attemptActionId, backgroundServiceId } = GITHUB_BROKER_WATCHER_V1;
      const pluginId = service.pluginId;
      await lease.registry.activateContributionsOnDemand([{ pluginId, family: 'actions', localId: attemptActionId }]);
      signal.throwIfAborted();
      const activation = readActionActivationFailure(lease.registry, pluginId, attemptActionId);
      if (activation) {
        const failure = projectActionActivationFailure(activation);
        throw createActionExecuteFailureError({ ...failure, details: failure.data });
      }
      const readMaterialization = lease.resolveCurrentPluginMaterializationRef ?? lease.registry.resolveCurrentPluginMaterializationRef;
      const materialization = readMaterialization?.(pluginId);
      const occurrenceId = lease.registry.readPluginOccurrenceId(pluginId);
      const sourceCustody = lease.registry.readPluginSourceCustody?.(pluginId);
      if (!materialization) return refuse('caller_materialization_not_current');
      if (!occurrenceId || !sourceCustody) return refuse('plugin_action_generation_retired');
      const caller = { pluginId, contributionLocalId: backgroundServiceId, materialization, occurrenceId, sourceCustody,
        ...(requesterOperation ? { requesterOperation } : {}) };
      const transport = createAutomationEventStoredDefinitionsHttpTransportV1({
        credentials: input.credentials, requesterOperation,
        revalidateCaller: async candidate => {
          const current = readMaterialization?.(candidate.pluginId);
          if (!current || !arePluginMachineMaterializationRefsEqual(current, candidate.materialization)
            || candidate.occurrenceId !== occurrenceId
            || !lease.registry.isPluginOccurrenceCurrent(candidate.pluginId, occurrenceId)) return false;
          if (requester && !await requester.isCurrent()) {
            signal.throwIfAborted();
            return refuse('credential_scope_denied');
          }
          return true;
        },
      });
      const definition = await readAutomationEventPreviewEnrollmentForHost({ caller, transport,
        credentials: requester?.credentials ?? input.credentials, templateRef: input.templateRef, enrollment: input.enrollment, signal });
      const enrollment = AutomationEventAdmitDefinitionSelectorV1Schema.parse({
        automationId: definition.automationId, triggerId: definition.triggerId,
        triggerRevision: definition.triggerRevision, sourceSelectorId: definition.sourceSelectorId,
      });
      const current = await lease.registry.targetActionInvocations.readCurrentGithubPreviewSource({ caller, definition,
        previewEnvironmentId: input.templateRef.environmentId, pullRequest: input.pullRequest, context, signal });
      return { enrollment, current };
    } catch (error) {
      if (error instanceof AutomationEventStoredDefinitionsConflictError) return refuse(error.code);
      throw error;
    } finally {
      await lease.release().catch(() => logger.debug('Could not release the finite Preview Source runtime lease'));
    }
  });
}
