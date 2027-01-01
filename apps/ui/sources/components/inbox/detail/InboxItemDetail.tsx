import * as React from 'react';
import { usePrimaryFocusReturn } from '@/keyboard/focusReturn';
import { useNeedsYouPane } from '@/activity/source/pendingNavigationRuntime';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { DestinationInstanceHost, type DestinationNavigation } from '@/components/appShell/workspace/DestinationInstanceHost';
import { WorkspaceDestinationBody } from '@/components/appShell/workspace/WorkspaceDestinationBody';
import { resolveDestinationRefFromHref, useCompactAppDestinations } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import { useLocalSearchParams, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { ApprovalDetailScreen } from '@/components/approvals/ApprovalDetailScreen';
import {
  HeaderActionsScope,
  useStackHeaderActionsClaimed,
  useStackHeaderActionsPublisher,
} from '@/components/navigation/stackHeaderActions';
import { SessionPeekDetailsView } from '@/components/sessions/work/SessionPeekDetailsView';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { WorkflowRunPane } from '@/components/workflows/run/WorkflowRunPane';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { PaneLoadingFallback } from '@/components/ui/panels/PaneLoadingFallback';
import { useOptionalInboxModel } from '@/hooks/inbox/useInboxModel';
import { useInboxItemResolved } from '@/hooks/inbox/useInboxItemResolved';
import { InboxPluginAvailability } from '../InboxPluginAvailability';
import { InboxProducerMark } from '../InboxProducerMark';
import { InboxCauseDetail } from '../sharedCause/InboxCauseDetail';
import { PluginSurfaceFallback } from '@/components/sessions/panes/PluginSurfaceFallback';
import { buildPluginDetailRoute } from '@/components/settings/plugins/model/pluginsSurfaceRoutes';
import { findInboxItemForFocus, moveInboxItem } from '../inboxItemNavigation';
import { selectInboxItemsForView, type InboxItem } from '../inboxItems';
import { ItemList } from '@/components/ui/lists/ItemList';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { useWorkRelativeTime } from '@/components/sessions/agents/presentation/agentActivityClock';
import { alertInboxNoticeDismissalFailure } from '../noticeDismissalFailure';
import { WayToHelpNotice } from '@/components/sessions/ways/WayToHelpNotice';
import { readWayToHelp, wayQuestion } from '@/components/sessions/ways/wayToHelp';
import { InvestigationOutcomeBanner } from './InvestigationOutcomeBanner';
import { useInboxPanePage } from './useInboxPanePage';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ICON_SIZE, Icon } from '@/components/ui/icons/Icon';
import { AccountNoticeRecoveryChoices } from '@/components/inbox/cards/AccountNoticeRecoveryChoices';
import { readAccountNoticeListHeader, type AccountNoticeArtifact } from '@/sync/domains/artifacts/usageNoticeArtifacts';
import { useActiveServerAccountScope, useArtifact, useInboxArtifactBodyHydration, useMachineDisplayNamesById } from '@/sync/store/hooks';
import {
  readNoticeInvestigationSubject,
  type BoundHealthNoticeInvestigation, type NoticeInvestigationSubject,
} from './healthNoticeInvestigation';
import { InvestigationAgentActionButtons } from './InvestigationAgentActionButtons';
import { useBoundFailureInvestigation, useFailureInvestigationBinding } from '@/hooks/inbox/useInvestigateFailure';
import { useHappyAction } from '@/hooks/ui/useHappyAction';
import { AccountSignOutEverywhereButton } from '@/components/settings/account/AccountSessionSecuritySection';
import { useAccountSecurityProjection } from '@/components/settings/account/useAccountSecurityProjection';
import { SectionButtonRow } from '@/components/ui/lists/SectionButtonRow';
import { ACCOUNT_SECURITY_SETTINGS } from '@/components/settings/account/accountSecuritySettings';
import { buildSettingHref } from '@/components/settings/catalog/settingDeclarations';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { t } from '@/text';

import { INBOX_ITEM_DETAIL_REGISTRY, createInboxItemRoute, hasInboxItemOwnPage, readInboxView, resolveInboxItemPageRoute, resolveInboxNoticeOwnPageRoute, resolveInboxNoticeSubjectRoute, type InboxItemDetailContext, type InboxItemFocus } from '../inboxItemFocus';

function describeOpenPage(focus: InboxItemFocus): string {
  return t(INBOX_ITEM_DETAIL_REGISTRY[focus.kind].openLabel);
}

/**
 * The detail beside the Inbox list (lab `inbox-I1`): the selected item itself, drawn by the same
 * component its own page uses, so an answer given here is the answer. The pane's two controls —
 * leave for the item's page, close — ride in that component's own header; only content that draws
 * no header (still loading, failed) gets them on a slim bar of their own.
 */
export const InboxItemDetail = React.memo(function InboxItemDetail(
  props: Readonly<{
    focus: InboxItemFocus;
    onClose: () => void;
    /** False when the item is not Inbox work here (a Board's ordinary card): nothing was answered to report. */
    resolvedReceipt?: boolean;
    /** True in Inbox → Needs you, which moves on to its next item after a Settle here; an answer leaves its item open. */
    needsYou?: boolean;
    /** The whole phone page: the navigation bar above it carries the way back, so nothing here closes a pane. */
    asPage?: boolean;
  }>,
) {
  const router = useRouter();
  const { focus, onClose } = props;
  const model = useOptionalInboxModel();
  const params = useLocalSearchParams<{ view?: string | string[] }>();
  const selected = model ? findInboxItemForFocus(model.items, focus) : undefined;
  const view = readInboxView(params.view) ?? selected?.view ?? 'needs_you';
  const positivelyResolved = useInboxItemResolved(focus, { sessionCandidates: model?.sessionCandidates ?? [],
    accountNotices: model?.accountNotices ?? [], isDataReady: model?.source.isDataReady ?? false,
    sessionScopes: model?.source.audienceScopes });
  // An answered attention item may still be an unread Update. The receipt describes
  // clearing this view and always requires the source owner's positive disposition.
  const resolved = props.resolvedReceipt !== false && positivelyResolved && selected?.view !== view;
  const next = resolved && model ? moveInboxItem(selectInboxItemsForView(model.items, view), null, 1) : null;
  const scopeKey = `inbox-detail:${React.useId()}`;
  const listedNotice = focus.kind === 'notice'
    ? model?.accountNotices.find(entry => entry.artifact.id === focus.id)?.header
      ?? model?.openUsageNotices.find(entry => entry.artifact.id === focus.id)?.header : null;
  // An answer on the notice's page can withdraw the notice (pausing the check it reports): the open page stays and says so.
  const openedNotice = React.useRef<Readonly<{ id: string; header: NonNullable<InboxItemDetailContext['notice']> }> | null>(null);
  if (listedNotice) openedNotice.current = { id: focus.id, header: listedNotice };
  const notice = listedNotice ?? (focus.kind === 'notice' && openedNotice.current?.id === focus.id ? openedNotice.current.header : null);
  // Opening a Discussion reads it, which takes its row out of Updates: the pane stays on what it opened.
  const openedDiscussion = React.useRef<Readonly<{ id: string; anchor: InboxItemDetailContext['discussionAnchor'] }> | null>(null);
  if (selected?.discussion) openedDiscussion.current = { id: focus.id, anchor: selected.discussion.anchor };
  const discussionAnchor = focus.kind === 'discussion' && openedDiscussion.current?.id === focus.id ? openedDiscussion.current.anchor : undefined;
  const pageRoute = resolveInboxItemPageRoute(focus, { notice, discussionAnchor });
  const hasOwnPage = hasInboxItemOwnPage(focus, notice);
  const openLabel = describeOpenPage(focus);
  const renderControls = React.useCallback(
    () => (
      <>
        {hasOwnPage ? <IconButton
          testID="inbox.detail.open"
          variant="plain"
          iconName="arrow-square-out"
          accessibilityLabel={openLabel}
          tooltip={openLabel}
          onPress={() => router.push(pageRoute as never)}
        /> : null}
        <IconButton
          testID="inbox.detail.close"
          variant="plain"
          iconName="x"
          accessibilityLabel={t('common.close')}
          tooltip={t('common.close')}
          onPress={onClose}
        />
      </>
    ),
    [hasOwnPage, onClose, openLabel, pageRoute, router],
  );
  useStackHeaderActionsPublisher(scopeKey, props.asPage ? null : renderControls);
  const controlsInHeader = useStackHeaderActionsClaimed(scopeKey);
  const focusKey = `${focus.kind}:${focus.serverId}:${focus.id}:${focus.kind === 'workflow_run' ? focus.invocationId ?? '' : focus.kind === 'discussion' ? focus.messageId : ''}`;
  const presented = useLayoutPresentationActive();
  const primaryFocusRef = usePrimaryFocusReturn(focusKey, presented);
  // In Needs you a Settle here moves on to the next row in this pane, beside the list (one rule, its runtime's).
  const openInPane = React.useCallback((next: InboxItemFocus) => router.replace(createInboxItemRoute(next, view) as never), [router, view]);
  useNeedsYouPane(props.needsYou === true && presented ? focus : null, openInPane);

  return (
    <View testID="inbox.detail" style={styles.root}>
      {props.asPage || controlsInHeader ? null : (
        <View style={styles.bar}>{renderControls()}</View>
      )}
      {resolved ? <SurfaceStateCard testID="inbox.detail.resolved" kind="success" size="line"
        title={t('inbox.resolvedReceipt')} action={next ? { testID: 'inbox.detail.next', label: t('inbox.nextItem'),
          onPress: () => router.replace(createInboxItemRoute(next.focus, view) as never) } : undefined} /> : null}
      <HeaderActionsScope scopeKey={scopeKey}>
        <View ref={primaryFocusRef} tabIndex={-1} style={styles.root}>
        <InboxItemDetailBody
          key={focusKey}
          focus={focus}
          pageRoute={pageRoute}
          notice={notice}
          taskReturnTargets={selected?.taskReturnTargets}
          onClose={onClose}
        />
        </View>
      </HeaderActionsScope>
    </View>
  );
});

type DetailBodyProps = Readonly<{
    focus: InboxItemFocus;
    pageRoute: string;
    /** The selected notice, also after it was withdrawn while open here. */
    notice: InboxItemDetailContext['notice'];
    taskReturnTargets?: InboxItem['taskReturnTargets'];
    onClose: () => void;
}>;

function ApprovalDetailAdapter(props: DetailBodyProps) {
  return props.focus.kind === 'approval' ? (
        <ApprovalDetailScreen
          artifactId={props.focus.id}
          serverId={props.focus.serverId || undefined}
          onBack={props.onClose}
        />
      ) : null;
}
function SessionDetailAdapter(props: DetailBodyProps) {
  return props.focus.kind === 'session' ? (
        <SessionPeekDetailsView
          sessionId={props.focus.id}
          serverId={props.focus.serverId}
          active
          // The pane's own "open" already leaves for this session's page: one opener, not two.
          openControl={false}
        />
      ) : null;
}
function WorkflowDetailAdapter(props: DetailBodyProps) {
  return props.focus.kind === 'workflow_run' ? (
        <InboxRunDetail
          runId={props.focus.id}
          serverId={props.focus.serverId}
          invocationId={props.focus.invocationId}
          invocationAttempt={props.focus.invocationAttempt}
          reviewOverview={props.focus.reviewOverview}
          pageRoute={props.pageRoute}
          onClose={props.onClose}
        />
      ) : null;
}

/** The open Inbox holds the causes; one that ended while it was open here says so. */
function CauseDetailAdapter({ focus }: DetailBodyProps) {
  const model = useOptionalInboxModel();
  const cause = model?.sharedCauses.find(candidate => candidate.key === focus.id && candidate.serverId === focus.serverId);
  if (cause) return <InboxCauseDetail cause={cause} />;
  return model?.isLoading ? <PaneLoadingFallback /> : <SurfaceStateCard testID="inbox.cause.over" kind="success" title={t('inbox.resolvedReceipt')} />;
}

/**
 * A stored notice: the page it points at when it has one; otherwise the notice itself (lab P4: an
 * item reads as what it is), never the generic document page with its stored JSON.
 */
function NoticeDetailAdapter(props: DetailBodyProps) {
  const model = useOptionalInboxModel();
  const scope = useActiveServerAccountScope(props.focus.serverId);
  const artifact = useArtifact(scope ? props.focus.id : '');
  // An exact link can reopen a dismissed notice after its body leaves the open Inbox working set.
  const dismissed = React.useMemo(() => artifact?.header?.status === 'dismissed' ? [artifact] : [], [artifact]);
  const body = useInboxArtifactBodyHydration(dismissed, scope?.serverId, scope?.accountId, false, { includeDismissedNotices: true });
  const listed = model?.accountNotices.find(candidate => candidate.artifact.id === props.focus.id);
  // The Inbox leaves out the notice about this device's own sign-in; its link still shows it.
  const ownSignIn = React.useMemo<AccountNoticeArtifact | undefined>(() => {
    const header = artifact ? readAccountNoticeListHeader(artifact, scope?.accountId) : null;
    return artifact && header?.signInId ? { artifact, header } : undefined;
  }, [artifact, scope?.accountId]);
  const entry = listed ?? (model?.isLoading === false ? ownSignIn : undefined);
  const investigation = useFailureInvestigationBinding(model?.noticeInvestigation,
    entry && model?.noticeInvestigation.isEligible(entry) ? entry : null);
  const recovery = React.useMemo(() => entry && model ? { entry, binding: model.noticeInvestigation } : null,
    [model?.noticeInvestigation, entry]);
  const ownPage = resolveInboxNoticeOwnPageRoute(props.notice, props.focus.serverId);
  const noticePlugin = props.notice?.kind === 'account_notice.v1' && props.notice.source.kind === 'plugin' ? props.notice.source.pluginId : null;
  if (!entry && ownPage) return <PageDetailAdapter {...props} plugin={noticePlugin ? { id: noticePlugin, name: noticePlugin } : undefined} />;
  // Its page is this Inbox item: while the notices load, wait; a notice that is gone says so.
  if (!entry || !model) return model?.isLoading || body.pending ? <PaneLoadingFallback /> : <SurfaceStateCard kind="unavailable" title={t('common.unavailable')} />;
  const routeKey = createInboxItemRoute(props.focus).params.item;
  const item = model.items.find(candidate => createInboxItemRoute(candidate.focus).params.item === routeKey);
  // A failing service or an open provider alert is evidence: Investigate hands it to configured Triage.
  const subject = readNoticeInvestigationSubject(entry.header, model.noticeInvestigation.isEligible(entry));
  const plugin = entry.header.source.kind === 'plugin'
    ? { id: entry.header.source.pluginId, name: item?.source.displayName ?? entry.header.source.pluginId } : undefined;
  // A notice with its own page (a failed deploy's receipt) shows that page; the page draws the notice's recovery
  // choices itself (`DeploymentNoticeRecoveryChoices`), so every way in lands on the same choices.
  const signInId = entry.header.signInId;
  const signIns = model.accountSignIns;
  const name = signInId ? signIns?.names.get(signInId) : undefined;
  const signInAction = signInId && name && signIns?.ready ? () => signIns.signOut(signInId, name) : undefined;
  const way = readWayToHelp(entry.header);
  const content = ownPage ? <PageDetailAdapter {...props} plugin={plugin} /> : <InboxNoticeDetail title={way ? wayQuestion(way) : item?.title ?? (signInId ? t('settingsAccount.deviceSignIns.newSignIn') : entry.header.title)} body={item?.excerpt ?? entry.header.body ?? name ?? null}
    source={item?.source.displayName ?? null} createdAt={item?.createdAt ?? entry.artifact.createdAt}
    serverId={props.focus.serverId} subject={subject} investigation={investigation}
    subjectRoute={resolveInboxNoticeSubjectRoute(entry.header)}
    recovery={recovery}
    answers={way ? <WayToHelpNotice testID="inbox.notice.way" entry={entry} serverId={props.focus.serverId} titled /> : undefined}
    accountSignIn={listed && signInId ? { signOut: signInAction, followUps: <SignInNoticeFollowUps /> } : undefined}
    onDismiss={async () => { await model.dismissAccountNotice(entry); props.onClose(); }} />;
  return entry.header.source.kind === 'plugin'
    ? <InboxPluginAvailability detail serverId={props.focus.serverId} pluginId={entry.header.source.pluginId}
        displayName={item?.source.displayName}>{content}</InboxPluginAvailability>
    : content;
}

/** A notice as its own page; exported for the dev specimen that draws it over fixture outcomes. */
export const InboxNoticeDetail = React.memo(function InboxNoticeDetail(props: Readonly<{
  title: string; body: string | null; source: string | null; createdAt: number; onDismiss: () => Promise<void>;
  /** The Home the notice belongs to: where an approval Investigate asks for is opened. */
  serverId: string;
  subject?: NoticeInvestigationSubject | null;
  investigation?: BoundHealthNoticeInvestigation | null;
  /** Where the notice's cause lives (its Environment or its service), resolved by the notice route owner. */
  subjectRoute?: string | null;
  /** The notice's recovery choices (Restart, Roll back…) as its owner offers and runs them. */
  recovery?: Readonly<{ entry: AccountNoticeArtifact; binding: React.ComponentProps<typeof AccountNoticeRecoveryChoices>['recovery'] }> | null;
  /** A new sign-in: Sign out leads, "It was me" answers it; `followUps` holds what to do if it wasn't (its own section). */
  accountSignIn?: Readonly<{ signOut?: () => Promise<void>; followUps?: React.ReactNode }>;
  /** A notice with answers of its own (a way to help): they stand under its title, in place of Dismiss. */
  answers?: React.ReactNode;
}>) {
  const { theme } = useUnistyles();
  const router = useRouter();
  const { subjectRoute } = props;
  const openSubject = React.useCallback(() => { if (subjectRoute) router.push(subjectRoute as never); }, [router, subjectRoute]);
  const age = useWorkRelativeTime(props.createdAt);
  const [pending, setPending] = React.useState(false);
  const { onDismiss, subject } = props;
  const [signOutPending, signOut] = useHappyAction(async () => { await props.accountSignIn?.signOut?.(); });
  const service = subject?.kind === 'service' ? subject : null;
  const dismiss = React.useCallback(async () => {
    setPending(true);
    try { await onDismiss(); }
    catch (error) { alertInboxNoticeDismissalFailure(error); setPending(false); }
  }, [onDismiss]);
  const machineNames = useMachineDisplayNamesById(service ? [service.machineId] : NO_MACHINES);
  // The Machine is named by its display-name owner; an unnamed one is left out, never shown as its raw id.
  const machine = service ? machineNames[service.machineId] ?? null : null;
  const canInvestigate = subject?.investigable === true && props.investigation != null;
  const investigation = useBoundFailureInvestigation(canInvestigate ? props.investigation ?? null : null,
    { agentActions: 'withDefault' });
  const investigateHint = machine ? t('inbox.work.healthNotice.investigateHint', { machine }) : t('inbox.work.healthNotice.alertInvestigateHint');
  // One line says why an open notice offers no Investigate: the service's own section, else a quiet line.
  const ineligible = subject?.open === true && !canInvestigate ? t('inbox.work.healthNotice.investigateUnavailable') : undefined;
  return (
    <ItemList testID="inbox.notice.detail">
      <PageHeader
        testID="inbox.notice.header"
        alwaysShowTitle
        title={props.title}
        description={props.body ?? undefined}
        descriptionLines={0}
        meta={[...(props.source ? [{ key: 'source', text: props.source }] : []), { key: 'age', text: age }]}
        actions={(
          <>
            {canInvestigate ? (
              <InvestigationAgentActionButtons actions={investigation.actions ?? []}
                pending={investigation.pending} compact={false}
                catalogOutcome={investigation.catalogOutcome} onRetry={investigation.retryCatalog}
                onLaunch={(mode, actionId) => { void investigation.launch(mode, actionId); }} />
            ) : null}
            {props.accountSignIn?.signOut ? <RoundButton testID="inbox.notice.sign-out"
              loading={signOutPending} disabled={pending} title={t('settingsAccount.deviceSignIns.signOut')} onPress={signOut} /> : null}
            {props.answers ? null : <RoundButton testID="inbox.notice.dismiss" display="secondary" disabled={pending || signOutPending}
              title={t(props.accountSignIn ? 'settingsAccount.deviceSignIns.itWasMe' : 'inbox.actionOperations.dismiss')} onPress={dismiss} />}
          </>
        )}
        actionsPlacement="page"
      />
      {props.accountSignIn?.followUps ?? null}
      {props.answers ? <ItemGroup surface="none">{props.answers}</ItemGroup> : null}
      {investigation.showOutcome && investigation.outcome ? <InvestigationOutcomeBanner outcome={investigation.outcome} serverId={props.serverId} onChoosePlacement={investigation.investigateWithPlacement} pending={investigation.pending} /> : null}
      {props.recovery ? (
        // The decisions the notice offers lead; its owner decides which exist and runs them.
        <ItemGroup surface="none">
          <AccountNoticeRecoveryChoices entry={props.recovery.entry} recovery={props.recovery.binding} testID="inbox.notice.recovery" />
        </ItemGroup>
      ) : null}
      {ineligible && !service && subject?.kind !== 'environment' ? (
        <ItemGroup testID="inbox.notice.investigate.ineligible" surface="none" description={ineligible}>{null}</ItemGroup>
      ) : null}
      {service || subject?.kind === 'environment' ? (
        // "Where it's failing" only while it is; a recovered notice keeps its rows under no heading.
        <ItemGroup testID="inbox.notice.health" title={subject?.open === true ? t('inbox.work.healthNotice.where') : undefined}
          description={canInvestigate ? investigateHint : ineligible}>
          {subject?.kind === 'environment' ? (
            <Item testID="inbox.notice.health.environment" icon={<Icon name="hard-drives" size={ICON_SIZE.md} color={theme.colors.text.secondary} />}
              title={t('inbox.work.healthNotice.environment')} {...(subjectRoute ? { onPress: openSubject, showChevron: true } : { mode: 'info' as const })} />
          ) : null}
          {service ? (
            <Item testID="inbox.notice.health.service" icon={<Icon name="stack" size={ICON_SIZE.md} color={theme.colors.text.secondary} />}
              title={t('inbox.work.healthNotice.service')} detail={service.service ?? undefined}
              {...(subjectRoute ? { onPress: openSubject, showChevron: true } : { mode: 'info' as const })} />
          ) : null}
          {service && machine ? (
            <Item testID={`inbox.notice.health.machine.${service.machineId}`} icon={<Icon name="hard-drives" size={ICON_SIZE.md} color={theme.colors.text.secondary} />}
              title={t('inbox.work.healthNotice.machine')} detail={machine} mode="info" />
          ) : null}
        </ItemGroup>
      ) : null}
    </ItemList>
  );
});

/**
 * What to do if a new sign-in wasn't you: its own titled section without a sheet, the consequence above the
 * buttons (`patterns.md` → Leaving and destroying). Change password is offered only to an Account that has a
 * password, read through the Account Security projection owner; mounted only for a sign-in notice.
 */
function SignInNoticeFollowUps() {
  const router = useRouter();
  const security = useAccountSecurityProjection();
  const hasPassword = security.kind === 'ready' && security.projection.password.status === 'enrolled';
  return (
    <ItemGroup testID="inbox.notice.not-you" surface="none" title={t('settingsAccount.deviceSignIns.notYouTitle')}
      description={t('settingsAccount.deviceSignIns.notYouDescription')}>
      <SectionButtonRow>
        <AccountSignOutEverywhereButton />
        {hasPassword ? <RoundButton testID="inbox.notice.change-password" size="small" display="secondary"
          title={t('settingsAccount.nativePassword.changePassword')}
          onPress={() => router.push(buildSettingHref(SETTINGS_ROUTES.accountSecurity, ACCOUNT_SECURITY_SETTINGS.settings.password))} /> : null}
      </SectionButtonRow>
    </ItemGroup>
  );
}

const NO_MACHINES: readonly string[] = [];

const renderNoSession = () => null;
function PageDetailAdapter(props: DetailBodyProps & Readonly<{ plugin?: Readonly<{ id: string; name: string }> }>) {
  const catalog = useCompactAppDestinations();
  const router = useRouter();
  const { pathname, navigation } = useInboxPanePage(props.pageRoute, props.onClose);
  const target = React.useMemo(() => resolveDestinationRefFromHref(catalog, pathname), [catalog, pathname]);
  if (!target) {
    const plugin = props.plugin;
    return plugin ? <PluginSurfaceFallback testID="plugin-app-page-unavailable"
      subjectName={plugin.name} reasonCode="plugin_app_page_unavailable"
      action={{ label: t('settingsPlugins.managePlugin'), onPress: () => {
        router.push(buildPluginDetailRoute('settings', plugin.id));
      } }} /> : <SurfaceStateCard kind="unavailable" title={t('common.unavailable')} />;
  }
  return <DestinationInstanceHost tabId={`inbox-detail:${props.focus.kind}:${props.focus.id}`} ref={target}
    pathname={pathname} focused visible navigation={navigation}>
    <WorkspaceDestinationBody target={target} pathname={pathname} renderSession={renderNoSession} renderSessionDetails={renderNoSession} />
  </DestinationInstanceHost>;
}

// Rendering mechanisms only; every source-to-adapter/page decision belongs to the registry above.
function TaskReturnsDetailAdapter({ taskReturnTargets }: DetailBodyProps) {
  const router = useRouter();
  const model = useOptionalInboxModel();
  if (!taskReturnTargets?.length) {
    if (model?.retryTaskReturns) return <SurfaceStateCard kind="unavailable" title={t('inbox.work.stale.sourcesTitle')}
      reason={t('inbox.work.stale.sources')} action={{ label: t('common.retry'), onPress: model.retryTaskReturns, testID: 'inbox.task-returns.retry' }} />;
    return model?.isLoading ? <PaneLoadingFallback />
      : <SurfaceStateCard testID="inbox.task-returns.over" kind="success" title={t('inbox.resolvedReceipt')} />;
  }
  return <ItemList><ItemGroup>
    {taskReturnTargets.map(target => {
      // Tasks about one issue often share its title: who brought each back, and what it says it did, tell them apart.
      const state = target.report ?? t('status.readyForReview');
      const subtitle = target.owner === undefined ? state : `${state} · ${target.owner ?? t('common.unknown')}`;
      return <Item key={target.id} title={target.title} subtitle={subtitle} subtitleLines={2}
        icon={<InboxProducerMark session={target.worker} />}
        onPress={() => router.push(target.pageRoute as never)} />;
    })}
  </ItemGroup></ItemList>;
}

const DETAIL_ADAPTERS = { task_return: TaskReturnsDetailAdapter, session: SessionDetailAdapter, approval: ApprovalDetailAdapter, workflow_run: WorkflowDetailAdapter, notice: NoticeDetailAdapter, cause: CauseDetailAdapter, page: PageDetailAdapter };
const InboxItemDetailBody = React.memo(function InboxItemDetailBody(props: DetailBodyProps) {
  const Adapter = DETAIL_ADAPTERS[INBOX_ITEM_DETAIL_REGISTRY[props.focus.kind].detail];
  return <Adapter {...props} />;
});

/**
 * A run is shown by its own page body, hosted here as a destination: the run page reads its run from
 * its destination params, and anything it opens leaves the Inbox for that page, while its Back
 * closes this pane.
 */
const InboxRunDetail = React.memo(function InboxRunDetail(
  props: Readonly<{
    runId: string;
    serverId: string;
    invocationId?: string;
    invocationAttempt?: string;
    reviewOverview?: true;
    pageRoute: string;
    onClose: () => void;
  }>,
) {
  const router = useRouter();
  const navigation = React.useMemo<DestinationNavigation>(
    () => ({
      push: router.push,
      replace: router.replace,
      back: props.onClose,
    }),
    [props.onClose, router.push, router.replace],
  );
  return (
    <WorkflowRunPane
      tabId={`inbox-detail:run:${props.runId}`}
      runId={props.runId}
      serverId={props.serverId}
      invocationId={props.invocationId ?? null}
      invocationAttempt={props.invocationAttempt}
      reviewOverview={props.reviewOverview}
      pathname={props.pageRoute}
      visible
      navigation={navigation}
    />
  );
});

const styles = StyleSheet.create((theme) => ({
  root: {
    flex: 1,
    minHeight: 0,
    minWidth: 0,
  },
  bar: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    alignItems: 'center',
    gap: theme.space.s4,
    paddingHorizontal: theme.space.s8,
    paddingTop: theme.space.s8,
  },
}));
