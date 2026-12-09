import { DeploymentPublishPrepareInputV1Schema, DeploymentPublishPrepareResultV1Schema } from '@happier-dev/protocol/deployments/deploymentPublishPreparationV1';
import type { DeploymentPublishPrepareInputV1, DeploymentPublishPrepareResultV1, DeploymentTemplateV1, ActionExecutorContext } from '@happier-dev/protocol';
import { isActionExecuteFailure, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { ProjectSourceV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { OWN_SERVER_DEPLOYMENT_TARGET_V1, resolveDeploymentCreationDefaultsV1, resolvePublishTargetRecommendation } from '@happier-dev/deployments';
import type { DeploymentCreationDefaultInputsForHost } from '@/deployments/readCreationDefaultsForHost';
import { projectDeploymentFailure } from '@/deployments/deploymentFailure';
import { projectDeploymentConfigurePreflightV1 } from '@happier-dev/protocol/deployments/deploymentPublishPreparationV1';

const failure = (errorCode: string): ActionExecuteFailure => ({ ok: false, errorCode, error: errorCode });

/** The catalog entry shares P45 selection and P40 defaults; it cannot create an effect operand. */
export function createPublishCatalogPreparation(host: Readonly<{
  readSelection(input: DeploymentPublishPrepareInputV1, context: ActionExecutorContext): Promise<Readonly<{
    source?: ProjectSourceV1;
    newProject?: DeploymentPublishPrepareInputV1['newProject'];
    template: DeploymentTemplateV1;
    defaultInputs: DeploymentCreationDefaultInputsForHost;
  }>>;
}>) {
  return async (raw: DeploymentPublishPrepareInputV1, context: ActionExecutorContext): Promise<DeploymentPublishPrepareResultV1 | ActionExecuteFailure> => {
    try {
      const input = DeploymentPublishPrepareInputV1Schema.parse(raw);
      const selected = await host.readSelection(input, context);
      if (input.newProject ? !sameStrictJsonValue(input.newProject, selected.newProject)
        : selected.source?.id !== input.projectSourceId || selected.source?.revision !== input.sourceRevision) return failure('source_changed');
      const owner = selected.newProject?.owner ?? selected.source?.owner
        ?? (selected.source ? { kind: 'account' as const, accountId: selected.source.createdByAccountId } : undefined);
      if (!owner) return failure('source_changed');
      const creationDefaults = resolveDeploymentCreationDefaultsV1({ projectSourceId: input.projectSourceId,
        projectOwner: owner, ...selected.defaultInputs, explicit: input.explicit,
        target: { kind: 'ownServer', machines: [input.machineId] } });
      context.signal?.throwIfAborted();
      return DeploymentPublishPrepareResultV1Schema.parse({ kind: 'prepared', templateRef: input.templateRef,
        project: selected.newProject ? { newProject: selected.newProject, owner }
          : { projectSourceId: selected.source?.id, sourceRevision: selected.source?.revision, owner },
        machine: { machineId: input.machineId, installationId: input.installationId }, template: selected.template,
        recommendation: resolvePublishTargetRecommendation({ definition: { from: 'compose' },
          explicitTarget: { id: input.machineId, targetClass: 'ownServer' },
          targets: [{ id: input.machineId, targetClass: 'ownServer', availability: 'unknown',
            accepts: OWN_SERVER_DEPLOYMENT_TARGET_V1.accepts, needs: OWN_SERVER_DEPLOYMENT_TARGET_V1.needs }] }),
        creationDefaults, ...(input.configure ? { configurePreflight: projectDeploymentConfigurePreflightV1(input.configure) } : {}),
        ...(selected.defaultInputs.reviewBasis ? { creationDefaultsBasis: selected.defaultInputs.reviewBasis } : {}) });
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
        ? error.code : 'deployment_unavailable';
      return isActionExecuteFailure(error) || code === 'deployment_unavailable'
        ? projectDeploymentFailure(code, error, 'deployment.publish.prepare.selection') : failure(code);
    }
  };
}
