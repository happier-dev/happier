import { readPlatformResourceName, type DeploymentEnvironmentReadDetailV1 } from '@happier-dev/deployments';
import type { DeploymentBackupSourceV1, DeploymentReceiptDetailV1 } from '@happier-dev/deployments/contracts/v1';
import { readDeploymentBackupManagedTargetLinkIdV1 } from '@happier-dev/protocol/deployments/deploymentBackupActionsV1';
import type { DeploymentDatabaseSizeV1 } from '@happier-dev/protocol/deployments/deploymentReadsV1';
import { formatHappierDataBytesParts } from '@happier-dev/plugin-ui/presentation';

import { t } from '@/text';

/** Images alone are not a complete roster. Only the active, approved native plan can prove a service was omitted. */
export function readDeploymentNativeServiceRoster(
  environmentId: string,
  link: DeploymentEnvironmentReadDetailV1['runtimeTargetLink'],
  receipt: Pick<DeploymentReceiptDetailV1, 'deployment' | 'content'> | null,
): readonly string[] | undefined {
  if (link?.targetKind !== 'ownServer' || !receipt || receipt.deployment.environmentId !== environmentId
    || receipt.deployment.targetLinkId !== link.id || receipt.deployment.id !== link.activeDeploymentId) return undefined;
  const basis = receipt.content?.ownServer?.approvedInputBasis;
  return basis?.environmentId === environmentId && basis.targetLinkId === link.id ? basis.services : undefined;
}

type Database = NonNullable<NonNullable<NonNullable<DeploymentEnvironmentReadDetailV1['content']>['template']>['data']>[number];
const engineNames: Record<Database['engine'], string> = {
  postgres: 'PostgreSQL', mysql: 'MySQL', mariadb: 'MariaDB', mongo: 'MongoDB', sqlite: 'SQLite', redis: 'Redis',
};

/** Template and provider-produced database facts share one engine presentation. */
export function databaseEngineTitle(data: Readonly<{ engine: string; version?: string }>): string {
  const names: Readonly<Record<string, string>> = engineNames;
  return `${names[data.engine] ?? data.engine}${data.version ? ` ${data.version}` : ''}`;
}

/** Images whose repository name differs from the engine they run. */
const engineByImageName: ReadonlyMap<string, Database['engine']> = new Map([
  ['postgresql', 'postgres'], ['postgis', 'postgres'], ['pgvector', 'postgres'], ['timescaledb', 'postgres'], ['mongodb', 'mongo'],
]);

/** The database an image runs, by the last part of its repository name; registry, tag and digest don't count. */
export function readImageDatabaseEngine(image: string): Database['engine'] | null {
  const name = image.split('@')[0]!.split('/').pop()!.split(':')[0]!;
  return engineByImageName.get(name) ?? (name !== 'sqlite' && Object.hasOwn(engineNames, name) ? name as Database['engine'] : null);
}

type TargetLinks = DeploymentEnvironmentReadDetailV1['targetLinks'];

/** A database linked from its provider: the name the provider gave it, else its engine. */
export function managedDatabaseTitle(content: TargetLinks[number]['content'] | undefined): string {
  return readPlatformResourceName(content ?? undefined) ?? databaseEngineTitle(content?.data ?? { engine: 'postgres' });
}

/** What a backup copies, in a person's words. A linked database is stored by its link id, which is not a name. */
export function backupSourceTitle(source: DeploymentBackupSourceV1, targetLinks: TargetLinks = []): string {
  if (source.kind === 'volume') return t('projects.deployments.backupSourceVolume', { service: source.service, volume: source.volume });
  const linkId = readDeploymentBackupManagedTargetLinkIdV1([source]);
  return t('projects.deployments.backupSourceDump', { service: linkId === undefined ? source.service
    : managedDatabaseTitle(targetLinks.find(row => row.targetLink.id === linkId)?.content) });
}

/**
 * The size the owner (DB-SIZE-1113) measured, or why it has none: never a guessed figure. Under a "Size" head or
 * label the reason does not say "Size" again (SERVICES-ACCEPT-1116 F8); on a line of its own it does.
 */
export function describeDatabaseSize(size: DeploymentDatabaseSizeV1['size'] | null, placement: 'labelled' | 'inline'): string {
  if (size === null) return '—';
  if (size.status === 'available') {
    const parts = formatHappierDataBytesParts(size.bytes, { kind: 'storage' });
    const text = `${parts.value} ${parts.unit}`;
    return size.measurement === 'table_bytes_estimate'
      ? t('projects.deployments.services.sizeAbout', { size: text })
      : text;
  }
  const labelled = placement === 'labelled';
  if (size.reason === 'unsupported_engine') {
    return labelled ? t('projects.deployments.services.sizeCellUnsupported') : t('projects.deployments.services.sizeUnsupported');
  }
  if (size.reason === 'active_deployment_required') {
    return labelled ? t('projects.deployments.services.sizeCellAfterDeploy') : t('projects.deployments.services.sizeAfterDeploy');
  }
  if (size.reason === 'read_role_setup_required') {
    return labelled ? t('projects.deployments.services.sizeCellAfterReadAccess') : t('projects.deployments.services.sizeAfterReadAccess');
  }
  return labelled ? t('projects.deployments.services.sizeCellUnavailable') : t('projects.deployments.services.sizeUnavailable');
}
