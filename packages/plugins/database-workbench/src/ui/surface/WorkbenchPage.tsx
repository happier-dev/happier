import * as React from 'react';
import type { WorktreeScope } from './oneTimeConnection.js';
import { DATABASE_CONNECTION_COLLECTION_ID_V1, DATABASE_WORKBENCH_CHART_EDITOR_V1, DatabaseWorkbenchChartEditLaunchV1Schema, SAVED_DATABASE_QUERY_COLLECTION_ID_V1 } from '@happier-dev/database-protocol/v1';
import type { DatabaseDescriptorV1, DatabaseTargetV1, DatabaseTargetsListResultV1 } from '@happier-dev/plugin-sdk/database';
import type { RenderContext } from '@happier-dev/plugin-sdk/ui';
import {
  Button,
  EmptyState,
  ErrorState,
  Icon,
  Item,
  ItemGroup,
  ListDetailLayout,
  LoadingState,
  PageHeader,
  Row,
  ScrollArea,
  Select,
  Stack,
  defineUiSurface,
  useHappierPageChrome,
  useHappierPageName,
  usePluginTranslation,
  usePluginUiFocusTarget,
  useSurfaceContext,
} from '@happier-dev/plugin-ui';
import { AutomationsSection, useHappierCollectionLayout } from '@happier-dev/plugin-ui/components';
import { usePluginUiDataClientOrNull } from '@happier-dev/plugin-ui/data';
import {
  useHostDatabaseWorkbench,
  usePluginHostReadiness,
  usePluginSurfaceActivity,
} from '@happier-dev/plugin-ui/hostApi';
import {
  WorkbenchProvider,
  useDatabaseMachineDisplayName,
  useDatabaseMachineOffline,
  useWorkbenchInstance,
  useWorkbenchMode,
  useWorkbenchPlace,
} from '../hooks.js';
import type { WorkbenchClient, WorkbenchLocation } from '../models.js';
import { DatabaseConsole } from './DatabaseConsole.js';
import { createResource } from '../resource.js';
import { useResource } from '../resourceHooks.js';
import { InsightsPane } from './insights/InsightsPane.js';
import { RelationData } from './RelationData.js';
import { RelationHeader } from './RelationHeader.js';
import { RelationStructure } from './RelationStructure.js';
import { StagedBar, StagedReview } from './StagedChanges.js';
import { OverviewFacts } from './OverviewFacts.js';
import { OverviewAccess, OverviewSource } from './OverviewSections.js';
import { CatalogueReadFailure, isSameCatalogueReadFailure } from './CatalogueReadFailure.js';
import { MachineOfflineState, workbenchTargetName, worktreeMachine } from './MachineOfflineState.js';
import { ConnectDatabaseSheet, DatabaseForget, SaveDatabaseForTeam } from './DatabaseConnection.js';
import { useWorkbenchReadRecovery, workbenchReadRefusal } from './readRecovery.js';
import { TableDirectory } from './TableDirectory.js';
import { AccessWord, type RailIntent, UnreachedWorkbenchRail, WorkbenchRail } from './WorkbenchRail.js';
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
import { decodeWorkbenchSubPath, type WorkbenchPlace, type WorkbenchSavedQueryIntent, type WorkbenchTargetDisplay } from './subPath.js';
import { OpenSavedQueryIntent, openSavedQueryWorkbenchPage, savedQueryRevisionLabel, useSavedQueryList, useSavedQueryTeams } from './SavedQueries.js';
import { savedQueryRowKey, type SavedQuery } from '../savedQueries.js';
import { SavedQueryViewChartPage } from './SavedQueryViewForm.js';
import { openWorkbenchDescriptorPage } from './openWorkbenchPage.js';
import { isSavedConnectionTarget, workbenchTargetKey } from '../../targetIdentity.js';
import { databaseEngineName, databaseFacts } from './engines.js';

/** Where its owner shares or removes a database connected by hand, last and quiet; the Action's review confirms it. */
function ConnectionSection({ target, machineId, onForgot, inline }: Readonly<{
  target: DatabaseTargetV1; machineId: string; onForgot: () => void; inline?: boolean;
}>) {
  const t = usePluginTranslation();
  const viewer = useSurfaceContext().accountScope?.accountId;
  // A one-time connection has nothing saved to share or remove; closing the page forgets it.
  // A teammate it was shared with can do neither.
  if (!isSavedConnectionTarget(target)
    || (viewer !== undefined && viewer !== target.ownerAccountId)) return null;
  const controls = <><SaveDatabaseForTeam target={target} machineId={machineId} /><DatabaseForget target={target} onForgot={onForgot} /></>;
  return inline ? controls : (
    <ItemGroup surface="none" title={t('plugins.database.connect.section', 'Connection')}
      description={t('plugins.database.connect.sectionDescription', 'Share it with a Team or remove it from Happier.')}>
      <Row align="flex-start">{controls}</Row>
    </ItemGroup>
  );
}

function ForgottenConnection({ name }: Readonly<{ name: string }>) {
  const t = usePluginTranslation();
  return (
    <EmptyState
      layout="page"
      icon="database"
      title={t('plugins.database.forgotten.title', '{name} is no longer connected', { name })}
      description={t('plugins.database.forgotten.body', 'You can connect it again from Databases.')}
    />
  );
}

function OverviewPane(props: Readonly<{ targetKey: string; onForgot?: () => void }>) {
  const translate = usePluginTranslation();
  const descriptor = useWorkbenchInstance().target(props.targetKey);
  const machineLabel = useDatabaseMachineDisplayName(props.targetKey);
  const meta = [
    ...(descriptor.endpointLabel ? [{ key: 'endpoint', text: descriptor.endpointLabel }] : []),
    ...(machineLabel ? [{ key: 'machine', text: translate('plugins.database.overview.machine', 'on {machine}', { machine: machineLabel }) }] : []),
  ];
  return (
    <Stack gap="large">
      <PageHeader
        title={descriptor.label}
        meta={meta.length > 0 ? meta : [{ key: 'engine', text: databaseEngineName(descriptor.engine) }]}
      />
      <OverviewFacts targetKey={props.targetKey} />
      <OverviewSource descriptor={descriptor} endpointLabel={descriptor.endpointLabel ?? null} />
      <OverviewAccess targetKey={props.targetKey} />
      <TableDirectory targetKey={props.targetKey} />
      {/* The database's own Automations (lab automations-v-database), on the subject its admitted read projected. */}
      {descriptor.automationSubject?.ok ? (
        <AutomationsSection subject={descriptor.automationSubject.subject} subjectName={descriptor.label}
          testID="database-automations" />
      ) : null}
      {props.onForgot ? <ConnectionSection target={descriptor.target} machineId={descriptor.placement.machineId} onForgot={props.onForgot} /> : null}
    </Stack>
  );
}

export function WorkbenchMain(props: Readonly<{
  targetKey: string;
  root?: boolean;
  oneTimeOrigin?: WorktreeScope;
  queryOnly?: boolean;
  /** The database page offers Forget database; a rail's details never do. */
  onForgot?: () => void;
}>) {
  const { mode, relation } = useWorkbenchPlace();
  const layout = useHappierCollectionLayout();
  const [reviewing, setReviewing] = React.useState(false);
  const receiptFocus = usePluginUiFocusTarget();
  const restoreFocusToReceipt = React.useRef(false);
  const closeReview = React.useCallback((applied?: true) => {
    restoreFocusToReceipt.current = applied === true;
    setReviewing(false);
  }, []);
  const openReview = React.useCallback(() => setReviewing(true), []);
  React.useLayoutEffect(() => {
    if (reviewing || !restoreFocusToReceipt.current) return;
    restoreFocusToReceipt.current = false;
    receiptFocus.focus();
  }, [receiptFocus, reviewing]);
  const descriptor = useWorkbenchInstance().target(props.targetKey);
  const label = descriptor.label;
  // The root on a phone presents only the rail. The explicit Overview route and
  // the wide split still own the Size tile and its stats read. The page still names the
  // database: the navigation bar shows its header's title, and the rail leaves the name to it.
  if (props.root && layout?.mode !== 'split') return <PageHeader title={label} />;
  if (mode === 'console') {
    const databaseActions = props.queryOnly && props.onForgot ? (
      <ConnectionSection target={descriptor.target} machineId={descriptor.placement.machineId}
        onForgot={props.onForgot} inline />
    ) : undefined;
    return (
      <DatabaseConsole targetKey={props.targetKey} oneTimeOrigin={props.oneTimeOrigin} databaseActions={databaseActions}
        accessStatus={props.queryOnly && layout?.mode === 'stacked' ? <AccessWord descriptor={descriptor} queryOnly /> : undefined} />
    );
  }
  if (mode === 'insights')
    return <InsightsPane targetKey={props.targetKey} />;
  // The pane clips what it holds. A place made of blocks down the page (Overview, Structure) scrolls here; one with its
  // own rows or editor (Browse, Console, Insights) fills the pane and scrolls inside it.
  if (!relation || mode === 'overview')
    return (
      <ScrollArea>
        <OverviewPane targetKey={props.targetKey} {...(props.onForgot ? { onForgot: props.onForgot } : {})} />
      </ScrollArea>
    );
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
      {mode === 'structure' ? (
        <>
          <RelationHeader targetKey={props.targetKey} />
          <ScrollArea>
            <RelationStructure relation={relation} />
          </ScrollArea>
        </>
      ) : (
        // Data's toolbar is the rows' own header, so a pushed row (a phone) takes the page whole.
        <Stack grow>
          {/* Reset the open row when browsing a different relation. */}
          <RelationData key={`${relation.database ?? ''}/${relation.schema}/${relation.name}`} relation={relation} />
        </Stack>
      )}
      <StagedBar onReview={openReview} receiptFocusTarget={receiptFocus} />
    </Stack>
  );
}

/** The workbench page: the rail beside what it opens; on a phone the rail pushes its choice. */
function WorkbenchPage(context: RenderContext) {
  const { target, display, place, root, savedQuery } = React.useMemo(() => decodeWorkbenchSubPath(context.subPath), [context.subPath]);
  const file = useHostDatabaseWorkbench()?.openableSqliteTarget;
  if (file) return <LinkedWorkbenchPage context={context} target={file} place={place} root filePreview />;
  const launch = target ? undefined : readWorkbenchLaunchInput(context);
  if (!target && !launch && context.surface.target.kind === 'app') return <DatabaseCatalogue hostApi={context.hostApi} accountScope={context.surface.accountScope} />;
  return target
    ? <LinkedWorkbenchPage context={context} target={target} display={display} place={place} root={root} savedQuery={savedQuery} />
    : <MountedWorkbenchPage context={context} launch={launch ?? null} place={place} root={root} />;
}

function useTeamCatalogueRefresh(teamId: string | undefined, collectionId: string, refresh: () => void) {
  const { active } = usePluginSurfaceActivity();
  const dataClient = usePluginUiDataClientOrNull();
  React.useEffect(() => {
    if (!active || teamId === undefined || !dataClient) return;
    const controller = new AbortController();
    // The mounted Account client registers synchronously and releases on abort.
    // Its only setup refusal is a retired Account or surface.
    void dataClient.watchAccountData({ kind: 'collection', collectionId },
      refresh, { signal: controller.signal }).catch(() => undefined);
    // Catch up on changes that arrived while the surface was hidden.
    refresh();
    return () => controller.abort();
  }, [active, collectionId, dataClient, refresh, teamId]);
}

function DatabaseCatalogue({ hostApi, accountScope }: Pick<RenderContext, 'hostApi'> & Pick<RenderContext['surface'], 'accountScope'>) {
  const t = usePluginTranslation();
  const { active } = usePluginSurfaceActivity();
  const client = React.useMemo(() => createHostTargetCatalogueClient(hostApi), [hostApi]);
  const teams = useSavedQueryTeams(active);
  const [teamId, setTeamId] = React.useState<string>();
  const { resource, readPage } = React.useMemo(() => {
    let cursor: string | undefined;
    const resource = createResource<DatabaseTargetsListResultV1>(
      async (signal): Promise<DatabaseTargetsListResultV1> => {
        const after = cursor;
        const previous = after === undefined ? undefined : resource.get().data;
        const page = await client.targets({ scope: { kind: 'catalog', teamId, cursor: after } }, signal);
        if (!previous) return page;
        const targets = new Map([...previous.targets, ...page.targets]
          .map(descriptor => [workbenchTargetKey(descriptor.target), descriptor]));
        // A saved-connection continuation cannot resolve incomplete linked Environment discovery.
        const completeness = !previous.completeness.complete && previous.completeness.reason === 'transport_unproven'
          ? previous.completeness : page.completeness;
        return { ...page, targets: [...targets.values()], completeness };
      },
      undefined,
      // Grant changes can shift the Team's page boundaries.
      () => { cursor = undefined; },
    );
    return { resource, readPage(next: string) {
      if (next === cursor) return;
      cursor = next;
      resource.invalidate();
    } };
  }, [client, teamId]);
  useTeamCatalogueRefresh(teamId, DATABASE_CONNECTION_COLLECTION_ID_V1, resource.refresh);
  const { pending, revision } = usePluginHostReadiness();
  const { data: page, error: readError } = useResource(resource, { demand: !pending, readmissionRevision: revision });
  const nextCursor = page?.nextCursor;
  const discoveryUnavailable = page?.completeness.complete === false && page.completeness.reason === 'transport_unproven';
  const [openError, setOpenError] = React.useState<unknown>();
  const [connecting, setConnecting] = React.useState(false);
  const canConnect = accountScope !== undefined && teamId === undefined;
  const connectTitle = t('plugins.database.connect.open', 'Connect a database');
  const error = openError ?? (pending ? undefined : readError);
  const queries = useSavedQueryList(teamId);
  useTeamCatalogueRefresh(teamId, SAVED_DATABASE_QUERY_COLLECTION_ID_V1, queries.retry);
  // One cause (no computer to ask) stops both reads: say it once, and try both again.
  const queriesShareFailure = Boolean(error) && queries.status === 'unavailable'
    && isSameCatalogueReadFailure(error, queries.error, t);
  React.useEffect(() => () => resource.cancel(), [resource]);
  const retry = () => {
    setOpenError(undefined);
    resource.refresh();
    if (queriesShareFailure) queries.retry();
  };
  const changeTeam = (nextTeamId: string | undefined) => {
    if (nextTeamId === teamId) return;
    setOpenError(undefined);
    setTeamId(nextTeamId);
  };
  const filter = Array.isArray(teams) && teams.length > 0 ? (
    <Select presentation="menu" label={t('plugins.database.catalogue.queriesOf', 'Show')} value={teamId ?? ''}
      options={[{ value: '', label: t('plugins.database.catalogue.yours', 'Yours') },
        ...teams.map(team => ({ value: team.id, label: team.name }))]}
      onChange={value => changeTeam(typeof value === 'string' && value ? value : undefined)} />
  ) : undefined;
  return <Stack gap="large">
    <PageHeader title={t('plugins.database.catalogue.title', 'Databases')}
      description={t('plugins.database.catalogue.description', 'Saved connections and the queries saved against them.')}
      actions={filter} />
    {accountScope && canConnect ? <ConnectDatabaseSheet open={connecting}
      scope={{ kind: 'machine', serverId: accountScope.serverId, accountId: accountScope.accountId }}
      onCancel={() => setConnecting(false)} onConnected={descriptor => {
        setConnecting(false);
        retry();
        void openWorkbenchDescriptorPage(hostApi, descriptor).catch(setOpenError);
      }} /> : null}
    <ItemGroup title={t('plugins.database.catalogue.connections', 'Connections')}
      action={canConnect ? <Button testID="database.catalogue.connect" variant="plain"
        icon={<Icon name="add" tone="secondary" />} title={connectTitle} onPress={() => setConnecting(true)} /> : undefined}>
      {error ? <CatalogueReadFailure error={error} refresh={retry} /> : null}
      {!error && discoveryUnavailable ? <ErrorState kind="unavailable" layout="line"
        title={t('plugins.database.catalogue.discoveryUnavailable', 'Some database connections could not be read.')}
        onRetry={retry} retryLabel={t('plugins.database.retry', 'Try again')} /> : null}
      {!error && !page ? <LoadingState layout="line" rows={1} /> : null}
      {!discoveryUnavailable && page?.targets.length === 0 ? <EmptyState layout="line"
        title={t('plugins.database.catalogue.empty', 'No saved connections')}
        description={teamId ? undefined : filter
          ? t('plugins.database.catalogue.emptyDetailTeams', 'Connect one, or choose a Team above to see what it shares with you.')
          : t('plugins.database.catalogue.emptyDetail', 'Connect one to browse its tables, run SQL and see how it performs.')} /> : null}
      {page?.targets.map(descriptor => <Item key={workbenchTargetKey(descriptor.target)} title={descriptor.label}
        icon={<Icon name="database" tone="secondary" />} subtitle={databaseFacts(descriptor)} showChevron
        onPress={() => { void openWorkbenchDescriptorPage(hostApi, descriptor).catch(setOpenError); }} />)}
      {nextCursor ? <Item title={t('plugins.database.catalogue.next', 'More connections')} showChevron
        onPress={() => { setOpenError(undefined); readPage(nextCursor); }} /> : null}
    </ItemGroup>
    <SavedQueryCatalogue key={teamId ?? ''} hostApi={hostApi} list={queries}
      connections={page?.targets} teamId={teamId} suppressReadFailure={queriesShareFailure} />
  </Stack>;
}

/** The catalogue's saved queries, each once at its latest revision with its trust word; a Team shows what it was given. */
function SavedQueryCatalogue({ hostApi, list, connections, teamId, suppressReadFailure }: Readonly<{
  hostApi: RenderContext['hostApi'];
  list: ReturnType<typeof useSavedQueryList>;
  connections?: readonly DatabaseDescriptorV1[];
  teamId?: string;
  suppressReadFailure: boolean;
}>) {
  const t = usePluginTranslation();
  const [failedOpen, setFailedOpen] = React.useState<{ query: SavedQuery; error: unknown }>();
  const connectionFor = (query: SavedQuery) => connections?.find(descriptor => descriptor.target.kind === 'connection'
    && descriptor.target.ownerAccountId === query.connectionRef.ownerAccountId
    && descriptor.target.connectionId === query.connectionRef.connectionId);
  const open = async (query: SavedQuery) => {
    setFailedOpen(undefined);
    try {
      await openSavedQueryWorkbenchPage(hostApi, query, { descriptor: connectionFor(query) });
    } catch (error) {
      setFailedOpen({ query, error });
    }
  };
  return <ItemGroup title={t('plugins.database.savedQuery.railTitle', 'Saved queries')}
    description={teamId ? t('plugins.database.catalogue.teamQueries', 'Shared with this Team for viewing. They run with your own database access.')
      : t('plugins.database.catalogue.queriesDetail', 'Save a query from a database’s Console.')}>
    {list.status === 'loading' ? <LoadingState layout="line" rows={2} /> : null}
    {list.status === 'unavailable' && !suppressReadFailure ? <CatalogueReadFailure error={list.error} refresh={list.retry} /> : null}
    {failedOpen ? <CatalogueReadFailure error={failedOpen.error} refresh={() => open(failedOpen.query)} /> : null}
    {list.status === 'ready' && list.unavailable ? <ErrorState kind="unavailable" layout="line"
      title={t('happier.plugin-ui.action.error.unavailable', 'This isn’t available right now.')}
      onRetry={list.retry} retryLabel={t('plugins.database.retry', 'Try again')} /> : null}
    {list.status === 'ready' && !list.unavailable && list.queries.length === 0 && !list.nextCursor ? <EmptyState layout="line"
      title={teamId ? t('plugins.database.catalogue.noTeamQueries', 'Nothing shared with this Team yet')
        : t('plugins.database.catalogue.noQueries', 'No saved queries yet')} /> : null}
    {list.status === 'ready' ? list.queries.map(query => {
      const descriptor = connectionFor(query);
      const badge = savedQueryRevisionLabel(t, query);
      return <Item key={savedQueryRowKey(query)} title={query.label} icon={<Icon name="file" tone="secondary" />}
        subtitle={descriptor?.label} detail={badge} showChevron onPress={() => { void open(query); }} />;
    }) : null}
    {list.status === 'ready' && (list.continuation?.status === 'unavailable'
      ? <CatalogueReadFailure error={list.continuation.error} refresh={list.loadMore} />
      : list.nextCursor ? <Item
        title={list.continuation?.status === 'loading'
          ? t('plugins.database.savedQuery.loadingMore', 'Loading saved queries…')
          : t('plugins.database.savedQuery.morePages', 'More saved queries')}
        showChevron disabled={list.continuation?.status === 'loading'} onPress={list.loadMore} /> : null)}
  </ItemGroup>;
}

function LinkedWorkbenchPage({ context, target, display, place, root, filePreview = false, savedQuery }: Readonly<{
  context: RenderContext;
  target: DatabaseTargetV1;
  display?: WorkbenchTargetDisplay;
  savedQuery?: WorkbenchSavedQueryIntent;
  place: WorkbenchPlace;
  root: boolean;
  filePreview?: boolean;
}>) {
  const linked = useLinkedWorkbench(context, target, display, !filePreview);
  const pageMachineId = useHostDatabaseWorkbench()?.pageMachineId;
  const t = usePluginTranslation();
  const [forgotten, setForgotten] = React.useState<string>();
  const machine = target.kind === 'worktree' ? worktreeMachine(target) : undefined;
  const machineOffline = useDatabaseMachineOffline(machine?.serverId, machine?.machineId);
  const error = linked.status === 'loading' ? undefined : linked.error;
  const refusal = linked.status === 'ready' ? linked.refusal : undefined;
  const retry = linked.status === 'loading' ? undefined : linked.retry;
  const recovery = useWorkbenchReadRecovery(target, refusal ?? workbenchReadRefusal(error), retry);
  const name = workbenchTargetName(target, display) ?? t('plugins.database.rail.unnamed', 'This database');
  if (forgotten === workbenchTargetKey(target)) return <ForgottenConnection name={name} />;
  if (linked.status === 'loading') return <LoadingState layout="line" rows={1} />;
  let readState: React.ReactNode;
  if (linked.status === 'ready' && linked.reopening) {
    readState = <LoadingState layout="line" rows={1} />;
  } else if (linked.status === 'unavailable' || refusal || error !== undefined) {
    // An offline Machine settles before anything the database could answer, so it is the page's one state (lab dbFind/offline).
    if (machineOffline && target.kind === 'worktree' && retry) {
      const offline = (railNamesIt: boolean) => <MachineOfflineState hostApi={context.hostApi} target={target}
        name={workbenchTargetName(target, display)} titled={!railNamesIt} retry={retry} />;
      readState = filePreview ? offline(true)
        : <UnreachedWorkbenchLayout context={context} target={target} display={display} place={root ? undefined : place} state={offline} />;
    } else {
      // A database the page could not reach keeps its rail beside its state: the state speaks for this database's content
      // only and its pages stay a press away (lab dbFind/offline). Read setup is the page's own flow; a file preview has
      // no page address for the rail to open.
      const beside = (state: UnreachedState) => filePreview ? state(false)
        : <UnreachedWorkbenchLayout context={context} target={target} display={display} place={root ? undefined : place} state={state} />;
      readState = recovery.fullPage ? recovery.render({ display })
        : beside(railNamesIt => {
          const state = recovery.render({ display, railNamesIt })
            ?? <CatalogueReadFailure error={refusal ?? error} refresh={retry}
              title={retry ? undefined : t('plugins.database.oneTimeForgotten.title', 'Connect this database again')} />;
          // The owner can still stop sharing or remove a connection the database refuses.
          return target.kind === 'connection' && !filePreview && (root || place.mode === 'overview')
            ? <ScrollArea><Stack gap="xlarge">{state}
                <ConnectionSection target={target} machineId={pageMachineId ?? ''} onForgot={() => setForgotten(workbenchTargetKey(target))} /></Stack></ScrollArea>
            : state;
        });
    }
  }
  if (linked.status === 'unavailable') return readState;
  // Reading through the Account relay without a held connection changes nothing the person can act on, so the page
  // says nothing about it.
  return <MountedWorkbenchPage context={context} place={place} root={root} filePreview={filePreview}
    launch={readWorkbenchLaunchInput(context, linked.descriptor)} client={linked.client} savedQuery={savedQuery}
    readState={readState} openedAttempt={linked.openedAttempt} oneTimeOrigin={linked.originScope} />;
}

const CONSOLE_PLACE = { mode: 'console' } as const;

function MountedWorkbenchPage({ context, launch, place: addressPlace, root, client, filePreview = false, savedQuery, readState, openedAttempt, oneTimeOrigin }: Readonly<{
  context: RenderContext;
  savedQuery?: WorkbenchSavedQueryIntent;
  launch: WorkbenchLaunchInput | null;
  place: WorkbenchPlace;
  /** No place in the address: the database's root, which a phone shows as the rail. */
  root: boolean;
  client?: WorkbenchClient;
  filePreview?: boolean;
  readState?: React.ReactNode;
  openedAttempt?: number;
  oneTimeOrigin?: WorktreeScope;
}>) {
  const translate = usePluginTranslation();
  const descriptor = launch?.descriptor;
  const queryOnly = descriptor?.capabilities.some(({ operation, available }) => operation === 'statement.run' && available) === true
    && descriptor.capabilities.every(({ operation, available }) => operation === 'statement.run' || !available);
  const place = queryOnly ? CONSOLE_PLACE : addressPlace;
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
  const lastOpened = React.useRef({ instance, openedAttempt });
  React.useLayoutEffect(() => {
    if (openedAttempt === undefined) return;
    const previous = lastOpened.current;
    lastOpened.current = { instance, openedAttempt };
    if (instance && targetKey && previous.instance === instance && previous.openedAttempt !== openedAttempt) {
      instance.refresh(targetKey);
    }
  }, [instance, openedAttempt, targetKey]);
  const machineOffline = useDatabaseMachineOffline(descriptor?.placement.serverId, descriptor?.placement.machineId);
  const wasOffline = React.useRef(machineOffline);
  React.useEffect(() => {
    if (wasOffline.current && !machineOffline && targetKey) instance?.retryFailedReads(targetKey);
    wasOffline.current = machineOffline;
  }, [instance, machineOffline, targetKey]);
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
  if (readState !== undefined) return readState;
  return (
    <WorkbenchProvider instance={instance} targetKey={targetKey}>
      {savedQuery ? <OpenSavedQueryIntent targetKey={targetKey} savedQuery={savedQuery} /> : null}
      {filePreview
        ? <FileWorkbenchLayout targetKey={targetKey} />
        : <WorkbenchLayout targetKey={targetKey} root={root} place={place} oneTimeOrigin={oneTimeOrigin} queryOnly={queryOnly} />}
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
          // An address written without a descriptor carries no display facts: a file still has its name, the rest their role.
          name={workbenchTargetName(target, display) ?? translate('plugins.database.rail.unnamed', 'This database')}
          facts={display ? databaseFacts({ engine: display.engine, origin: { label: display.origin } }) : ''}
          mode={place?.mode}
          onOpen={open}
        />
      )}
      detail={<UnreachedDetail state={state} />}
    />
  );
}

function FileWorkbenchLayout({ targetKey }: Readonly<{ targetKey: string }>) {
  const mode = useWorkbenchMode();
  return <WorkbenchLayout targetKey={targetKey} root={mode === 'overview'} filePreview />;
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
function WorkbenchPageHistory({ root, place, targetKey }: Readonly<{ root: boolean; place: WorkbenchPlace; targetKey: string }>) {
  const instance = useWorkbenchInstance();
  const layout = useHappierCollectionLayout();
  const chrome = useHappierPageChrome();
  const readBackLocation = useHostDatabaseWorkbench()?.readBackLocation;
  const hasWayBack = chrome?.showsBack === true || chrome?.renderBack != null;
  const coldPlace = React.useRef<WorkbenchPlace | null>(root || hasWayBack ? null : place);
  const leavingForRoot = React.useRef(false);

  React.useEffect(() => {
    if (!leavingForRoot.current && layout?.mode === 'split') coldPlace.current = null;
    if (coldPlace.current && !leavingForRoot.current && layout?.mode === 'stacked' && readBackLocation) {
      const previous = decodeWorkbenchSubPath(readBackLocation());
      if (previous.root && previous.target && workbenchTargetKey(previous.target) === targetKey) coldPlace.current = null;
    }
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
  }, [instance, layout?.mode, place, readBackLocation, root, targetKey]);
  return null;
}

function WorkbenchLayout(props: Readonly<{
  targetKey: string; root: boolean; filePreview?: boolean; place?: WorkbenchPlace; oneTimeOrigin?: WorktreeScope; queryOnly?: boolean;
}>) {
  const translate = usePluginTranslation();
  const label = useWorkbenchInstance().target(props.targetKey).label;
  const [forgotten, setForgotten] = React.useState(false);
  const forget = React.useCallback(() => setForgotten(true), []);
  // Above the split, so a phone's pushed place keeps its tab's name. A file preview keeps the file's.
  useHappierPageName(props.filePreview || forgotten ? undefined : label);
  if (forgotten) return <ForgottenConnection name={label} />;
  return (
    <ListDetailLayout
      {...WORKBENCH_SPLIT}
      // A phone opens on the rail (lab tablesp) and pushes the page it picks; the host's Back returns to the rail.
      stackedPane={props.root && !props.queryOnly ? 'list' : 'detail'}
      list={(layout) => <WorkbenchRail targetKey={props.targetKey} pushes={layout?.mode === 'stacked'} queryOnly={props.queryOnly} />}
      detail={props.filePreview
        ? <Stack grow gap="small">
            {!props.root ? <Row><FileWorkbenchBack /></Row> : null}
            <WorkbenchMain targetKey={props.targetKey} root={props.root} />
          </Stack>
        : <>
            {props.place ? <WorkbenchPageHistory root={props.root || props.queryOnly === true} place={props.place} targetKey={props.targetKey} /> : null}
            <WorkbenchMain targetKey={props.targetKey} root={props.root && !props.queryOnly} onForgot={forget}
              oneTimeOrigin={props.oneTimeOrigin} queryOnly={props.queryOnly} />
          </>}
    />
  );
}

function WorkbenchChartEditorDestination({ launchInput, launch }: RenderContext) {
  const t = usePluginTranslation();
  const chart = DatabaseWorkbenchChartEditLaunchV1Schema.safeParse(launchInput ?? launch?.input);
  return chart.success
    ? <SavedQueryViewChartPage key={chart.data.editChartArtifactId} artifactId={chart.data.editChartArtifactId} />
    : <ErrorState title={t('plugins.database.savedQuery.openViewToEdit', 'Open a saved chart to edit it')} />;
}

export const renderSurface = defineUiSurface(function WorkbenchDestination(context) {
  const { mount } = context.surface;
  if (mount.kind === 'destination' && mount.destination.localId === DATABASE_WORKBENCH_CHART_EDITOR_V1.localId) {
    return <WorkbenchChartEditorDestination {...context} />;
  }
  return <WorkbenchPage {...context} />;
});
export { activateWorkbenchClientActions as activate } from './openWorkbench.js';
export { openWorkbenchPage } from './openWorkbenchPage.js';
