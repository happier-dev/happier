import type {
  ActionExecutorContext,
  ActionExecutorDeps,
} from '@happier-dev/protocol/actions/executor/types';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import {
  DeploymentDomainListResultV1Schema,
  DeploymentEnvironmentGetResultV1Schema,
  DeploymentEnvironmentListResultV1Schema,
  DeploymentEnvironmentUpdateInputV1Schema,
  DeploymentEnvironmentUpdateResultV1Schema,
  DeploymentReceiptGetResultV1Schema,
  DeploymentTargetLinkActionInputV1Schema,
  DeploymentTargetLinkResultV1Schema,
  type DeploymentEnvironmentUpdateInputV1,
} from '@happier-dev/protocol/deployments/deploymentActionsV1';
import {
  DEPLOYMENT_ENVIRONMENT_UPDATE_ACTION_ID_V1,
  DEPLOYMENT_TARGET_LINK_ACTION_ID_V1,
} from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import type { ProjectDeploymentDefaultsOutputV1 } from '@happier-dev/protocol/projects/projectDeploymentDefaultsV1';

/** Host readers plus the canonical keyholder Artifact preparation (census + key-envelope commit). */
export type DeploymentContentRecipientPortsV1 = Required<Pick<ActionExecutorDeps, 'deploymentAction'>> & Readonly<{
  readDefaults(sourceId: string, context: ActionExecutorContext): Promise<ProjectDeploymentDefaultsOutputV1 | ActionExecuteFailure>;
  /** Resolves once every head is current; rejects when any head could not be prepared. */
  prepareArtifactRecipients(artifactIds: readonly string[], context: ActionExecutorContext): Promise<void>;
}>;

/** A refused or unrecognised read leaves its heads undelivered without hiding the readable ones. */
function readResult<T>(schema: Readonly<{ safeParse(value: unknown): { success: true; data: T } | { success: false } }>,
  response: unknown): T | null {
  if (readActionFailureEnvelope(response) !== null) return null;
  const parsed = schema.safeParse(response);
  return parsed.success ? parsed.data : null;
}

/** Every private content head an Environment's readers open: its content, every target link, each link's active
 * receipt and its Domains. A native database read opens the active receipt for its approved input basis; receipt
 * history stays with its key holder and is never listed. */
async function collectEnvironmentHeads(ports: DeploymentContentRecipientPortsV1, serverId: string, environmentId: string,
  context: ActionExecutorContext, heads: string[]): Promise<void> {
  const detail = readResult(DeploymentEnvironmentGetResultV1Schema,
    await ports.deploymentAction('deployments.environments.get', { serverId, environmentId }, context));
  if (!detail?.ok) return;
  heads.push(detail.environment.contentArtifactId, ...detail.targetLinks.map(link => link.contentArtifactId));
  const [receiptsResult, domainsResult] = await Promise.allSettled([
    Promise.all(detail.targetLinks.flatMap(link => link.activeDeploymentId ? [link.activeDeploymentId] : [])
      .map(async deploymentId => readResult(DeploymentReceiptGetResultV1Schema, await ports.deploymentAction('deployments.receipts.get',
        { serverId, environmentId, deploymentId }, context)))),
    (async () => {
      const domainHeads: string[] = [];
      let cursor: string | undefined;
      do {
        const page = readResult(DeploymentDomainListResultV1Schema, await ports.deploymentAction('deployments.domains.list',
          { serverId, environmentId, ...(cursor ? { cursor } : {}) }, context));
        if (!page?.ok) break;
        domainHeads.push(...page.domains.map(domain => domain.contentArtifactId));
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      return domainHeads;
    })(),
  ]);
  if (receiptsResult.status === 'fulfilled') {
    for (const receipt of receiptsResult.value) if (receipt?.ok && receipt.deployment.contentArtifactId) heads.push(receipt.deployment.contentArtifactId);
  }
  if (domainsResult.status === 'fulfilled') {
    heads.push(...domainsResult.value);
  }
  if (receiptsResult.status === 'rejected') throw receiptsResult.reason;
  if (domainsResult.status === 'rejected') throw domainsResult.reason;
}

/** Best effort after a committed change: nothing here, an abort included, can fail that change. Whatever is not
 * delivered leaves its readers on `deployment_content_unavailable` until the next trigger delivers it. */
async function deliver(ports: DeploymentContentRecipientPortsV1, context: ActionExecutorContext,
  collect: (heads: string[]) => Promise<void>): Promise<void> {
  try {
    const heads: string[] = [];
    await collect(heads);
    // A partial read still delivers what it found.
    if (heads.length) await ports.prepareArtifactRecipients([...new Set(heads)], context);
  } catch {
    // Settled: the committed change stands; the next trigger retries delivery.
  }
}

/** Permissions changes are the Environment updates that choose who may deploy or edit its data. */
export function changesDeploymentEnvironmentAccessV1(input: Pick<DeploymentEnvironmentUpdateInputV1, 'patch'>): boolean {
  const patch = input.patch;
  return patch !== undefined && (patch.deployerMode !== undefined || patch.deployerPrincipals !== undefined
    || patch.dataEditorMode !== undefined || patch.dataEditors !== undefined);
}

/** Environment Permissions Save: deliver that Environment's heads to the Source audience already present. */
export function prepareDeploymentEnvironmentRecipientsV1(ports: DeploymentContentRecipientPortsV1,
  input: Readonly<{ serverId: string; environmentId: string }>, context: ActionExecutorContext): Promise<void> {
  return deliver(ports, context, heads => collectEnvironmentHeads(ports, input.serverId, input.environmentId, context, heads));
}

/** Committed Source audience/owner change: deliver every current private deployment head the Source holds.
 * New receipts carry their audience at creation; of the older ones only each link's active receipt is delivered. */
export function prepareProjectSourceDeploymentRecipientsV1(ports: DeploymentContentRecipientPortsV1,
  input: Readonly<{ serverId: string; projectSourceId: string }>, context: ActionExecutorContext): Promise<void> {
  return deliver(ports, context, async heads => {
    const collectEnvironments = async () => {
      const environmentIds: string[] = [];
      let cursor: string | undefined;
      do {
        const page = readResult(DeploymentEnvironmentListResultV1Schema, await ports.deploymentAction('deployments.environments.list',
          { serverId: input.serverId, projectSourceId: input.projectSourceId, ...(cursor ? { cursor } : {}) }, context));
        if (!page?.ok) break;
        environmentIds.push(...page.items.map(item => item.id));
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      await Promise.all(environmentIds.map(id => collectEnvironmentHeads(ports, input.serverId, id, context, heads)));
    };
    const [environmentsResult, defaultsResult] = await Promise.allSettled([
      collectEnvironments(),
      ports.readDefaults(input.projectSourceId, context),
    ]);
    if (environmentsResult.status === 'rejected') throw environmentsResult.reason;
    if (defaultsResult.status === 'rejected') throw defaultsResult.reason;
    const defaults = defaultsResult.value;
    if (!('errorCode' in defaults) && defaults.ok && defaults.content) heads.push(defaults.content.contentArtifactId);
  });
}

type DeploymentActionRoute = NonNullable<ActionExecutorDeps['deploymentAction']>;

/** Trigger 2 for every host: a committed Permissions Save that changed the Environment revision delivers
 * its heads, after the route returns. `portsFor` returns null where this host holds no keys of its own. */
export function withDeploymentEnvironmentRecipientDeliveryV1(route: DeploymentActionRoute,
  portsFor: (context: ActionExecutorContext) => DeploymentContentRecipientPortsV1 | null): DeploymentActionRoute {
  return async (actionId, input, context, review) => {
    const result = await route(actionId, input, context, review);
    if (actionId === DEPLOYMENT_TARGET_LINK_ACTION_ID_V1) {
      const saved = DeploymentTargetLinkResultV1Schema.safeParse(result);
      if (!saved.success || !saved.data.ok) return result;
      const linkInput = DeploymentTargetLinkActionInputV1Schema.safeParse(input);
      if (!linkInput.success || 'hostedProvider' in linkInput.data) return result;
      const ports = portsFor(context);
      if (!ports) return result;
      const preparedArtifactId = 'contentArtifactId' in linkInput.data
        ? linkInput.data.contentArtifactId : undefined;
      const targetLinkId = saved.data.targetLinkId;
      await deliver(ports, context, async heads => {
        if (preparedArtifactId) {
          heads.push(preparedArtifactId);
          return;
        }
        const detail = readResult(DeploymentEnvironmentGetResultV1Schema, await ports.deploymentAction(
          'deployments.environments.get',
          { serverId: linkInput.data.serverId, environmentId: linkInput.data.environmentId },
          context,
        ));
        const linked = detail?.ok ? detail.targetLinks.find(link => link.id === targetLinkId) : undefined;
        if (linked) heads.push(linked.contentArtifactId);
      });
      return result;
    }
    if (actionId !== DEPLOYMENT_ENVIRONMENT_UPDATE_ACTION_ID_V1) return result;
    const update = DeploymentEnvironmentUpdateInputV1Schema.safeParse(input);
    const saved = DeploymentEnvironmentUpdateResultV1Schema.safeParse(result);
    if (!update.success || update.data.mode === 'preview' || !changesDeploymentEnvironmentAccessV1(update.data)
      || !saved.success || !saved.data.ok || saved.data.revision === update.data.expectedRevision) return result;
    const ports = portsFor(context);
    if (ports) await prepareDeploymentEnvironmentRecipientsV1(ports,
      { serverId: update.data.serverId, environmentId: update.data.environmentId }, context);
    return result;
  };
}
