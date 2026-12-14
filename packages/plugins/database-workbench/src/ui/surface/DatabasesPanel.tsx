import * as React from 'react';
import type { DatabaseDescriptorV1 } from '@happier-dev/plugin-sdk/database';
import type { RenderContext } from '@happier-dev/plugin-sdk/ui';
import {
  Button,
  EmptyState,
  Icon,
  Item,
  ItemGroup,
  LoadingState,
  Stack,
  defineUiSurface,
  useHappierPageChrome,
  usePluginTranslation,
  type PluginTranslate,
} from '@happier-dev/plugin-ui';
import type { WorkbenchTarget } from '../models.js';
import { createResource } from '../resource.js';
import { useTargetCatalogue } from '../resourceHooks.js';
import { equivalentTargetCatalogue, readTargetCatalogue } from '../targetCatalogue.js';
import { createHostTargetCatalogueClient } from './hostClient.js';
import { readWorkbenchLaunchInput, type WorkbenchLaunchInput } from './launch.js';
import { useWorkbenchMountLifetime } from './mountLifetime.js';
import { openWorkbenchPage } from './openWorkbenchPage.js';
import { DatabaseConnection } from './DatabaseConnection.js';
import { CatalogueReadFailure } from './CatalogueReadFailure.js';
import { TargetDiscoveryDisclosure } from './TargetDiscoveryDisclosure.js';

function usePanelCatalogue(hostApi: RenderContext['hostApi'], launch: WorkbenchLaunchInput | null) {
  const scopeKey = launch ? JSON.stringify(launch.scope) : null;
  const catalogue = React.useMemo(() => {
    if (!launch) return null;
    const { scope, descriptor } = launch;
    const request = new AbortController();
    const client = createHostTargetCatalogueClient(hostApi);
    const descriptors = new Map<string, DatabaseDescriptorV1>();
    const resource = createResource(() => readTargetCatalogue(client, scope, request.signal, descriptors, descriptor),
      equivalentTargetCatalogue);
    return { resource, scope, descriptors, close() {
      request.abort();
      resource.dispose();
      descriptors.clear();
    } };
    // A new scope mounts a new catalogue; refresh uses that catalogue's resource.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hostApi, scopeKey]);
  const invalidate = React.useCallback(() => catalogue?.resource.invalidate(), [catalogue]);
  const discoveryScope = !launch?.descriptor && catalogue?.scope.kind === 'worktree' ? catalogue.scope : null;
  useWorkbenchMountLifetime(catalogue, discoveryScope, invalidate);
  return catalogue;
}

/** Under the database's name: its engine, where it was found or who connected it, and its address (lab dbFind/devservers). */
function targetSubtitle(
  target: WorkbenchTarget,
  translate: PluginTranslate,
  /** A phone's row keeps the engine and where it was found; the raw address wraps there (lab dbFind/devserversp). */
  narrow: boolean,
): string {
  const origin = target.foundIn !== null
    ? translate('plugins.database.overview.foundIn', '{variable} in {place}', target.foundIn)
    : target.connectedBy === null ? null : translate(
      'plugins.database.target.connectedBy',
      'connected by {name}',
      { name: target.connectedBy },
    );
  // The name is the database's own unless the address carries none; then the subtitle keeps it.
  const databaseName = target.databaseName === target.name ? null : target.databaseName;
  return [target.engineLabel, databaseName, origin, narrow ? null : target.endpointLabel]
    .filter(Boolean)
    .join(' · ');
}

function DatabaseRows(
  props: Readonly<{
    context: RenderContext;
    catalogue: NonNullable<ReturnType<typeof usePanelCatalogue>>;
    /** Connect a database was chosen in the section header: the connection form stands in for the rows. */
    connecting: boolean;
    onConnectingChange: (connecting: boolean) => void;
  }>,
) {
  const translate = usePluginTranslation();
  const narrow = useHappierPageChrome()?.showsTitle === true;
  const { catalogue, connecting, onConnectingChange: setConnecting } = props;
  const { resource, scope, descriptors } = catalogue;
  const { targets, looked, dotenvUnavailable, status, error, refresh } = useTargetCatalogue(resource, scope);
  const open = React.useCallback(
    (target: WorkbenchTarget) => {
      // The database's root: the Overview beside the rail; on a phone the rail itself (lab tablesp).
      const descriptor = descriptors.get(target.targetKey);
      if (descriptor) void openWorkbenchPage(props.context.hostApi, descriptor);
    },
    [descriptors, props.context.hostApi],
  );
  if (connecting && scope.kind === 'worktree') {
    return <DatabaseConnection scope={scope} onFileOpened={() => setConnecting(false)}
      onCancel={() => setConnecting(false)} onConnected={descriptor => {
      setConnecting(false);
      void openWorkbenchPage(props.context.hostApi, descriptor);
    }} />;
  }
  if (status === 'loading' && targets.length === 0)
    return <LoadingState layout="line" rows={1} />;
  if (status === 'unavailable') return <CatalogueReadFailure error={error} refresh={refresh} />;
  if (status === 'empty') {
    return (
      <Stack gap="xsmall">
        <EmptyState
          layout="line"
          title={translate(
            'plugins.database.find.none',
            'No databases found in this checkout’s services',
          )}
        />
        <TargetDiscoveryDisclosure looked={looked} dotenvUnavailable={dotenvUnavailable} />
      </Stack>
    );
  }
  return (
    <>
      {status === 'stale' ? <CatalogueReadFailure error={error} refresh={refresh} /> : null}
      {targets.map((target, index) => (
        <Item
          key={target.targetKey}
          title={target.name}
          // These rows stand in the section's sheet through this component, so each states the sheet's hairline itself.
          showDivider={index < targets.length - 1}
          // A database is an identity (its mark), and the row opens its workbench (the navigation chevron).
          icon={<Icon name="database" tone="secondary" />}
          showChevron
          subtitle={targetSubtitle(target, translate, narrow)}
          {...(target.relationCount
            ? {
                detail: translate(
                  'plugins.database.target.tables',
                  '{count} tables',
                  { count: target.relationCount },
                ),
              }
            : {})}
          onPress={() => open(target)}
        />
      ))}
      <TargetDiscoveryDisclosure looked={[]} dotenvUnavailable={dotenvUnavailable} />
    </>
  );
}

/**
 * Databases on the Dev servers page: the checkout's databases, each one press from its workbench.
 * Local capture belongs to the selected checkout's project.
 */
function DatabasesPanel(context: RenderContext) {
  const translate = usePluginTranslation();
  const launch = readWorkbenchLaunchInput(context);
  const catalogue = usePanelCatalogue(context.hostApi, launch);
  const [connecting, setConnecting] = React.useState(false);
  // Adding to the section is the section's own action, beside its title (lab dbFind-devservers), never a button in
  // its sheet: an empty section is then one quiet line on the rows' edge.
  const connect = catalogue?.scope.kind === 'worktree' && !connecting ? (
    <Button
      testID="database.panel.connect"
      title={translate('plugins.database.connect.open', 'Connect a database')}
      variant="plain"
      icon={<Icon name="add" tone="secondary" />}
      onPress={() => setConnecting(true)}
    />
  ) : undefined;
  return (
    <ItemGroup
      // While connecting, the section's header names the form (lab dbFind-connect), so the form needs no title of its own.
      title={connecting ? translate('plugins.database.connect.open', 'Connect a database')
        : translate('plugins.database.section.title', 'Databases')}
      description={connecting ? translate('plugins.database.connect.description',
        'Choose a database server’s Saved Secret or a SQLite file in this checkout. Happier tests it, then opens it.')
        : translate(
        'plugins.database.section.description',
        'Databases this checkout’s services use. Open one to browse tables, run SQL and see how it performs.',
      )}
      action={connect}
    >
      {catalogue ? (
        <DatabaseRows context={context} catalogue={catalogue} connecting={connecting} onConnectingChange={setConnecting} />
      ) : (
        // The same line state as "No databases found": it sits inside the sheet with the row inset.
        <EmptyState
          layout="line"
          title={translate(
            'plugins.database.find.noCheckout',
            'Databases show here when this workspace is a project checkout.',
          )}
        />
      )}
    </ItemGroup>
  );
}

export const renderSurface = defineUiSurface(DatabasesPanel);
