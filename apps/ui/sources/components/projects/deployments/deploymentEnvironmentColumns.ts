import { resolveInstalledPluginText } from '@/sync/domains/plugins/ui/installedPluginText';
import { t } from '@/text';
import { admitPluginListFilterFieldV1, type AdmittedPluginListFilterFieldV1 } from '@happier-dev/plugin-sdk/ui';
import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/public-types';
import type { PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import type { PluginLocalizedTextResolver } from '@/sync/domains/plugins/ui/i18n';
import { resolveCollectionExtensionColumnLayout } from '@/components/ui/lists/collection/collectionColumns';

export type DeploymentEnvironmentBuiltinColumn = Readonly<{
  key: 'lastDeploy' | 'runsOn' | 'state';
  title: string;
  subtitle?: string;
  description: string;
  minWidth: number;
  priority: number;
  align?: 'end';
  listColumn: true;
}>;

export type DeploymentEnvironmentResourceColumn = Readonly<{
  key: string;
  title: string;
  description: string;
  source: string;
  minWidth: number;
  maxWidth?: number;
  priority: number;
  align?: 'start' | 'end';
  defaultHidden?: boolean;
  listColumn: true;
  pluginId: string;
  field: AdmittedPluginListFilterFieldV1;
}>;
export type DeploymentEnvironmentColumn = DeploymentEnvironmentBuiltinColumn | DeploymentEnvironmentResourceColumn;
export type DeploymentEnvironmentBylineFact = Pick<DeploymentEnvironmentResourceColumn, 'title' | 'source' | 'field' | 'pluginId'>;

/**
 * An Environment row's columns, as the rows draw them and the Columns menu names them: one declaration, so the menu
 * and the table never disagree. A Machine's own page leaves out the Machine they all run on.
 */
export function deploymentEnvironmentColumns(hereMachine: boolean, projection?: PluginUiProjectionModel | null,
  localize?: PluginLocalizedTextResolver): readonly DeploymentEnvironmentColumn[] {
  return deploymentEnvironmentFields(hereMachine, projection, localize).columns;
}

export function deploymentEnvironmentFields(hereMachine: boolean, projection?: PluginUiProjectionModel | null,
  localize: PluginLocalizedTextResolver = (_pluginId, value) => resolvePluginLocalizedStringV2Text(value)) {
  const byline: DeploymentEnvironmentBylineFact[] = [];
  const pluginColumns = Object.values(projection?.listExtensionsById ?? {}).flatMap(extension => extension.listExtension.entity !== 'service' ? []
    : (extension.listExtension.filterFields ?? []).flatMap(field => {
      const admitted = admitPluginListFilterFieldV1({ pluginId: extension.pluginId, field, factKeys: NO_FACT_KEYS });
      if (admitted.kind !== 'admitted') return [];
      const source = resolveInstalledPluginText(extension.pluginId, 'displayName', projection?.installedPackagesById[extension.pluginId]?.displayName) ?? extension.pluginId;
      if (admitted.field.declaration.byline) {
        byline.push({ title: localize(extension.pluginId, field.title), source, pluginId: extension.pluginId, field: admitted.field });
      }
      const { column } = admitted.field.declaration;
      if (!column) return [];
      const subtitle = column.qualifier === undefined ? undefined : localize(extension.pluginId, column.qualifier);
      return [{ key: admitted.field.id, title: localize(extension.pluginId, column.title ?? field.title),
        ...(subtitle === undefined ? {} : { subtitle }),
        description: subtitle ?? localize(extension.pluginId, field.title),
        source,
        ...resolveCollectionExtensionColumnLayout(column),
        ...(column.width === undefined ? {} : { maxWidth: column.width }),
        ...(column.align === undefined ? {} : { align: column.align }),
        ...(column.defaultHidden === undefined ? {} : { defaultHidden: column.defaultHidden }),
        listColumn: true as const, pluginId: extension.pluginId, field: admitted.field }];
    }));
  const columns: readonly DeploymentEnvironmentColumn[] = [
    // "469b2bb · 10m ago": keep built-in columns compact so the flex Environment name claims available desktop width.
    { key: 'lastDeploy', title: t('projects.deployments.services.columnLastDeploy'),
      description: t('projects.deployments.services.columnLastDeployDescription'), minWidth: 120, priority: 4, listColumn: true },
    ...(hereMachine ? [] : [{ key: 'runsOn' as const, title: t('projects.deployments.services.columnRunsOn'),
      description: t('projects.deployments.services.columnRunsOnDescription'), minWidth: 116, priority: 3, listColumn: true as const }]),
    ...pluginColumns,
    // Keep State ahead of optional telemetry facts when the title has reached its minimum width.
    { key: 'state', title: t('projects.deployments.services.columnState'),
      description: t('projects.deployments.services.columnStateDescription'), minWidth: 104, priority: 30, align: 'end', listColumn: true },
  ];
  return { columns, byline };
}

const NO_FACT_KEYS: ReadonlySet<string> = new Set();
