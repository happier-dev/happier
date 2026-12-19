import * as React from 'react';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { buildDeploymentNewDefinitionHref, type DeploymentNewDefinitionKind } from '@/components/projects/deployments/deploymentNavigation';
import { DEPLOYMENT_NEW_PROJECT_CHOICE_ID } from '@/components/projects/deployments/DeploymentProjectChoice';
import { useProjectSources } from '@/components/projects/sources/useProjectSources';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { resolveHomeDisplayLabel } from '@/components/settings/server/homeDisplayName';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { t } from '@/text';

/** Above this many Projects the menu offers search, as the Project field does. */
const SEARCH_FROM = 8;

/**
 * Store → Apps' secondary entries (S60-R09, lab `h:apps`): each picks the Project it will be listed in, then opens that
 * Project's own new-Environment draft on a compose or image definition. Nothing is created here.
 */
export function StoreAppDefinitionEntries(): React.ReactNode {
  // The same active Account scope the Project list reads, so the menu and its rows always agree.
  const scope = useActiveServerAccountScopeLifetime()?.scope ?? null;
  return scope ? <StoreAppDefinitionEntriesFor scope={scope} /> : null;
}

/**
 * The entries for one Account scope: one "New app" menu (S60 Store → Apps "secondary entries to New app"), whose two
 * definitions each choose their Project in a submenu. The Project list is read once the menu opens.
 */
export function StoreAppDefinitionEntriesFor({ scope }: Readonly<{ scope: ServerAccountScope }>): React.ReactNode {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  // Demand is sticky once opened, so reopening shows the held list instead of a fresh wait.
  const [demanded, setDemanded] = React.useState(false);
  const demand = React.useCallback(() => setDemanded(true), []);
  const { state: sources, controller } = useProjectSources(scope, { enabled: demanded });
  const projects = React.useMemo(() => [
    ...(sources.status === 'ready' ? [{ id: DEPLOYMENT_NEW_PROJECT_CHOICE_ID, title: t('capabilities.store.appPage.projectNew') }] : []),
    ...sources.rows.map(row => ({ id: row.id, title: row.name })),
  ], [sources.rows, sources.status]);
  // The catalog owner's state, not "no Projects": an unread or refused list says what it is and what to do.
  const unavailable = sources.status === 'offline'
    ? <SurfaceStateCard testID={`${TEST_ID}.offline`} size="line" kind="unavailable"
        title={t('projects.sources.offline', { home: resolveHomeDisplayLabel(getServerProfileById(scope.serverId), scope.serverId) })}
        action={{ label: t('common.retry'), onPress: () => { void controller.load(); } }} />
    : sources.status === 'refused'
      ? <SurfaceStateCard testID={`${TEST_ID}.refused`} size="line" kind="unavailable"
          title={t('capabilities.store.definitionProjectsRefused')} diagnosticCode={sources.issue} />
      : null;
  const emptyLabel = sources.status === 'ready' ? t('capabilities.store.definitionNoProjects') : t('common.loading');
  const items = React.useMemo((): DropdownMenuItem[] => DEFINITIONS.map(definition => ({
    id: definition.kind,
    testID: definition.testID,
    title: t(definition.titleKey),
    submenu: {
      title: t('capabilities.store.appPage.projectTitle'),
      items: projects.map(project => ({ id: `${definition.kind}:${project.id}`, title: project.title })),
      onOpen: demand,
      search: projects.length >= SEARCH_FROM,
      searchPlaceholder: t('capabilities.store.appPage.projectTitle'),
      emptyLabel,
      ...(unavailable ? { renderContent: () => unavailable } : {}),
    },
  })), [demand, emptyLabel, projects, unavailable]);
  return (
    <DropdownMenu
      testID={`${TEST_ID}.menu`}
      open={open}
      onOpenChange={next => {
        if (next) setDemanded(true);
        setOpen(next);
      }}
      items={items}
      matchTriggerWidth={false}
      onSelect={id => {
        const separator = id.indexOf(':');
        const kind = DEFINITIONS.find(definition => definition.kind === id.slice(0, separator))?.kind;
        if (separator < 0 || !kind) return;
        setOpen(false);
        const projectId = id.slice(separator + 1);
        router.push(buildDeploymentNewDefinitionHref({ serverId: scope.serverId,
          ...(projectId === DEPLOYMENT_NEW_PROJECT_CHOICE_ID ? {} : { projectSourceId: projectId }), kind }) as never);
      }}
      trigger={({ toggle }) => (
        <RoundButton testID={TEST_ID} size="small" display="secondary" title={t('capabilities.store.newApp')} onPress={toggle} />
      )}
    />
  );
}

const TEST_ID = 'store.kind.app.newApp';
const DEFINITIONS = [
  { kind: 'compose', testID: 'store.kind.app.pasteCompose', titleKey: 'capabilities.store.pasteCompose' },
  { kind: 'image', testID: 'store.kind.app.runImage', titleKey: 'capabilities.store.runImage' },
] as const satisfies readonly Readonly<{ kind: DeploymentNewDefinitionKind; testID: string; titleKey: string }>[];
