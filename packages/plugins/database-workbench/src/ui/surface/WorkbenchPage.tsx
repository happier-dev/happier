import * as React from 'react';
import type { DatabaseTargetV1 } from '@happier-dev/plugin-sdk/database';
import type { RenderContext } from '@happier-dev/plugin-sdk/ui';
import {
  Action,
  Button,
  EmptyState,
  ListDetailLayout,
  LoadingState,
  PageHeader,
  Row,
  Stack,
  defineUiSurface,
  useHappierPageChrome,
  usePluginTranslation,
} from '@happier-dev/plugin-ui';
import { AutomationsSection, useHappierCollectionLayout } from '@happier-dev/plugin-ui/components';
import { useHostDatabaseWorkbench } from '@happier-dev/plugin-ui/hostApi';
import {
  WorkbenchProvider,
  useDatabaseMachineDisplayName,
  useDatabaseTargets,
  useWorkbenchInstance,
  useWorkbenchLocation,
} from '../hooks.js';
import type { WorkbenchClient, WorkbenchLocation } from '../models.js';
import { DatabaseConsole } from './DatabaseConsole.js';
import { InsightsPane } from './insights/InsightsPane.js';
import { RelationData } from './RelationData.js';
import { RelationHeader } from './RelationHeader.js';
import { RelationStructure } from './RelationStructure.js';
import { StagedBar, StagedReview } from './StagedChanges.js';
import { OverviewFacts } from './OverviewFacts.js';
import { CatalogueReadFailure } from './CatalogueReadFailure.js';
import { DatabaseForget, SaveDatabaseForTeam } from './DatabaseConnection.js';
import { DATABASE_CONNECTION_MIGRATE_ACTION_LOCAL_ID_V1 } from '../../actionIdsDatabaseConnections.js';
import { useWorkbenchReadRecovery, workbenchReadRefusalCode } from './readRecovery.js';
import { TableDirectory } from './TableDirectory.js';
import { type RailIntent, UnreachedWorkbenchRail, WorkbenchRail } from './WorkbenchRail.js';
import { createHostTargetCatalogueClient, replaceWorkbenchPageLocation } from './hostClient.js';
import {
  databaseTargetKey,
  readWorkbenchLaunchInput,
  type WorkbenchLaunchInput,
  useLinkedWorkbench,
  useMountedWorkbenchAddress,
  useWorkbenchMount,
  WORKBENCH_DISPLAY_PAGE_ROWS,
} from './mount.js';
import { decodeWorkbenchSubPath, type WorkbenchPlace, type WorkbenchTargetDisplay } from './subPath.js';
import { openWorkbenchPage } from './openWorkbenchPage.js';
import { workbenchTargetKey } from '../../targetIdentity.js';
import { databaseEngineName, databaseFacts } from './engines.js';

function OverviewPane(props: Readonly<{ targetKey: string; scope: WorkbenchLaunchInput['scope']; onForgot?: () => void }>) {
  const translate = usePluginTranslation();
  const descriptor = useWorkbenchInstance().target(props.targetKey);
  // The rail beside says the engine and where the database came from; the page says where it is and what it holds,
  // from the target facts the workbench projects (DBW-UILOGIC), never worked out here (lab dbBrowse overview).
  const facts = useDatabaseTargets(props.scope).targets.find((candidate) => candidate.targetKey === props.targetKey);
  const machineLabel = useDatabaseMachineDisplayName(props.targetKey);
  const meta = [
    ...(facts?.endpointLabel ? [{ key: 'endpoint', text: facts.endpointLabel }] : []),
    ...(machineLabel ? [{ key: 'machine', text: translate('plugins.database.overview.machine', 'on {machine}', { machine: machineLabel }) }] : []),
    ...(facts?.relationCount ? [{ key: 'tables', text: translate('plugins.database.target.tables', '{count} tables', { count: facts.relationCount }) }] : []),
  ];
  return (
    <Stack gap="large">
      <PageHeader
        title={descriptor.label}
        meta={meta.length > 0 ? meta : [{ key: 'engine', text: databaseEngineName(descriptor.engine) }]}
      />
      <OverviewFacts targetKey={props.targetKey} />
      <TableDirectory targetKey={props.targetKey} />
      {/* The database's own Automations (lab automations-v-database), on the subject its admitted read projected. */}
      {descriptor.automationSubject?.ok ? (
        <AutomationsSection subject={descriptor.automationSubject.subject} subjectName={descriptor.label}
          testID="database-automations" />
      ) : null}
      {/* A database connected by hand is forgotten here, last and quiet, at its own width; the Action's review confirms it. */}
      {props.onForgot && descriptor.target.kind === 'connection' ? (
        <Row><SaveDatabaseForTeam target={descriptor.target} /><DatabaseForget target={descriptor.target} onForgot={props.onForgot} /></Row>
      ) : null}
    </Stack>
  );
}

export function WorkbenchMain(props: Readonly<{
  targetKey: string;
  scope: WorkbenchLaunchInput['scope'];
  root?: boolean;
  /** The page's own Overview offers Forget database; a rail's details never do. */
  onForgot?: () => void;
}>) {
  const location = useWorkbenchLocation();
  const layout = useHappierCollectionLayout();
  const [reviewing, setReviewing] = React.useState(false);
  const closeReview = React.useCallback(() => setReviewing(false), []);
  const openReview = React.useCallback(() => setReviewing(true), []);
  const label = useWorkbenchInstance().target(props.targetKey).label;
  // The root on a phone presents only the rail. The explicit Overview route and
  // the wide split still own the Size tile and its stats read. The page still names the
  // database: the navigation bar shows its header's title, and the rail leaves the name to it.
  if (props.root && layout?.mode !== 'split') return <PageHeader title={label} />;
  const relation = location.relation;
  if (location.mode === 'console')
    return <DatabaseConsole targetKey={props.targetKey} />;
  if (location.mode === 'insights')
    return <InsightsPane targetKey={props.targetKey} />;
  if (!relation || location.mode === 'overview')
    return <OverviewPane targetKey={props.targetKey} scope={props.scope} {...(props.onForgot ? { onForgot: props.onForgot } : {})} />;
  if (reviewing)
    return (
      <StagedReview
        relation={relation}
        targetKey={props.targetKey}
        onClose={closeReview}
      />
    );
  return (
    <Stack gap="medium" grow>
      {location.mode === 'structure' ? (
        <>
          <RelationHeader targetKey={props.targetKey} />
          <Stack grow>
            <RelationStructure relation={relation} />
          </Stack>
        </>
      ) : (
        // Data's toolbar is the rows' own header, so a pushed row (a phone) takes the page whole.
        <Stack grow>
          {/* One relation's rows, open row and paging: another relation starts fresh rather than keeping a row that is not its own. */}
          <RelationData key={`${relation.database ?? ''}/${relation.schema}/${relation.name}`} relation={relation} />
        </Stack>
      )}
      <StagedBar onReview={openReview} />
    </Stack>
  );
}

/** The workbench page: the rail beside what it opens; on a phone the rail pushes its choice. */
function WorkbenchPage(context: RenderContext) {
  const { target, display, place, root } = React.useMemo(() => decodeWorkbenchSubPath(context.subPath), [context.subPath]);
  const file = useHostDatabaseWorkbench()?.openableSqliteTarget;
  if (file) return <LinkedWorkbenchPage context={context} target={file} place={place} root filePreview />;
  const launch = target ? undefined : readWorkbenchLaunchInput(context);
  if (!target && !launch && context.surface.target.kind === 'app') return <DatabaseCatalogue hostApi={context.hostApi} />;
  return target
    ? <LinkedWorkbenchPage context={context} target={target} display={display} place={place} root={root} />
    : <MountedWorkbenchPage context={context} launch={launch ?? null} place={place} root={root} />;
}

function DatabaseCatalogue({ hostApi }: Pick<RenderContext, 'hostApi'>) {
  const t = usePluginTranslation();
  const client = React.useMemo(() => createHostTargetCatalogueClient(hostApi), [hostApi]);
  const [cursor, setCursor] = React.useState<string>();
  const [attempt, retry] = React.useReducer((value: number) => value + 1, 0);
  const [page, setPage] = React.useState<Awaited<ReturnType<typeof client.targets>>>();
  const [error, setError] = React.useState<unknown>();
  React.useEffect(() => {
    const controller = new AbortController();
    setError(undefined);
    void client.targets({ scope: { kind: 'catalog', cursor } }, controller.signal).then(result => {
      if (!controller.signal.aborted) setPage(result);
    }, failure => {
      if (!controller.signal.aborted) setError(failure);
    });
    return () => controller.abort();
  }, [client, cursor, attempt]);
  if (error) return <CatalogueReadFailure error={error} refresh={retry} />;
  if (!page) return <LoadingState layout="line" rows={1} />;
  return <Stack gap="medium">
    <PageHeader title={t('plugins.database.catalogue.title', 'Database connections')} />
    {page.targets.length === 0 ? <EmptyState layout="centered"
      title={t('plugins.database.catalogue.empty', 'No saved connections')}
      description={t('plugins.database.catalogue.emptyDetail', 'Connect a database from Dev servers to add it here.')} /> : null}
    <Action.Control action={DATABASE_CONNECTION_MIGRATE_ACTION_LOCAL_ID_V1} variant="secondary"
      title={t('plugins.database.catalogue.migrate', 'Migrate saved connections from this Machine')}
      reviewedInput={{}} controller={{ prepare: () => ({ input: {} }), onSettled: retry }} />
    {page.targets.map(descriptor => <Button key={workbenchTargetKey(descriptor.target)} title={descriptor.label}
      variant="secondary" onPress={() => { void openWorkbenchPage(hostApi, descriptor).catch(setError); }} />)}
    {page.nextCursor ? <Button title={t('plugins.database.catalogue.next', 'Next')} variant="secondary"
      onPress={() => setCursor(page.nextCursor)} /> : null}
  </Stack>;
}

function LinkedWorkbenchPage({ context, target, display, place, root, filePreview = false }: Readonly<{
  context: RenderContext;
  target: DatabaseTargetV1;
  display?: WorkbenchTargetDisplay;
  place: WorkbenchPlace;
  root: boolean;
  filePreview?: boolean;
}>) {
  const linked = useLinkedWorkbench(context, target, display, !filePreview);
  const failure = linked.status === 'unavailable' ? linked : null;
  const recovery = useWorkbenchReadRecovery(target, workbenchReadRefusalCode(failure?.error),
    () => failure?.retry());
  if (linked.status === 'loading') return <LoadingState layout="line" rows={1} />;
  if (linked.status === 'unavailable') {
    // A database the page could not reach keeps its rail beside its state: the state speaks for this database's content
    // only and its pages stay a press away (lab dbFind/offline). Read setup is the page's own flow; a file preview has
    // no page address for the rail to open.
    const beside = (state: UnreachedState) => filePreview ? state(false)
      : <UnreachedWorkbenchLayout context={context} target={target} display={display} place={root ? undefined : place} state={state} />;
    if (recovery.fullPage) return recovery.render({ display });
    return beside(railNamesIt => recovery.render({ display, railNamesIt })
      ?? <CatalogueReadFailure error={linked.error} refresh={linked.retry} />);
  }
  // Reading through the Account relay without a held connection changes nothing the person can act on, so the page
  // says nothing about it.
  return <MountedWorkbenchPage context={context} place={place} root={root} filePreview={filePreview}
    launch={readWorkbenchLaunchInput(context, linked.descriptor)} client={linked.client} />;
}

function MountedWorkbenchPage({ context, launch, place, root, client, filePreview = false }: Readonly<{
  context: RenderContext;
  launch: WorkbenchLaunchInput | null;
  place: WorkbenchPlace;
  /** No place in the address: the database's root, which a phone shows as the rail. */
  root: boolean;
  client?: WorkbenchClient;
  filePreview?: boolean;
}>) {
  const translate = usePluginTranslation();
  const descriptor = launch?.descriptor;
  const targetKey = descriptor ? databaseTargetKey(descriptor) : null;
  const initial = React.useMemo<WorkbenchLocation | null>(
    () =>
      targetKey
        ? {
            targetKey,
            ...place,
            sort: [],
            columns: [],
            page: { rows: WORKBENCH_DISPLAY_PAGE_ROWS, offset: 0 },
            fkTrail: [],
          }
        : null,
    [targetKey, place],
  );
  const options = React.useMemo(() => ({ pageLocation: !filePreview }), [filePreview]);
  const instance = useWorkbenchMount(context, launch, initial, options, client);
  useMountedWorkbenchAddress(context, instance, targetKey);
  React.useEffect(() => {
    if (filePreview) instance?.adopt(place);
  }, [filePreview, instance, place]);
  if (!instance || !targetKey || !launch) {
    return (
      <EmptyState
        layout="centered"
        title={translate(
          'plugins.database.page.noTarget',
          'Open a database from Dev servers',
        )}
      />
    );
  }
  return (
    <WorkbenchProvider instance={instance} targetKey={targetKey}>
      {filePreview
        ? <FileWorkbenchLayout targetKey={targetKey} scope={launch.scope} />
        : <WorkbenchLayout targetKey={targetKey} scope={launch.scope} root={root} place={place} />}
    </WorkbenchProvider>
  );
}

/** An unreached database's state; told whether the rail beside it already names the database. */
type UnreachedState = (railNamesIt: boolean) => React.ReactNode;

function UnreachedDetail({ state }: Readonly<{ state: UnreachedState }>) {
  return <>{state(useHappierCollectionLayout()?.mode === 'split')}</>;
}

/** The rail and what it opens share one split, whether the database answered or not. */
const WORKBENCH_SPLIT = { minListWidth: 232, minDetailWidth: 360, preferredListRatio: 0.24 } as const;

/**
 * A database the page could not reach: its rail from the address, beside the state. A phone shows the state, which
 * carries the recovery; the rail's places would only open the same state (lab dbFind/offline).
 */
function UnreachedWorkbenchLayout({ context, target, display, place, state }: Readonly<{
  context: RenderContext;
  target: DatabaseTargetV1;
  display?: WorkbenchTargetDisplay;
  /** Nothing is open at the database's root (lab dbFind/offline). */
  place: WorkbenchPlace | undefined;
  state: UnreachedState;
}>) {
  const translate = usePluginTranslation();
  const { hostApi } = context;
  const open = React.useCallback((intent: RailIntent) => {
    const next: WorkbenchPlace = intent.mode === 'data' || intent.mode === 'structure'
      ? { mode: intent.mode, relation: intent.relation } : { mode: intent.mode };
    // A place picked now opens once the database answers; one the host cannot open leaves the page where it is.
    void replaceWorkbenchPageLocation(hostApi, next, target, display).catch(() => undefined);
  }, [hostApi, target, display]);
  return (
    <ListDetailLayout
      {...WORKBENCH_SPLIT}
      stackedPane="detail"
      list={() => (
        <UnreachedWorkbenchRail
          // An address written without a descriptor carries no display facts: the rail names it by its role, as the state does.
          name={display?.label ?? translate('plugins.database.rail.unnamed', 'This database')}
          facts={display ? databaseFacts({ engine: display.engine, origin: { label: display.origin } }) : ''}
          mode={place?.mode}
          onOpen={open}
        />
      )}
      detail={<UnreachedDetail state={state} />}
    />
  );
}

type WorkbenchLayoutScope = Readonly<{ targetKey: string; scope: WorkbenchLaunchInput['scope'] }>;

function FileWorkbenchLayout(props: WorkbenchLayoutScope) {
  const { mode } = useWorkbenchLocation();
  return <WorkbenchLayout {...props} root={mode === 'overview'} filePreview />;
}

function FileWorkbenchBack() {
  const layout = useHappierCollectionLayout();
  const translate = usePluginTranslation();
  const instance = useWorkbenchInstance();
  if (layout?.mode !== 'stacked') return null;
  return (
    <Button title={translate('plugins.database.file.backToTables', 'Back to tables')} variant="plain" size="small"
      onPress={() => { void instance.navigate({ mode: 'overview', relation: undefined }); }} />
  );
}

/** A cold link in the stacked layout needs a rail entry for Back. The split already shows the rail. */
function WorkbenchPageHistory({ root, place }: Readonly<{ root: boolean; place: WorkbenchPlace }>) {
  const instance = useWorkbenchInstance();
  const layout = useHappierCollectionLayout();
  const chrome = useHappierPageChrome();
  const hasWayBack = chrome?.showsBack === true || chrome?.renderBack != null;
  const coldPlace = React.useRef<WorkbenchPlace | null>(root || hasWayBack ? null : place);
  const leavingForRoot = React.useRef(false);

  React.useEffect(() => {
    if (!leavingForRoot.current && layout?.mode === 'split') coldPlace.current = null;
    const pending = coldPlace.current;
    if (!pending) {
      instance.adopt(place);
    } else if (leavingForRoot.current && root) {
      coldPlace.current = null;
      void instance.navigate({ mode: pending.mode, relation: pending.relation }).catch(() => undefined);
    } else if (!leavingForRoot.current && layout?.mode === 'stacked') {
      leavingForRoot.current = true;
      void instance.openRoot().catch(() => { coldPlace.current = null; });
    }
  }, [instance, layout?.mode, place, root]);
  return null;
}

function WorkbenchLayout(props: WorkbenchLayoutScope & Readonly<{ root: boolean; filePreview?: boolean; place?: WorkbenchPlace }>) {
  const translate = usePluginTranslation();
  const label = useWorkbenchInstance().target(props.targetKey).label;
  const [forgotten, setForgotten] = React.useState(false);
  const forget = React.useCallback(() => setForgotten(true), []);
  if (forgotten) {
    return (
      <EmptyState
        layout="page"
        icon="database"
        title={translate('plugins.database.forgotten.title', '{name} is no longer connected', { name: label })}
        description={translate('plugins.database.forgotten.body', 'Its Saved Secret stays. Connect it again from Dev servers.')}
      />
    );
  }
  return (
    <ListDetailLayout
      {...WORKBENCH_SPLIT}
      // A phone opens on the rail (lab tablesp) and pushes the page it picks; the host's Back returns to the rail.
      stackedPane={props.root ? 'list' : 'detail'}
      list={(layout) => <WorkbenchRail targetKey={props.targetKey} pushes={layout?.mode === 'stacked'} />}
      detail={props.filePreview
        ? <Stack grow gap="small">
            {!props.root ? <Row><FileWorkbenchBack /></Row> : null}
            <WorkbenchMain targetKey={props.targetKey} scope={props.scope} root={props.root} />
          </Stack>
        : <>
            {props.place ? <WorkbenchPageHistory root={props.root} place={props.place} /> : null}
            <WorkbenchMain targetKey={props.targetKey} scope={props.scope} root={props.root} onForgot={forget} />
          </>}
    />
  );
}

export const renderSurface = defineUiSurface(WorkbenchPage);
export { activateWorkbenchClientActions as activate } from './openWorkbench.js';
export { openWorkbenchPage } from './openWorkbenchPage.js';
