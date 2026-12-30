import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import {
  PageCollectionVirtualizer,
  TimelineHeading,
  TimelineRow,
  useOptionalPluginUiScrollActivityTracker,
  type CollectionVirtualizerRequest,
  type PageCollectionGeometry,
} from '@happier-dev/plugin-ui/advanced';
import type { DeploymentActivityItemV1 } from '@happier-dev/deployments';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useDiscussionParticipantProfiles } from '@/components/discussions/useDiscussionParticipantProfiles';
import {
  describeActionOperationStatusLabel,
  resolveActionOperationStatus,
} from '@/components/inbox/actionOperations/actionOperationPresentation';
import { openActionOperationDetail } from '@/components/inbox/actionOperations/openActionOperationDetail';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { deploymentEnvironmentRoute } from '@/components/projects/deployments/deploymentNavigation';
import {
  deploymentRevisionLabel,
  deploymentStateLabel,
  deploymentWorkStatus,
} from '@/components/projects/deployments/deploymentPresentation';
import { useDeploymentAccountController } from '@/components/projects/deployments/useDeploymentProject';
import { useDeploymentEnvironmentTitles } from '@/components/projects/deployments/useDeploymentReads';
import { useDeploymentActorPresentations } from '@/components/projects/deployments/useDeploymentActorPresentations';
import { MainScreenHeader } from '@/components/navigation/shell/MainScreenHeader';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { Icon } from '@/components/ui/icons/Icon';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { PageFrameWidthsContext } from '@/components/ui/lists/listPresentation';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { SkeletonRows } from '@/components/ui/lists/SkeletonRows';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { SelectionListFilterChips } from '@/components/ui/selectionList/SelectionListFilterChips';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { resolveWorkStatusTone } from '@/components/work/status/resolveWorkStatusTone';
import { WorkStatusGlyph } from '@/components/work/status/WorkStatusGlyph';
import { resolveAccountActorPresentation, resolveUnknownAccountActorName } from '@/sync/domains/account/accountActorPresentation';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { buildSessionListDateGroups } from '@/sync/domains/session/listing/sessionListDateGroups';
import {
  useActiveServerAccountScopeLifetime,
  useMachineListForServer,
} from '@/sync/domains/state/storage';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { useServerScopedMachineLabel } from '@/sync/store/hooks';
import { getPreferredLanguage, t } from '@/text';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { useOptionalScreenIsFocused } from '@/utils/navigation/useOptionalScreenIsFocused';
import { getSettledMachineDisplayName } from '@/utils/sessions/machineDisplayNames';

import { joinList } from '@/utils/text/joinList';
import { activityActorView, activityHeadingWithoutActor, activityItemActor, type ActivityActorView } from './machineFleetActivityRows';
import { FLEET_ACTIVITY_WHEN, fleetActivityWhenRange, type FleetActivityWhen } from './fleetActivityFilters';
import { useFleetActivityPage } from './useFleetActivityPage';

const s = 'machineFleetActivity' as const;
const NO_WINDOW_ITEMS: readonly DeploymentActivityItemV1[] = Object.freeze([]);
/** The actor's mark on the rail: an avatar for a person, the same size as the rail's glyphs. */
const MARK_PX = 18;
const ALL_MACHINES = '__all__';
const ANYONE = '__anyone__';
const EVERYTHING = '__everything__';
const ANY_TIME = Object.freeze({ choice: 'any' as FleetActivityWhen, range: Object.freeze({}) });
const NO_SCOPE = Object.freeze({ serverId: '', accountId: '' });
const UNKNOWN_ACTOR: ActivityActorView = Object.freeze({ kind: null, name: null, avatar: null });
const ACTIVITY_ROW_ESTIMATE = 56;
const ACTIVITY_DAY_ESTIMATE = 40;
const activityKey = (item: DeploymentActivityItemV1) => item.id;
const activityRowEstimate = () => ACTIVITY_ROW_ESTIMATE;
const ignoreHandle = () => {};

function whenLabel(choice: FleetActivityWhen): string {
  switch (choice) {
    case 'any':
      return t(`${s}.whenAny`);
    case 'today':
      return t(`${s}.whenToday`);
    case '7d':
      return t(`${s}.when7d`);
    case '30d':
      return t(`${s}.when30d`);
  }
}

const formatClock = (ms: number) =>
  formatWithCachedDateTimeFormatter(ms, undefined, {
    hour: 'numeric',
    minute: '2-digit',
  });

/**
 * Machines → Activity (pfc-redesign fAct): what people, agents and workflows did on this Home's Machines and services,
 * newest first, one card of day-grouped Timeline rows (the actor first, the object in ink, the time right). Deploy
 * receipts and Machine Action operations come from the one activity read, narrowed by Machine through that read.
 * History only; what needs you stays in Inbox. A row opens its receipt or its operation.
 */
export function MachineFleetActivityView() {
  const router = useRouter();
  const lifetime = useActiveServerAccountScopeLifetime();
  const serverId = lifetime?.scope.serverId ?? '';
  const layoutPresented = useLayoutPresentationActive();
  const focused = useOptionalScreenIsFocused() !== false;
  const presented = layoutPresented && focused;
  const language = usePreferredLanguage();
  const [machineId, setMachineId] = React.useState<string | null>(null);
  const [machineChooserOpen, setMachineChooserOpen] = React.useState(false);
  const selectedMachineLabel = useServerScopedMachineLabel(serverId, machineId);
  const allMachinesLabel = t(`${s}.filterAll`);
  const [actorAccountId, setActorAccountId] = React.useState<string | null>(null);
  const [kind, setKind] = React.useState<'receipt' | 'operation' | null>(null);
  const [when, setWhen] = React.useState<Readonly<{ choice: FleetActivityWhen; range: ReturnType<typeof fleetActivityWhenRange> }>>(ANY_TIME);
  const filter = React.useMemo(
    () => ({
      machineId,
      ...(actorAccountId ? { actorAccountId } : {}),
      ...(kind ? { kind } : {}),
      ...when.range,
    }),
    [actorAccountId, kind, machineId, when],
  );
  const { state, active: readActive, loadMore, retry, retryFailed } = useFleetActivityPage(
    lifetime,
    presented,
    filter,
  );
  const unreadMachineIds = state.unavailableSources.length > 0 && state.unavailableSources.every(source => source.kind === 'machine')
    ? [...new Set(state.unavailableSources.map(source => source.id))] : null;
  const machines = useMachineListForServer(serverId,
    Boolean(serverId) && (machineChooserOpen || unreadMachineIds !== null), presented, 'name');
  const machineChoices = React.useMemo(() => [
    { id: ALL_MACHINES, label: allMachinesLabel },
    ...(machines?.map((machine) => ({
      id: machine.id,
      label: getSettledMachineDisplayName(machine, machines) ?? machine.id,
    })) ?? []),
  ], [allMachinesLabel, machines, language]);
  const unreadMachineNames = unreadMachineIds?.map(id =>
    getSettledMachineDisplayName(machines?.find(machine => machine.id === id), machines ?? undefined));
  // Name the computers when they are all that is missing; an environment or a name not known yet keeps the general line.
  const partialText = unreadMachineNames?.every(name => name !== null)
    ? t(`${s}.partialMachines`, { machines: joinList(unreadMachineNames) }) : t(`${s}.partial`);
  const days = React.useMemo(
    () =>
      buildSessionListDateGroups({
        items: state.items,
        readMeaningfulActivityAt: (item) => item.requestedAtMs,
      }),
    [state.items],
  );
  const [whoChooserOpen, setWhoChooserOpen] = React.useState(false);
  const whoAccountIds = React.useMemo(() => {
    if (!whoChooserOpen) return undefined;
    const people = new Set<string>();
    const requesters = new Set<string>();
    if (actorAccountId) people.add(actorAccountId);
    for (const item of state.items) {
      const actor = activityItemActor(item);
      if (actor?.actorKind === 'person') people.add(actor.accountId);
      const requester = item.kind === 'receipt' ? item.receipt.requestedByAccountId
        : item.operation.scope.sessionId ? null : item.operation.scope.accountId;
      if (requester) requesters.add(requester);
    }
    for (const requester of requesters) people.add(requester);
    return [...people];
  }, [actorAccountId, state.items, whoChooserOpen]);
  const whoScope = lifetime?.scope ?? NO_SCOPE;
  const chooserProfiles = useDiscussionParticipantProfiles({
    scope: whoScope, roster: null, accountIds: whoAccountIds,
    enabled: presented && whoChooserOpen, accountLifetime: lifetime,
  });
  const selectedWhoIds = React.useMemo(() => actorAccountId === null ? undefined : [actorAccountId], [actorAccountId]);
  const selectedWho = useDiscussionParticipantProfiles({
    scope: whoScope, roster: null, accountIds: selectedWhoIds,
    enabled: presented && selectedWhoIds !== undefined, accountLifetime: lifetime,
  });
  const selectedActor = actorAccountId ? selectedWho.accounts.get(actorAccountId) : undefined;
  const selectedWhoLabel = selectedActor ? resolveAccountActorPresentation(selectedActor, whoScope).name
    : actorAccountId ? resolveUnknownAccountActorName('value') : t(`${s}.whoAnyone`);
  const whoOptions = React.useMemo(() => {
    const people = whoAccountIds?.flatMap(id => {
      const actor = chooserProfiles.accounts.get(id);
      if (!actor) return [];
      const { name, isSelf } = resolveAccountActorPresentation(actor, whoScope);
      return [{ id, label: name, self: isSelf }];
    }).sort((a, b) => Number(b.self) - Number(a.self)) ?? [];
    return [{ id: ANYONE, label: t(`${s}.whoAnyone`) }, ...people];
  // The text owner publishes language independently of the profile projection.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chooserProfiles.accounts, language, whoAccountIds, whoScope]);
  const openReceipt = React.useCallback(
    (environmentId: string, projectSourceId: string, deploymentId: string) =>
      router.push(
        deploymentEnvironmentRoute({
          serverId,
          projectSourceId,
          environmentId,
          deploymentId,
        }) as never,
      ),
    [router, serverId],
  );
  // Every filter narrows the activity read itself (FleetActivityFilter); the page never filters rows it holds.
  const filters = React.useMemo(
    () => [
      {
        id: 'machines.activity.who',
        testID: 'machines.activity.filter.who',
        label: t(`${s}.filterWho`),
        showLabel: true,
        active: actorAccountId !== null,
        selectedId: actorAccountId ?? ANYONE,
        valueLabel: selectedWhoLabel,
        open: whoChooserOpen,
        onOpenChange: setWhoChooserOpen,
        options: whoOptions,
        onChange: (id: string) => setActorAccountId(id === ANYONE ? null : id),
      },
      {
        id: 'machines.activity.what',
        testID: 'machines.activity.filter.what',
        label: t(`${s}.filterWhat`),
        showLabel: true,
        active: kind !== null,
        selectedId: kind ?? EVERYTHING,
        options: [
          { id: EVERYTHING, label: t(`${s}.whatEverything`) },
          { id: 'receipt', label: t(`${s}.whatDeploys`) },
          { id: 'operation', label: t(`${s}.whatActions`) },
        ],
        onChange: (id: string) => setKind(id === 'receipt' || id === 'operation' ? id : null),
      },
      {
        id: 'machines.activity.machine',
        testID: 'machines.activity.filter.machine',
        label: t(`${s}.filterMachine`),
        showLabel: true,
        active: machineId !== null,
        selectedId: machineId ?? ALL_MACHINES,
        valueLabel: selectedMachineLabel ?? machineId ?? allMachinesLabel,
        open: machineChooserOpen,
        onOpenChange: setMachineChooserOpen,
        options: machineChoices,
        onChange: (id: string) => setMachineId(id === ALL_MACHINES ? null : id),
      },
      {
        id: 'machines.activity.when',
        testID: 'machines.activity.filter.when',
        label: t(`${s}.filterWhen`),
        showLabel: true,
        active: when.choice !== 'any',
        selectedId: when.choice,
        options: FLEET_ACTIVITY_WHEN.map((choice) => ({ id: choice, label: whenLabel(choice) })),
        onChange: (id: string) => {
          const choice = FLEET_ACTIVITY_WHEN.find((candidate) => candidate === id) ?? 'any';
          setWhen(choice === 'any' ? ANY_TIME : { choice, range: fleetActivityWhenRange(choice, Date.now()) });
        },
      },
    ],
    [actorAccountId, allMachinesLabel, kind, machineId, machineChoices, machineChooserOpen, selectedMachineLabel, selectedWhoLabel, when.choice, language, whoChooserOpen, whoOptions],
  );

  const firstLoadFailed = state.status === 'failed';
  const readFailure = state.failureCode === null ? null : (
    <SurfaceStateCard
      testID={firstLoadFailed ? 'machines.activity.error' : 'machines.activity.pageFailure'}
      kind="error"
      size="line"
      title={t('projects.deployments.unavailableTitle')}
      diagnosticCode={state.failureCode}
      accessibilitySemantics="alert"
      action={firstLoadFailed ? { label: t('common.retry'), onPress: retryFailed, busy: state.pagePending } : undefined}
    />
  );
  return (
    // The fleet pages (Machines, Updates, Activity) share the wide page column (lab fAct beside fUpd).
    <ItemList pageColumn="wide" testID="machines.activity.scroller">
      <MainScreenHeader
        testID="machines.activity.header"
        title={t(`${s}.title`)}
        alwaysShowTitle
        description={t(`${s}.description`)}
        // The chips are the header's band: the first one stands on the title's edge (lab fAct). A narrow page
        // scrolls the four chips sideways rather than squeezing them (lab fActp).
        band={lifetime ? <SelectionListFilterChips placement="row" edge="page" filters={filters} testID="machines.activity.filters" /> : null}
      />
      {state.status === 'loading' ? (
        <ItemGroup surface="none" testID="machines.activity.loading">
          <SkeletonRows rows={5} />
        </ItemGroup>
      ) : firstLoadFailed ? (
        <ItemGroup surface="none">
          {readFailure}
        </ItemGroup>
      ) : state.items.length === 0 ? (
        // An incomplete read never claims nothing happened: it says what it could not read and offers to read again.
        state.coverage === 'partial' ? (
          <EmptyState
            testID="machines.activity.partialEmpty"
            layout="page"
            scene="homeOffline"
            title={t(`${s}.partialEmptyTitle`)}
            subtitle={partialText}
            primaryAction={{ label: t('common.retry'), onPress: retry, busy: state.pagePending, testID: 'machines.activity.partialEmpty.retry' }}
          />
        ) : (
          <EmptyState
            testID="machines.activity.empty"
            layout="page"
            scene="shipped"
            title={t(`${s}.emptyTitle`)}
            subtitle={t(`${s}.emptyBody`)}
          />
        )
      ) : (
        // The feed lies flat on the page (owner 11-15 ~15:45Z: content lists carry no card chrome), as the fleet tables do.
        <ItemGroup testID="machines.activity.card" surface="none">
          {lifetime ? (
            <ActivityDays
              days={days}
              lifetime={lifetime}
              onOpenReceipt={openReceipt}
              active={presented}
              readActive={readActive}
              language={language}
            />
          ) : null}
          {state.coverage === 'partial' ? (
            <SurfaceStateCard
              testID="machines.activity.partial"
              kind="warning"
              size="line"
              title={partialText}
              action={{ label: t('common.retry'), onPress: retry, busy: state.pagePending }}
            />
          ) : null}
        </ItemGroup>
      )}
      {state.status === 'ready' && (state.nextCursor || readFailure) ? (
        <ItemGroup surface="none" header="none">
          {readFailure}
          <SectionActionButton
            testID={state.nextCursor ? 'machines.activity.older' : 'machines.activity.retry'}
            title={readFailure ? t('common.retry') : t('projects.deployments.pageOlder')}
            {...(readFailure ? {} : { destination: true })}
            loading={state.pagePending}
            onPress={readFailure ? retryFailed : loadMore}
          />
        </ItemGroup>
      ) : null}
    </ItemList>
  );
}

type ActivityDay = ReturnType<typeof buildSessionListDateGroups<DeploymentActivityItemV1>>[number];

/** Day headings and their rails share the existing physical page scroller. */
const ActivityDays = React.memo(function ActivityDays({
  days, lifetime, onOpenReceipt, active, readActive, language,
}: Readonly<{
  days: readonly ActivityDay[];
  lifetime: ServerAccountScopeLifetime;
  onOpenReceipt: RowProps['onOpenReceipt'];
  active: boolean;
  readActive: boolean;
  language: ReturnType<typeof getPreferredLanguage>;
}>) {
  const tracker = useOptionalPluginUiScrollActivityTracker();
  const width = React.useContext(PageFrameWidthsContext)?.column ?? null;
  const geometry = React.useMemo<PageCollectionGeometry>(() => ({
    width, headerHeight: ACTIVITY_DAY_ESTIMATE, defaultRowHeight: ACTIVITY_ROW_ESTIMATE, rowHeight: activityRowEstimate, rowTabOrder: true,
  }), [width]);
  const sections = React.useMemo(() => days.map(day => ({ key: day.dateKey, title: day.title, data: day.items })), [days]);
  const scope = lifetime.scope;
  const [windowItems, setWindowItems] = React.useState(NO_WINDOW_ITEMS);
  const onWindowItemsChange = React.useCallback((next: readonly DeploymentActivityItemV1[]) => {
    setWindowItems(previous => previous.length === next.length && previous.every((item, index) => item === next[index])
      ? previous : next);
  }, []);
  // The Who filter owns its loaded membership. The rows demand display names for their drawn actors only.
  const itemActors = React.useMemo(() => windowItems.map(activityItemActor), [windowItems]);
  const actorPresentations = useDeploymentActorPresentations({ actors: itemActors, scope, accountLifetime: lifetime, active: readActive });
  const [previousActors] = React.useState<{ current: ReadonlyMap<string, ActivityActorView> }>(() => ({ current: new Map() }));
  const actors = React.useMemo(() => new Map(windowItems.map((item, index) => [item.id, retainDeep(previousActors.current.get(item.id),
    activityActorView(itemActors[index] ?? null, actorPresentations[index], lifetime))] as const)),
  [actorPresentations, itemActors, lifetime, windowItems]);
  React.useLayoutEffect(() => { previousActors.current = actors; }, [actors]);
  const environmentIds = React.useMemo(() => [...new Set(windowItems.flatMap(item =>
    item.kind === 'receipt' ? [item.environment.id] : []))].sort(), [windowItems]);
  const demand = React.useMemo(() => ({ mounted: true, visible: readActive, focused: readActive }), [readActive]);
  const deploymentController = useDeploymentAccountController(lifetime, environmentIds.length > 0, demand);
  const titles = useDeploymentEnvironmentTitles(deploymentController, environmentIds, demand);
  const request = React.useMemo<CollectionVirtualizerRequest<DeploymentActivityItemV1>>(() => ({
    kind: 'sections', role: 'list', accessibilityRole: 'list', accessibilityLabel: t(`${s}.title`),
    sections, keyForItem: activityKey, onHandle: ignoreHandle, testID: 'machines.activity.timeline',
    renderSectionHeader: (index) => {
      const { key, title } = sections[index]!;
      return <View testID={`machines.activity.day.${key}`} style={index === 0 ? styles.day : [styles.day, styles.laterDay]}>
        <TimelineHeading><Text variant="meta" style={styles.dayTitle}>{title}</Text></TimelineHeading>
      </View>;
    },
    renderItem: (item, index, sectionIndex, rowPresented) => (
      <ActivityTimelineRow item={item} scope={scope} actor={actors.get(item.id) ?? UNKNOWN_ACTOR}
        first={index === 0} last={index === sections[sectionIndex!]!.data.length - 1}
        environmentTitle={item.kind === 'receipt' ? titles.get(item.environment.id) ?? null : null}
        onOpenReceipt={onOpenReceipt} language={language} presented={rowPresented !== false} />
    ),
  }), [sections, scope, actors, titles, onOpenReceipt, language]);
  if (!tracker) return null;
  return (
    <CorePluginUiPresentationScope>
      <View style={styles.card}>
        <PageCollectionVirtualizer request={request} geometry={geometry} tracker={tracker} tabStopKey={null} active={active}
          onWindowItemsChange={onWindowItemsChange} />
      </View>
    </CorePluginUiPresentationScope>
  );
});

type RowProps = Readonly<{
  item: DeploymentActivityItemV1;
  presented: boolean;
  scope: ServerAccountScope;
  actor: ActivityActorView;
  environmentTitle: string | null;
  onOpenReceipt: (
    environmentId: string,
    projectSourceId: string,
    deploymentId: string,
  ) => void;
}>;

type ReceiptOutcome = 'done' | 'failed' | 'running' | 'requested';

function receiptOutcome(
  state: Extract<
    DeploymentActivityItemV1,
    { kind: 'receipt' }
  >['receipt']['state'],
): ReceiptOutcome {
  switch (state) {
    case 'succeeded':
    case 'running_unverified':
      return 'done';
    case 'failed':
      return 'failed';
    case 'queued':
    case 'running':
      return 'running';
    default:
      // Cancelled, or an outcome nobody saw: say what was asked, and let the state word say the rest.
      return 'requested';
  }
}

const ActivityTimelineRow = React.memo(function ActivityTimelineRow(props: RowProps & Readonly<{
  first: boolean;
  last: boolean;
  language: ReturnType<typeof getPreferredLanguage>;
}>) {
  return <View role="listitem"><TimelineRow first={props.first} last={props.last} timeAlign="end" content={{
    glyph: <ActivityMark {...props} />,
    heading: <ActivitySentence {...props} />,
    time: (
      <Text variant="meta" style={styles.time}>
        {formatClock(props.item.requestedAtMs)}
      </Text>
    ),
    body: <ActivitySecondary {...props} />,
  }} /></View>;
});

function ActivityMark(props: RowProps) {
  const { item } = props;
  const actor = props.actor;
  // Without a known actor the row's mark is its outcome, like a deploy at work or stopped.
  const unknown = actor.kind === null;
  if (item.kind === 'receipt') {
    const outcome = receiptOutcome(item.receipt.state);
    if (outcome !== 'done' || unknown)
      return (
        <WorkStatusGlyph
          status={deploymentWorkStatus(item.receipt.state)}
          testIDSuffix={`activity-${item.receipt.id}`}
        />
      );
  } else {
    const status = resolveActionOperationStatus(item.operation, 'available');
    if (item.operation.state !== 'succeeded' || unknown)
      return (
        <WorkStatusGlyph
          status={resolveWorkStatusTone({
            kind: 'action_operation',
            facts: {
              state: item.operation.state,
              observation: 'available',
              setupReview: item.operation.setupReview,
              word: describeActionOperationStatusLabel(status.label),
            },
          })}
          testIDSuffix={`activity-${item.operation.operationId}`}
        />
      );
  }
  if (actor.kind === 'agent') return <Icon name="robot" size={14} />;
  if (actor.kind === 'workflow') return <Icon name="tree-structure" size={14} />;
  return actor.avatar ? (
    <Avatar
      id={actor.avatar.id}
      imageUrl={actor.avatar.imageUrl ?? null}
      size={MARK_PX}
    />
  ) : (
    <Icon name="person" size={14} />
  );
}

function ActivitySentence(props: RowProps) {
  const { item } = props;
  const actor = props.actor;
  if (item.kind === 'receipt') {
    const { receipt, environment } = item;
    const revision = receipt.source
      ? deploymentRevisionLabel(receipt.source)
      : null;
    return (
      <Text
        variant="reading"
        testID={`machines.activity.receipt.${receipt.id}`}
        onPress={() =>
          props.onOpenReceipt(
            environment.id,
            environment.projectSourceId,
            receipt.id,
          )
        }
        accessibilityRole="link"
      >
        {actor.name === null ? (
          activityHeadingWithoutActor({ kind: 'receipt', receipt, revision,
            environmentTitle: props.environmentTitle ?? receipt.title ?? environment.id })
        ) : (
          <>
            <Text variant="reading" emphasis="medium">
              {actor.name}
            </Text>
            <Text variant="reading" style={styles.verb}>
              {` ${t(`${s}.receiptVerb`, { operation: receipt.operation, outcome: receiptOutcome(receipt.state) })} `}
            </Text>
            {revision ? <Text variant="reading">{`${revision} `}</Text> : null}
            <Text variant="reading" style={styles.verb}>{`${t(receipt.operation === 'teardown' ? `${s}.from` : `${s}.to`)} `}</Text>
            <Text variant="reading">
              {props.environmentTitle ?? receipt.title ?? environment.id}
            </Text>
          </>
        )}
      </Text>
    );
  }
  const { operation } = item;
  return (
    <Text
      variant="reading"
      testID={`machines.activity.operation.${operation.operationId}`}
      onPress={() =>
        openActionOperationDetail({
          serverId: props.scope.serverId,
          operationId: operation.operationId,
        })
      }
      accessibilityRole="link"
    >
      {actor.name === null ? (
        activityHeadingWithoutActor({ kind: 'operation', title: operation.title })
      ) : (
        <>
          <Text variant="reading" emphasis="medium">
            {actor.name}
          </Text>
          <Text variant="reading" style={styles.verb}>{` ${t(`${s}.ran`)} `}</Text>
          <Text variant="reading">{operation.title}</Text>
        </>
      )}
    </Text>
  );
}

function ActivitySecondary(props: RowProps) {
  const { item } = props;
  const machineId =
    item.kind === 'operation'
      ? item.operation.scope.machineId
      : (item.receipt.machineIds?.[0] ?? null);
  const machine = useServerScopedMachineLabel(
    props.scope.serverId,
    props.presented ? machineId : null,
  );
  const where = machine ? t(`${s}.onMachine`, { machine }) : null;
  const state =
    item.kind === 'receipt'
      ? receiptOutcome(item.receipt.state) === 'done'
        ? null
        : deploymentStateLabel(item.receipt.state)
      : item.operation.state === 'succeeded'
        ? null
        : describeActionOperationStatusLabel(
            resolveActionOperationStatus(item.operation, 'available').label,
          );
  const line = [where, state].filter(Boolean).join(' · ');
  return line ? (
    <Text variant="meta" style={styles.secondary} numberOfLines={2}>
      {line}
    </Text>
  ) : null;
}

const styles = StyleSheet.create((theme) => ({
  card: {
    paddingVertical: theme.space.s12,
  },
  day: { paddingBottom: theme.space.s4 },
  laterDay: { paddingTop: theme.space.s16 },
  dayTitle: { color: theme.colors.text.secondary },
  verb: { color: theme.colors.text.secondary },
  secondary: { color: theme.colors.text.secondary },
  time: {
    ...Typography.tabular(),
    color: theme.colors.text.secondary,
  },
}));
