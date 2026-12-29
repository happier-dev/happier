import { DeploymentBackupConfigurationV1Schema, validateDeploymentBackupDestinationConfigurationV1, isSettledEnvironmentSecretBindingV1, type DeploymentBackupConfigurationV1, type DeploymentBackupRetentionV1, type DeploymentEnvironmentBackupV1, type EnvironmentSecretBindingInputV1 } from '@happier-dev/deployments/contracts/v1';
import { isRecord } from '@happier-dev/protocol/common/records';
import { readDeploymentBackupManagedTargetLinkIdV1 } from '@happier-dev/protocol/deployments/deploymentBackupActionsV1';
import { parseDeploymentComposeSourceV1 } from '@happier-dev/protocol/deployments/storedAppInputV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { isBackupVaultDestinationRefV1 } from '@happier-dev/protocol/plugins/contributions/backupDestinations';

import { readSQLiteRuntimeAvailabilityV1, type SQLiteRuntimeUnavailableV1 } from './sqliteRuntime.js';
import type { DeploymentEnvironmentContentV1 } from '@happier-dev/deployments/contracts/v1';

type Destination = Readonly<{ ref: DeploymentBackupConfigurationV1['destinationRef']; occurrenceId: string;
    descriptor: Parameters<typeof validateDeploymentBackupDestinationConfigurationV1>[0]['descriptor'] }>;
type ConfigurationFailure = Readonly<{ ok: false; code: 'invalid_backup_configuration' | 'invalid_backup_sources'
    | 'destination_changed' | 'environment_mismatch' | 'invalid_destination_config' | 'unsupported_credential_role' }>;
export type DeploymentBackupConfigurationPreparationV1 = ConfigurationFailure | SQLiteRuntimeUnavailableV1 | Readonly<{ ok: true;
    configuration: DeploymentBackupConfigurationV1; bindingState: 'bound' | 'needsBinding'; missingRoles: string[] }>;

/** Stable native dump identity, including services namespaced by catalog Add. */
export function createDeploymentDumpBackupSourceIdV1(service: string): string {
    return JSON.stringify(['dump', service]);
}

/** The canonical logical dump choice used by native inventory and catalog intent authoring. */
export function createDeploymentDumpBackupSourceV1(service: string): Extract<DeploymentBackupConfigurationV1['sources'][number], { kind: 'dump' }> {
    return { kind: 'dump', sourceId: createDeploymentDumpBackupSourceIdV1(service), service, consistency: 'logical' };
}

export function createDeploymentManagedPostgresqlBackupSourceV1(targetLinkId: string) {
    return { ...createDeploymentDumpBackupSourceV1(targetLinkId), managedTargetLinkId: targetLinkId };
}

/** Definition review offers declared logical sources. Native admission proves on-demand engine support. */
export function createDeploymentLogicalBackupSourceChoicesV1(data: NonNullable<DeploymentEnvironmentContentV1['template']>['data'],
    services: readonly string[]): DeploymentBackupConfigurationV1['sources'] {
    return (data ?? []).flatMap(row => {
        if (!services.includes(row.service) || !(row.engine === 'postgres' && row.logicalBackup?.adapter === 'postgres-v1'
            || (row.engine === 'mysql' || row.engine === 'mariadb') && row.logicalBackup?.adapter === 'mysql-v1'
            || row.engine === 'mongo' && row.logicalBackup?.adapter === 'mongo-v1'
            || row.engine === 'sqlite' && row.logicalBackup?.adapter === 'sqlite-v1' && row.logicalBackup.path
                && readSQLiteRuntimeAvailabilityV1().ok)) return [];
        return [createDeploymentDumpBackupSourceV1(row.service)];
    });
}

/**
 * A database added to an Environment whose own services are backed up joins those backups: its page promises copies.
 * One that was already there and isn't copied was left out by someone, and a managed database's backup holds only itself.
 */
export function reconcileDeploymentAddedDataServicesV1(content: DeploymentEnvironmentContentV1,
    template: NonNullable<DeploymentEnvironmentContentV1['template']>): DeploymentEnvironmentContentV1 {
    const updated = { ...content, template };
    const { backup } = content;
    if (!backup || 'notNeeded' in backup || readDeploymentBackupManagedTargetLinkIdV1(backup.sources)) return updated;
    const known = new Set([...(content.template?.data ?? []), ...backup.sources].map(row => row.service));
    const added = (template.data ?? []).filter(row => !known.has(row.service));
    const sources = createDeploymentLogicalBackupSourceChoicesV1(added, added.map(row => row.service));
    return sources.length ? { ...updated, backup: { ...backup, sources: [...backup.sources, ...sources],
        configRevision: backup.configRevision + 1 } } : updated;
}

export type DeploymentDataOutsideBackupV1 = Readonly<{ databases: readonly string[];
    volumes: readonly Readonly<{ service: string; volume: string }>[] }>;

/** What this Environment keeps that the saved sources do not copy. A Compose file that can't be read names no volumes. */
export async function readDeploymentDataOutsideBackupV1(content: Pick<DeploymentEnvironmentContentV1, 'definition' | 'template'>,
    sources: DeploymentBackupConfigurationV1['sources']): Promise<DeploymentDataOutsideBackupV1> {
    const data = content.template?.data ?? [];
    const copied = new Set(sources.map(source => source.service));
    const dumps = new Set(sources.flatMap(source => source.kind === 'dump' ? [source.service] : []));
    const seen = new Set(sources.flatMap(source => source.kind === 'volume' ? [source.volume] : []));
    const catalogVolumes = content.template?.volumes ?? [];
    const databases = data.map(row => row.service).filter(service => {
        if (dumps.has(service)) return false;
        const mounts = catalogVolumes.filter(volume => volume.service === service);
        return mounts.length ? mounts.some(volume => !seen.has(volume.id)) : !copied.has(service);
    });
    // The database label stands for its catalog mounts. Other mounts on that service are independent.
    const named = new Set([...databases, ...dumps]);
    const volumes = (await readDefinitionVolumes(content)).filter(({ service, volume }) => {
        if (seen.has(volume)) return false;
        if (named.has(service)) {
            const mounts = catalogVolumes.filter(entry => entry.service === service);
            if (!mounts.length || mounts.some(entry => entry.id === volume)) return false;
        }
        seen.add(volume);
        return true;
    });
    return { databases, volumes };
}

async function readDefinitionVolumes({ definition, template }: Pick<DeploymentEnvironmentContentV1, 'definition' | 'template'>) {
    if (definition.kind !== 'stored') return (template?.volumes ?? []).map(({ id, service }) => ({ service, volume: id }));
    let source: Record<string, unknown>;
    try { source = await parseDeploymentComposeSourceV1(definition.document); }
    catch { return []; }
    const services = isRecord(source.services) ? source.services : {};
    const declared = isRecord(source.volumes) ? source.volumes : {};
    return (definition.services.length ? definition.services : Object.keys(services)).flatMap(service => {
        const row = services[service];
        return (isRecord(row) && Array.isArray(row.volumes) ? row.volumes : []).flatMap((mount: unknown) => {
            const volume = typeof mount === 'string' ? mount.split(':')[0]
                : isRecord(mount) && mount.type === 'volume' ? mount.source : undefined;
            return typeof volume === 'string' && Object.hasOwn(declared, volume) ? [{ service, volume }] : [];
        });
    });
}

/** Stable native volume identity, including catalog Add resource aliases. */
export function createDeploymentVolumeBackupSourceIdV1(service: string, volume: string): string {
    return JSON.stringify(['volume', service, volume]);
}

/** Configure admission consumes the selected catalog descriptor and the opened Environment bindings once. */
export function prepareDeploymentBackupConfigurationV1(input: Readonly<{ environmentId: string; configuration: unknown;
    data?: NonNullable<DeploymentEnvironmentContentV1['template']>['data'];
    destination: Destination; bindings: readonly EnvironmentSecretBindingInputV1[] }>): DeploymentBackupConfigurationPreparationV1 {
    const raw = input.configuration;
    const withDefault = raw && typeof raw === 'object' && !Array.isArray(raw)
        ? { retention: { kind: 'keepEverything' }, ...raw } : raw;
    const parsed = DeploymentBackupConfigurationV1Schema.safeParse(withDefault);
    if (!parsed.success) return { ok: false, code: parsed.error.issues.some(issue => issue.path[0] === 'sources')
        ? 'invalid_backup_sources' : 'invalid_backup_configuration' };
    const configuration = parsed.data;
    const { destination } = input;
    if (configuration.destinationRef.pluginId !== destination.ref.pluginId || configuration.destinationRef.localId !== destination.ref.localId) {
        return { ok: false, code: 'destination_changed' };
    }
    if (configuration.ownership.environmentId !== input.environmentId) return { ok: false, code: 'environment_mismatch' };
    if (!validateDeploymentBackupDestinationConfigurationV1({ descriptor: destination.descriptor, config: configuration.config })) {
        return { ok: false, code: 'invalid_destination_config' };
    }
    for (const source of configuration.sources) {
        if (source.kind !== 'dump' || input.data?.find(row => row.service === source.service)?.logicalBackup?.adapter !== 'sqlite-v1') continue;
        const availability = readSQLiteRuntimeAvailabilityV1();
        if (!availability.ok) return availability;
    }
    const roles = destination.descriptor.credentialRoles.map(entry => entry.role);
    if (configuration.credentialBindings.some(binding => !roles.includes(binding.role))) return { ok: false, code: 'unsupported_credential_role' };
    const credentialBindings = destination.descriptor.credentialRoles
        .filter(entry => entry.optional !== true || configuration.credentialBindings.some(binding => binding.role === entry.role))
        .map(({ role }) => ({ purpose: 'backupDestination' as const, configKey: 'destination' as const, role }));
    const missingRoles = credentialBindings.map(binding => binding.role).filter(role => !input.bindings.some(binding => binding.purpose === 'backupDestination'
        && binding.configKey === 'destination' && binding.role === role && isSettledEnvironmentSecretBindingV1(binding)));
    return { ok: true, configuration: { ...configuration, credentialBindings, occurrenceId: destination.occurrenceId },
        bindingState: missingRoles.length ? 'needsBinding' : 'bound', missingRoles };
}

/** Retention changes preserve the capture identity used by existing snapshots. */
export function prepareDeploymentBackupRetentionV1(input: Readonly<{ currentBackup?: DeploymentEnvironmentBackupV1;
    configRevision: number; retention: DeploymentBackupRetentionV1 }>): Readonly<{ ok: true;
    configuration: DeploymentBackupConfigurationV1 }> | Readonly<{ ok: false; code: 'backup_required' | 'stale_input' }> {
    if (!input.currentBackup || 'notNeeded' in input.currentBackup) return { ok: false, code: 'backup_required' };
    if (input.currentBackup.configRevision !== input.configRevision) return { ok: false, code: 'stale_input' };
    return { ok: true, configuration: { ...input.currentBackup, retention: input.retention } };
}

/**
 * Whether a copy matches the Environment's current backup place. Without a saved destination there is nothing to compare.
 */
export function isDeploymentBackupInSavedPlaceV1(copy: Pick<DeploymentBackupConfigurationV1, 'destinationRef' | 'config'>,
    saved: DeploymentEnvironmentBackupV1 | undefined): boolean {
    if (!saved || 'notNeeded' in saved) return true;
    return sameStrictJsonValue({ destinationRef: copy.destinationRef, config: copy.config },
        { destinationRef: saved.destinationRef, config: saved.config });
}

/**
 * A recorded Vault can use the requester's Vault reader after the backup place changes.
 * Other copies need matching saved destination settings. Actual read access is decided when the repository opens.
 */
export function canOpenRecordedDeploymentBackupV1(copy: Pick<DeploymentBackupConfigurationV1, 'destinationRef' | 'config'>,
    saved: DeploymentEnvironmentBackupV1 | undefined): boolean {
    return isBackupVaultDestinationRefV1(copy.destinationRef) || isDeploymentBackupInSavedPlaceV1(copy, saved);
}

/** The Action host supplies its current configuration and authored-backup Automation lookup, not caller booleans. */
export function prepareDeploymentBackupNotNeededV1(input: Readonly<{ currentBackup?: DeploymentEnvironmentBackupV1;
    activeAutomationIds: readonly string[] }>): Readonly<{ ok: true; backup: { notNeeded: true } }>
    | Readonly<{ ok: false; code: 'active_backup_configuration' | 'active_backup_automation' }> {
    if (input.currentBackup && !('notNeeded' in input.currentBackup)) return { ok: false, code: 'active_backup_configuration' };
    if (input.activeAutomationIds.length) return { ok: false, code: 'active_backup_automation' };
    return { ok: true, backup: { notNeeded: true } };
}
