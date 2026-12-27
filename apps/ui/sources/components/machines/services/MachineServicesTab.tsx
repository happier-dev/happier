import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import {
  Collection,
  useHappierCollection,
  type CollectionAnatomy,
  type HappierCollectionGroup,
} from '@happier-dev/plugin-ui';
import { isHappierPageRowNarrow } from '@happier-dev/plugin-ui/presentation';
import type {
  MachineServiceRowV1,
  ManagedServiceUnavailableReasonV1,
} from '@happier-dev/protocol';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import type {
  MachinePageTabBodyProps,
  MachinePageTabParams,
} from '@/components/machines/page/machinePageTabQuery';
import { MachinePortActionsProvider } from '@/components/machines/localServices/MachinePortActions';
import { useOpenNewApp } from '@/components/projects/starters/newAppPresentation';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { ICON_SIZE, Icon } from '@/components/ui/icons/Icon';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ListPresentationProvider, PageFrameWidthsContext } from '@/components/ui/lists/listPresentation';
import { CoreCollectionScope } from '@/components/ui/lists/collection/CoreCollectionScope';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { useMachineTabFacts } from '@/components/machines/page/useMachineTabFacts';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { deploymentEnvironmentRoute } from '@/components/projects/deployments/deploymentNavigation';
import { DeploymentEnvironmentCatalogMark } from '@/components/projects/deployments/rows/DeploymentEnvironmentRow';
import { MachineTabSubHead } from '@/components/machines/page/MachineTabSubHead';
import { t } from '@/text';
import { describeActionExecutionPrerequisite, presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';

import {
  compareMachineServices,
  machineServiceDisplayName,
  machineServiceGroupEnvironmentId,
  orderMachineServiceGroupKeys,
  machineServiceIcon,
  machineServiceGroupOf,
  machineServiceStateSpeaks,
  machineServiceExpectedStop,
  machineServiceReadFreshness,
} from './machineServicesPresentation';
import { useMachineDeploymentRoleCensus, useMachineDeploymentRoles, useMachineServiceEnvironments, useMachineServiceSourceNames, useProjectedMachineDeploymentRoles } from './useMachineServiceEnvironments';
import { MachineDeploymentRolesSection, machineDeploymentRoleRows } from './MachineDeploymentRolesSection';
import { MachineServicePage } from './MachineServicePage';
import { MachineServiceStateWord, machineServiceBylineLead, machineServiceByline, machineServiceColumnFields, renderMachineServicePort } from './machineServiceColumns';
import { MachineServiceWatchMenu } from './MachineServiceWatchMenu';
import {
  useMachineServicesList,
  type MachineServicesListState,
} from './useMachineServices';

type ServicesParams = Extract<MachinePageTabParams, { id: 'services' }>;

/**
 * Machine → Services (plan 30 S30-6e, lab `machine/services/list` + `detail`): what runs on this Machine for the person,
 * grouped by who keeps it, each opening its own page with its state and logs. One read of the admitted rows while the
 * tab is shown; the last good list stays readable under a freshness line when a later read fails.
 */
export function MachineServicesTab(props: MachinePageTabBodyProps) {
  return (
    <MachinePortActionsProvider serverId={props.serverId} machineId={props.machineId}>
      <MachineServicesTabBody {...props} />
    </MachinePortActionsProvider>
  );
}

function MachineServicesTabBody(props: MachinePageTabBodyProps) {
  const params = props.params as ServicesParams;
  const presented = useLayoutPresentationActive();
  const list = useMachineServicesList({
    serverId: props.serverId,
    machineId: props.machineId,
    active: presented,
  });
  const setParams = props.setParams;
  const open = React.useCallback(
    (serviceId: string | null) => {
      setParams(
        serviceId === null
          ? { id: 'services' }
          : { id: 'services', page: 'service', service: serviceId },
      );
    },
    [setParams],
  );
  if (params.page === 'roles') {
    return <MachineDeploymentRolesPage {...props} active={presented} onBack={() => open(null)} />;
  }
  if (params.page === 'service' && params.service) {
    const service =
      list.rows?.find((row) => row.serviceId === params.service) ?? null;
    return (
      <MachineServicePage
        serverId={props.serverId}
        machineId={props.machineId}
        machineName={props.machineName}
        serviceId={params.service}
        service={service}
        list={list.rows ? 'listed' : list.pending || (!list.error && !list.unavailable) ? 'reading' : 'failed'}
        listError={list.error}
        online={props.online}
        readAt={list.readAt}
        snapshotOnly={list.snapshotOnly}
        refreshing={list.pending}
        onRetry={() => { void list.refresh(); }}
        active={presented}
        onBack={() => open(null)}
      />
    );
  }
  return <MachineServicesList {...props} list={list} active={presented} onOpen={open} />;
}

function MachineServicesList(
  props: MachinePageTabBodyProps &
    Readonly<{
      list: MachineServicesListState &
        Readonly<{ refresh: () => Promise<void> }>;
      active: boolean;
      onOpen: (serviceId: string | null) => void;
    }>,
) {
  const { theme } = useUnistyles();
  const { list, machineName, setParams } = props;
  const rows = list.rows ?? NO_ROWS;
  // Each Environment deployed here is its own group, named "<Source> · <Environment>" from the admitted headers of
  // exactly the visible Environments, and each Source's name read once (plan 30 §3.8).
  const serviceGroups = React.useMemo(() => projectMachineServicesList(rows), [rows]);
  // The Machine's exact deployment roles (controller, build, edge…) come from the canonical reference census, which
  // answers even when nothing runs here; never from service names.
  const census = useMachineDeploymentRoleCensus({ serverId: props.serverId, machineId: props.machineId, active: props.active });
  // One union Environment-header read covers both deployed service rows and deployment-role references so mount
  // issues a single `/v1/deployments/environments` request instead of two overlapping ones.
  const environmentIds = React.useMemo(() => {
    if (census.currentRead === null && props.active && props.machineId) return NO_ENVIRONMENT_IDS;
    return [...new Set([...serviceGroups.environmentIds, ...census.environmentIds])].sort();
  }, [census.currentRead, census.environmentIds, props.active, props.machineId, serviceGroups.environmentIds]);
  const environments = useMachineServiceEnvironments({ serverId: props.serverId, environmentIds, active: props.active });
  const roles = useProjectedMachineDeploymentRoles(census, environments);
  const sourceIds = React.useMemo(() => [...new Set([...environments.headers.values(),
    ...machineDeploymentRoleRows(roles.environments)].map(header => header.projectSourceId))].sort(),
    [environments, roles.environments]);
  const sourceNames = useMachineServiceSourceNames(props.serverId, sourceIds, props.active);
  // One row per Environment deployed here (lab `services/list`), named "<Source> · <Environment>" from its admitted
  // header and holding that Environment's services as its children: they open from the row, and the row's trailing
  // link opens the Environment. Never an id: until its header is read the row says so.
  // The list geometry draws one level, so the page owns which Environments are open: an open one lists its
  // services right under its row. Nothing is open on arrival.
  // Every Environment shows its services on arrival (lab dMachineSvc); the person can put an Environment's away.
  const [closedEnvironments, setClosedEnvironments] = React.useState<ReadonlySet<string>>(NO_CLOSED_ENVIRONMENTS);
  const items = React.useMemo(() => [
    ...serviceGroups.environments.flatMap<ServicesListItem>(({ item, members }) => closedEnvironments.has(item.environmentId) ? [item] : [item, ...members]),
    ...serviceGroups.loose,
  ], [serviceGroups, closedEnvironments]);
  const toggleEnvironment = React.useCallback((environmentId: string) => setClosedEnvironments((current) => {
    const next = new Set(current);
    if (!next.delete(environmentId)) next.add(environmentId);
    return next;
  }), []);
  const environmentTitle = React.useCallback((environmentId: string) => {
    // The app's band names the Source, so the row says the Environment alone.
    const header = environments.headers.get(environmentId);
    return header ? header.title
      : environments.settled ? t('machineServices.groups.environmentUnavailable') : t('machineServices.groups.environmentReading');
  }, [environments]);
  // Deployed services stand in one band per app (lab dMachineSvc "billing-api · 2 environments · 5 services"): its
  // Environment rows, each with its services under it. An Environment whose header isn't read yet stays in
  // Deployed by Happier until it is.
  const groups = React.useMemo(() => {
    const sourceOf = (environmentId: string) => environments.headers.get(environmentId)?.projectSourceId ?? null;
    const bands = new Map<string, { environments: number; services: number }>();
    const unbanded = { environments: 0, services: 0 };
    for (const { item } of serviceGroups.environments) {
      const source = sourceOf(item.environmentId);
      const services = item.rows.length;
      if (source === null) { unbanded.environments += 1; unbanded.services += services; continue; }
      const band = bands.get(source) ?? { environments: 0, services: 0 };
      bands.set(source, { environments: band.environments + 1, services: band.services + services });
    }
    const title = (source: string) => sourceNames.get(source) ?? t('machineServices.groups.deployed');
    // A band counts its services, whatever is put away: its rows mix Environments with their services, and their sum
    // counts neither.
    const said = (band: typeof unbanded) => ({ count: band.services,
      description: [t('machineServices.groups.environments', { count: band.environments }),
        t('machineServices.environmentRow.services', { count: band.services })].join(' · ') });
    const ordered = [...bands].sort(([left], [right]) => title(left).localeCompare(title(right)) || left.localeCompare(right));
    return {
      axis: serviceGroups.groupKeys.flatMap<HappierCollectionGroup>((key) => key === 'deployed' ? [
        ...ordered.map(([source, band]) => ({ key: `${SOURCE_GROUP_PREFIX}${source}`, title: title(source), ...said(band) })),
        ...(unbanded.environments > 0 ? [{ key, title: t('machineServices.groups.deployed'), ...said(unbanded) }] : []),
      ] : [{ key, title: t(`machineServices.groups.${key}`),
        ...(key === 'infrastructure' ? { description: t('machineServices.groups.infrastructureDescription') } : {}) }]),
      groupOf: (item: ServicesListItem): string => {
        if (item.environmentId === null) return item.group;
        const source = sourceOf(item.environmentId);
        return source === null ? 'deployed' : `${SOURCE_GROUP_PREFIX}${source}`;
      },
    };
  }, [environments, serviceGroups, sourceNames]);
  const model = useHappierCollection<ServicesListItem>({
    items,
    keyOf: keyOfItem,
    groups,
    openKey: null,
    onOpenChange: (key) => {
      if (key === null) return;
      const id = String(key);
      // An Environment row shows or puts away its services; a service row opens its page.
      if (!id.startsWith(ENVIRONMENT_ITEM_PREFIX)) { props.onOpen(id); return; }
      toggleEnvironment(id.slice(ENVIRONMENT_ITEM_PREFIX.length));
    },
  });
  const router = useRouter();
  const serverId = props.serverId;
  // The Environment row's one link opens its Environment by the exact address its admitted header names; a row whose
  // header can't be read offers nothing to open.
  const openEnvironment = React.useCallback((environmentId: string) => {
    const header = environments.headers.get(environmentId);
    if (!header) return null;
    return () => router.push(deploymentEnvironmentRoute({ serverId, projectSourceId: header.projectSourceId, environmentId }));
  }, [environments, router, serverId]);
  const environmentLink = React.useCallback((environmentId: string) => {
    const onPress = openEnvironment(environmentId);
    return onPress ? (
      <TextLinkButton testID={`machine-services-environment-${environmentId}:open`} size="meta"
        label={t('machineServices.groups.openEnvironment')}
        accessibilityLabel={`${t('machineServices.groups.openEnvironment')}, ${environmentTitle(environmentId)}`}
        onPress={onPress} />
    ) : null;
  }, [environmentTitle, openEnvironment]);
  // Deploy an app here (lab `services/deployHere`, pfc-redesign flow 1): the one Deploy an app flow with this Machine
  // already chosen through Your code, starters and the catalog; each next step's own picker decides eligibility and
  // nothing is created before its review.
  const machineId = props.machineId;
  const openNewApp = useOpenNewApp();
  const deployHere = React.useCallback(() => {
    openNewApp(null, { serverId, machineId });
  }, [machineId, openNewApp, serverId]);
  // The list draws its columns by this same rule: where a page row has no room for them, its end is free for the link.
  const narrow = isHappierPageRowNarrow(React.useContext(PageFrameWidthsContext)?.column);
  const anatomy = React.useMemo<CollectionAnatomy<ServicesListItem>>(
    () => ({
      glyph: (item) => item.kind === 'environment'
        ? <DeploymentEnvironmentCatalogMark size="tree" catalog={environments.headers.get(item.environmentId)?.catalog}
            fallback={<Icon name="rocket-launch" size={ICON_SIZE.md} color={theme.colors.text.secondary} />} />
        : <Icon name={machineServiceIcon(item.row)} size={ICON_SIZE.md} color={theme.colors.text.secondary} />,
      // An open Environment's services sit one step in under its row (lab `services/exec` list), so they read as its
      // members: the whole member row moves in, its mark-to-title gap unchanged. The list draws one level.
      wrapItem: (item, content) => item.kind === 'service' && item.environmentId !== null
        ? <View style={{ paddingLeft: theme.space.s20 }}>{content}</View> : content,
      // The Environment row's disclosure says whether its services are shown. Its Open environment link ends the row,
      // centred on both its lines, where the row has no columns (a phone); beside Port, Memory and Up a trailing action
      // would shift the row's cells off the columns its services and the header share, so there it stands with the
      // disclosure.
      ...(narrow ? { action: (item: ServicesListItem) => item.kind === 'environment' ? environmentLink(item.environmentId) : null } : {}),
      titleControls: (item) => item.kind !== 'environment' ? null : (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 }}>
          <IconButton testID={`machine-services-environment-${item.environmentId}:disclosure`} variant="plain"
            iconName={closedEnvironments.has(item.environmentId) ? 'caret-down' : 'caret-up'}
            expanded={!closedEnvironments.has(item.environmentId)}
            accessibilityLabel={t('machineServices.environmentRow.disclosure', { environment: environmentTitle(item.environmentId) })}
            onPress={() => toggleEnvironment(item.environmentId)} />
          {narrow ? null : environmentLink(item.environmentId)}
        </View>
      ),
      title: (item) => item.kind === 'environment' ? environmentTitle(item.environmentId) : machineServiceDisplayName(item.row),
      // Line 2 (lab `services/list`): the state only when it needs the person, then what the service is and the native
      // instance it watches ("systemd · caddy.service"). Nothing is shown that the producer doesn't supply.
      // On a wide page Memory and Up stand in their own columns; a phone's row says them here instead.
      // An Environment row says how many services it holds and, when one needs the person, that service's state.
      byline: (item, layout) => item.kind === 'environment'
        ? t('machineServices.environmentRow.services', { count: item.rows.length })
        : machineServiceByline(item.row, layout?.fieldColumns === true,
            item.row.environmentId ? environments.headers.get(item.row.environmentId)?.railpack : undefined),
      bylineLead: (item) => item.kind === 'environment' ? environmentLead(item.rows) : machineServiceBylineLead(item.row),
      // The port it listens on: a mono chip in the row's end column on a phone, the Ports column on a wide page.
      titleMeta: (item) => item.kind === 'service' ? renderMachineServicePort(item.row) : null,
      titleMetaAlign: 'row',
      // Ports, Memory and Up line up in tabular columns (lab `services/list`); the shared list drops them on a phone.
      fields: machineServiceColumnFields<ServicesListItem>((item) => item.kind === 'service' ? item.row : null),
      accessibilityLabel: (item) => item.kind === 'environment'
        ? `${environmentTitle(item.environmentId)}, ${t('machineServices.environmentRow.services', { count: item.rows.length })}`
        : `${machineServiceDisplayName(item.row)}, ${t(`machineServices.state.${item.row.state}`)}`,
      testID: (item) => item.kind === 'environment'
        ? `machine-services-environment-${item.environmentId}` : `machine-service-${item.row.serviceId}`,
      columnTitles: { title: t('machineServices.columns.service'), titleMeta: t('machineServices.columns.port') },
    }),
    [closedEnvironments, environmentLink, environmentTitle, environments.headers, narrow, theme.colors.text.secondary, theme.space.s20, theme.space.s8,
      toggleEnvironment],
  );

  const openRoles = React.useCallback(() => setParams({ id: 'services', page: 'roles' }), [setParams]);
  const description = t('machineServices.lede', { machine: machineName });
  // Retained rows outlive a failed read. Only the Machine page's presence says it stopped answering;
  // a refused read keeps its own reason and recovery.
  const freshness = machineServiceReadFreshness({ online: props.online, error: list.error,
    snapshotOnly: list.snapshotOnly, offlineReason: t('machineServices.stale', { machine: machineName }) });
  const stale = list.rows && freshness ? (
    <SurfaceFreshnessLine
      testID={freshness.tone === 'neutral' ? 'machine-services-snapshot' : 'machine-services-stale'}
      asOf={list.readAt}
      tone={freshness.tone}
      reason={freshness.reason}
      busy={list.pending}
      action={freshness.retryable ? { label: t('common.retry'), onPress: () => { void list.refresh(); } } : undefined}
    />
  ) : null;

  const state = readListState(list, props.online);
  // Adding here is Manage's: someone who only uses this Machine reads why, where the controls would be.
  const { recipient } = useMachineTabFacts(props.serverId, machineId);
  const recipientLine = <SurfaceFreshnessLine testID="machine-services-recipient" glyph="lock" reason={t('machines.widgets.body.common.recipient')} />;
  // The page's one sentence leads on the tab's own edge, like Guard's sections; the table below keeps the contained
  // sheet the Processes table uses, so both read on one column edge (lab `services/list`).
  // A failed refresh says so under the sentence, over the rows it keeps showing.
  // An answered empty list lets its empty state say what the page is for (lab `services/empty`): the sentence would
  // only repeat it.
  const answeredEmpty = list.rows !== null && list.rows.length === 0 && !stale;
  // Nothing can be deployed to or watched on a Machine that isn't answering (lab `services/offline`).
  const head = answeredEmpty ? null : (
    <ItemGroup surface="none" description={description} testID="machine-services-lede" actionLayout="adaptive"
      action={props.online === false || recipient ? undefined : (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8 }}>
          <DeployHereButton onPress={deployHere} />
          <MachineServiceWatchMenu serverId={props.serverId} machineId={machineId} machineName={machineName} rows={rows} />
        </View>
      )}>
      {stale}
      {/* An answered empty list has no lede; a retained empty list keeps the one recipient line here. */}
      {recipient ? recipientLine : null}
    </ItemGroup>
  );
  return (
    <View testID="machine-services">
      {head}
      <ListPresentationProvider value="page" pageInsets="contained">
        <ItemGroup header="none" surface="none">
          {state ? (
            <StateCard state={state} machineName={machineName} onRetry={() => { void list.refresh(); }} />
          ) : list.rows?.length === 0 ? (
            // The Services catalogue scene (as the Services page's own empty states), with its two ways to add as one group (B4).
            <SurfaceStateCard testID="machine-services-empty" kind="empty" iconName="hard-drives" scene="nothingListening"
              title={t('machineServices.empty.title', { machine: machineName })}
              reason={t('machineServices.empty.body')}
              {...(recipient ? {} : { action: { label: t('machineServices.deployHere'), onPress: deployHere, testID: 'machine-services-deploy-here' } })}
              // With the sentence gone (answered empty) its two ways to add stand here, so the first Watch starts here too (lab `services/empty`).
              {...(answeredEmpty ? { actionFooter: recipient ? recipientLine
                : <MachineServiceWatchMenu serverId={props.serverId} machineId={machineId} machineName={machineName} rows={rows} /> } : {})} />
          ) : (
            <CoreCollectionScope>
              <Collection<ServicesListItem>
                testID="machine-services-table"
                model={model}
                anatomy={anatomy}
                accessibilityLabel={t('machineServices.tableLabel', { machine: machineName })}
                presentation="list"
                detail="none"
                scroll="page"
                minListWidth={0}
                minDetailWidth={0}
                preferredListRatio={1}
                loading={list.rows === null}
                loadingRows={3}
              />
            </CoreCollectionScope>
          )}
        </ItemGroup>
      </ListPresentationProvider>
      {/* Its own page section on the page's column edge, beside the sentence above (not inside the table's sheet).
          Beside listed services it is one row opening its own page; with none it lists every Environment (lab). */}
      <MachineDeploymentRolesSection serverId={props.serverId} machineName={machineName}
        environments={roles.environments} status={roles.status} sourceNames={sourceNames} onRetry={roles.refresh}
        presentation={rows.length > 0 ? 'summary' : 'section'} onOpenAll={openRoles} />
    </View>
  );
}

/** The page's one way to add here: a quiet bordered button beside the page sentence, beneath it on a phone. */
function DeployHereButton(props: Readonly<{ onPress: () => void }>) {
  const { theme } = useUnistyles();
  return (
    <RoundButton
      testID="machine-services-deploy-here"
      size="small"
      display="secondary"
      title={t('machineServices.deployHere')}
      leading={<Icon name="rocket" size={ICON_SIZE.sm} color={theme.colors.text.primary} />}
      onPress={props.onPress}
    />
  );
}

/**
 * Every Environment the Machine has a deployment role for, pushed from the Services list's one-row summary: the page
 * head names it and says what it is, then the full list.
 */
function MachineDeploymentRolesPage(props: MachinePageTabBodyProps & Readonly<{ active: boolean; onBack: () => void }>) {
  const roles = useMachineDeploymentRoles({ serverId: props.serverId, machineId: props.machineId, active: props.active });
  const sourceIds = React.useMemo(() => [...new Set(machineDeploymentRoleRows(roles.environments)
    .map(environment => environment.projectSourceId))].sort(), [roles.environments]);
  const sourceNames = useMachineServiceSourceNames(props.serverId, sourceIds, props.active);
  return (
    <View testID="machine-services-roles-page">
      <MachineTabSubHead
        title={t('machineServices.roles.title')}
        back={{ label: t('machineServices.back'), onPress: props.onBack, testID: 'machine-services-roles-back' }}
        description={t('machineServices.roles.description', { machine: props.machineName })}
      />
      {roles.status === 'loading' && roles.environments.length === 0 ? (
        <ItemGroup surface="none">
          <SurfaceStateCard testID="machine-services-roles-loading" kind="loading" title={t('common.loading')} />
        </ItemGroup>
      ) : (
        <MachineDeploymentRolesSection serverId={props.serverId} machineName={props.machineName} presentation="page"
          environments={roles.environments} status={roles.status} sourceNames={sourceNames} onRetry={roles.refresh} />
      )}
    </View>
  );
}



/** An Environment row's second line: how many services it holds, led by the state of one that needs the person. */
/** An Environment row's line leads with the state of a service in it that needs the person. */
function environmentLead(rows: readonly MachineServiceRowV1[]): React.ReactNode {
  const speaking = rows.find((row) => machineServiceExpectedStop(row) === null && machineServiceStateSpeaks(row.state));
  return speaking ? <MachineServiceStateWord row={speaking} /> : null;
}

type ListState =
  | Readonly<{ kind: 'offline' }>
  | Readonly<{ kind: 'unavailable'; reason: ManagedServiceUnavailableReasonV1 }>
  | (Readonly<{ kind: 'error' }> & NonNullable<MachineServicesListState['error']>);

/** A state replaces the table only when there are no rows to keep showing. */
function readListState(
  list: MachineServicesListState,
  online: boolean | null,
): ListState | null {
  // A retry shows its progress where the rows will be (the skeleton), not the failure it is replacing.
  if (list.rows || list.pending) return null;
  if (list.unavailable)
    return { kind: 'unavailable', reason: list.unavailable };
  if (list.error)
    return online === false
      ? { kind: 'offline' }
      : { kind: 'error', ...list.error };
  return null;
}

function StateCard(
  props: Readonly<{
    state: ListState;
    machineName: string;
    onRetry: () => void;
  }>,
) {
  const { state, machineName } = props;
  const retry = {
    label: t('common.retry'),
    onPress: props.onRetry,
    testID: 'machine-services-retry',
  };
  if (state.kind === 'offline') {
    return (
      <SurfaceStateCard
        testID="machine-services-offline"
        kind="unavailable" iconName="wifi-slash"
        title={t('machineServices.offline.title', { machine: machineName })}
        reason={t('machineServices.offline.body')}
      />
    );
  }
  if (state.kind === 'unavailable') {
    return (
      <SurfaceStateCard
        testID={`machine-services-unavailable-${state.reason}`}
        kind="unavailable"
        title={t('machineServices.unavailable.title', { machine: machineName })}
        reason={
          state.reason === 'unsupported'
            ? t('machineServices.unavailable.unsupported')
            : t('machineServices.unavailable.body')
        }
        diagnosticCode={state.reason}
        {...(state.reason === 'unsupported' ? {} : { action: retry })}
      />
    );
  }
  const failure = presentActionExecutionFailure({ ok: false, errorCode: state.code, details: state.details }, undefined, { closedCodesOnly: true });
  return (
    <SurfaceStateCard
      testID="machine-services-error"
      kind="error"
      title={t('machineServices.error.title')}
      reason={failure.reason}
      diagnosticDetail={failure.technicalDetails.filter(detail => detail.key !== 'code').map(detail => `${detail.label}: ${detail.value}`).join('\n')}
      diagnosticCode={state.code}
      action={state.retryable === false || describeActionExecutionPrerequisite(state.code) ? undefined : retry}
    />
  );
}

const NO_ROWS: readonly MachineServiceRowV1[] = [];
const NO_ENVIRONMENT_IDS: readonly string[] = Object.freeze([]);
const NO_NAMES: ReadonlyMap<string, string> = new Map();

/** A Services list row: one deployed Environment (its services are its children), or one service. */
type EnvironmentListItem = Readonly<{ kind: 'environment'; environmentId: string; rows: readonly MachineServiceRowV1[] }>;
type ServiceListItem = Readonly<{ kind: 'service'; row: MachineServiceRowV1 }> & (
  | Readonly<{ group: 'deployed'; environmentId: string }>
  | Readonly<{ group: FixedServiceGroup; environmentId: null }>
);
type ServicesListItem = EnvironmentListItem | ServiceListItem;
type FixedServiceGroup = Exclude<ReturnType<typeof machineServiceGroupOf>, `environment:${string}`>;
const ENVIRONMENT_ITEM_PREFIX = 'environment-row:';
const NO_CLOSED_ENVIRONMENTS: ReadonlySet<string> = new Set();
const SOURCE_GROUP_PREFIX = 'source:';

/** Classify once per Services result. Disclosure only selects already ordered members. */
function projectMachineServicesList(rows: readonly MachineServiceRowV1[]) {
  const buckets = new Map<ReturnType<typeof machineServiceGroupOf>, MachineServiceRowV1[]>();
  for (const row of rows) {
    const group = machineServiceGroupOf(row);
    const bucket = buckets.get(group);
    if (bucket) bucket.push(row);
    else buckets.set(group, [row]);
  }
  const environments: { item: EnvironmentListItem; members: ServiceListItem[] }[] = [];
  const loose: ServiceListItem[] = [];
  const groupKeys = new Set<'deployed' | FixedServiceGroup>();
  for (const group of orderMachineServiceGroupKeys(new Set(buckets.keys()))) {
    const members = buckets.get(group)!;
    const environmentId = machineServiceGroupEnvironmentId(group);
    if (environmentId === null) {
      const fixed = group as FixedServiceGroup;
      groupKeys.add(fixed);
      for (const row of members.sort(compareMachineServices)) loose.push({ kind: 'service', row, group: fixed, environmentId });
    } else {
      groupKeys.add('deployed');
      environments.push({
        item: { kind: 'environment', environmentId, rows: members },
        members: [...members].sort(compareMachineServices).map((row) => ({ kind: 'service', row, group: 'deployed', environmentId })),
      });
    }
  }
  const environmentIds = environments.map(({ item }) => item.environmentId);
  environments.sort((left, right) => left.item.environmentId.localeCompare(right.item.environmentId));
  return { environments, environmentIds, loose, groupKeys: [...groupKeys] };
}

const keyOfItem = (item: ServicesListItem) => item.kind === 'environment'
  ? `${ENVIRONMENT_ITEM_PREFIX}${item.environmentId}` : item.row.serviceId;
