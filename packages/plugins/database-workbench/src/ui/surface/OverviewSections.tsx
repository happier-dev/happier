import * as React from 'react';
import type { DatabaseDescriptorV1 } from '@happier-dev/plugin-sdk/database';
import { Item, ItemGroup, usePluginTranslation } from '@happier-dev/plugin-ui';
import { useDatabaseAccess } from '../hooks.js';
import { databaseCurrentAgentAccessLabel } from './databaseAccessCopy.js';

/**
 * Where Happier found a discovered database (lab dbFind-overview): the variable and the service or file that named it,
 * with the address it points at. Nothing about it was saved, so a database connected by hand has no such section.
 */
export function OverviewSource(props: Readonly<{ descriptor: DatabaseDescriptorV1; endpointLabel: string | null }>) {
  const t = usePluginTranslation();
  const { target, origin } = props.descriptor;
  if (target.kind !== 'worktree') return null;
  const { source } = target;
  // The person chose this file, so nothing was found for them.
  if (source.kind === 'sqlite_file') return (
    <ItemGroup title={source.readOnly
      ? t('plugins.database.overview.sqliteReadOnly', 'SQLite file, opened read-only')
      : t('plugins.database.overview.sqlite', 'SQLite file')}
    >
      <Item title={source.path} />
    </ItemGroup>
  );
  const title = t('plugins.database.overview.foundIn', '{variable} in {place}', {
    variable: source.variable, place: source.kind === 'env_file' ? source.path : origin.label,
  });
  return (
    <ItemGroup
      title={t('plugins.database.overview.found', 'Where Happier found it')}
      description={t('plugins.database.overview.foundDescription',
        'Found automatically; nothing was saved. If the address changes, the database follows it.')}
    >
      <Item title={title} {...(props.endpointLabel ? { subtitle: props.endpointLabel, identifier: 'subtitle' as const } : {})} />
    </ItemGroup>
  );
}

/**
 * Who can change data here and what agents can do (lab dbFind-overview), as facts. They are changed where the access
 * word at the database's name opens them. Access is read on demand only (that word's sheet), so this section shows
 * what is already known, and promises agents only when it can say their level (review D-2c).
 */
export function OverviewAccess(props: Readonly<{ targetKey: string }>) {
  const t = usePluginTranslation();
  const access = useDatabaseAccess(props.targetKey, false);
  if (!access.summary) return null;
  const agents = access.environmentTarget !== null || access.value?.setBy === 'environment'
    ? t('plugins.database.access.byEnvironment', 'Set by the Environment')
    : (access.value?.setBy === 'machine' || access.value?.setBy === 'connectionOwner')
      && access.status !== 'unavailable' && access.status !== 'stale'
      ? databaseCurrentAgentAccessLabel(t, access.value)
      : undefined;
  return (
    <ItemGroup
      title={t('plugins.database.access.section', 'Access')}
      description={agents
        ? t('plugins.database.access.sectionDescription', 'Who can change data here, and what agents can do.')
        : t('plugins.database.access.sectionDescriptionEditing', 'Who can change data here.')}
    >
      <Item
        title={t('plugins.database.access.editing', 'Editing from Happier')}
        detail={access.canWrite ? t('plugins.database.overview.on', 'On') : t('plugins.database.overview.off', 'Off')}
      />
      {agents ? <Item title={t('plugins.database.access.agents', 'Agents')} detail={agents} /> : null}
    </ItemGroup>
  );
}
