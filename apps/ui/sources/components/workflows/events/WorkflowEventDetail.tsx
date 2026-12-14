import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { PageHeaderMarkSlot } from '@/components/ui/layout/PageHeaderMarkSlot';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation';
import { useDeviceType } from '@/utils/platform/responsive';
import { Item } from '@/components/ui/lists/Item';
import { CountedDisclosureItem } from '@/components/ui/lists/CountedDisclosureItem';
import { TechnicalDetailsDisclosure } from '@/components/ui/lists/TechnicalDetailsDisclosure';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { WorkflowSentenceBuilder } from '@/components/workflows/sentence/WorkflowSentenceBuilder';
import { Modal } from '@/modal';
import { sync } from '@/sync/sync';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { useAccountInventoryDemand, useProjectAccountRows, useSessionListRowSelector } from '@/sync/store/hooks';
import { projectGroupIdentityKey, readProjectBaselineRef } from '@/sync/domains/workspaces/projectGroupDisplay';
import { areServerAccountScopesEqual, serverAccountScopedResourceKey } from '@/sync/domains/scope/serverAccountScope';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { getStorage } from '@/sync/domains/state/storageStore';
import { resolveVisibleMachinesForActiveServerFromState } from '@/sync/store/domains/machines/resolveMachinesForActiveServerFromState';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { resolvePortableServerIdentityForRoutingId } from '@/sync/domains/server/resolvePortableServerIdentityForRoutingId';
import { Icon } from '@/components/ui/icons/Icon';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { ActivityEventTriggerPopover } from '@/components/workflows/triggers/TriggerFromActivityEvent';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';
import { t } from '@/text';

import { prepareWorkflowSentenceEditorEntry, type WorkflowSentenceEditorIntent } from '../authoring/workflowSentenceAuthoring';
import {
  prepareWorkflowEventEditorEntry,
  readWorkflowEventAddsLine,
  readWorkflowEventDraftIntent,
  readWorkflowEventLinkWhen,
  readWorkflowEventStartsLine,
  readWorkflowPluginEventDraftIntent,
  readWorkflowPrivateEventFacts,
  type WorkflowEventMatch,
  type WorkflowEventMatchKind,
  type WorkflowEventMatchSelection,
} from './workflowEventFacts';
import {
  useWorkflowEventFact,
  useWorkflowEventPresentation,
  type WorkflowEventPresentation,
} from './useWorkflowEventPresentation';
import { useWorkflowEventsFeed, type WorkflowEventsFeed } from './WorkflowEventsList';
import { WorkflowEventMark } from './WorkflowEventMark';
import { WorkflowEventActionBar, WorkflowEventMoreMenu, type WorkflowEventMenuItem } from './WorkflowEventActionBar';
import { WorkflowEventStartedRuns } from './WorkflowEventStartedRuns';
import { useWorkflowOccurrenceRunDetail } from '../run/useWorkflowOccurrenceRunDetail';
import { WorkflowEventPayload } from '../run/WorkflowEventPayload';

type WorkflowPrivateEventRead = Pick<ReturnType<typeof useWorkflowOccurrenceRunDetail>,
  'privateContent' | 'loading' | 'loadFailed' | 'scopeUnavailable' | 'refresh'>;

function SelectedWorkflowEventPayload({ fact, scope }: Readonly<{
  fact: Extract<WorkflowEventPresentation['fact'], { kind: 'pluginEvent' }>;
  scope: ServerAccountScope;
}>) {
  const detail = useWorkflowOccurrenceRunDetail({
    target: { kind: 'occurrence', automationId: fact.automationId, runId: fact.runId },
    serverId: scope.serverId, accountScope: scope, eventOnly: true,
  });
  return <WorkflowPrivateEventPayload detail={detail} />;
}

function WorkflowPrivateEventPayload({ detail }: Readonly<{ detail: WorkflowPrivateEventRead }>) {
  const { privateContent, loading, loadFailed, scopeUnavailable, refresh } = detail;
  if (scopeUnavailable) return <Item title={t('workflows.contentUnavailable')} mode="info" showChevron={false} />;
  if (loadFailed) return <Item title={t('workflows.events.failed')} detail={t('common.retry')} onPress={refresh} showChevron={false} />;
  if (privateContent?.event) return <WorkflowEventPayload event={privateContent.event} />;
  return <Item title={t(loading ? 'common.loading' : 'workflows.contentUnavailable')} mode="info" showChevron={false} />;
}

/**
 * What a fact carries (on demand): one label and value per line, the same body in the Events page and the Live
 * events companion. A fact no trigger can start from yet says so once, in place of an action that cannot work.
 */
export const WorkflowEventCarries = React.memo(function WorkflowEventCarries(
  props: Readonly<{
    presentation: WorkflowEventPresentation;
    automatable: boolean;
    active: boolean;
    scope: ServerAccountScope | null;
    testID: string;
    privateEventDetail?: WorkflowPrivateEventRead;
    /** `none`: inside an expanded event's card, whose fill already groups the facts (no sheet within the card). */
    surface?: 'sheet' | 'none';
    /** The values a new workflow can match (`useWorkflowEventMatch`); the others stay facts. */
    match?: WorkflowEventMatchState | null;
  }>,
) {
  const { theme } = useUnistyles();
  const match = props.match ?? null;
  const pickable = match !== null && match.selectable;
  const { fact } = props.presentation;
  return (
    <ItemGroup
      testID={`${props.testID}:carries`}
      title={t('workflows.events.carries')}
      {...(props.surface ? { surface: props.surface } : {})}
      {...(!props.automatable ? { description: t('workflows.events.noTrigger') }
        // In an expanded card the check marks say it; a page's sheet says it above its rows.
        : pickable && props.surface !== 'none' ? { description: t('workflows.events.matchHint') } : {})}
    >
      {[...props.presentation.lines, ...(match?.projectLine ? [match.projectLine] : [])].map((line) => {
        const kind = line.key === 'session' || line.key === 'machine' || line.key === 'project' ? line.key : null;
        const checkable = kind !== null && match?.subjects[kind] !== undefined;
        const selected = checkable && match.selected === kind;
        return (
          <Item
            key={line.key}
            testID={`${props.testID}:carries:${line.key}`}
            title={line.label}
            detail={line.value}
            showChevron={false}
            {...(checkable ? {
              accessibilityRole: 'checkbox' as const,
              accessibilityChecked: selected,
              icon: <Icon name={selected ? 'check-circle' : 'circle'}
                color={selected ? theme.colors.text.primary : theme.colors.text.secondary} />,
              onPress: () => match.toggle(kind),
            } : pickable ? { icon: <View /> } : {})}
          />
        );
      })}
      {props.presentation.technicalLines ? (
        <TechnicalDetailsDisclosure testID={`${props.testID}:technical`}
          title={t('workflows.run.technicalDetails')} lines={props.presentation.technicalLines} />
      ) : null}
      {props.active && props.scope && fact.kind === 'pluginEvent' ? (
        <CountedDisclosureItem key={serverAccountScopedResourceKey(props.scope, fact.key)}
          title={t('automations.detail.runDetail.payload')} testID={`${props.testID}:payload`}>
          {props.privateEventDetail ? <WorkflowPrivateEventPayload detail={props.privateEventDetail} />
            : <SelectedWorkflowEventPayload fact={fact} scope={props.scope} />}
        </CountedDisclosureItem>
      ) : null}
      {match?.startsLine ? (
        <Item
          testID={`${props.testID}:starts`}
          title={match.startsLine}
          titleLines={0}
          icon={<Icon name="lightning" color={theme.colors.text.secondary} />}
          showChevron={false}
        />
      ) : null}
    </ItemGroup>
  );
});

/** What the person picked from an event's values, and the sentences that say what a new workflow would start on. */
export type WorkflowEventMatchState = Readonly<{
  selectable: boolean;
  selected: WorkflowEventMatchKind | null;
  subjects: Readonly<Partial<Record<WorkflowEventMatchKind, WorkflowEventMatch>>>;
  projectLine: Readonly<{ key: 'project'; label: string; value: string }> | null;
  toggle: (kind: WorkflowEventMatchKind) => void;
  match: WorkflowEventMatch | null;
  startsLine: string | null;
  addsLine: string | null;
}>;

function readEventSessionProjectKey(row: SessionListRenderableSession | null): string | null {
  // A Session may be grouped by its folder without belonging to a Project.
  return row?.metadata?.projectId ?? null;
}

/** One picked subject per event, shared when the companion renders the actions apart from the sheet. */
export function useWorkflowEventMatch(
  presentation: WorkflowEventPresentation | null,
  scope: ServerAccountScope | null,
  shared?: WorkflowEventMatchSelection,
): WorkflowEventMatchState {
  const [ownPickedSubject, setOwnPickedSubject] = React.useState<WorkflowEventMatchSelection['pickedSubject']>(null);
  const pickedSubject = shared ? shared.pickedSubject : ownPickedSubject;
  const setPickedSubject = shared ? shared.setPickedSubject : setOwnPickedSubject;
  const fact = presentation?.fact ?? null;
  const session = fact?.kind === 'session' ? fact : null;
  const serverId = scope === null ? null : resolvePortableServerIdentityForRoutingId(scope.serverId);
  const projectKey = useSessionListRowSelector(scope?.serverId ?? null, session?.sessionId ?? '', readEventSessionProjectKey);
  const projectName = useProjectAccountRows((rows) => {
    if (!rows || !scope || projectKey === null || !areServerAccountScopesEqual(rows.scope, scope)) return null;
    const project = { serverId: scope.serverId, projectKey };
    const key = projectGroupIdentityKey(project);
    const named = rows.organizations.find(row => projectGroupIdentityKey(row.key) === key)?.value.label;
    if (named) return named;
    const baseline = readProjectBaselineRef(rows.workspaceRefs, project);
    return baseline?.label ?? null;
  }, projectKey !== null);
  const sessionName = presentation?.lines.find((line) => line.key === 'session')?.value;
  const machineName = presentation?.lines.find((line) => line.key === 'machine')?.value;
  const machineId = presentation?.sessionMachineId;
  const subjects = React.useMemo(() => {
    const choices: Partial<Record<WorkflowEventMatchKind, WorkflowEventMatch>> = {};
    if (!session || !serverId) return choices;
    if (sessionName) choices.session = { subject: { kind: 'session', serverId, sessionId: session.sessionId }, label: sessionName };
    if (machineId && machineName) choices.machine = { subject: { kind: 'machine', serverId, machineId }, label: machineName };
    if (projectKey && projectName) choices.project = { subject: { kind: 'project', serverId, projectKey }, label: projectName };
    return choices;
  }, [session, serverId, sessionName, machineId, machineName, projectKey, projectName]);
  const factKey = fact?.key;
  const selected = pickedSubject?.eventKey === factKey ? pickedSubject?.kind ?? null : null;
  const match = selected === null ? null : subjects[selected] ?? null;
  const toggle = React.useCallback((kind: WorkflowEventMatchKind) => {
    if (factKey === undefined || subjects[kind] === undefined) return;
    setPickedSubject((current) => current?.eventKey === factKey && current.kind === kind ? null : { eventKey: factKey, kind });
  }, [factKey, setPickedSubject, subjects]);
  return {
    selectable: Object.keys(subjects).length > 0, selected, subjects, toggle, match,
    projectLine: subjects.project ? { key: 'project', label: t('workflows.events.eventProject'), value: subjects.project.label } : null,
    startsLine: fact === null ? null : readWorkflowEventStartsLine(fact, match, machineName),
    addsLine: fact === null ? null : readWorkflowEventAddsLine(fact, match, machineName),
  };
}

/**
 * What a person can do with an observed event, shared by the Events page and the Live events companion, each also
 * published to Agents as a mounted command (`ui.current_context.command.invoke`):
 * - **Make a workflow from this**: a new workflow in the ordinary editor that already starts on the event; its Save
 *   is the editor's (`workflow.definition.create`).
 * - **Add to a workflow…**: the event's start on a saved workflow, through the trigger editor and `workflow.trigger.add`.
 * - **Automate this…**: the sentence builder with the event's trigger already chosen (S3).
 * Each reads the Account and Machines on the person's press, so an idle detail holds no subscription for them.
 */
export function useWorkflowEventIntents(
  presentation: WorkflowEventPresentation | null,
  active: boolean,
  /** `false` where the host has no Add to a workflow… control to anchor it (the companion adds to its own draft). */
  options?: Readonly<{ addTo?: boolean; match?: WorkflowEventMatch | null; scope?: ServerAccountScope | null }>,
): Readonly<{
  anchorRef: React.RefObject<View | null>;
  /** The event's header: the builder opens below it, never over the event's subtitle. */
  headerRef: React.RefObject<View | null>;
  open: (() => void) | null;
  automatePluginEvent: (() => Promise<void>) | null;
  make: (() => void) | null;
  addTo: (() => void) | null;
  addToAnchorRef: React.RefObject<View | null>;
  /** The open sentence builder, if any. */
  builder: React.ReactNode;
  /** The open Add to a workflow… trigger editor, if any. */
  addToEditor: React.ReactNode;
}> {
  const router = useRouter();
  const anchorRef = React.useRef<View | null>(null);
  const headerRef = React.useRef<View | null>(null);
  const addToAnchorRef = React.useRef<View | null>(null);
  const [opening, setOpening] = React.useState<Readonly<{
    lifetime: ServerAccountScopeLifetime;
    key: number;
    intent: WorkflowSentenceEditorIntent;
  }> | null>(null);
  const [linking, setLinking] = React.useState<ActiveServerAccountScopeLifetime | null>(null);
  const keyRef = React.useRef(0);
  const fact = !active || presentation === null ? null : presentation.fact;
  const pluginEvent = fact?.kind === 'pluginEvent' ? fact : null;
  const scope = options?.scope;
  const pluginEventKey = pluginEvent?.key;
  const pluginPresentation = React.useRef<object | null>(null);
  React.useLayoutEffect(() => {
    pluginPresentation.current = pluginEventKey === undefined ? null : {};
    return () => { pluginPresentation.current = null; };
  }, [pluginEventKey, scope?.serverId, scope?.accountId]);
  const draftIntent = fact === null ? null : readWorkflowEventDraftIntent(fact);
  const automatable = draftIntent !== null;
  useAccountInventoryDemand(['authoringMemory'], automatable);
  const match = options?.match ?? null;
  const linkWhen = fact === null || options?.addTo === false ? null : readWorkflowEventLinkWhen(fact, match);
  const linkSource = options?.addTo === false ? null
    : draftIntent?.eventSeed ? { kind: 'eventSeed' as const, seed: draftIntent.eventSeed }
    : linkWhen ? { kind: 'when' as const, when: linkWhen } : null;
  const title = presentation?.title ?? '';
  const readPlacement = React.useCallback(() => {
    // Read on the person's press: placing the draft on the event's Machine needs no live Machine/history subscription.
    const state = getStorage().getState();
    return {
      machines: resolveVisibleMachinesForActiveServerFromState(state),
      recentMachinePaths: state.authoringMemory.recentMachinePaths,
    };
  }, []);
  const open = React.useCallback(() => {
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (lifetime === null || fact === null) return;
    const seed = readWorkflowEventDraftIntent(fact, readPlacement(), match);
    if (seed === null) return;
    keyRef.current += 1;
    const intent: WorkflowSentenceEditorIntent = { name: title, ...seed };
    setOpening({ lifetime, key: keyRef.current, intent });
  }, [fact, title, readPlacement, match]);
  const make = React.useCallback(() => {
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (lifetime === null || fact === null) return false;
    const route = prepareWorkflowEventEditorEntry(fact, title, lifetime, readPlacement(), match);
    if (route === null) return false;
    router.push(route as never);
    return true;
  }, [fact, title, readPlacement, router, match]);
  const openPluginDraft = React.useCallback(async (signal?: AbortSignal) => {
    const presented = pluginPresentation.current;
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!presented || !pluginEvent || !lifetime || !areServerAccountScopesEqual(scope, lifetime.scope) || signal?.aborted) return false;
    const [seed] = await sync.getAutomationPluginEventEditSeeds([
      { automationId: pluginEvent.automationId, triggerId: pluginEvent.cause.triggerId },
    ], signal) ?? [];
    if (!seed || signal?.aborted || pluginPresentation.current !== presented) return false;
    const intent = readWorkflowPluginEventDraftIntent(pluginEvent, seed);
    const route = intent && prepareWorkflowSentenceEditorEntry({ name: title, ...intent }, lifetime);
    if (!route) return false;
    router.push(route as never);
    return true;
  }, [pluginEvent, scope, title, router]);
  const automatePluginEvent = React.useCallback(() => {
    const presented = pluginPresentation.current;
    const readCurrentLifetime = () => {
      if (presented === null || pluginPresentation.current !== presented) return null;
      const lifetime = captureActiveServerAccountScopeLifetime();
      return areServerAccountScopesEqual(scope, lifetime?.scope) ? lifetime : null;
    };
    const startBlank = () => {
      const lifetime = readCurrentLifetime();
      if (lifetime === null) return;
      const route = prepareWorkflowSentenceEditorEntry({}, lifetime);
      if (route) router.push(route as never);
    };
    const retry = async () => {
      if (readCurrentLifetime() === null) return;
      const opened = await openPluginDraft().catch(() => false);
      if (opened || readCurrentLifetime() === null) return;
      void Modal.alert(t('workflows.events.automatePluginEvent'), t('workflows.events.eventDraftUnavailable'), [
        { text: t('common.cancel'), style: 'cancel' },
        { text: t('workflows.events.startBlankDraft'), onPress: startBlank },
        { text: t('common.retry'), onPress: () => { void retry(); } },
      ]);
    };
    return retry();
  }, [openPluginDraft, router, scope]);
  const addTo = React.useCallback(() => {
    setLinking(captureActiveServerAccountScopeLifetime());
  }, []);
  useCurrentUiContextLocalCommands(pluginEvent ? [
    { key: 'automate', title: t('workflows.events.automatePluginEvent'), invoke: (_input, context) => openPluginDraft(context.signal) },
  ] : automatable ? [
    { key: 'make-workflow', title: t('workflows.events.makeWorkflow'), invoke: make },
    ...(linkSource === null ? [] : [{ key: 'add-to-workflow', title: t('workflows.events.addToAWorkflowTitle'), invoke: addTo }]),
    { key: 'automate', title: t('workflows.events.automate'), invoke: open },
  ] : [], { contextKey: fact?.key });
  const builder = opening === null ? null : (
    <WorkflowSentenceBuilder
      key={opening.key}
      anchorRef={anchorRef}
      clearanceRef={headerRef}
      accountLifetime={opening.lifetime}
      intent={opening.intent}
      // The event being automated names the builder ("Automate A Machine came online").
      resourceName={opening.intent.name}
      onRequestClose={() => setOpening(null)}
    />
  );
  const addToEditor = linking === null || linkSource === null ? null : (
    <ActivityEventTriggerPopover
      testID="workflow-event-add-to"
      source={linkSource}
      lifetime={linking}
      anchorRef={addToAnchorRef}
      newTitle={t('workflows.events.addToAWorkflowTitle')}
      onRequestClose={() => setLinking(null)}
    />
  );
  return {
    anchorRef, headerRef, addToAnchorRef, builder, addToEditor,
    open: automatable ? open : null,
    automatePluginEvent: pluginEvent ? automatePluginEvent : null,
    make: automatable ? () => { make(); } : null,
    addTo: automatable && linkSource !== null ? addTo : null,
  };
}

export function WorkflowPluginEventAutomateButton(props: Readonly<{
  testID: string;
  size: 'normal' | 'small';
  automate: () => Promise<void>;
}>) {
  return <RoundButton testID={props.testID} size={props.size} action={props.automate}
    title={t('workflows.events.automatePluginEvent')} />;
}

/**
 * The Events tab's main pane (S1): the picked event's identity (its mark, what happened, what it is about and when),
 * its one action, and what it carries. With nothing picked, one line says what picking does.
 */
type WorkflowEventDetailBodyProps = Readonly<{
  eventKey: string | null;
  feed: WorkflowEventsFeed;
  scope: ServerAccountScope | null;
  presented: boolean;
  fact: WorkflowEventPresentation['fact'] | undefined;
  privateEventDetail?: WorkflowPrivateEventRead;
}>;

export const WorkflowEventDetailPage = React.memo(function WorkflowEventDetailPage(props: Readonly<{ eventKey: string | null }>) {
  const presented = useLayoutPresentationActive();
  const { feed, scope } = useWorkflowEventsFeed(presented);
  const fact = useWorkflowEventFact(feed.projection, props.eventKey);
  const body = { eventKey: props.eventKey, feed, scope, presented, fact };
  return fact?.kind === 'pluginEvent' && scope
    ? <SelectedWorkflowPluginEventDetail key={serverAccountScopedResourceKey(scope, fact.key)} {...body} fact={fact} scope={scope} />
    : <WorkflowEventDetailBody {...body} />;
});

function SelectedWorkflowPluginEventDetail(props: WorkflowEventDetailBodyProps & Readonly<{
  fact: Extract<WorkflowEventPresentation['fact'], { kind: 'pluginEvent' }>;
  scope: ServerAccountScope;
}>) {
  const { fact, scope } = props;
  const detail = useWorkflowOccurrenceRunDetail({
    target: { kind: 'occurrence', automationId: fact.automationId, runId: fact.runId },
    serverId: scope.serverId, accountScope: scope, eventOnly: true, active: props.presented,
  });
  return <WorkflowEventDetailBody {...props} privateEventDetail={detail} />;
}

const WorkflowEventDetailBody = React.memo(function WorkflowEventDetailBody(props: WorkflowEventDetailBodyProps) {
    const { feed, scope, presented, fact, privateEventDetail } = props;
    const event = privateEventDetail?.privateContent?.event;
    const eventName = event?.kind === 'available'
      ? readWorkflowPrivateEventFacts(event.evidence).find(field => field.key === 'event')?.value ?? null : null;
    const presentation = useWorkflowEventPresentation(fact, scope, feed.retained?.runs, presented, true, eventName);
    const router = useRouter();
    const picked = useWorkflowEventMatch(presentation, scope);
    const automate = useWorkflowEventIntents(presentation, presented, { match: picked.match, scope });
    // A phone keeps the event's actions in a foot bar (lab events:A:selected 390): Make, and the rest behind ⋯.
    const phone = useDeviceType() === 'phone';
    // On a phone ⋯ is where Add to a workflow… and Automate this… hang from.
    const moreAnchorRef = React.useCallback((node: View | null) => {
      automate.anchorRef.current = node;
      automate.addToAnchorRef.current = node;
    }, [automate.anchorRef, automate.addToAnchorRef]);
    // A picked row the feed hasn't settled is waiting or unreachable, not gone: say that, with the feed's Retry.
    if (presentation === null && props.eventKey !== null && (fact !== undefined || feed.status !== 'live' || feed.retained === null || feed.historyError !== null)) {
      return (
        <View style={styles.page}>
        <PageHeader title={t('automations.detail.runMeta.cause.pluginEvent')} alwaysShowBack />
        <View style={styles.pick} testID="workflow-events:pick">
          <SurfaceStateCard
            testID="workflow-events:pick:feed"
            size="pane"
            {...(feed.status === 'failed' || feed.historyError !== null
              ? { kind: 'error' as const, title: t('workflows.events.failed'),
                  action: { label: t('workflows.retry'), onPress: () => { void feed.retry(); } } }
              : feed.status === 'offline'
                ? { kind: 'unavailable' as const, title: t('workflows.events.paused') }
                : { kind: 'loading' as const, title: t('workflows.events.connecting') })}
          />
        </View>
        </View>
      );
    }
    if (presentation === null) {
      return (
        <View style={styles.page}>
        {props.eventKey === null ? null : <PageHeader title={t('automations.detail.runMeta.cause.pluginEvent')} alwaysShowBack />}
        <View style={styles.pick} testID="workflow-events:pick">
          <EmptyState
            layout="centered"
            iconName="pulse"
            title={
              props.eventKey === null
                ? t('workflows.events.pickTitle')
                : t('workflows.events.gone')
            }
            subtitle={t('workflows.events.pickBody')}
          />
        </View>
        </View>
      );
    }
    // A Machine event's row line is its time, which the header's own time already says: the header names it once.
    const meta = [
      ...(presentation.subtitle === null || presentation.fact.kind === 'machine'
        ? []
        : [{ key: 'subject', text: presentation.subtitle }]),
      { key: 'at', text: formatAsOfTime(presentation.fact.occurredAt) },
    ];
    const openTarget = presentation.open;
    const primarySize = phone ? 'normal' : 'small';
    const primary = automate.automatePluginEvent ? (
      <WorkflowPluginEventAutomateButton key={presentation.fact.key} testID="workflow-events:detail:automate"
        size={primarySize} automate={automate.automatePluginEvent} />
    ) : automate.make ? (
      <RoundButton testID="workflow-events:detail:make" size={primarySize} title={t('workflows.events.makeWorkflow')} onPress={automate.make} />
    ) : null;
    const phoneMenu: WorkflowEventMenuItem[] = [
      ...(automate.addTo === null ? [] : [{ id: 'add-to', title: t('workflows.events.addToAWorkflow'), run: automate.addTo }]),
      ...(automate.open === null ? [] : [{ id: 'automate', title: t('workflows.events.automate'), run: automate.open }]),
      ...(openTarget === null ? [] : [{ id: 'open', title: openTarget.label, run: () => router.push(openTarget.href as never) }]),
    ];
    const barred = phone && primary !== null;
    return (
      <View style={styles.page}>
      <ItemList testID="workflow-events:detail">
        <View ref={automate.headerRef} collapsable={false}>
        <PageHeader
          testID="workflow-events:detail:header"
          title={presentation.title}
          // The event's sentence is its identity (lab events:A:selected 390): the mark keeps its title on phones.
          alwaysShowTitle
          leading={<PageHeaderMarkSlot><WorkflowEventMark presentation={presentation}
            size={HAPPIER_PAGE_METRICS.pageHeaderMarkGlyphPx} /></PageHeaderMarkSlot>}
          meta={meta}
          actionsPlacement="page"
          {...(barred ? {} : { actions: (
            <View style={styles.actions}>
              {primary}
              {automate.addTo === null ? null : (
                <View ref={automate.addToAnchorRef} collapsable={false}>
                  <RoundButton
                    testID="workflow-events:detail:add-to"
                    size="small"
                    display="secondary"
                    title={t('workflows.events.addToAWorkflow')}
                    onPress={automate.addTo}
                  />
                </View>
              )}
              {automate.open === null ? null : (
                <View ref={automate.anchorRef} collapsable={false}>
                  <SectionActionButton
                    testID="workflow-events:detail:automate"
                    title={t('workflows.events.automate')}
                    onPress={automate.open}
                  />
                </View>
              )}
              {openTarget === null ? null : (
                <SectionActionButton
                  testID="workflow-events:detail:open"
                  destination
                  title={openTarget.label}
                  onPress={() => router.push(openTarget.href as never)}
                />
              )}
            </View>
          ) })}
        />
        </View>
        <WorkflowEventCarries
          presentation={presentation}
          automatable={automate.open !== null || automate.automatePluginEvent !== null}
          active={presented}
          scope={scope}
          match={picked}
          privateEventDetail={privateEventDetail}
          testID="workflow-events:detail"
        />
        <WorkflowEventStartedRuns
          runs={presentation.runsStarted}
          scope={scope}
          testID="workflow-events:detail"
        />
      </ItemList>
      {barred ? (
        <WorkflowEventActionBar
          testID="workflow-events:detail:bar"
          more={<WorkflowEventMoreMenu items={phoneMenu} hint={presentation.title} anchorRef={moreAnchorRef}
            testID="workflow-events:detail:more" />}
          primary={primary}
        />
      ) : null}
      {automate.builder}
      {automate.addToEditor}
      </View>
    );
  },
);

const styles = StyleSheet.create((theme) => ({
  page: { flex: 1, minHeight: 0 },
  pick: { flex: 1, minHeight: 0, justifyContent: 'center' },
  // Three actions and a link outgrow a phone's line: they wrap under each other instead of running off the edge.
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s8,
    flexWrap: 'wrap',
    flexShrink: 1,
    minWidth: 0,
    maxWidth: '100%',
  },
}));
