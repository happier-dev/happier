import { joinHappierFacts, resolveHappierRoleRunsAsPresentation } from '@happier-dev/plugin-ui/presentation';
import * as React from 'react';
import type { RoleRunsAsV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import type { RoleWorkspaceWritesV1 } from '@happier-dev/protocol/prompts/roles/roleWorkspaceWritesV1';
import { describeRolePurpose, type RoleCatalogEntry } from '@/sync/domains/roles/roleCatalog';
import { describeArtifactTeam } from '@/components/artifacts/owner/groupArtifactsByOwner';
import { t } from '@/text';
import { useRoleEnginePresentation } from './useRoleEnginePresentation';

export function describeRoleRunsAs(kind: RoleRunsAsV1['kind']) {
  return resolveHappierRoleRunsAsPresentation(kind, {
    session: t('roles.settings.runsAsSession'), background_run: t('roles.settings.runsAsBackgroundRun'),
  }).label;
}

/** The answer to "Can change files", in the words of a Role's own page. */
export function describeRoleWorkspaceWrites(workspaceWrites: RoleWorkspaceWritesV1): string {
  switch (workspaceWrites) {
    case 'deny': return t('roles.settings.changeFilesNever');
    case 'ask': return t('roles.settings.changeFilesAsk');
    case 'allow': return t('roles.settings.changeFilesYes');
  }
}

export function describeRoleSource(entry: Pick<RoleCatalogEntry, 'source' | 'pluginDisplayName' | 'owner' | 'ownerDisplayName'>): string {
  const team = describeArtifactTeam(entry);
  if (team) return team;
  switch (entry.source) {
    case 'built_in': return t('roles.settings.sourceBuiltIn');
    case 'user': return t('roles.settings.sourceYours');
    case 'shared': return t('roles.settings.sourceShared');
    case 'plugin': return entry.pluginDisplayName
      ? t('roles.settings.sourcePlugin', { plugin: entry.pluginDisplayName }) : t('roles.settings.groupPlugins');
  }
}

/**
 * A role row's one line (lab `settings:a`): what the role is for. An engine this Account has not enabled needs
 * a choice first, so its row says that instead.
 */
export function describeRoleRow(
  entry: Readonly<{ role: Pick<RoleCatalogEntry['role'], 'roleId' | 'instructions' | 'engine'> }>,
  engine: Readonly<{ label: string | null; unavailable: boolean }>,
): string {
  return engine.unavailable && entry.role.engine
    ? joinHappierFacts(engine.label, t('roles.rail.chooseEngine'))
    : describeRolePurpose(entry.role);
}

export function useDescribeRoleRow(): (entry: RoleCatalogEntry) => string {
  const presentEngine = useRoleEnginePresentation(undefined, { namesDefault: false });
  return React.useCallback((entry) => {
    const engine = presentEngine(entry.role.engine);
    // The row's mark is the pinned agent's own, so its line starts at the model.
    return describeRoleRow(entry, { label: engine.choiceLabel, unavailable: engine.unavailable });
  }, [presentEngine]);
}
