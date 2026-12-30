import { DeploymentManagedDataAdoptionReceiptV1Schema } from '@happier-dev/protocol/deployments/deploymentTemplateInstantiationV1';
import type { PluginPortableReleaseManifestV1 } from '@happier-dev/protocol/plugins/availability';
import { readDeploymentTargetActionRolesV1 } from '@happier-dev/protocol/plugins/contributions/deploymentTargets';
import { DeploymentTargetPreparationBaseV1Schema,
  DeploymentTargetRoleInputProtocolSchemasV1 } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
import { normalizePluginActionInputHintsV2 } from '@happier-dev/protocol/plugins/actions/v2';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/public-types';
import { normalizeDeploymentTargetLinkOriginV1 } from '@happier-dev/protocol/deployments/targetLinkInput';
import { isRecord } from '@happier-dev/protocol/common/records';
import { readDeploymentTargetDisplayNameV1, readManagedDataLinkProviderContentV1, readPluginActionCredentialPurposeV1 } from '@happier-dev/deployments';
import { resolveEffectiveActionInputFields } from '@happier-dev/protocol/actions/actionInputHintsRuntime';
import { disclosePlatformFields, readTeardownConsequence, type DeploymentPlatformTarget } from './platformTargetLink';

const roleInputSchemas = new Map(Object.entries(DeploymentTargetRoleInputProtocolSchemasV1));

/** Data operations come from the same role traversal that admits their execution. */
export function managedDataTargets(declarations: readonly Readonly<{ manifest: PluginPortableReleaseManifestV1 }>[]) {
  return declarations.flatMap(({ manifest }) => (manifest.contributes.deploymentTargets ?? []).flatMap(target => {
    if (target.role !== 'data') return [];
    const operations = readDeploymentTargetActionRolesV1(target).flatMap(binding => {
      if (binding.role === 'projects.delete' || binding.role === 'projects.observe'
        || binding.role === 'projects.teardownPreview' || binding.role === 'connectionSecret.reference') return [];
      const action = manifest.contributes.actions?.find(value => value.id === binding.action);
      if (!action) return [];
      const hints = normalizePluginActionInputHintsV2(action.inputHints, action.inputSchema);
      const protocolFields = roleInputSchemas.get(binding.role)?.jsonSchema.properties ?? {};
      return [{ ...binding, declaration: action, credential: readPluginActionCredentialPurposeV1(manifest, action.id), title: resolvePluginLocalizedStringV2Text(action.title),
        actionId: formatQualifiedPluginActionId({ pluginId: manifest.id, localId: action.id }),
        previewInput: binding.role === 'branches.create' ? target.dataV1?.branches?.previewInput : undefined,
        inputHints: { ...hints, fields: (hints?.fields ?? []).filter(field => {
          const root = field.path.split('.')[0]!;
          // Custody, paging and request identity come from the host operation, never editable form operands.
          return field.path === 'providerAccountId' || (root !== 'requestKey' && root !== 'cursor'
            && !Object.hasOwn(DeploymentTargetPreparationBaseV1Schema.shape, root)
            && !Object.hasOwn(protocolFields, root));
        }) } }];
    });
    // The same delete metadata a runtime platform target carries: whether delete is declared, and its own words.
    const removal: Pick<DeploymentPlatformTarget, 'teardown' | 'teardownConsequence'> & { branchTeardown?: true } = {
      ...(target.dataV1?.projects?.delete
        ? { teardown: true as const, ...readTeardownConsequence(manifest.contributes.actions ?? [], target.dataV1.projects.delete) } : {}),
      ...(target.dataV1?.branches?.delete ? { branchTeardown: true as const } : {}),
    };
    return [{ key: `${manifest.id}/${target.id}`, pluginId: manifest.id, targetId: target.id, target, ...removal,
      title: readDeploymentTargetDisplayNameV1(target), operations }];
  }));
}

export type ManagedDataTarget = ReturnType<typeof managedDataTargets>[number];
export type ManagedDataOperation = ManagedDataTarget['operations'][number];

/** What a person answers now. More settings go with the provider's default, and optional data without an editor of its own isn't asked for. */
export function managedDataFields(operation: ManagedDataOperation, values: Readonly<Record<string, unknown>>) {
  return disclosePlatformFields(resolveEffectiveActionInputFields(operation, values, { contextSlots: [] })
    .filter(field => field.required || field.widget !== 'json'), values);
}

/** Structured values supplied by the preview flow, such as a pull request, are unavailable in this form. */
export function isPersonManagedDataOperation(operation: ManagedDataOperation): boolean {
  return !operation.inputHints.fields.some(field => field.widget === 'json' && field.defaultValue === undefined
    && (field.required || operation.previewInput?.[field.path]?.kind === 'input'));
}

/** A provider's answer as rows: what it found, what it offers, or the database it named. */
export function managedDataResultRows(value: unknown, provider: string): readonly Readonly<{ title: string; detail?: string }>[] {
  if (!isRecord(value)) return [];
  const text = (entry: unknown) => typeof entry === 'string' && entry ? entry : undefined;
  const found = [value.branches, value.projects, value.databases].find(Array.isArray);
  if (Array.isArray(found)) return found.flatMap(entry => isRecord(entry) && text(entry.name)
    ? [{ title: text(entry.name)!, detail: text(entry.status) ?? text(entry.regionId) ?? text(entry.region) }] : []);
  if (text(value.plan)) return [{ title: provider, detail: text(value.plan) }];
  const resource = text(value.serviceName) ?? (isRecord(value.providerIdentity) ? text(value.providerIdentity.providerResourceId) : undefined);
  if (resource) return [{ title: resource, detail: [value.engine, value.engineVersion ?? value.version]
    .flatMap(entry => typeof entry === 'string' || typeof entry === 'number' ? [String(entry)] : []).join(' ') || undefined }];
  return text(value.status) && !isRecord(value.connections) ? [{ title: provider, detail: text(value.status) }] : [];
}

export function readManagedDataAdoptionReceipt(value: unknown) {
  const parsed = DeploymentManagedDataAdoptionReceiptV1Schema.safeParse(value);
  if (!parsed.success) return null;
  const { workflowId, workspaceId, providerAccountId, railwayEnvironmentId, projectName, environmentName } = parsed.data;
  return { workflowId, scope: { providerAccountId, railwayEnvironmentId, workspaceId },
    projectName: projectName ?? null, environmentName: environmentName ?? null };
}

export function managedDataLinkContent(principal: unknown, value: unknown) {
  const provider = readManagedDataLinkProviderContentV1(principal, value);
  return provider ? normalizeDeploymentTargetLinkOriginV1(provider) : null;
}

/** Provider save results retain named opaque refs even after one save failed. */
export function managedDataConnections(value: unknown) {
  const saved = isRecord(value) && isRecord(value.connectionSave) ? value.connectionSave : value;
  if (!isRecord(saved) || !isRecord(saved.connections)) return [];
  return Object.entries(saved.connections).flatMap(([name, reference]) => isRecord(reference)
    && typeof reference.ref === 'string' && typeof reference.resourceRevision === 'number'
    ? [{ name, ref: reference.ref, resourceRevision: reference.resourceRevision }] : []);
}
