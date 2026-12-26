import type { PluginPortableReleaseManifestV1 } from '@happier-dev/protocol/plugins/availability';
import { readDeploymentTargetActionRolesV1 } from '@happier-dev/protocol/plugins/contributions/deploymentTargets';
import { DeploymentTargetPreparationBaseV1Schema, DeploymentTargetLinkProviderContentV1Schema,
  DeploymentTargetRoleInputProtocolSchemasV1 } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
import { normalizePluginActionInputHintsV2 } from '@happier-dev/protocol/plugins/actions/v2';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/public-types';
import { isRecord } from '@happier-dev/protocol/common/records';
import { readDeploymentTargetDisplayNameV1, readPluginActionCredentialPurposeV1 } from '@happier-dev/deployments';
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

/** Whether a person can answer everything an operation needs. One that asks for raw data (a Neon preview branch's pull request) belongs to its own flow. */
export function isPersonManagedDataOperation(operation: ManagedDataOperation): boolean {
  return !operation.inputHints.fields.some(field => field.required && field.widget === 'json' && field.defaultValue === undefined);
}

/** A provider's answer as rows: what it found, what it offers, or the database it named. */
export function managedDataResultRows(value: unknown, provider: string): readonly Readonly<{ title: string; detail?: string }>[] {
  if (!isRecord(value)) return [];
  const text = (entry: unknown) => typeof entry === 'string' && entry ? entry : undefined;
  const found = Array.isArray(value.branches) ? value.branches : value.projects;
  if (Array.isArray(found)) return found.flatMap(entry => isRecord(entry) && text(entry.name)
    ? [{ title: text(entry.name)!, detail: text(entry.status) ?? text(entry.regionId) ?? text(entry.region) }] : []);
  if (text(value.plan)) return [{ title: provider, detail: text(value.plan) }];
  const resource = text(value.serviceName) ?? (isRecord(value.providerIdentity) ? text(value.providerIdentity.providerResourceId) : undefined);
  if (resource) return [{ title: resource, detail: [value.engine, value.engineVersion ?? value.version]
    .flatMap(entry => typeof entry === 'string' || typeof entry === 'number' ? [String(entry)] : []).join(' ') || undefined }];
  return text(value.status) && !isRecord(value.connections) ? [{ title: provider, detail: text(value.status) }] : [];
}

export function readManagedDataAdoptionReceipt(value: unknown) {
  if (!isRecord(value) || value.status !== 'adoption_required') return null;
  const { workflowId, workspaceId, providerAccountId, railwayEnvironmentId, projectName, environmentName } = value;
  if (typeof workflowId !== 'string' || !workflowId || typeof providerAccountId !== 'string' || !providerAccountId
    || typeof railwayEnvironmentId !== 'string' || !railwayEnvironmentId) return null;
  return { workflowId, scope: { providerAccountId, railwayEnvironmentId,
    ...(typeof workspaceId === 'string' && workspaceId ? { workspaceId } : {}) },
    projectName: typeof projectName === 'string' && projectName ? projectName : null,
    environmentName: typeof environmentName === 'string' && environmentName ? environmentName : null };
}

/** Only actual provider identities can be linked; ambiguous provision results remain recovery. */
export function managedDataLinkContent(credentialPrincipal: unknown, value: unknown) {
  if (!isRecord(value) || value.status === 'outcome_unknown' || value.status === 'unavailable' || value.status === 'adoption_required') return null;
  const parsed = DeploymentTargetLinkProviderContentV1Schema.safeParse({ credentialPrincipal,
    providerIdentity: value.providerIdentity, providerEnvironment: value.providerEnvironment,
    // The provider's own name for the resource (a Railway service), where its id is opaque; the resource-name reader prefers it.
    ...(typeof value.serviceName === 'string' && value.serviceName ? { preparedNative: { projectName: value.serviceName } } : {}),
    ...(typeof value.engine === 'string' ? { data: { engine: value.engine,
      ...(typeof value.engineVersion === 'number' || typeof value.engineVersion === 'string' ? { version: String(value.engineVersion) }
        : typeof value.version === 'string' ? { version: value.version } : {}),
      ...(value.providerConsole === undefined ? {} : { providerConsole: value.providerConsole }) } } : {}) });
  return parsed.success ? parsed.data : null;
}

/** Provider save results retain named opaque refs even after one save failed. */
export function managedDataConnections(value: unknown) {
  const saved = isRecord(value) && isRecord(value.connectionSave) ? value.connectionSave : value;
  if (!isRecord(saved) || !isRecord(saved.connections)) return [];
  return Object.entries(saved.connections).flatMap(([name, reference]) => isRecord(reference)
    && typeof reference.ref === 'string' && typeof reference.resourceRevision === 'number'
    ? [{ name, ref: reference.ref, resourceRevision: reference.resourceRevision }] : []);
}
