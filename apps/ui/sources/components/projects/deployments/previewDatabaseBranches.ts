import type { DeploymentEnvironmentReadDetailV1 } from '@happier-dev/deployments';
import type { PluginPortableReleaseManifestV1 } from '@happier-dev/protocol/plugins/availability';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { z } from 'zod/mini';
import { DeploymentTargetDataInputV1Schema, DeploymentTargetRoleInputSchemasV1 } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
import { isRecord } from '@happier-dev/protocol/common/records';
import { DeploymentDataPreviewParentV1Schema } from '@happier-dev/protocol/plugins/contributions/deploymentTargets';

type LinkedTarget = DeploymentEnvironmentReadDetailV1['targetLinks'][number];
export type PreviewBranchTarget = LinkedTarget & Readonly<{ actionId: string; title: string; providerNativePreview?: true }>;

export function isLinkedPreviewDataTarget({ targetLink }: LinkedTarget): boolean {
  return targetLink.role === 'data' && targetLink.deletedAtMs === undefined && targetLink.detachedAtMs === undefined;
}

/** Linked data targets consume their plugin's branch contribution, without a second provider catalog. */
export function previewBranchTargets(declarations: readonly Readonly<{ manifest: PluginPortableReleaseManifestV1 }>[],
  detail: Pick<DeploymentEnvironmentReadDetailV1, 'targetLinks'>): readonly PreviewBranchTarget[] {
  return detail.targetLinks.flatMap((row): PreviewBranchTarget[] => {
    const source = row.targetLink.source;
    if (!isLinkedPreviewDataTarget(row) || source.kind !== 'plugin') return [];
    const manifest = declarations.find(entry => entry.manifest.id === source.contribution.pluginId)?.manifest;
    const target = manifest?.contributes.deploymentTargets?.find(entry => entry.id === source.contribution.localId);
    const branches = target?.role === 'data' ? target.dataV1?.branches : undefined;
    // The list Action answers the exact linked parent with its names (`previewChoices`); providers without it aren't offered.
    if (!branches?.listAction || !branches.create || !branches.delete || branches.previewChoices !== true) return [];
    return [{ ...row, title: typeof target?.title === 'string' ? target.title : row.targetLink.targetKind,
      actionId: formatQualifiedPluginActionId({ pluginId: source.contribution.pluginId, localId: branches.listAction }),
      ...(branches.providerNativePreview ? { providerNativePreview: true } : {}) }];
  });
}

// Use the preparation contract's keys to project the saved link, excluding presentation-only facts.
const savedDataTargetReadInput = z.object(DeploymentTargetDataInputV1Schema.shape);
const savedDatabaseReferenceInput = z.object(DeploymentTargetRoleInputSchemasV1['connectionSecret.reference'].shape);

/** The host admits this recorded link custody; the UI never substitutes the viewer or changes its purpose. */
export function buildPreviewBranchReadInput(detail: Readonly<{
  environment: Pick<DeploymentEnvironmentReadDetailV1['environment'], 'id' | 'serverId' | 'revision'>;
}>, target: LinkedTarget, role?: 'connectionSecret.reference') {
  const credentialPrincipal = target.content?.credentialPrincipal;
  if (credentialPrincipal?.kind !== 'account' || credentialPrincipal.target.kind !== 'account') return null;
  const schema = role === 'connectionSecret.reference' ? savedDatabaseReferenceInput : savedDataTargetReadInput;
  const input = schema.safeParse({
    ...target.content,
    v: 1,
    serverId: detail.environment.serverId,
    environmentId: detail.environment.id,
    expectedRevision: detail.environment.revision,
    targetLinkId: target.targetLink.id,
    expectedTargetLinkRevision: target.targetLink.revision,
    credentialRef: credentialPrincipal.target.account,
  });
  if (!input.success || !input.data.providerIdentity) return null;
  return { ...input.data, providerIdentity: input.data.providerIdentity };
}

const branchPage = z.object({
  branches: z.array(z.object({ branchId: z.string(), name: z.string() })),
  nextCursor: z.optional(z.nullable(z.string())),
});

/** Parent candidates from the deployment target's native branch inventory. */
export function readDeploymentBranchPage(value: unknown) {
  const page = branchPage.safeParse(value);
  return page.success ? { branches: page.data.branches, nextCursor: page.data.nextCursor ?? null } : null;
}

type PreviewDataRows = NonNullable<NonNullable<DeploymentEnvironmentReadDetailV1['content']>['previewTemplate']>['data'];
type ManagedPreviewSelection = Extract<PreviewDataRows[number], { kind: 'managed' }>;
export type PreviewParent = z.infer<typeof DeploymentDataPreviewParentV1Schema>;

/** The provider's neutral answer for the exact linked parent (`previewChoices`): its title, databases and roles. */
export function readPreviewParent(value: unknown): PreviewParent | null {
  if (!isRecord(value)) return null;
  const parsed = DeploymentDataPreviewParentV1Schema.safeParse(value.previewParent);
  return parsed.success ? parsed.data : null;
}

/** Keep a choice among several offered names. Provider Save resolves a sole database or role on the child. */
function keepChoice(options: readonly string[] | undefined, previous: string | undefined): string | undefined {
  return options && options.length > 1 && previous && options.includes(previous) ? previous : undefined;
}

export function previewDataRow(parent: PreviewParent, input: Readonly<{ targetLinkId: string;
  ownership: ManagedPreviewSelection['ownership']; database?: string; role?: string }>): ManagedPreviewSelection {
  const database = keepChoice(parent.databases, input.database);
  const role = keepChoice(parent.roles, input.role);
  return { kind: 'managed', dataTargetLinkId: input.targetLinkId, ownership: input.ownership,
    ...(database ? { database } : {}), ...(role ? { role } : {}),
    parentBranchRef: { ...parent.parentBranchRef, displayName: parent.title } };
}

/** One parent changes in place; the template's other data rows stay as they are. */
export function placePreviewDataRow(data: PreviewDataRows, previous: ManagedPreviewSelection | undefined,
  next: ManagedPreviewSelection): PreviewDataRows {
  const index = previous ? data.indexOf(previous) : -1;
  const rest = data.filter((row, at) => at !== index && !(row.kind === 'managed' && row.dataTargetLinkId === next.dataTargetLinkId));
  if (index < 0) return [...rest, next];
  const before = data.slice(0, index).filter(row => rest.includes(row)).length;
  return [...rest.slice(0, before), next, ...rest.slice(before)];
}
