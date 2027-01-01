import { ActionApprovalRequestCreatedResultAnswerSchema } from '../actionApprovalRequestCreatedResultV1.js';
import { DeploymentEnvironmentListResultV1Schema, projectDeploymentTargetLinkFailureV1, type DeploymentActionInputV1, type DeploymentActionOutputV1, type DeploymentEnvironmentCreationReviewV1, type DeploymentReceiptHeaderV1 } from '../../deployments/deploymentActionsV1.js';
import { DeploymentArtifactContentReferenceV1Schema, hasDeploymentArtifactContentV1, readDeploymentArtifactHeaderV1 } from '../../deployments/deploymentArtifactContentReferenceV1.js';
import { DEPLOYMENT_DOMAIN_ARTIFACT_KIND_V1, DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '../../artifacts/deploymentArtifactKindsV1.js';
import { DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1, DEPLOYMENT_RECEIPT_LIST_ACTION_ID_V1, type DeploymentTransportActionIdV1 } from '../../deployments/deploymentActionIdsV1.js';
import { projectDeploymentFailureRecoveryV1 } from '../../deployments/deploymentFailureRecoveryV1.js';
import { readDeploymentReceiptFailureCodeV1 } from '../../deployments/deploymentReceiptResultV1.js';
import type { ActionExecuteFailure, ActionExecuteResult, ActionExecutorContext, ActionExecutorDeps, HostReviewedChildrenPlanV1 } from './types.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { readActionFailureEnvelope } from './actionFailureEnvelope.js';
import { executeItemShareActionV1 } from './itemShares.js';
import { DEPLOYMENT_DOMAIN_ADD_ACTION_ID_V1, DEPLOYMENT_DOMAIN_LIST_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1 } from '../../deployments/deploymentActionIdsV1.js';
import { DeploymentDomainListResultV1Schema, DeploymentDomainMutationResultV1Schema, DeploymentEnvironmentGetResultV1Schema,
  DeploymentEnvironmentMaintenanceSetResultV1Schema, type DeploymentDomainHeaderV1, type DeploymentEnvironmentMaintenanceSetInputV1 } from '../../deployments/deploymentActionsV1.js';
import type { DeploymentDomainMaintenanceReplaceInputV1Schema } from '../../deployments/deploymentDomainV1.js';
import type { z } from '../../zodRuntimePolicy.js';

type MaintenanceReplacement = Omit<z.infer<typeof DeploymentDomainMaintenanceReplaceInputV1Schema>, 'requestKey' | 'expectedRevision'
  | 'placements' | 'provider' | 'telemetryMachineId' | 'membershipDeploymentId' | 'membershipMachines'>;
type EnvironmentMaintenance = Readonly<{ environmentId: string; controllerMachineId: string; revision: number;
  replacements: readonly MaintenanceReplacement[] }>;

/**
 * One wish for a whole Environment: its Domain writes are listed before anybody is asked, so one question covers them
 * all and its answer runs exactly these.
 */
export async function prepareEnvironmentMaintenance(
  input: DeploymentEnvironmentMaintenanceSetInputV1,
  context: ActionExecutorContext,
  deps: ActionExecutorDeps,
): Promise<ActionExecuteFailure | EnvironmentMaintenance> {
  const { serverId, environmentId, enabled } = input;
  const address = { serverId, environmentId };
  const loaded = await executeDeploymentAction(DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1, address, context, deps);
  if (!loaded.ok) return loaded;
  const detail = DeploymentEnvironmentGetResultV1Schema.parse(loaded.result);
  if (!detail.ok) return { ok: false, errorCode: detail.error, error: detail.error, details: detail };
  const { controllerMachineId } = detail.environment;
  if (!controllerMachineId) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
  const links = new Map(detail.targetLinks.filter(link => link.targetKind === 'ownServer').map(link => [link.id, link]));
  const domains: (DeploymentDomainHeaderV1 & { contentArtifactId: string })[] = [];
  let cursor: string | null = null;
  do {
    const result = await executeDeploymentAction(DEPLOYMENT_DOMAIN_LIST_ACTION_ID_V1,
      { ...address, ...(cursor ? { cursor } : {}) }, context, deps);
    if (!result.ok) return result;
    const page = DeploymentDomainListResultV1Schema.parse(result.result);
    if (!page.ok) return { ok: false, errorCode: page.error, error: page.error, details: page };
    domains.push(...page.domains.filter(hasDeploymentArtifactContentV1)
      .filter(domain => !domain.provider && domain.deletedAtMs === undefined && domain.state !== 'removing' && links.has(domain.targetLinkId)));
    cursor = page.nextCursor;
  } while (cursor);

  return { environmentId, controllerMachineId, revision: detail.environment.revision, replacements: domains.map(domain => {
    const link = links.get(domain.targetLinkId)!;
    return { ...address, domainId: domain.id,
      expectedDomainRevision: domain.revision, targetLinkId: link.id, expectedTargetLinkRevision: link.revision,
      contentArtifactId: domain.contentArtifactId, contentHeaderVersion: domain.contentHeaderVersion,
      contentBodyVersion: domain.contentBodyVersion, maintenancePage: enabled };
  }) };
}

/** Only the first write pins the Environment revision: each later one continues from what the write before it returned. */
export function maintenanceReviewedChildren({ replacements, revision }: EnvironmentMaintenance): HostReviewedChildrenPlanV1['children'] {
  return replacements.map((replacement, index) => ({ action: DEPLOYMENT_DOMAIN_ADD_ACTION_ID_V1, role: maintenanceChildRole(replacement.domainId),
    scopeInput: index === 0 ? { ...replacement, expectedRevision: revision } : replacement }));
}

export const maintenanceChildRole = (domainId: string) => `domains.maintenance:${domainId}`;

export async function executeEnvironmentMaintenance(
  { environmentId, controllerMachineId, replacements, revision }: EnvironmentMaintenance,
  replace: (input: MaintenanceReplacement & { expectedRevision: number }, machineId: string) => Promise<ActionExecuteResult>,
): Promise<ActionExecuteResult> {
  const outcomes: z.infer<typeof DeploymentEnvironmentMaintenanceSetResultV1Schema>['outcomes'] = [];
  for (const domain of replacements) {
    const updated = await replace({ ...domain, expectedRevision: revision }, controllerMachineId);
    if (!updated.ok) {
      const { automationNotices, ...failure } = updated;
      outcomes.push({ domainId: domain.domainId, ...failure, ...(automationNotices ? { automationNotices: [...automationNotices] } : {}) });
      continue;
    }
    const approval = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(updated.result);
    if (approval.success) {
      outcomes.push({ domainId: domain.domainId, kind: approval.data.kind, artifactId: approval.data.artifactId });
      continue;
    }
    const replacement = DeploymentDomainMutationResultV1Schema.safeParse(updated.result);
    if (!replacement.success) {
      outcomes.push({ domainId: domain.domainId, ok: false, errorCode: 'invalid_action_output', error: 'invalid_action_output' });
      continue;
    }
    if (!replacement.data.ok) {
      outcomes.push({ domainId: domain.domainId, ok: false, errorCode: replacement.data.error, error: replacement.data.error,
        details: replacement.data });
      continue;
    }
    revision = replacement.data.revision;
    outcomes.push({ domainId: domain.domainId, ok: true, state: replacement.data.domain.state });
  }
  return { ok: true, result: { ok: true, environmentId, revision, outcomes } };
}

/** The addresses a maintenance question covers, in its reviewed order. A name that can't be opened reads as its Domain id. */
export async function readMaintenanceDomainNames(plan: HostReviewedChildrenPlanV1 | undefined, context: ActionExecutorContext,
  deps: ActionExecutorDeps): Promise<string[]> {
  const domains = (plan?.children ?? []).flatMap(child => {
    const domainId = readRecord(child.scopeInput).domainId;
    const { contentArtifactId, contentHeaderVersion, contentBodyVersion } = readRecord(child.scopeInput);
    const reference = DeploymentArtifactContentReferenceV1Schema.safeParse({ contentArtifactId, contentHeaderVersion, contentBodyVersion });
    return typeof domainId === 'string' && reference.success ? [{ domainId, reference: reference.data }] : [];
  });
  const headers = await deps.deploymentReadArtifactHeaders?.(domains.map(({ reference }) => reference.contentArtifactId), context) ?? [];
  return domains.map(({ domainId, reference }, index) => {
    const read = headers[index];
    const header = readDeploymentArtifactHeaderV1(reference, read?.status === 'fulfilled' ? read.value : null, DEPLOYMENT_DOMAIN_ARTIFACT_KIND_V1);
    return header.ok ? header.title : domainId;
  });
}

/** Shared admitted deployment transport and domain-result owner, including file-export reads. */
export async function executeDeploymentAction(
  actionId: DeploymentTransportActionIdV1,
  input: DeploymentActionInputV1,
  context: ActionExecutorContext,
  deps: ActionExecutorDeps,
  review?: DeploymentEnvironmentCreationReviewV1,
  options?: Readonly<{
    environmentListProjection?: 'metadata';
    retireRemovedEnvironmentApprovals?: (environmentId: string) => Promise<void>;
  }>,
): Promise<ActionExecuteResult> {
  if (!deps.deploymentAction) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
  const { deploymentAction } = deps;
  const result = await executeItemShareActionV1({ actionId, input, callHome: () => deploymentAction(actionId, input, context, review),
    openRecord: async itemKind => await deps.itemShareRecord?.({ actionId, itemKind }, context) ?? { mode: 'needs_key' } });
  const failure = readActionFailureEnvelope(result);
  if (failure) return failure;
  const linkFailure = projectDeploymentTargetLinkFailureV1(actionId, result);
  if (linkFailure) return linkFailure;
  if ('kind' in result) return { ok: true, result };
  if (!result.ok) return { ok: false, errorCode: result.error, error: result.error, details: result,
    ...('effectAttempted' in result && result.effectAttempted === false ? { effectAttempted: false } : {}) };
  if (actionId === 'deployments.environments.delete'
    || (actionId === 'deployments.teardown' && 'environmentRemoved' in result && result.environmentRemoved === true)) {
    if ('environmentId' in input && input.environmentId) await options?.retireRemovedEnvironmentApprovals?.(input.environmentId);
  }
  if (actionId === DEPLOYMENT_RECEIPT_LIST_ACTION_ID_V1 && 'items' in result) {
    // The Action's transport validates the page; the aggregate result union loses that correlation.
    const page = result as Extract<DeploymentActionOutputV1, { ok: true; items: DeploymentReceiptHeaderV1[] }>;
    const items = page.items.map(receipt => {
      const code = readDeploymentReceiptFailureCodeV1(receipt.state);
      return code ? projectDeploymentFailureRecoveryV1(receipt, code) : receipt;
    });
    return { ok: true, result: { ...page, items } };
  }
  if (actionId === DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1 && options?.environmentListProjection !== 'metadata'
    && deps.deploymentReadArtifactHeaders) {
    const page = DeploymentEnvironmentListResultV1Schema.parse(result);
    if (!page.ok) return { ok: false, errorCode: page.error, error: page.error };
    const artifactIds = [...new Set(page.items.filter(hasDeploymentArtifactContentV1)
      .filter(row => !row.contentRedacted).map(row => row.contentArtifactId))];
    const headers = await deps.deploymentReadArtifactHeaders(artifactIds, context);
    const headersByArtifactId = new Map(artifactIds.map((id, index) => [id, headers[index]]));
    let coverage = page.coverage;
    const items = page.items.map(row => {
      const read = row.contentRedacted || row.contentArtifactId === null ? undefined : headersByArtifactId.get(row.contentArtifactId);
      const label = readDeploymentArtifactHeaderV1(row, read?.status === 'fulfilled' ? read.value : null,
        DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1);
      const { name: _name, ...environment } = row;
      if (label.ok) return { ...environment, name: label.title };
      coverage = 'partial';
      return environment;
    });
    return { ok: true, result: { ...page, items, ...(coverage ? { coverage } : {}) } };
  }
  return { ok: true, result };
}
