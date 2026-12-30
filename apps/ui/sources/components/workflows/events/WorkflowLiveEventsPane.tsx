import * as React from 'react';
import { PageRowDensityProvider } from '@/components/ui/lists/useResolvedItemDensity';
import { ContainedPageScopeProvider } from '@/components/ui/lists/listPresentation';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HAPPIER_COLLECTION_LIST_METRICS } from '@happier-dev/plugin-ui/presentation';

import { PaneHeader } from '@/components/appShell/panes/PaneHeader';
import { HEADER_BAND_HORIZONTAL_PADDING_PX } from '@/components/ui/layout/headerBand';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ItemList } from '@/components/ui/lists/ItemList';
import { InlineStatus } from '@/components/ui/status/InlineStatus';
import { Text } from '@/components/ui/text/Text';
import { isSessionLifecycleWhen, readSessionLifecycleFilterOptions, type TriggerWhenValue } from '@/components/workflows/triggers/sessionTriggerForm';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { WorkflowActivityFact } from '@/sync/domains/workflows/workflowActivityTypes';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowTriggerDraftSeedIntent } from '../triggers/workflowTriggerStarts';
import { useCurrentUiContextLocalCommands, type CurrentUiContextCommandInvocation } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { t } from '@/text';
import { AUTOMATION_SESSION_LIFECYCLE_FILTER_PAYLOAD_SCHEMA_V1 } from '@happier-dev/protocol/automations/automationSessionLifecycle';
import { DeploymentFailedEventV1ProtocolSchema } from '@happier-dev/protocol/deployments/deploymentReceiptEventsV1';
import { AutomationEventFilterFields } from '@/components/automations/editor/AutomationEventFilterFields';
import { useAutomationEventFilterDraft } from '@/components/automations/editor/useAutomationEventFilterDraft';

import {
  matchesWorkflowEventFilter,
  readWorkflowEventWhen,
  readWorkflowEventDraftIntent,
  readWorkflowEventDeploymentEnvironment,
  type WorkflowEventFilter,
  type WorkflowEventMatchSelection,
} from './workflowEventFacts';
import {
  useWorkflowEventFact,
  useWorkflowEventPresentation,
} from './useWorkflowEventPresentation';
import { WorkflowEventActionBar, WorkflowEventMoreMenu, type WorkflowEventMenuItem } from './WorkflowEventActionBar';
import { WorkflowEventCarries, WorkflowPluginEventAutomateButton, useWorkflowEventIntents, useWorkflowEventMatch, type WorkflowEventMatchState } from './WorkflowEventDetail';
import type { WorkflowEventPresentation } from './useWorkflowEventPresentation';
import { createWorkflowEventRoute } from '../workflowsRoutes';
import { WorkflowEventStartedRuns } from './WorkflowEventStartedRuns';
import { useSelectedWorkflowEventSourceTitle } from './useWorkflowEventSourceTitles';
import {
  WorkflowEventsFilters,
  WorkflowEventsListening,
  WorkflowEventsRows,
  useWorkflowEventsFeed,
} from './WorkflowEventsList';

type WorkflowCompanionCaller = Readonly<{ context: ActionExecutorContext; invocation: CurrentUiContextCommandInvocation }>;
export type WorkflowCompanionAddTrigger = (when: TriggerWhenValue, seed?: WorkflowTriggerDraftSeedIntent,
  caller?: WorkflowCompanionCaller) => Promise<string | undefined>;
export type WorkflowCompanionUndoTrigger = (clientId: string, caller?: WorkflowCompanionCaller) => Promise<boolean>;

/**
 * The editor's Live events companion (S2, D11): the same feed, rows and detail body as the Events tab, beside the
 * workflow being written. A row expands in place; its one primary adds that event's start to this workflow's
 * triggers, where Save writes it like any other.
 */
export const WorkflowLiveEventsPane = React.memo(
  function WorkflowLiveEventsPane(
    props: Readonly<{
      active: boolean;
      /** Adds the event's start to the mounted draft's triggers; absent when this person cannot manage them. */
      onAddTrigger: WorkflowCompanionAddTrigger | null;
      /** The trigger editor's answer to whether a row an add created is still there (Undo takes it away). */
      hasTriggerRow: ((clientId: string) => boolean) | null;
      canUndoAddedTrigger?: (clientId: string) => boolean;
      onUndoAddedTrigger?: WorkflowCompanionUndoTrigger;
      /** Closes the companion; `null` where the host's own title and close already stand above. */
      onClose: (() => void) | null;
      /** `sheet`: the phone sheet, which carries the open row's actions in a bar at its foot (S2). */
      presentation?: 'pane' | 'sheet';
      testID: string;
    }>,
  ) {
    const { feed, scope } = useWorkflowEventsFeed(props.active);
    // The companion's draft filter is independent of the History view's selected kind.
    const [filter, setFilter] = React.useState<WorkflowEventFilter>('all');
    const [expanded, setExpanded] = React.useState<string | null>(null);
    // Which row each event's Add created; whether it still counts as added is the trigger editor's answer.
    const [addedRows, setAddedRows] = React.useState<ReadonlyMap<string, string>>(
      () => new Map(),
    );
    const { hasTriggerRow } = props;
    const isAdded = React.useCallback((key: string) => {
      const clientId = addedRows.get(key);
      return clientId !== undefined && hasTriggerRow !== null && hasTriggerRow(clientId);
    }, [addedRows, hasTriggerRow]);
    const expandedFact = useWorkflowEventFact(feed.projection, props.active ? expanded : null);
    const payloadSchema = expandedFact?.kind === 'deployment' ? DeploymentFailedEventV1ProtocolSchema.jsonSchema
      : expandedFact?.kind === 'session' ? AUTOMATION_SESSION_LIFECYCLE_FILTER_PAYLOAD_SCHEMA_V1 : null;
    const selectableFieldPointers = React.useMemo(() => {
      if (expandedFact?.kind !== 'session') return undefined;
      const when = readWorkflowEventWhen(expandedFact);
      return when !== null && isSessionLifecycleWhen(when) ? readSessionLifecycleFilterOptions(when) : undefined;
    }, [expandedFact]);
    const onlyWhen = useAutomationEventFilterDraft({ payloadSchema, selectableFieldPointers });
    const conditionFilter = payloadSchema === null ? undefined : onlyWhen.filter;
    const [showOnlyWhen, setShowOnlyWhen] = React.useState(false);
    const toggle = useEventCallback((key: string) => {
      setExpanded(current => current === key ? null : key);
      setShowOnlyWhen(false);
      onlyWhen.setFilterClauses([]);
    });
    // The open row and phone bar share the picked subject.
    const [pickedSubject, setPickedSubject] = React.useState<WorkflowEventMatchSelection['pickedSubject']>(null);
    const picked = React.useMemo(() => ({ pickedSubject, setPickedSubject }), [pickedSubject]);
    // The phone sheet carries the open row's actions in a bar over the list (S2), not inside the row.
    const barred = props.presentation === 'sheet';
    const { onAddTrigger, canUndoAddedTrigger, onUndoAddedTrigger } = props;
    const add = useEventCallback(async (key: string, ...args: Parameters<WorkflowCompanionAddTrigger>) => {
      const clientId = await onAddTrigger?.(...args);
      if (clientId === undefined) return false;
      setAddedRows((current) => new Map(current).set(key, clientId));
      return true;
    });
    const renderExpanded = React.useCallback(
      (key: string) => {
        const clientId = addedRows.get(key);
        if (clientId !== undefined && isAdded(key)) {
          return <AddedLiveEvent eventKey={key} active={props.active} clientId={clientId} testID={props.testID}
            onUndo={canUndoAddedTrigger?.(clientId) ? onUndoAddedTrigger : undefined} />;
        }
        return <LiveEventBody
          fact={expandedFact}
          active={props.active}
          eventKey={key}
          scope={scope}
          retainedRuns={feed.retained?.runs}
          onAdd={onAddTrigger === null ? null : add}
          picked={picked}
          onlyWhen={conditionFilter}
          condition={payloadSchema === null || onAddTrigger === null ? undefined : (
            <>
              <RoundButton title={t('workflows.triggers.card.deployOutcome.label')} size="small" display="inverted"
                testID={`${props.testID}:only-when`} onPress={() => setShowOnlyWhen(current => !current)} />
              {showOnlyWhen ? <AutomationEventFilterFields key={key} model={onlyWhen} /> : null}
            </>
          )}
          barred={barred}
          testID={props.testID}
        />;
      },
      [expandedFact, feed.retained?.runs, scope, addedRows, isAdded, canUndoAddedTrigger, onUndoAddedTrigger,
        onAddTrigger, add, picked, onlyWhen, conditionFilter, payloadSchema, showOnlyWhen, barred, props.testID, props.active],
    );
    return (
      // The pane owns its insets in both hosts: inside the phone sheet its list adds no card gutter of its own, so the
      // rows sit as they do in the side pane rather than one gutter further in.
      <ContainedPageScopeProvider contained={false}>
      <View testID={props.testID} style={styles.pane}>
        {props.onClose === null ? null : (
          <PaneHeader
            testID={`${props.testID}:header`}
            title={t('workflows.events.liveEvents')}
            onClose={props.onClose}
          />
        )}
        <View style={styles.head}>
          <WorkflowEventsListening
            testID={`${props.testID}:listening`}
            status={feed.status}
            listeningSince={feed.listeningSince}
            historyError={feed.historyError}
            onRetry={feed.retry}
          />
          <WorkflowEventsFilters
            testID={`${props.testID}:filter`}
            projection={feed.projection}
            keys={feed.keys}
            value={filter}
            onChange={setFilter}
          />
        </View>
        <ItemList presentation="grouped" style={styles.list}>
          <WorkflowEventsRows
            testID={`${props.testID}:events`}
            feed={feed}
            scope={scope}
            filter={filter}
            selectedKey={expanded}
            onSelect={toggle}
            surface="page"
            active={props.active}
            renderExpanded={renderExpanded}
          />
        </ItemList>
        {barred && expanded !== null && expandedFact !== undefined && matchesWorkflowEventFilter(expandedFact, filter) && !isAdded(expanded) ? (
          <LiveEventBar
            fact={expandedFact}
            active={props.active}
            eventKey={expanded}
            scope={scope}
            retainedRuns={feed.retained?.runs}
            onAdd={onAddTrigger === null ? null : add}
            picked={picked}
            onlyWhen={conditionFilter}
            testID={props.testID}
          />
        ) : null}
      </View>
      </ContainedPageScopeProvider>
    );
  },
);

function AddedLiveEvent({ eventKey, active, clientId, testID, onUndo }: Readonly<{
  eventKey: string;
  active: boolean;
  clientId: string;
  testID: string;
  onUndo?: WorkflowCompanionUndoTrigger;
}>) {
  useCurrentUiContextLocalCommands(active && onUndo ? [{
    key: 'undo-add-to-mounted-workflow', title: t('workflows.sentence.removeTrigger'), invoke: async (_input, context, invocation) => {
      try {
        return await onUndo(clientId, { context, invocation });
      } catch (error) {
        return { ok: false, code: 'denied', ...(error instanceof WorkflowActionError && error.code ? { errorCode: error.code } : {}) };
      }
    },
  }] : [], { contextKey: eventKey });
  return (
    <View style={styles.actions}>
      <InlineStatus tone="success" label={t('workflows.events.added')} />
      {onUndo ? <RoundButton title={t('workflows.editor.undo')} size="small" display="inverted"
        testID={`${testID}:undo-add`} onPress={() => { void onUndo(clientId); }} /> : null}
    </View>
  );
}

type LiveEventProps = Readonly<{
  fact: WorkflowActivityFact | undefined;
  active: boolean;
  eventKey: string;
  scope: ServerAccountScope | null;
  retainedRuns: readonly WorkflowRunSummaryV1[] | undefined;
  onAdd: ((key: string, ...args: Parameters<WorkflowCompanionAddTrigger>) => Promise<boolean>) | null;
  picked: WorkflowEventMatchSelection;
  onlyWhen: ReturnType<typeof useAutomationEventFilterDraft>['filter'] | undefined;
  testID: string;
}>;

/** The expanded row's body: what the event carries (the Session it can match), then its actions unless a bar has them. */
const LiveEventBody = React.memo(function LiveEventBody(props: LiveEventProps & Readonly<{ barred: boolean; condition?: React.ReactNode }>) {
  const sourceTitle = useSelectedWorkflowEventSourceTitle(props.fact, props.retainedRuns, props.scope, props.active);
  const presentation = useWorkflowEventPresentation(props.fact, props.scope, props.retainedRuns, props.active, true, null, sourceTitle);
  const match = useWorkflowEventMatch(presentation, props.scope, props.picked);
  if (presentation === null) return null;
  const automatable = props.active && (presentation.fact.kind === 'pluginEvent' || readWorkflowEventDraftIntent(presentation.fact) !== null);
  return (
    <View testID={`${props.testID}:expanded`} style={styles.body}>
      {/* A side pane's facts take the inspector's row size, as Session Info's do: the event's own rows stay larger. */}
      <PageRowDensityProvider value="inspector">
        <WorkflowEventCarries
          presentation={presentation}
          automatable={automatable}
          active={props.active}
          scope={props.scope}
          surface="none"
          // The companion says what Add brings above Add, so the facts carry no second start sentence.
          match={{ ...match, startsLine: null }}
          testID={`${props.testID}:expanded`}
        />
      </PageRowDensityProvider>
      <WorkflowEventStartedRuns
        runs={presentation.runsStarted}
        scope={props.scope}
        testID={`${props.testID}:expanded`}
      />
      {props.condition}
      {props.barred ? null : <LiveEventActions {...props} presentation={presentation} match={match} bar={false} />}
    </View>
  );
});

/** The phone sheet's bar over the list: the open row's Add and ⋯ (lab `companion:v:open` 390). */
const LiveEventBar = React.memo(function LiveEventBar(props: LiveEventProps) {
  const presentation = useWorkflowEventPresentation(props.fact, props.scope, props.retainedRuns, props.active);
  const match = useWorkflowEventMatch(presentation, props.scope, props.picked);
  if (presentation === null) return null;
  return <LiveEventActions {...props} presentation={presentation} match={match} bar />;
});

/** Add to this workflow and the Event's other actions. */
function LiveEventActions(props: LiveEventProps & Readonly<{
  presentation: WorkflowEventPresentation;
  match: WorkflowEventMatchState;
  bar: boolean;
}>) {
  const router = useRouter();
  const { presentation, onAdd, eventKey } = props;
  const intents = useWorkflowEventIntents(presentation, props.active, { addTo: false, match: props.match.match, scope: props.scope });
  const seed = !props.active ? null : readWorkflowEventDraftIntent(presentation.fact, undefined, props.match.match);
  const environment = readWorkflowEventDeploymentEnvironment(presentation.fact);
  const draftSeed = seed?.nativeEvent ? { nativeEvent: seed.nativeEvent }
    : environment && seed?.eventSeed ? { deploymentEvent: { environment, filter: props.onlyWhen?.value ?? null } } : undefined;
  const when: TriggerWhenValue | null = draftSeed
    ? { kind: 'pluginEvent', value: null, eventRef: seed?.eventSeed?.eventRef }
    : readWorkflowEventWhen(presentation.fact, props.match.match, props.onlyWhen?.value);
  const open = presentation.open;
  const canAdd = props.active && props.onlyWhen?.valid !== false && when !== null && onAdd !== null;
  const add = (caller?: WorkflowCompanionCaller) => canAdd && onAdd(eventKey, when, draftSeed, caller);
  useCurrentUiContextLocalCommands(canAdd ? [
    { key: 'add-to-mounted-workflow', title: t('workflows.events.addToWorkflow'), invoke: async (_input, context, invocation) => {
      try {
        return await add({ context, invocation });
      } catch (error) {
        return { ok: false, code: 'denied', ...(error instanceof WorkflowActionError && error.code ? { errorCode: error.code } : {}) };
      }
    } },
  ] : [], { contextKey: eventKey });
  const addsLine = canAdd ? props.match.addsLine : null;
  // One primary in the pane (Add to this workflow); the rest of what the event allows waits behind its ⋯ (S2).
  const menu: WorkflowEventMenuItem[] = [
    ...(intents.open === null ? [] : [{ id: 'automate', title: t('workflows.events.automate'), run: intents.open }]),
    { id: 'events', title: t('workflows.events.openInEvents'), run: () => router.push(createWorkflowEventRoute(eventKey) as never) },
    ...(open === null ? [] : [{ id: 'open', title: open.label, run: () => router.push(open.href as never) }]),
  ];
  const more = (
    <WorkflowEventMoreMenu items={menu} hint={presentation.title} anchorRef={intents.anchorRef} testID={`${props.testID}:more`} />
  );
  const primary = intents.automatePluginEvent ? (
    <WorkflowPluginEventAutomateButton key={eventKey} testID={`${props.testID}:automate`} size={props.bar ? 'normal' : 'small'}
      automate={intents.automatePluginEvent} />
  ) : !canAdd ? null : (
    <RoundButton
      testID={`${props.testID}:add`}
      size={props.bar ? 'normal' : 'small'}
      title={t('workflows.events.addToWorkflow')}
      onPress={() => { void add(); }}
    />
  );
  return (
    <>
      {props.bar ? (
        <WorkflowEventActionBar testID={`${props.testID}:bar`} more={more} primary={primary} note={addsLine} />
      ) : (
        <>
          {addsLine === null ? null : (
            <Text testID={`${props.testID}:adds`} variant="meta" style={styles.adds}>{addsLine}</Text>
          )}
          <View style={styles.actions}>
            {primary}
            {more}
          </View>
        </>
      )}
      {intents.builder}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  pane: { flex: 1, minHeight: 0 },
  // On the pane title's edge.
  head: {
    paddingHorizontal: HEADER_BAND_HORIZONTAL_PADDING_PX,
    gap: theme.space.s4,
    paddingBottom: theme.space.s4,
  },
  list: { backgroundColor: 'transparent' },
  body: { paddingBottom: theme.space.s12 },
  // What Add brings, on the facts' text edge just above it.
  adds: {
    color: theme.colors.text.secondary,
    paddingTop: theme.space.s8,
    paddingHorizontal: HAPPIER_COLLECTION_LIST_METRICS.contentInset,
  },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s8,
    // The facts' last row and the action read as two steps, not one block.
    paddingTop: theme.space.s8,
    // On the list's text edge, inside the expanded event's card.
    paddingHorizontal: HAPPIER_COLLECTION_LIST_METRICS.contentInset,
  },
}));
