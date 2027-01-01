import * as React from 'react';
import { isPluginError, type PluginError } from '@happier-dev/plugin-sdk';
import { Button, DetailPage, ErrorState, Row, Stack, usePluginHostApi, usePluginTranslation, usePluginUiEphemeralSharedScope, usePluginSurfaceActivity, useSurfaceContext } from '@happier-dev/plugin-ui';
import type { PluginUiResourceIntentV1 } from '@happier-dev/plugin-sdk/protocol';
import type { CurrentUiCommandDeclarationV1, PluginUiContextEnrichmentV1 } from '@happier-dev/plugin-sdk/ui';
import { TRIAGE_APP_PAGE_DESTINATION_V1, TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, type TriageLinkedSessionProjectionV1 } from '@happier-dev/triage-protocol/v1';
import { TriageStoryLoadingLines, triageSourcePanelActionIdV1 } from '@happier-dev/triage-sources/ui';
import { buildTriageEntryDetailLaunchInput, type TriageEntryDetailLaunchInputV1 } from '../composer/entryDetailLaunchInput.js';
import type { TriageListLaneV1 } from '../projection/listWindow.js';
import { TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1, TriageResolveResourceActionResultV1Schema } from '../actions/resolveResourceProtocol.js';
import { useTriageMachineReadRecovery } from './detail/useTriageMachineReadRecovery.js';
import { useTriagePostMutationRow } from './detail/useTriagePostMutationRow.js';
import { renderTriageDetailHeaderV1, TriageDetailReadFailure, TriageDetailRegion, TriageIssueWorkWithoutTracker } from './detail/region.js';
import { createTriageEntryActionHeadPlaceV1, TriageEntryActionHeadSlot, TriagePaneMenuContext, useTriageEntryActionHeadTaken } from './header/entryActionControls.js';
import type { TriageTaskOriginFactV1 } from './detail/taskDiscussionLink.js';
import { projectTriageDetailHeaderV1 } from './detail/header.js';
import { readTriageSourceDescriptorV1 } from './detail/sourceSurface.js';
import { useTriagePaneMinimumWidthsV1 } from './shell/usePaneMinimumWidths.js';
import { useTriageConfiguredSources } from './configuration/useTriageConfiguredSources.js';
import { useConnectTriageSource } from './configuration/useConnectTriageSource.js';
import { planTriageConfigureSourceOffersV1, type TriageConfigureSourceOfferV1 } from './shell/configureSources.js';
import { TriageAddSourceControl } from './shell/addSourceControl.js';
import { TRIAGE_DISPLAY_NAME } from '../displayName.js';
import { sameTriageEntryRefV1 } from './state/surface.js';
import { useTriageSessionPullRequestStatusV1, type TriageSessionPullRequestProjectionSnapshotV1 } from '../sessions/sessionPullRequestStatus.js';
import { useTriageActions } from './actions/useTriageActions.js';
import { useTriagePinnedEntries } from './marks/useTriagePinnedEntries.js';
import { indexTriagePinsByEntry, projectTriageWindowRow } from './marks/pinnedRows.js';
import { resolveTriageActionTargetV1 } from './state/actionTarget.js';
import { useTriageSourcePanelActionsV1 } from './useSourcePanelActions.js';
import { bindTriageMountedUiActions, executeTriageMountedUiAction, presentTriageMountedUiActionFailure } from './mountedActions.js';
import { TRIAGE_MOUNTED_UI_ACTION_LOCAL_ID_V1, type TriageMountedUiOperationV1, type TriageMountedUiResultV1 } from '../actions/mountedUiProtocol.js';
import { useTriageCurrentUiContextPublication } from './currentContextPublication.js';
import { isInternalTaskReferenceV1, isOutsideTaskSubjectV1 } from '../internalTasks/identity.js';
import { projectTriageEntryDisplay } from './window/entryDisplay.js';
import type { TriageDetailAvailableTabV1 } from './detail/body.js';
import { openTriageActionEditorV1 } from './actions/openActionEditor.js';
import { takeTriageCreatedTaskStart } from './taskDraftHandoff.js';
import type { TriageDetailRegionProps } from './detail/region.js';

const EMPTY_LANES: readonly TriageListLaneV1[] = Object.freeze([]);
type TriagePublicationLaunchV1 = NonNullable<TriageDetailRegionProps['publicationLaunch']>;

/** URL opens read one exact entry; they never demand an aggregate scan. */
export function TriageResourceSurface({ resource, publication }: Readonly<{ resource: PluginUiResourceIntentV1; publication?: TriagePublicationLaunchV1 }>): React.ReactElement {
  return <TriageResourceDetail key={JSON.stringify([resource, publication])} resource={resource} {...(publication === undefined ? {} : { publication })} />;
}

function TriageResourceDetail({ resource, publication }: Readonly<{ resource: PluginUiResourceIntentV1; publication?: TriagePublicationLaunchV1 }>): React.ReactElement {
  const host = usePluginHostApi();
  const [resolveGeneration, setResolveGeneration] = React.useState(0);
  const [result, setResult] = React.useState<Readonly<{
    resource: PluginUiResourceIntentV1;
    launch: TriageEntryDetailLaunchInputV1 | null;
    remedy?: string;
    failure?: PluginError;
  }> | null>(null);
  React.useEffect(() => {
    const controller = new AbortController();
    void host.executeAction(TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1, { v: 1, resource }, { signal: controller.signal }).then(raw => {
      const value = TriageResolveResourceActionResultV1Schema.parse(raw);
      if (!controller.signal.aborted) setResult(value.kind === 'resolved'
        ? { resource, launch: buildTriageEntryDetailLaunchInput({ sourceInstance: value.sourceInstance, entryRef: value.entryRef }) }
        : { resource, launch: null, remedy: value.remedy });
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setResult({ resource, launch: null,
        ...(isPluginError(error) ? { failure: error } : {}) });
    });
    return () => { controller.abort(); };
  }, [host, resource, resolveGeneration]);
  const current = result?.resource === resource ? result : null;
  const retryResolution = React.useCallback(() => {
    setResult(null);
    setResolveGeneration(value => value + 1);
  }, []);
  useTriageMachineReadRecovery(current?.failure, retryResolution);
  return <TriageEntryDetail launch={current?.launch ?? null} resource={resource} {...(publication === undefined ? {} : { publication })}
    resolutionFailure={current?.launch === null ? current : null} retryResolution={retryResolution} />;
}

/** No connected source reads this entry: PRs & Issues' own connect step, here, and then the entry is read again. */
function ConnectResourceSource({ subject, onConnected }: Readonly<{ subject: string; onConnected: () => void }>): React.ReactElement | null {
  const host = usePluginHostApi();
  const context = useSurfaceContext();
  const text = usePluginTranslation();
  const [open, setOpen] = React.useState(false);
  const { add } = useTriageConfiguredSources();
  const offers = React.useMemo(() => host.version().methods.includes('openSurface')
    ? [...planTriageConfigureSourceOffersV1(context.targetedContributions, { subject, text })].sort(
      (left, right) => left.displayName.localeCompare(right.displayName, context.locale))
    : [], [context.locale, context.targetedContributions, host, subject, text]);
  const openSettings = React.useCallback(async (offer: TriageConfigureSourceOfferV1) => {
    try { await host.openSurface(offer.destination); }
    catch (error: unknown) { await presentTriageMountedUiActionFailure(host, error, text); }
  }, [host, text]);
  const { connect, connecting } = useConnectTriageSource({ add, openSettings, onAdded: onConnected });
  return <TriageAddSourceControl leads offers={offers} label={text('plugins.triage.surface.firstRun.connect.title', 'Connect a source')}
    nameOne={(name) => text('plugins.triage.surface.firstRun.connectNamed', 'Connect {name}', { name })}
    open={open} onOpenChange={setOpen} connecting={connecting} onConnect={(offer) => { void connect(offer); }} />;
}

/** A qualified launch already names the connection and needs no app page location. */
export function TriageEntryDetail({ launch, resource, publication, resolutionFailure, retryResolution, onlyFix }: Readonly<{
  launch: TriageEntryDetailLaunchInputV1 | null;
  resource?: PluginUiResourceIntentV1;
  publication?: TriagePublicationLaunchV1;
  resolutionFailure?: Readonly<{ remedy?: string; failure?: PluginError }> | null;
  retryResolution?: () => void;
  onlyFix?: boolean;
}>): React.ReactElement {
  const host = usePluginHostApi();
  const context = useSurfaceContext();
  const headActionPlace = React.useMemo(
    () => resource === undefined && !onlyFix ? createTriageEntryActionHeadPlaceV1() : null,
    [resource === undefined, onlyFix],
  );
  const actionsInHead = useTriageEntryActionHeadTaken(headActionPlace);
  const scope = usePluginUiEphemeralSharedScope();
  const takeCreatedTaskStart = React.useCallback<NonNullable<TriageDetailRegionProps['takeCreatedTaskStart']>>(
    (entryRef, sourceInstanceId) => takeTriageCreatedTaskStart(scope, entryRef, sourceInstanceId), [scope]);
  const activity = usePluginSurfaceActivity();
  const mountId = React.useId();
  const text = usePluginTranslation();
  const selection = React.useMemo(() => launch === null ? null : ({ sectionId: null, entryRef: launch.entryRef,
    sourceInstanceId: launch.sourceInstance.sourceInstanceId }), [launch]);
  const [refreshGeneration, setRefreshGeneration] = React.useState(0);
  const { row, completePostMutation, readFailed, exactRead, taskInventory, accessRefusal, exactReadFailure } = useTriagePostMutationRow(
    null, EMPTY_LANES, selection, null, undefined, { observeTaskInventory: true, onReadWake: () => setRefreshGeneration(generation => generation + 1) },
  );
  // Beside its Session, the page follows the status the Session already receives: a changed pull request is read again.
  const sessionTargetId = context.target.kind === 'session' ? context.target.sessionId : null;
  const { value: linkedStatus } = useTriageSessionPullRequestStatusV1(React.useCallback((snapshot: TriageSessionPullRequestProjectionSnapshotV1) => {
    if (launch === null || snapshot.value?.kind !== 'ready' || snapshot.value.sessionId !== sessionTargetId) return null;
    const native = snapshot.value.pullRequests.find(linked => linked.entry !== undefined && sameTriageEntryRefV1(linked.entry.entryRef, launch.entryRef))?.nativeStatus;
    return native === undefined || native.kind === 'unavailable' ? null : native.value;
  }, [launch, sessionTargetId]), launch !== null && sessionTargetId !== null);
  const followed = React.useRef<Readonly<{ launch: typeof launch; status: typeof linkedStatus }> | null>(null);
  const readChangedEntry = React.useEffectEvent(() => {
    setRefreshGeneration(generation => generation + 1);
    void completePostMutation();
  });
  React.useEffect(() => {
    if (linkedStatus === null) return;
    const changed = followed.current?.launch === launch && followed.current.status !== linkedStatus;
    followed.current = { launch, status: linkedStatus };
    if (changed) readChangedEntry();
  }, [launch, linkedStatus]);
  const actions = useTriageActions();
  const pins = useTriagePinnedEntries();
  const identity = launch === null ? null : JSON.stringify(launch.entryRef);
  const sourcePanel = useTriageSourcePanelActionsV1(scope, mountId, identity, activity.active, host);
  const [tab, setTab] = React.useState('overview');
  const [origin, setOrigin] = React.useState<TriageTaskOriginFactV1 | null>(null);
  const [sessionId, setSessionId] = React.useState<string | null>(null);
  const [sessions, setSessions] = React.useState<readonly TriageLinkedSessionProjectionV1[]>([]);
  const [loadMore, setLoadMore] = React.useState<(() => void) | null>(null);
  const reportSessions = React.useCallback((next: readonly TriageLinkedSessionProjectionV1[], more: (() => void) | null) => {
    setSessions(previous => previous.length === next.length && previous.every((session, index) =>
      session.sessionId === next[index]?.sessionId && session.displayTitle === next[index]?.displayTitle) ? previous : next);
    setLoadMore(() => more);
  }, []);
  const [fixRetry, setFixRetry] = React.useState<(() => void) | null>(null);
  const reportFixRetry = React.useCallback((retry: (() => void) | null) => { setFixRetry(() => retry); }, []);
  // Where the list page stops splitting, the entry opened on its own page is the pushed detail, as from the list.
  const paneMinimumWidths = useTriagePaneMinimumWidthsV1();
  // The mounted detail owns its available tabs; page chrome is an optional consumer.
  const [tabs, reportTabs] = React.useState<readonly TriageDetailAvailableTabV1[] | null>(null);
  const unavailable = resolutionFailure != null || accessRefusal !== undefined;
  const runOperation = React.useCallback(async (operation: TriageMountedUiOperationV1, signal: AbortSignal): Promise<TriageMountedUiResultV1> => {
    if (signal.aborted) return { status: 'unavailable' };
    if (operation.kind === 'refresh') {
      // Resolving again also picks the connection, which may be what the person just repaired.
      if ((unavailable || readFailed) && retryResolution) {
        retryResolution();
      } else if (readFailed || row !== null) {
        setRefreshGeneration(value => value + 1);
        await completePostMutation();
      } else return { status: 'unavailable' };
      return { status: 'applied' };
    }
    if (operation.kind === 'closeDetail') {
      if (selection === null) return { status: 'unavailable' };
      if (resource) await host.openSurface(TRIAGE_APP_PAGE_DESTINATION_V1, undefined, { signal });
      else await host.settleEphemeralInput({ kind: 'cancelled' }, { signal });
      return { status: 'applied' };
    }
    if (row === null || unavailable) return { status: 'unavailable' };
    switch (operation.kind) {
      case 'selectDetailTab':
        if (!tabs?.some(item => item.value === operation.tab)) return { status: 'unavailable' };
        setTab(operation.tab);
        break;
      case 'selectLinkedSession':
        if (!sessions.some(session => session.sessionId === operation.sessionId)) return { status: 'unavailable' };
        setSessionId(operation.sessionId);
        setTab('session');
        break;
      case 'loadMore':
        if (operation.section !== 'linkedSessions' || loadMore === null) return { status: 'unavailable' };
        loadMore();
        break;
      case 'retryFixPullRequests':
        if (fixRetry === null) return { status: 'unavailable' };
        fixRetry();
        break;
      default: return { status: 'unavailable' };
    }
    return { status: 'applied' };
  }, [completePostMutation, fixRetry, host, loadMore, readFailed, resource, resolutionFailure, retryResolution, row, selection, sessions, tabs, unavailable]);
  const operationRef = React.useRef(runOperation);
  React.useLayoutEffect(() => { operationRef.current = runOperation; }, [runOperation]);
  React.useLayoutEffect(() => scope === null || !activity.active || onlyFix ? undefined : bindTriageMountedUiActions(
    scope, mountId, (operation, signal) => operationRef.current(operation, signal),
  ), [activity.active, mountId, onlyFix, scope]);
  const execute = React.useCallback((operation: TriageMountedUiOperationV1) => {
    executeTriageMountedUiAction(host, mountId, operation, text);
  }, [host, mountId, text]);
  const editAction = React.useCallback((actionId: string) => {
    void openTriageActionEditorV1(host, { actionId }).catch(error => presentTriageMountedUiActionFailure(host, error, text));
  }, [host, text]);
  const currentContext = React.useMemo<PluginUiContextEnrichmentV1>(() => {
    const command = (title: string, operation: TriageMountedUiOperationV1): CurrentUiCommandDeclarationV1 => ({
      title, command: { kind: 'executeAction', action: TRIAGE_MOUNTED_UI_ACTION_LOCAL_ID_V1, input: { mountId, operation } },
    });
    const visibleRow = unavailable ? null : row;
    const display = visibleRow === null ? null : projectTriageEntryDisplay(visibleRow);
    return {
      ...(visibleRow === null || display === null ? {} : { entity: { kind: visibleRow.entryRef.kindId, label: display.title, reference: visibleRow.entryRef } }),
      detail: { view: 'selected-detail', mountedAction: {
        action: { pluginId: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, localId: TRIAGE_MOUNTED_UI_ACTION_LOCAL_ID_V1 }, mountId,
      }, linkedSessionIds: visibleRow === null ? [] : sessions.map(session => session.sessionId),
        selectedLinkedSessionId: visibleRow === null ? null : sessions.find(session => session.sessionId === sessionId)?.sessionId ?? sessions[0]?.sessionId ?? null },
      commands: [
        command(unavailable || readFailed ? text('plugins.triage.surface.actions.retry', 'Retry') : text('plugins.triage.surface.actions.refresh', 'Refresh'), { kind: 'refresh' }),
        ...(visibleRow === null ? [] : [
          command(resource ? TRIAGE_DISPLAY_NAME : text('common.back', 'Back'), { kind: 'closeDetail' }),
          ...(tabs ?? []).map(item => command(item.title, { kind: 'selectDetailTab', tab: item.value })),
          ...sessions.map(session => command(session.displayTitle ?? text('session.untitled', 'Untitled session'), { kind: 'selectLinkedSession', sessionId: session.sessionId })),
          ...(loadMore === null ? [] : [command(text('plugins.triage.surface.loadMore', 'Load more'), { kind: 'loadMore', section: 'linkedSessions' })]),
          ...(fixRetry === null ? [] : [command(text('plugins.triage.surface.detail.fixPr.retry', 'Retry: Fix pull request'), { kind: 'retryFixPullRequests' })]),
          ...sourcePanel.commands.map(({ title, operation }): CurrentUiCommandDeclarationV1 => ({
            title, command: { kind: 'executeAction', action: triageSourcePanelActionIdV1(operation), input: { mountId, operation } },
          })),
        ]),
      ],
    };
  }, [fixRetry, loadMore, mountId, readFailed, resource, row, sessionId, sessions, sourcePanel.commands, tabs, text, unavailable]);
  useTriageCurrentUiContextPublication(host, onlyFix ? null : currentContext);
  if (onlyFix && (unavailable || row === null || selection === null)) return <></>;
  if (unavailable || (row === null && readFailed)) {
    const failure = exactReadFailure?.failure ?? resolutionFailure?.failure;
    const retry = () => execute({ kind: 'refresh' });
    const openSource = resource ? <Button title="Open source" titleKey="plugins.triage.tasks.write.openSource" variant="plain"
      onPress={() => host.openExternalLink(resource.url)} /> : null;
    const failureBody = failure !== undefined ? (<Stack gap="small">
      <TriageDetailReadFailure failure={failure} sourceFailure={exactReadFailure?.sourceFailure} retry={retry} />
      {openSource && <Row>{openSource}</Row>}
    </Stack>) : <ErrorState title="These details are unavailable" titleKey="plugins.triage.resource.unavailable"
      {...(resolutionFailure?.remedy ? { descriptionKey: 'plugins.triage.resource.connect', description: resolutionFailure.remedy } : {})} action={
      <Row gap="small" align="center" justify="center" wrap>
        {resource && resolutionFailure?.remedy ? <ConnectResourceSource subject={resource.kind} onConnected={retry} /> : null}
        <Button title="Retry" titleKey="plugins.triage.surface.actions.retry" variant="secondary" onPress={retry} />
        {openSource}</Row>
    } />;
    if (accessRefusal !== undefined && selection !== null && isOutsideTaskSubjectV1(readTriageSourceDescriptorV1(context, selection.entryRef.source, text)
      ?.kinds.find(kind => kind.id === selection.entryRef.kindId)?.workflowSubject)) {
      return <TriageIssueWorkWithoutTracker entryRef={selection.entryRef} fallback={failureBody} recovery={<TriageDetailReadFailure failure={exactReadFailure?.failure} sourceFailure={exactReadFailure?.sourceFailure} retry={retry} brief />}
        onClose={() => execute({ kind: 'closeDetail' })} />;
    }
    return failureBody;
  }
  if (row === null || selection === null) return <TriageStoryLoadingLines label={text('plugins.triage.surface.detail.reading', 'Reading this entry')} />;
  const pin = { row: projectTriageWindowRow(row, indexTriagePinsByEntry(pins.pins), { text }),
    handlers: { busyKey: pins.busyKey, unavailableReason: pins.unavailableReason, onSetPinned: pins.setPinned } };
  const detail = (pushed: boolean, headerHosted: boolean) => <TriageDetailRegion
      onlyFix={onlyFix === true} exactRead={exactRead} taskInventory={taskInventory}
      sourcePanelActions={sourcePanel.actions} row={row} completePostMutation={completePostMutation}
      exactReadFailure={exactReadFailure}
      pushed={pushed} headerHosted={headerHosted} onOriginChange={setOrigin}
      refreshGeneration={refreshGeneration} onFixPullRequestsRetryChange={reportFixRetry} onRetryFixPullRequests={() => execute({ kind: 'retryFixPullRequests' })}
      tabSelection={{ value: tab, onChange: value => execute({ kind: 'selectDetailTab', tab: value }), onAvailableTabsChange: reportTabs }}
      sessionSelection={{ value: sessionId, onChange: id => execute({ kind: 'selectLinkedSession', sessionId: id }),
        onAvailableSessionsChange: reportSessions, onLoadMore: () => execute({ kind: 'loadMore', section: 'linkedSessions' }) }}
      lanes={EMPTY_LANES} rows={[row]} connectionLabel={null} target={resolveTriageActionTargetV1({ selection })}
      actions={actions} onEditAction={editAction} originComposer={null} pin={pin}
      {...(publication === undefined ? {} : { publicationLaunch: publication })}
      {...(onlyFix ? {} : { takeCreatedTaskStart, headActionPlace: headActionPlace ?? undefined })} />;
  if (onlyFix) return detail(false, false);
  // The entry's title band, read by the same owners as the list page's pushed detail, so both pages read alike.
  const band = renderTriageDetailHeaderV1({ host, text, origin, locale: context.locale, nowMs: Date.now(), pin,
    header: projectTriageDetailHeaderV1({ row, lanes: EMPTY_LANES, connectionLabel: null, linkedSessions: [], linkedSessionsHasMore: false,
      sourceDescriptor: readTriageSourceDescriptorV1(context, row.entryRef.source, text), taskList: taskInventory.list, text }) });
  // Opened by its address, the entry is its own page: on a phone the pushed detail, its way back to PRs & Issues.
  return <DetailPage title={band.title} leading={band.leading} actions={band.actions}
    {...(headActionPlace === null || !actionsInHead ? {} : { menu: <TriageEntryActionHeadSlot place={headActionPlace} /> })}
    {...(band.subtitle === undefined ? {} : { subtitle: band.subtitle, subtitleLeading: band.subtitleLeading })}
    pushedBelowWidthPx={paneMinimumWidths.minListWidth + paneMinimumWidths.minDetailWidth}
    backLabel={resource ? TRIAGE_DISPLAY_NAME : isInternalTaskReferenceV1(row.entryRef) ? text('plugins.triage.text.task', 'Task') : text('common.back', 'Back')}
    onBack={() => execute({ kind: 'closeDetail' })}>
    {({ pushed, headerHosted, paneMenu }) =>
      <TriagePaneMenuContext.Provider value={paneMenu}>{detail(pushed, headerHosted)}</TriagePaneMenuContext.Provider>}
  </DetailPage>;
}
