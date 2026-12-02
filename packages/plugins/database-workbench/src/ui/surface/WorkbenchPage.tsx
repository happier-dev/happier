import * as React from 'react';
import { isPluginError } from '@happier-dev/plugin-sdk';
import type { DatabaseTargetV1 } from '@happier-dev/plugin-sdk/database';
import type { RenderContext } from '@happier-dev/plugin-sdk/ui';
import {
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
  SurfaceState,
} from '@happier-dev/plugin-ui';
import { AutomationsSection, useHappierCollectionLayout } from '@happier-dev/plugin-ui/components';
import { useHostDatabaseWorkbench } from '@happier-dev/plugin-ui/hostApi';
import {
  WorkbenchProvider,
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
import { ReadAccessSetup } from './ReadAccessSetup.js';
import { CatalogueReadFailure } from './CatalogueReadFailure.js';
import { DatabaseForget } from './DatabaseConnection.js';
import { renderWorkbenchWriteSetup } from './writeSetup.js';
import { TableDirectory } from './TableDirectory.js';
import { type RailIntent, UnreachedWorkbenchRail, WorkbenchRail } from './WorkbenchRail.js';
import { replaceWorkbenchPageLocation } from './hostClient.js';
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
import { databaseEngineName, databaseFacts } from './engines.js';

function OverviewPane(props: Readonly<{ targetKey: string; scope: WorkbenchLaunchInput['scope']; onForgot?: () => void }>) {
  const translate = usePluginTranslation();
  const descriptor = useWorkbenchInstance().target(props.targetKey);
  // The rail beside says the engine and where the database came from; the page says where it is and what it holds,
  // from the target facts the workbench projects (DBW-UILOGIC), never worked out here (lab dbBrowse overview).
  const facts = useDatabaseTargets(props.scope).targets.find((candidate) => candidate.targetKey === props.targetKey);
  const meta = [
    ...(facts?.endpointLabel ? [{ key: 'endpoint', text: facts.endpointLabel }] : []),
    ...(facts?.machineLabel ? [{ key: 'machine', text: translate('plugins.database.overview.machine', 'on {machine}', { machine: facts.machineLabel }) }] : []),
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
      {props.onForgot && descriptor.target.kind === 'manual' ? (
        <Row><DatabaseForget target={descriptor.target} onForgot={props.onForgot} /></Row>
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
    return <DatabaseConsole targetKey={props.targetKey} scope={props.scope} />;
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
  return target
    ? <LinkedWorkbenchPage context={context} target={target} display={display} place={place} root={root} />
    : <MountedWorkbenchPage context={context} launch={readWorkbenchLaunchInput(context)} place={place} root={root} />;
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
  const host = useHostDatabaseWorkbench();
  const t = usePluginTranslation();
  const stopped = linked.status === 'unavailable' && isPluginError(linked.error) && linked.error.code === 'database_service_stopped';
  // While its dev server is stopped the page reopens by itself once the service runs again, however it was started.
  const stoppedRef = React.useRef(stopped);
  stoppedRef.current = stopped;
  const retry = linked.status === 'unavailable' ? linked.retry : null;
  const retryRef = React.useRef(retry);
  retryRef.current = retry;
  const reopenWhenRunning = React.useCallback(() => { if (stoppedRef.current) retryRef.current?.(); }, []);
  const serviceScope = React.useMemo(() => {
    if (target.kind !== 'worktree' || target.source.kind !== 'service') return null;
    const { source: _source, ...scope } = target;
    return scope;
  }, [target]);
  host?.useWorktreeTargetChanges?.(serviceScope, reopenWhenRunning);
  if (linked.status === 'loading') return <LoadingState layout="line" rows={1} />;
  if (linked.status === 'unavailable') {
    // A database the page could not reach keeps its rail beside its state: the state speaks for this database's content
    // only and its pages stay a press away (lab dbFind/offline). Read setup is the page's own flow; a file preview has
    // no page address for the rail to open.
    const beside = (state: UnreachedState) => filePreview ? state(false)
      : <UnreachedWorkbenchLayout context={context} target={target} display={display} place={root ? undefined : place} state={state} />;
    if (stopped && target.kind === 'worktree' && target.source.kind === 'service') {
      // The database lives only while its dev server runs: say so once, and offer that service's own Start. A
      // worktree target's address carries no display name, so the state names the dev server by its role.
      const source = target.source;
      return beside(() => <SurfaceState kind="unavailable" icon="database" size="page"
        title={t('plugins.database.serviceStopped.titleUnnamed', 'The dev server for this database is stopped')}
        description={t('plugins.database.serviceStopped.bodyUnnamed', 'The database opens here again as soon as its dev server runs.')}
        body={host?.renderWorktreeServiceStart
          ? <Stack align="center">{host.renderWorktreeServiceStart({ ...target, source })}</Stack>
          : undefined} />);
    }
    if (isPluginError(linked.error) && linked.error.code === 'database_target_unavailable') {
      // A short title names the state; the description says the next step (lab dbFind/offline).
      return beside(railNamesIt => <SurfaceState kind="unavailable" icon="database" size="page"
        title={t('plugins.database.targetUnavailable.title', 'The database isn’t answering')}
        description={t('plugins.database.targetUnavailable.body', 'Check that it’s running and reachable, then try again.')}
        // Beside the rail, the rail names the database; alone (a phone, a file preview), the state does.
        note={railNamesIt ? undefined : display?.label}
        action={{ label: t('plugins.database.retry', 'Try again'), onPress: linked.retry }} />);
    }
    if (isPluginError(linked.error) && linked.error.code === 'read_role_setup_required') {
      if (target.kind === 'managed_deployment') {
        return <ReadAccessSetup target={target} display={display} onConfigured={linked.retry} />;
      }
      if (target.kind === 'deployment_service') {
        const setup = renderWorkbenchWriteSetup(host, target, linked.error.code, linked.retry);
        if (setup != null) return <SurfaceState kind="unavailable" icon="database" size="page"
          title={t('plugins.database.readSetup.title', 'Set up read-only access')}
          note={display?.label || target.database} body={<Stack align="center">{setup}</Stack>} />;
      }
    }
    return beside(() => <CatalogueReadFailure error={linked.error} refresh={linked.retry} />);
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
  // A link straight to a place goes to the root first and opens the place from there once the page has reached it,
  // exactly as picking it on the rail does, so a phone's Back returns to the rail (lab tablesp). Only the address
  // the page opened at decides this; a page whose navigation already goes back has its way back and writes nothing.
  const hasWayBack = useHappierPageChrome()?.renderBack != null;
  const coldPlace = React.useRef<WorkbenchPlace | null>(root || hasWayBack ? null : place);
  const leftForRoot = React.useRef<typeof instance>(null);
  // Keep the requested detail active while the host establishes its Back entry. Subsequent host navigation is authoritative.
  React.useEffect(() => {
    if (!coldPlace.current) instance?.adopt(place);
  }, [instance, place]);
  React.useEffect(() => {
    if (!instance || !coldPlace.current || leftForRoot.current === instance) return;
    leftForRoot.current = instance;
    // A host without page locations (a widget, an older host) has no Back to declare; the page stays where it is.
    instance.openRoot().catch(() => { coldPlace.current = null; });
  }, [instance]);
  React.useEffect(() => {
    const pending = coldPlace.current;
    if (!instance || !root || !pending) return;
    coldPlace.current = null;
    instance.navigate({ mode: pending.mode, relation: pending.relation }).catch(() => undefined);
  }, [instance, root]);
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
    <WorkbenchProvider instance={instance}>
      {filePreview
        ? <FileWorkbenchLayout targetKey={targetKey} scope={launch.scope} />
        : <WorkbenchLayout targetKey={targetKey} scope={launch.scope} root={root} />}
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
          // A worktree target's address carries no display facts: the rail names it by its role, as the state does.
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

function WorkbenchLayout(props: WorkbenchLayoutScope & Readonly<{ root: boolean; filePreview?: boolean }>) {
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
        : <WorkbenchMain targetKey={props.targetKey} scope={props.scope} root={props.root} onForgot={forget} />}
    />
  );
}

export const renderSurface = defineUiSurface(WorkbenchPage);
export { activateWorkbenchClientActions as activate } from './openWorkbench.js';
export { openWorkbenchPage } from './openWorkbenchPage.js';
