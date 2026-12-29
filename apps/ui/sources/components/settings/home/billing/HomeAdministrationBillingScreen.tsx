import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { isHappierPageRowNarrow } from '@happier-dev/plugin-ui/presentation';
import type { HomeBillingQueueCountsV1 } from '@happier-dev/protocol/home/governance';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { HomeAdministrationSection } from '@/components/settings/home/governance/HomeAdministrationSection';
import type { HomeAdministrationContext } from '@/components/settings/home/governance/homeAdministrationContext';
import { homeAdministrationAccountPath } from '@/components/settings/home/governance/homeAdministrationRoutes';
import {
  homeGovernanceFailureNotice,
  homePagedReadFailureLabel,
} from '@/components/settings/home/governance/homeGovernanceLabels';
import { useHomeConsoleFeatures } from '@/components/settings/home/governance/HomeConsoleNavigation';
import { HomePagedReadFailure } from '@/components/settings/home/governance/HomePagedReadFailure';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { PageHeaderActionButton, type PageHeaderPrimaryAction } from '@/components/ui/layout/PageHeader';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { CollectionRows } from '@/components/ui/lists/collection/CollectionList';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemRowActions } from '@/components/ui/lists/ItemRowActions';
import type { ItemAction } from '@/components/ui/lists/itemActions';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { SectionButtonRow } from '@/components/ui/lists/SectionButtonRow';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { StatusDot } from '@/components/ui/status/StatusDot';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { useHomePagedList } from '@/hooks/home/useHomePagedList';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { Modal } from '@/modal';
import type { HomePlans } from '@/sync/api/home/apiHomePlans';
import { resolveAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import {
  listHomeBillingQueue,
  resyncHomeBilling,
  resyncHomeBillingQueue,
} from '@/sync/ops/home/homeBillingOperations';
import { t, usePreferredLanguage } from '@/text';
import { getAppFormattingLocale, formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { useDeviceType } from '@/utils/platform/responsive';

import {
  buildHomeBillingQueueSections,
  formatHomeBillingTime,
  homeBillingCatalogPlanId,
  homeBillingIssueResyncs,
  homeBillingIssueState,
  homeBillingIssueTitle,
  homeBillingIssueTone,
  homeBillingQueueSubtitle,
  homeBillingStaleSince,
  HOME_BILLING_QUEUE_ORDER,
  type HomeBillingQueueIssue,
  type HomeBillingQueueRow,
} from './homeBillingPresentation';
import { useHomePlans } from './useHomeBillingReads';

/**
 * Billing (owner console, lab cloud-admin-1205 `abQueue`): the accounts whose billing or limits need a look, in
 * sections by what is wrong, most urgent first. Each row has its one action: Resync where a fresh read from the
 * provider can clear it, otherwise the row opens the person. Owners only, and only on a Home that sells plans;
 * nobody else's page asks the Home anything about billing.
 *
 * Resync all acts on the whole queue, so the page's header carries it (a phone folds it into the bar's "⋯" and also
 * offers it in the empty card, where it is the one thing left to do).
 */
export const HomeAdministrationBillingScreen = React.memo(
  function HomeAdministrationBillingScreen(
    props: Readonly<{ serverId: string }>,
  ) {
    const plans = useHomeConsoleFeatures(props.serverId).paidPlans;
    const [resyncingAll, setResyncingAll] = React.useState(false);
    const reloadQueue = React.useRef<(() => void) | null>(null);
    const resyncAll = useEventCallback(async (context: HomeAdministrationContext) => {
      setResyncingAll(true);
      try {
        const outcome = await resyncHomeBillingQueue({ scope: context.scope });
        if (outcome.kind === 'approval_pending')
          return context.requestApproval?.(outcome.artifactId);
        if (outcome.kind === 'failed') {
          const notice = homeGovernanceFailureNotice(outcome.failure);
          await Modal.alertAsync(notice.title, notice.body);
          return;
        }
        reloadQueue.current?.();
        if (outcome.value.failed > 0) {
          await Modal.alertAsync(
            t('homeGovernance.billing.queue.resyncIncomplete'),
            t('homeGovernance.billing.queue.staleBody'),
          );
        }
      } finally {
        setResyncingAll(false);
      }
    });
    const resyncAllAction = (context: HomeAdministrationContext): PageHeaderPrimaryAction => ({
      testID: 'home-billing-resync-all',
      presentation: 'secondary',
      icon: 'arrows-clockwise',
      title: t('homeGovernance.billing.queue.resyncAll'),
      loading: resyncingAll,
      disabled: !context.mutationsAvailable || resyncingAll,
      onPress: () => resyncAll(context),
    });
    return (
      <HomeAdministrationSection
        serverId={props.serverId}
        title={t('homeGovernance.billing.title')}
        description={t('homeGovernance.billing.queue.description')}
        pageActions={(context) =>
          plans && context.projection.capabilities.manageHomeSettings
            ? { actions: <PageHeaderActionButton action={resyncAllAction(context)} /> }
            : {}
        }
      >
        {(context) => (
          <BillingQueueBody
            context={context}
            plans={plans}
            resyncingAll={resyncingAll}
            resyncAllAction={resyncAllAction(context)}
            reloadQueue={reloadQueue}
          />
        )}
      </HomeAdministrationSection>
    );
  },
);

type BillingQueueProps = Readonly<{
  context: HomeAdministrationContext;
  resyncingAll: boolean;
  resyncAllAction: PageHeaderPrimaryAction;
  /** The queue's own read, so Resync all shows what it changed. */
  reloadQueue: React.RefObject<(() => void) | null>;
}>;

function BillingQueueBody(props: BillingQueueProps & Readonly<{ plans: boolean }>) {
  const { context } = props;
  const isOwner = context.projection.capabilities.manageHomeSettings;
  if (!isOwner) {
    return (
      <ItemGroup>
        <SurfaceStateCard
          testID="home-billing-forbidden"
          kind="denied"
          size="line"
          title={t('homeGovernance.forbiddenTitle')}
          reason={t('homeGovernance.billing.queue.ownersOnly')}
        />
      </ItemGroup>
    );
  }
  if (!props.plans) {
    return (
      <ItemGroup>
        <SurfaceStateCard
          testID="home-billing-unavailable"
          kind="unavailable"
          size="line"
          title={t('homeGovernance.billing.queue.unavailableTitle')}
          reason={t('homeGovernance.billing.queue.unavailableBody')}
        />
      </ItemGroup>
    );
  }
  return (
    <BillingQueue
      context={context}
      resyncingAll={props.resyncingAll}
      resyncAllAction={props.resyncAllAction}
      reloadQueue={props.reloadQueue}
    />
  );
}

function BillingQueue(props: BillingQueueProps) {
  const { context, resyncingAll, resyncAllAction } = props;
  const { scope } = context;
  const router = useRouter();
  usePreferredLanguage();
  const locale = getAppFormattingLocale();
  const [filter, setFilter] = React.useState<HomeBillingQueueIssue | 'all'>('all');
  const issue = filter === 'all' ? undefined : filter;
  // The counts span every issue whatever the filter, so a queue load asks for them once and the chips keep
  // them across filter switches. A reload (a resync, a mutation, Try again) asks again.
  const scopeKey = JSON.stringify([scope.serverId, scope.accountId]);
  const [counted, setCounted] = React.useState<{ scopeKey: string; counts: HomeBillingQueueCountsV1 } | null>(null);
  const countsAsked = React.useRef<string | null>(null);
  const queue = useHomePagedList<HomeBillingQueueRow>({
    key: JSON.stringify([scope.serverId, scope.accountId, filter]),
    lifetime: context.credentialLifetime,
    read: async (cursor) => {
      const askCounts = cursor === null && countsAsked.current !== scopeKey;
      if (askCounts) countsAsked.current = scopeKey;
      const outcome = await listHomeBillingQueue({
        scope, cursor, ...(issue && { issue }), ...(askCounts && { includeCounts: true }),
      });
      if (askCounts) {
        if (outcome.kind !== 'failed' && outcome.value.counts) setCounted({ scopeKey, counts: outcome.value.counts });
        else countsAsked.current = null;
      }
      return outcome;
    },
  });
  const { reload: reloadList } = queue;
  const reload = React.useCallback(() => {
    countsAsked.current = null;
    reloadList();
  }, [reloadList]);
  const needsPlanNames = React.useMemo(
    () => queue.rows.some((row) => homeBillingCatalogPlanId(row.planId) !== null),
    [queue.rows],
  );
  const plans = useHomePlans(scope, needsPlanNames);
  const [narrow, setNarrow] = React.useState(false);
  const [resyncing, setResyncing] = React.useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const phone = useDeviceType() === 'phone';
  const sections = React.useMemo(
    () => buildHomeBillingQueueSections(queue.rows, issue),
    [queue.rows, issue],
  );
  const stale = React.useMemo(
    () => queue.rows.some((row) => homeBillingStaleSince(row) !== null),
    [queue.rows],
  );
  // A failed read keeps the rows it last read, marked with when; nothing acts on them until the Home answers.
  const offline = queue.failure !== null && queue.rows.length > 0;
  const actionsAvailable = context.mutationsAvailable && queue.failure === null;
  const counts = counted?.scopeKey === scopeKey ? counted.counts : undefined;
  const filterTabs = React.useMemo(() => {
    const count = (value: number | undefined) =>
      value === undefined ? undefined : formatWithCachedNumberFormatter(value, locale);
    return [
      { id: 'all' as const, label: t('common.all'), count: count(counts?.all) },
      ...HOME_BILLING_QUEUE_ORDER.map((id) => ({
        id, label: homeBillingIssueTitle(id), count: count(counts?.byIssue[id]),
      })),
    ];
  }, [counts, locale]);
  React.useEffect(() => {
    props.reloadQueue.current = reload;
    return () => { props.reloadQueue.current = null; };
  }, [props.reloadQueue, reload]);

  const openPerson = React.useCallback(
    (accountId: string) => {
      router.push(homeAdministrationAccountPath(scope.serverId, accountId));
    },
    [router, scope.serverId],
  );
  const resync = useEventCallback(
    async (accountId: string) => {
      setResyncing((previous) => new Set(previous).add(accountId));
      const outcome = await resyncHomeBilling({ scope, accountId });
      setResyncing((previous) => {
        const next = new Set(previous);
        next.delete(accountId);
        return next;
      });
      if (outcome.kind === 'succeeded') return reload();
      if (outcome.kind === 'approval_pending')
        return context.requestApproval?.(outcome.artifactId);
      const notice = homeGovernanceFailureNotice(outcome.failure);
      await Modal.alertAsync(notice.title, notice.body);
    },
  );
  // Nobody needs a look: there is nothing to filter, so the card stands alone under the header.
  const nothingNeedsALook = !issue && queue.rows.length === 0 && queue.status === 'ready' && !queue.failure;
  const content = queue.rows.length > 0 ? null
    : queue.failure ? (
        <ItemGroup>
          <HomePagedReadFailure
            testID="home-billing-failed"
            failure={queue.failure}
            fallback={t('homeGovernance.billing.queue.failed')}
            reload={reload}
            serverId={scope.serverId}
          />
        </ItemGroup>
      ) : queue.status !== 'ready' ? (
        <ItemGroup title={homeBillingIssueTitle('duplicate_subscriptions')}>
          <ItemLoadStateRows
            testID="home-billing-loading"
            state={{ kind: 'loading' }}
            rows={4}
            accessibilityLabel={t('homeGovernance.loading')}
          />
        </ItemGroup>
      ) : (
        <ItemGroup>
          {nothingNeedsALook ? (
            <SurfaceStateCard
              testID="home-billing-empty"
              size="details"
              kind="empty"
              iconName="credit-card"
              title={t('homeGovernance.billing.queue.emptyTitle')}
              reason={t('homeGovernance.billing.queue.emptyBody')}
              action={phone ? {
                label: resyncAllAction.title,
                invitation: false,
                onPress: () => { void resyncAllAction.onPress(); },
                busy: resyncAllAction.loading,
                disabled: resyncAllAction.disabled,
                testID: 'home-billing-empty-resync-all',
              } : undefined}
            />
          ) : (
            <SurfaceStateCard
              testID="home-billing-empty"
              size="line"
              kind="empty"
              title={t('homeGovernance.billing.queue.filterEmpty')}
            />
          )}
        </ItemGroup>
      );

  return (
    <View
      onLayout={(event) =>
        setNarrow(isHappierPageRowNarrow(event.nativeEvent.layout.width))
      }
    >
      {nothingNeedsALook ? null : (
        <ItemGroup surface="none">
          {/* Every issue keeps its name and count in sight: the pills wrap instead of folding behind a menu. */}
          <SegmentedTabBar
            compact
            role="radiogroup"
            presentation="pills"
            segmentSizing="content"
            accessibilityLabel={t('homeGovernance.billing.queue.filterIssues')}
            testIDPrefix="home-billing-filter"
            tabs={filterTabs}
            activeTabId={filter}
            onSelectTab={setFilter}
          />
        </ItemGroup>
      )}
      {content}
      {offline && queue.failure ? (
        <AttentionBanner
          testID="home-billing-offline"
          tone="neutral"
          placement="page-section"
          title={t('homeGovernance.billing.queue.asOfTitle', {
            time: formatHomeBillingTime(queue.readAt ?? Date.now(), locale),
          })}
          description={homePagedReadFailureLabel(
            queue.failure,
            t('homeGovernance.billing.queue.failed'),
          )}
          action={{
            label: t('homeGovernance.retry'),
            onPress: reload,
            loading: queue.status === 'refreshing',
            testID: 'home-billing-offline-retry',
          }}
        />
      ) : stale ? (
        <AttentionBanner
          testID="home-billing-stale"
          tone="warning"
          placement="page-section"
          title={t('homeGovernance.billing.queue.staleTitle')}
          description={t('homeGovernance.billing.queue.staleBody')}
          action={{
            label: t('homeGovernance.billing.queue.tryAgain'),
            onPress: reload,
            loading: queue.status === 'refreshing',
            testID: 'home-billing-stale-retry',
          }}
        />
      ) : null}
      {sections.map((section) => (
        <ItemGroup
          key={section.issue}
          testID={`home-billing-section:${section.issue}`}
          title={homeBillingIssueTitle(section.issue)}
          titleAccessory={<SectionCount count={section.rows.length} />}
        >
          <CollectionRows>
            {section.rows.map((row) => (
              <BillingQueueRow
                key={row.accountId}
                row={row}
                issue={section.issue}
                plans={plans}
                locale={locale}
                viewerAccountId={scope.accountId}
                narrow={narrow}
                resyncing={resyncing.has(row.accountId)}
                actionsAvailable={actionsAvailable && !resyncingAll}
                onOpen={openPerson}
                onResync={resync}
              />
            ))}
          </CollectionRows>
        </ItemGroup>
      ))}
      {queue.hasMore && !offline ? (
        <ItemGroup surface="none">
          <SectionButtonRow>
            <RoundButton
              testID="home-billing-load-more"
              size="small"
              display="inverted"
              title={t('homeGovernance.loadMore')}
              loading={queue.status === 'loading_more'}
              disabled={queue.status === 'loading_more'}
              onPress={queue.loadMore}
            />
          </SectionButtonRow>
        </ItemGroup>
      ) : null}
      {queue.rows.length === 0 ? null : (
        <ItemGroup surface="none">
          <Text
            variant="meta"
            style={styles.footnote}
            testID="home-billing-footnote"
          >
            {t('homeGovernance.billing.queue.footnote')}
          </Text>
        </ItemGroup>
      )}
    </View>
  );
}

function SectionCount(props: Readonly<{ count: number }>) {
  return (
    <Text variant="meta" style={styles.count}>
      {String(props.count)}
    </Text>
  );
}

const BillingQueueRow = React.memo(function BillingQueueRow(
  props: Readonly<{
    row: HomeBillingQueueRow;
    issue: HomeBillingQueueIssue;
    /** The plans this Home sells, for the plan's name; null until the Home has said them. */
    plans: HomePlans | null;
    locale: string;
    viewerAccountId: string;
    narrow: boolean;
    resyncing: boolean;
    actionsAvailable: boolean;
    onOpen: (accountId: string) => void;
    onResync: (accountId: string) => void;
  }>,
) {
  const { row, issue } = props;
  const person = resolveAccountDisplayName({
    profile: row.profile,
    accountId: row.accountId,
    viewerAccountId: props.viewerAccountId,
  });
  const stateText = homeBillingIssueState(row, issue, props.locale);
  const state =
    stateText === null ? null : (
      <IssueState
        tone={homeBillingIssueTone(issue)}
        text={stateText}
        testID={`home-billing-state:${row.accountId}`}
      />
    );
  const resync = homeBillingIssueResyncs(issue) ? {
    id: `home-billing-resync:${row.accountId}`,
    title: t('homeGovernance.billing.queue.resync'),
    icon: 'arrows-clockwise',
    disabled: !props.actionsAvailable || props.resyncing,
    onPress: () => props.onResync(row.accountId),
  } satisfies ItemAction : null;
  return (
    <Item
      testID={`home-billing-row:${row.accountId}`}
      title={person.name}
      leftElement={
        <Avatar
          id={row.accountId}
          size={PAGE_LIST_METRICS.rowIdentityMarkPx}
          imageUrl={row.profile.avatarUrl ?? null}
        />
      }
      subtitle={homeBillingQueueSubtitle(row, props.plans, props.locale, issue)}
      subtitleLines={2}
      bottomElement={props.narrow ? state : null}
      bottomElementInset="text"
      rightElementOutsidePressable={props.narrow && resync !== null}
      rightElement={props.narrow
        ? resync && (
          <ItemRowActions
            title={person.name}
            actions={[resync]}
            overflowOnly
            overflowTriggerTestID={`home-billing-row-more:${row.accountId}`}
          />
        )
        : (
          <View style={styles.trailing}>
            {state}
            {resync ? (
              <RoundButton
                size="small"
                display="secondary"
                title={resync.title}
                testID={resync.id}
                loading={props.resyncing}
                disabled={resync.disabled}
                onPress={resync.onPress}
              />
            ) : null}
          </View>
        )}
      keepChevronWithRightElement
      onPress={() => props.onOpen(row.accountId)}
    />
  );
});

function IssueState(
  props: Readonly<{
    tone: 'danger' | 'warning' | 'quiet';
    text: string;
    testID: string;
  }>,
) {
  const { theme } = useUnistyles();
  const color =
    props.tone === 'danger'
      ? theme.colors.state.danger.foreground
      : props.tone === 'warning'
        ? theme.colors.state.warning.foreground
        : theme.colors.text.secondary;
  return (
    <View style={styles.state}>
      {props.tone === 'quiet' ? null : <StatusDot color={color} />}
      <Text
        variant="meta"
        numberOfLines={1}
        style={{ color }}
        testID={props.testID}
      >
        {props.text}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  trailing: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s10,
  },
  state: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6 },
  count: { color: theme.colors.text.tertiary },
  footnote: { color: theme.colors.text.tertiary },
}));
