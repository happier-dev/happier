import type { DeploymentBackupConfigurationV1, DeploymentEnvironmentDetailV1, DeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/contracts/v1';
import { parseDeploymentComposeSourceV1, type EnvironmentSecretBindingV1 } from '@happier-dev/protocol/deployments/storedAppInputV1';
import { readDeploymentBackupManagedTargetLinkIdV1 } from '@happier-dev/protocol/deployments/deploymentBackupActionsV1';
import type { DeploymentBackupConfigureInputV1 } from '@happier-dev/protocol/deployments/deploymentBackupConfigureV1';

import { hasDeploymentArtifactContentV1, isLiveDeploymentContentRowV1, type LiveDeploymentContentRowV1 } from '@happier-dev/protocol/deployments/deploymentArtifactContentReferenceV1';

import { readDeploymentEnvironmentArtifactV1 } from '../artifacts/deploymentArtifacts.js';

export function isCurrentDeploymentTargetLinkV1<T extends Pick<DeploymentTargetLinkHeaderV1, 'state' | 'contentArtifactId' | 'deletedAtMs' | 'detachedAtMs'>>(
    link: T,
): link is LiveDeploymentContentRowV1<T> {
    return isLiveDeploymentContentRowV1(link) && link.state !== 'detached' && link.detachedAtMs === undefined;
}

type TemplateDatabase = NonNullable<NonNullable<NonNullable<DeploymentEnvironmentDetailV1['content']>['template']>['data']>[number];

/** The exact literal database name declared in a template's runtime bindings. */
export function readDeploymentDatabaseRuntimeNameV1(data: TemplateDatabase, bindings: readonly EnvironmentSecretBindingV1[]): string | null {
    return readDeploymentRuntimeLiteralVariableV1(bindings, data.variables?.database ?? data.logicalBackup?.database);
}

export function readDeploymentRuntimeLiteralVariableV1(bindings: readonly EnvironmentSecretBindingV1[], key: string | undefined): string | null {
    const binding = key ? bindings.find(row => row.purpose === 'variable' && row.phase === 'runtime' && row.name === key) : undefined;
    return binding?.purpose === 'variable' && binding.source.kind === 'value' ? binding.source.value || null : null;
}

/** Move extracts into a dedicated PostgreSQL service on the supported native data target. */
export async function isDeploymentDatabaseMoveCandidateV1(
    content: Pick<NonNullable<DeploymentEnvironmentDetailV1['content']>, 'definition' | 'template'>,
    runtimeTargetLink: DeploymentTargetLinkHeaderV1 | null,
): Promise<boolean> {
    if (!selectDeploymentSingleDataMachineV1(runtimeTargetLink)) return false;
    const data = content.template?.data;
    const definition = content.definition;
    if (definition.kind !== 'stored' || data?.length !== 1 || data[0]?.engine !== 'postgres') return false;
    let source: Record<string, unknown>;
    try { source = await parseDeploymentComposeSourceV1(definition.document); }
    catch { return false; }
    const services = source.services;
    if (!services || typeof services !== 'object' || Array.isArray(services)) return false;
    const selected = definition.services.length ? definition.services : Object.keys(services);
    if (selected.length !== 1 || selected[0] !== data[0].service) return false;
    const service = (services as Record<string, unknown>)[selected[0]];
    if (!service || typeof service !== 'object' || Array.isArray(service)) return false;
    // Compose also starts dependencies of an explicitly selected service.
    const dependencies = (service as Record<string, unknown>).depends_on;
    return dependencies === undefined || Array.isArray(dependencies) && dependencies.length === 0
        || dependencies !== null && typeof dependencies === 'object' && Object.keys(dependencies).length === 0;
}

/** A Link can retain custody after its placement is withdrawn. */
export function hasDeploymentRuntimeTargetPlacementV1(link: Pick<DeploymentTargetLinkHeaderV1, 'source' | 'members' | 'state'>): boolean {
    return link.state !== 'none' && (link.source.kind === 'plugin' || link.members.length > 0);
}

/** Retained custody is not serving authority; only the Environment pointer selects runtime. */
export function selectDeploymentRuntimeTargetLinkV1(
    detail: Readonly<{ environment: Pick<DeploymentEnvironmentDetailV1['environment'], 'runtimeTargetLinkId'>;
        targetLinks: readonly Readonly<{ targetLink: DeploymentTargetLinkHeaderV1 }>[] }>,
) {
    const link = detail.targetLinks.find(({ targetLink }) => targetLink.id === detail.environment.runtimeTargetLinkId)?.targetLink;
    return link && isCurrentDeploymentTargetLinkV1(link) && hasDeploymentRuntimeTargetPlacementV1(link) ? link : null;
}

/** Backups capture the same runtime data target and its one serving deployment. */
export function deploymentBackupTargetOperands(detail: Parameters<typeof deploymentDataTargetOperands>[0],
    configuration: DeploymentBackupConfigurationV1) {
    if (readDeploymentBackupManagedTargetLinkIdV1(configuration.sources)) return null;
    const target = deploymentDataTargetOperands(detail);
    const deploymentId = detail.runtimeTargetLink?.activeDeploymentId;
    return target && deploymentId ? { ...target, deploymentId, configRevision: configuration.configRevision } : null;
}

/** Native services share runtime membership; data custody needs one unambiguous Machine. */
export function selectDeploymentSingleDataMachineV1(runtimeTargetLink: DeploymentTargetLinkHeaderV1 | null):
    DeploymentTargetLinkHeaderV1['members'][number] | null {
    return runtimeTargetLink?.targetKind === 'ownServer' && runtimeTargetLink.members.length === 1
        ? runtimeTargetLink.members[0]! : null;
}

/** A local repository lives on the Machine that runs the selected backup. */
export function selectDeploymentLocalBackupMachineV1(detail: Readonly<{
    environment: Pick<DeploymentEnvironmentDetailV1['environment'], 'controllerMachineId'>;
    runtimeTargetLink: DeploymentTargetLinkHeaderV1 | null;
}>, source: DeploymentBackupConfigurationV1['sources'] | Readonly<{ managedTargetLinkId?: string }>):
    Readonly<{ machineId: string; installationId: string | null }> | null {
    const managedTargetLinkId = 'length' in source ? readDeploymentBackupManagedTargetLinkIdV1(source) : source.managedTargetLinkId;
    if (!managedTargetLinkId) {
        return selectDeploymentSingleDataMachineV1(detail.runtimeTargetLink);
    }
    return selectDeploymentControllerBackupMachine(detail.environment);
}

function selectDeploymentControllerBackupMachine(environment: Pick<DeploymentEnvironmentDetailV1['environment'], 'controllerMachineId'>) {
    return environment.controllerMachineId ? { machineId: environment.controllerMachineId, installationId: null } : null;
}

/** Configure can prepare a draft before a runtime has been linked. */
export function selectDeploymentBackupConfigureMachineV1(detail: Parameters<typeof selectDeploymentLocalBackupMachineV1>[0],
    source: Readonly<{ managedTargetLinkId: string | undefined; intent: DeploymentBackupConfigureInputV1['intent'] }>) {
    if (source.intent === 'markNotNeeded' || detail.runtimeTargetLink?.targetKind !== 'ownServer') {
        return selectDeploymentControllerBackupMachine(detail.environment);
    }
    return selectDeploymentLocalBackupMachineV1(detail, source.managedTargetLinkId ? { managedTargetLinkId: source.managedTargetLinkId } : {});
}

export async function resolveDeploymentBackupConfigurePlacementV1(input: DeploymentBackupConfigureInputV1,
    detail: Readonly<{ environment: DeploymentEnvironmentDetailV1['environment']; targetLinks: readonly DeploymentTargetLinkHeaderV1[] }>,
    open: (artifactId: string) => Promise<Parameters<typeof readDeploymentEnvironmentArtifactV1>[1]>) {
    const { environment } = detail;
    let sources = 'configuration' in input ? input.configuration.sources : undefined;
    if (input.intent === 'rekeyAndSave') {
        const artifact = hasDeploymentArtifactContentV1(environment) ? await open(environment.contentArtifactId) : null;
        const opened = readDeploymentEnvironmentArtifactV1(environment, artifact);
        if (!opened.ok) return { ok: false as const, error: opened.error, errorCode: opened.error, failureCause: opened.failureCause };
        const backup = opened.content.backup;
        if (!backup || 'notNeeded' in backup) return { ok: false as const, error: 'backup_required', errorCode: 'backup_required' };
        sources = backup.sources;
    }
    const selected = selectDeploymentBackupConfigureMachineV1({ environment, runtimeTargetLink: selectDeploymentRuntimeTargetLinkV1({
        environment, targetLinks: detail.targetLinks.map(targetLink => ({ targetLink })),
    }) }, { intent: input.intent, managedTargetLinkId: sources && readDeploymentBackupManagedTargetLinkIdV1(sources) });
    return { ok: true as const, machineId: selected?.machineId ?? null };
}

/** Stateful data operations require one unambiguous runtime data owner. */
export function deploymentDataTargetOperands(detail: Readonly<{
    environment: Pick<DeploymentEnvironmentDetailV1['environment'], 'id' | 'revision'>;
    runtimeTargetLink: DeploymentTargetLinkHeaderV1 | null;
}>) {
    const link = detail.runtimeTargetLink;
    const member = selectDeploymentSingleDataMachineV1(link);
    if (!link || !member) return null;
    return {
        environmentId: detail.environment.id,
        expectedRevision: detail.environment.revision,
        machineId: member.machineId,
        installationId: member.installationId,
        targetLinkId: link.id,
    };
}

type ManagedDataLinkHeader = Pick<DeploymentTargetLinkHeaderV1, 'role' | 'source' | 'contentArtifactId' | 'deletedAtMs' | 'detachedAtMs' | 'state'>;

export function isCurrentManagedDataLinkV1<T extends ManagedDataLinkHeader>(targetLink: T): targetLink is LiveDeploymentContentRowV1<T> {
    return targetLink.role === 'data' && targetLink.source.kind === 'plugin' && isCurrentDeploymentTargetLinkV1(targetLink);
}

/** Portable managed backup/restore supports admitted PostgreSQL plugin data links only (Neon, Supabase, Railway Postgres). */
export function isManagedPostgresqlDataLinkV1(link: Readonly<{
    targetLink: ManagedDataLinkHeader;
    content?: Readonly<{ data?: Readonly<{ engine?: string }> | null }> | null;
}>, declaredEngineId?: string | null): boolean {
    if (!isCurrentManagedDataLinkV1(link.targetLink)) return false;
    const engine = (declaredEngineId ?? link.content?.data?.engine)?.toLowerCase();
    return engine === 'postgres' || engine === 'postgresql';
}

/** Controller-hosted operands for an admitted managed PostgreSQL link (no own-server deploymentId). */
export function deploymentManagedPostgresqlBackupTargetOperands(detail: Readonly<{
    environment: Pick<DeploymentEnvironmentDetailV1['environment'], 'id' | 'revision' | 'controllerMachineId'>;
}>, targetLinkId: string, installationId: string | null) {
    const machineId = detail.environment.controllerMachineId;
    if (!machineId || !installationId) return null;
    return {
        environmentId: detail.environment.id,
        expectedRevision: detail.environment.revision,
        machineId,
        installationId,
        targetLinkId,
    };
}
