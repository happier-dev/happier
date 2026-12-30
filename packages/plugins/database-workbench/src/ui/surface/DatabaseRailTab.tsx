import * as React from 'react';
import type { RenderContext } from '@happier-dev/plugin-sdk/ui';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import {
  ContentInset,
  Button,
  EmptyState,
  LoadingState,
  Menu,
  ScrollArea,
  Stack,
  Text,
  defineUiSurface,
  useHappierPageName,
  usePluginTranslation,
} from '@happier-dev/plugin-ui';
import {
  WorkbenchProvider,
  useDatabasePicker,
  useWorkbenchInstance,
  useWorkbenchPlace,
} from '../hooks.js';
import type { WorkbenchLocation, WorkbenchTarget } from '../models.js';
import type { WorkbenchPaneIdentity } from '../state.js';
import type { WorkbenchInstance } from '../workbench.js';
import {
  AccessWord,
  DatabaseIdentity,
  WorkbenchRailList,
  type RailIntent,
} from './WorkbenchRail.js';
import { useOpenWorkbench } from './useOpenWorkbench.js';
import { WorkbenchMain } from './WorkbenchPage.js';
import { InsightsDetailsTab, InsightsRailList } from './insights/InsightsRail.js';
import { AddTelemetrySetup } from './insights/InsightsSetup.js';
import { ConnectDatabaseSheet } from './DatabaseConnection.js';
import { CatalogueReadFailure } from './CatalogueReadFailure.js';
import { IncompleteCatalogueNotice } from './IncompleteCatalogueNotice.js';
import { TargetDiscoveryDisclosure } from './TargetDiscoveryDisclosure.js';
import {
  databaseTargetKey,
  readWorkbenchLaunchInput,
  useMountedWorkbenchAddress,
  useWorkbenchMount,
  WORKBENCH_DISPLAY_PAGE_ROWS,
  workbenchDetailsInstanceKey,
  type WorkbenchLaunchInput,
} from './mount.js';
import { decodeWorkbenchSubPath, encodeWorkbenchSubPath } from './subPath.js';

const LOCAL_ONLY = Object.freeze({ pageLocation: false });
const CONNECT_ID = 'connect';

function emptyLocation(targetKey: string): WorkbenchLocation {
  return {
    targetKey,
    mode: 'overview',
    sort: [],
    columns: [],
    page: { rows: WORKBENCH_DISPLAY_PAGE_ROWS, offset: 0 },
    fkTrail: [],
  };
}

/** Which rail tab this mount is: the Database and Insights placements share this renderer (UILOGIC placements). */
function railTabOf(context: RenderContext): WorkbenchPaneIdentity['tab'] {
  const mount = context.surface.mount;
  return mount.kind === 'destination' && mount.destination.localId.startsWith('insights-')
    ? 'insights'
    : 'database';
}

/** Session or Project, from the mount's own target; each rail tab keeps its own choice (D24 B). */
function paneIdentity(
  context: RenderContext,
): WorkbenchPaneIdentity | undefined {
  const target = context.surface.target;
  const tab = railTabOf(context);
  if (target.kind === 'session')
    return { kind: 'session', sessionId: target.sessionId, tab };
  if (target.kind === 'project')
    return { kind: 'project', projectKey: target.projectKey, tab };
  return undefined;
}

/** The details tab this rail opens beside the transcript: same renderer, details container (UILOGIC placements). */
function detailsViewId(context: RenderContext): string | null {
  const kind = context.surface.target.kind;
  return kind === 'session' || kind === 'project'
    ? `${railTabOf(context)}-${kind}-details`
    : null;
}

/** The identity header is the picker trigger: the canonical Menu, a check on the current database. */
function DatabasePicker(
  props: Readonly<{
    current: WorkbenchTarget;
    targets: readonly WorkbenchTarget[];
    onSelect: (targetKey: string) => void;
    onConnect?: () => void;
  }>,
) {
  const translate = usePluginTranslation();
  const instance = useWorkbenchInstance();
  const [open, setOpen] = React.useState(false);
  const label = translate('plugins.database.picker.label', 'Choose a database');
  const items = React.useMemo(
    () =>
      props.targets.map((target) => ({
        id: target.targetKey,
        kind: 'radio' as const,
        radioGroupId: 'database',
        // Each database carries its mark, as the identity it switches to does (lab dbRail-picker).
        icon: 'database' as const,
        label: target.name,
        subtitle: target.facts,
      })),
    [props.targets],
  );
  const radioGroups = React.useMemo(
    () => [
      {
        id: 'database',
        accessibilityLabel: label,
        selectedId: props.current.targetKey,
      },
    ],
    [label, props.current.targetKey],
  );
  const descriptor = instance.target(props.current.targetKey);
  return (
    <Stack gap="xsmall">
      <Menu
        open={open}
        onOpenChange={setOpen}
        trigger={props.current.name}
        triggerAccessibilityLabel={label}
        triggerDisclosure
        triggerContent={<DatabaseIdentity descriptor={descriptor} hideAccess />}
        groups={[{ id: 'databases', accessibilityLabel: label, items: props.onConnect
          ? [...items, { id: CONNECT_ID, label: translate('plugins.database.connect.open', 'Connect a database') }]
          : items }]}
        radioGroups={radioGroups}
        onSelect={(id) => {
          if (id === CONNECT_ID) props.onConnect?.();
          else props.onSelect(id);
          setOpen(false);
        }}
      />
      <ContentInset>
        <AccessWord key={props.current.targetKey} descriptor={descriptor} />
      </ContentInset>
    </Stack>
  );
}
function RailTab(
  props: Readonly<{ context: RenderContext; launch: WorkbenchLaunchInput; chooseTable?: boolean }>,
) {
  const translate = usePluginTranslation();
  const instance = useWorkbenchInstance();
  const identity = paneIdentity(props.context);
  const picker = useDatabasePicker(props.launch.scope, identity);
  // Until the person picks, the tab reads the first database the project has (a display default, not a write).
  const current =
    picker.targets.find(
      (target) => target.targetKey === picker.selectedTargetKey,
    ) ?? picker.targets[0];
  const currentKey = current?.targetKey;
  const previousSelection = React.useRef<Readonly<{ instance: WorkbenchInstance; key?: string }>>(undefined);
  React.useEffect(() => {
    const previous = previousSelection.current;
    previousSelection.current = { instance, key: currentKey };
    // The previous Rail list has unmounted. Release its demand and let the
    // selected list reacquire it on return.
    if (previous?.instance === instance && previous.key && previous.key !== currentKey) {
      instance.releaseTargetReads(previous.key);
    }
  }, [instance, currentKey]);
  const [connecting, setConnecting] = React.useState(false);
  const { open: openWorkbench, failure: openFailure } = useOpenWorkbench(props.context.hostApi);
  const scope = props.launch.scope;
  const connectHere = identity?.tab === 'database' && scope.kind === 'worktree';
  const open = React.useCallback(
    (intent: RailIntent) => {
      const view = detailsViewId(props.context);
      if (!current || !view) return;
      const place = encodeWorkbenchSubPath(
        intent.mode === 'data' || intent.mode === 'structure'
          ? { mode: intent.mode, relation: intent.relation }
          : { mode: intent.mode },
      );
      picker.setOpened(place);
      void props.context.hostApi.openSurface(
        view,
        projectNativeJsonValueForTransport({
          scope: props.launch.scope,
          descriptor: instance.target(current.targetKey),
          place,
        }),
        { instanceKey: workbenchDetailsInstanceKey(current.targetKey, place) },
      );
    },
    [current, instance, picker.setOpened, props.context, props.launch.scope],
  );
  const connectSheet = connectHere ? <ConnectDatabaseSheet open={connecting} scope={scope} onFileOpened={() => setConnecting(false)}
    onCancel={() => setConnecting(false)} onConnected={descriptor => {
      picker.select(databaseTargetKey(descriptor));
      setConnecting(false);
      openWorkbench(descriptor);
    }} /> : null;
  if (picker.restoringSelection || (picker.status === 'loading' && picker.targets.length === 0))
    return <LoadingState layout="line" rows={6} rowShape="compact" />;
  if (picker.status === 'unavailable') return <CatalogueReadFailure error={picker.error} refresh={picker.refresh} />;
  const refreshFailure = picker.status === 'stale'
    ? <CatalogueReadFailure error={picker.error} refresh={picker.refresh} />
    : null;
  const incomplete = picker.status === 'incomplete' ? <IncompleteCatalogueNotice openCatalogue={openWorkbench} /> : null;
  if (!current) {
    if (refreshFailure) return refreshFailure;
    const telemetrySetup = identity?.tab === 'insights' && scope.kind === 'worktree'
      ? <AddTelemetrySetup scope={scope} />
      : null;
    const connect = connectHere ? <Button title={translate('plugins.database.connect.open', 'Connect a database')}
      variant="secondary" onPress={() => setConnecting(true)} /> : null;
    return (
      <Stack gap="xsmall">
        {openFailure}
        {incomplete ? <>{incomplete}{telemetrySetup ?? connect}</> : (
          <EmptyState
            layout="line"
            title={translate(
              'plugins.database.rail.none',
              'No database for this project yet',
            )}
            action={telemetrySetup ?? connect ?? undefined}
          />
        )}
        {connectSheet}
        {connectHere ? <TargetDiscoveryDisclosure discovery={{ looked: picker.looked, scope }} dotenvUnavailable={picker.dotenvUnavailable} /> : null}
      </Stack>
    );
  }
  const selected = picker.opened ? decodeWorkbenchSubPath(picker.opened).place : null;
  const pickerHeader = (
    <>
      <DatabasePicker
        current={current}
        targets={picker.targets}
        onConnect={connectHere ? () => setConnecting(true) : undefined}
        onSelect={picker.select}
      />
      {openFailure}
      {connectSheet}
      {incomplete}
      {connectHere ? <TargetDiscoveryDisclosure dotenvUnavailable={picker.dotenvUnavailable} /> : null}
      {refreshFailure}
    </>
  );
  return railTabOf(props.context) === 'insights' ? (
    <ScrollArea>
      <Stack gap="medium">
        {pickerHeader}
        <InsightsRailList
          key={current.targetKey}
          context={props.context}
          launch={props.launch}
          targetKey={current.targetKey}
          detailsView={detailsViewId(props.context)}
          opened={picker.opened}
          onOpened={picker.setOpened}
        />
      </Stack>
    </ScrollArea>
  ) : (
    // The tables column is the shell's navigation column, the picker in its title's place.
    <WorkbenchRailList
      key={current.targetKey}
      targetKey={current.targetKey}
      // Forgetting a database lives on its Overview, never at rest beside the picker (DBW ORCH 11-28).
      header={props.chooseTable ? (
        <Stack gap="small">
          {pickerHeader}
          <ContentInset>
            <Text tone="secondary" variant="meta" value={translate('plugins.database.rail.chooseTable', 'Choose a table')} />
          </ContentInset>
        </Stack>
      ) : pickerHeader}
      selected={selected}
      onOpen={open}
      showOverview={false}
    />
  );
}

/** The details tab: the same relation view the page shows, at the location the rail opened. */
function DetailsTab(props: Readonly<{ targetKey: string }>) {
  const { mode, relation } = useWorkbenchPlace();
  // The table names the tab (lab dbRail/table); Console and Overview leave it the page's label.
  useHappierPageName(mode === 'data' || mode === 'structure' ? relation?.name : undefined);
  return <WorkbenchMain targetKey={props.targetKey} />;
}

/**
 * The Database rail tab (D23/D24). In the right rail it is the picker and the workbench list; in the details
 * pane it is the relation or Console the rail opened. One renderer, two containers (UILOGIC placements).
 */
function DatabaseRailSurface(context: RenderContext) {
  const translate = usePluginTranslation();
  const launch = readWorkbenchLaunchInput(context);
  const inDetails =
    context.surface.mount.kind === 'destination' &&
    context.surface.mount.container === 'detailsTab';
  const insightsDetails = inDetails && railTabOf(context) === 'insights';
  const descriptor = inDetails ? launch?.descriptor : undefined;
  // A Details tab remounted without its launch (one-shot, 14:58Z ruling) offers the choice its rail offers.
  const chooseTable = inDetails && !descriptor;
  const targetKey = descriptor ? databaseTargetKey(descriptor) : '';
  const place = launch?.place;
  const location = React.useMemo<WorkbenchLocation | null>(() => {
    if (!launch) return null;
    if (!inDetails || chooseTable) return emptyLocation('');
    return descriptor
      ? {
          ...emptyLocation(targetKey),
          ...decodeWorkbenchSubPath(place).place,
        }
      : null;
  }, [launch === null, inDetails, chooseTable, targetKey, place]); // eslint-disable-line react-hooks/exhaustive-deps
  const instance = useWorkbenchMount(context, launch, location, LOCAL_ONLY);
  useMountedWorkbenchAddress(context, instance, inDetails && !insightsDetails ? targetKey : null);
  if (!instance || !launch) {
    return (
      <ContentInset>
        <Text
          tone="secondary"
          variant="meta"
          value={translate(
            'plugins.database.rail.noCheckout',
            'Open a project checkout to see its databases.',
          )}
        />
      </ContentInset>
    );
  }
  return (
    <WorkbenchProvider instance={instance} targetKey={targetKey}>
      {insightsDetails && !chooseTable ? (
        <InsightsDetailsTab context={context} targetKey={targetKey} statementKey={place} />
      ) : inDetails && !chooseTable ? (
        <DetailsTab targetKey={targetKey} />
      ) : (
        <RailTab context={context} launch={launch} chooseTable={chooseTable} />
      )}
    </WorkbenchProvider>
  );
}

export const renderSurface = defineUiSurface(DatabaseRailSurface);
