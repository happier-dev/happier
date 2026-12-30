import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  TWO_LINE_TIMELINE_METRICS,
  TwoLineTimelineList,
  TwoLineTimelineRow,
  UsageMeterGrid,
} from '@happier-dev/plugin-ui/presentation';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import type {
  HomeBillingHistoryEntryV1,
  HomeBillingPersonGetResultV1,
} from '@happier-dev/protocol/home/governance';

import { PlanLimitCell } from '@/components/plans/PlanLimitCell';
import {
  buildQuotaBalanceRows,
  buildQuotaMonthRows,
  formatQuotaResetDay,
} from '@/components/plans/planQuotaRows';
import { PlanResetsRow, type PlanReset } from '@/components/plans/PlanResetsRow';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { SectionButtonRow } from '@/components/ui/lists/SectionButtonRow';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { useHomePagedList, type HomePagedList } from '@/hooks/home/useHomePagedList';
import { useHomeAdministrationRead } from '@/hooks/home/useHomeAdministrationRead';
import { Modal } from '@/modal';
import type { HomePlans } from '@/sync/api/home/apiHomePlans';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { HomeActionFailure } from '@/sync/ops/home/homeActionOutcome';
import {
  homeBillingPersonRead,
  homePlansRead,
} from '@/sync/engine/home/governance/homeBillingReads';
import { listHomeAudit } from '@/sync/ops/home/homeGovernanceOperations';
import { resyncHomeBilling } from '@/sync/ops/home/homeBillingOperations';
import { t } from '@/text';
import { getAppFormattingLocale } from '@/utils/datetime/cachedIntlFormatters';

import {
  isHomeBillingEvent,
  presentHomeBillingLedgerEvent,
  presentHomeBillingMovement,
} from '../homeAuditPresentation';
import { homeGovernanceFailureNotice } from '../homeGovernanceLabels';
import { HomePagedReadFailure } from '../HomePagedReadFailure';
import { showHomeBillingCancelSheet } from './HomeBillingCancelSheet';
import { showHomeBillingCreditsSheet } from './HomeBillingCreditsSheet';
import {
  homeBillingPlanTitle,
  homeBillingSourceIcon,
  homeBillingSourceLabel,
} from '../../billing/homeBillingPresentation';
import {
  homeBillingCancelTargets,
  homeBillingFacts,
  homeBillingPlanCloudHours,
  homeBillingStorePayer,
} from './homeBillingPresentation';
import { showHomeBillingResetSheet } from './HomeBillingResetSheet';
import { showHomeBillingSetPlanSheet } from './HomeBillingSetPlanSheet';
import type { HomeBillingSheetSubject } from './HomeBillingSheetParts';

const TIMELINE_ROWS = 6;

const NO_RESETS: readonly PlanReset[] = Object.freeze([]);

/**
 * A person's Plan & usage on a Home that sells plans (lab cloud-admin-1205 `abPerson`), for its owners. One read of
 * `people.get` draws the plan line, who bills it and until when, this period's limits and the actions; the plans that
 * Home sells (its names, limits and prices) come from the Home's own plans. The billing timeline pages through
 * verified movements and the person's administration events together. When a read fails the last one stays, with its
 * time: Set plan and Cancel wait for a fresh read and for the Home's plans, credits and resets still work.
 */
export function HomeBillingPersonSection(
  props: Readonly<{
    scope: ServerAccountScope;
    credentialLifetime: ServerAccountScopeLifetime | null | undefined;
    accountId: string;
    name: string;
    avatarUrl: string | null;
    requestApproval?: (artifactId: string) => void;
  }>,
) {
  const { scope, accountId } = props;
  const billing = useHomeAdministrationRead(
    homeBillingPersonRead,
    scope,
    accountId,
  );
  const history = useHomePagedList<HomeBillingHistoryEntryV1>({
    key: JSON.stringify([scope.serverId, scope.accountId, accountId]),
    lifetime: props.credentialLifetime,
    read: async (cursor) => {
      const outcome = await listHomeAudit({ scope, targetId: accountId, billingHistory: true, limit: TIMELINE_ROWS, cursor });
      if (outcome.kind === 'failed') return outcome;
      return {
        kind: 'succeeded',
        value: { items: outcome.value.billingHistory ?? [], nextCursor: outcome.value.nextCursor },
      };
    },
  });
  const homePlans = useHomeAdministrationRead(homePlansRead, scope);
  const plans = homePlans.snapshot?.data ?? null;
  const [resyncing, setResyncing] = React.useState(false);
  const refreshBilling = billing.refresh;
  const invalidateBilling = billing.invalidate;
  const refreshEvents = history.reload;
  const refreshPlans = homePlans.refresh;
  // Try again asks for everything the plan line and its sheets read.
  const retry = React.useCallback(() => {
    refreshBilling();
    refreshPlans();
  }, [refreshBilling, refreshPlans]);
  const onChanged = React.useCallback(() => {
    invalidateBilling();
    refreshEvents();
  }, [invalidateBilling, refreshEvents]);

  const resync = React.useCallback(async () => {
    setResyncing(true);
    try {
      const outcome = await resyncHomeBilling({ scope, accountId });
      if (outcome.kind === 'succeeded') return onChanged();
      if (outcome.kind === 'approval_pending')
        return props.requestApproval?.(outcome.artifactId);
      if (isActionApprovalDeclinedErrorCode(outcome.failure.code)) return;
      const notice = homeGovernanceFailureNotice(outcome.failure, {
        effect: 'write',
      });
      await Modal.alertAsync(notice.title, notice.body);
    } finally {
      setResyncing(false);
    }
  }, [accountId, onChanged, props, scope]);

  return (
    <HomeBillingPersonView
      {...props}
      person={billing.snapshot?.data ?? null}
      plans={plans}
      // The Home's plans keep their last answer through a failed read. With none, their failure holds a person who
      // was read (Set plan and Cancel wait); it never stands in for the person's own read.
      failure={
        billing.snapshot?.failure ??
        (billing.snapshot?.data && !plans
          ? (homePlans.snapshot?.failure ?? null)
          : null)
      }
      billingStale={billing.snapshot?.stale ?? true}
      readAt={billing.snapshot?.readAt ?? null}
      history={history}
      resyncing={resyncing}
      onResync={() => {
        void resync();
      }}
      onChanged={onChanged}
      onRefreshBilling={retry}
    />
  );
}

/**
 * The section as it draws one state of the reads: the page mounts it through {@link HomeBillingPersonSection}; a
 * specimen or capture renders it with fixture reads.
 */
export function HomeBillingPersonView(
  props: Readonly<{
    scope: ServerAccountScope;
    accountId: string;
    name: string;
    avatarUrl: string | null;
    requestApproval?: (artifactId: string) => void;
    person: HomeBillingPersonGetResultV1 | null;
    /** The plans this Home sells, or null until it has said them: Set plan and Cancel wait for them. */
    plans: HomePlans | null;
    failure: HomeActionFailure | null;
    billingStale?: boolean;
    /** When `person` was read; shown while a later read failed. */
    readAt: number | null;
    history: HomePagedList<HomeBillingHistoryEntryV1>;
    resyncing: boolean;
    onResync: () => void;
    onChanged: () => void;
    onRefreshBilling: () => void;
  }>,
) {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const locale = getAppFormattingLocale();
  const {
    scope,
    accountId,
    person,
    plans,
    failure,
    readAt,
    resyncing,
    onChanged,
    onRefreshBilling: refreshBilling,
    history,
  } = props;
  const subject = React.useMemo<HomeBillingSheetSubject | null>(
    () =>
      person
        ? {
            scope,
            accountId,
            name: props.name,
            avatarUrl: props.avatarUrl,
            person,
            plans,
            onChanged,
            ...(props.requestApproval
              ? { requestApproval: props.requestApproval }
              : {}),
          }
        : null,
    [
      accountId,
      onChanged,
      person,
      plans,
      props.avatarUrl,
      props.name,
      props.requestApproval,
      scope,
    ],
  );

  // This period's meters, then the balances the same read carries (cloud hours, the Vault's estimate): the rows
  // the person's own Plan page draws from it. Resets held are a row of the plan, not a limit.
  const quotaRows = React.useMemo(() => {
    const quota = person?.quota ?? null;
    return [
      ...buildQuotaMonthRows(quota, locale),
      ...buildQuotaBalanceRows(
        quota,
        locale,
        homeBillingPlanCloudHours(person?.effective.planId ?? null, plans),
      ),
    ];
  }, [locale, person?.effective.planId, person?.quota, plans]);
  const resets = person?.quota?.resets ?? NO_RESETS;
  const ledger = React.useMemo(
    () => history.rows.flatMap((entry) => {
      if (entry.kind === 'movement') return [presentHomeBillingMovement(entry, locale)];
      return isHomeBillingEvent(entry.event) ? [presentHomeBillingLedgerEvent(entry.event, scope.accountId, plans)] : [];
    }),
    [history.rows, locale, plans, scope.accountId],
  );

  const held = person !== null && failure !== null;
  const cancelTargets = person ? homeBillingCancelTargets(person) : null;
  const polarHeld = held || props.billingStale || !person?.providerFactsVerified;
  const store = person ? homeBillingStorePayer(person) : null;
  const sourceIcon = person
    ? homeBillingSourceIcon(person.effective.source)
    : null;
  const footnote = held
    ? t('homeGovernance.billing.person.waitsForRead')
    : person && !person.providerFactsVerified
      ? t('homeGovernance.billing.person.unverifiedReason')
      : null;

  return (
    <>
      <ItemGroup
        testID="home-billing-person"
        title={t('homeGovernance.billing.person.title')}
        description={t('homeGovernance.billing.person.description')}
        // The section's one quiet action keeps the title line on a phone, as the lab draws it.
        actionLayout="trailing"
        action={
          <SectionActionButton
            testID="home-billing-person-resync"
            icon="arrows-clockwise"
            title={t('homeGovernance.billing.person.resync')}
            loading={resyncing}
            onPress={props.onResync}
          />
        }
      >
        {held ? (
          <SurfaceFreshnessLine
            testID="home-billing-person-stale"
            tone="warning"
            asOf={readAt}
            reason={
              homeGovernanceFailureNotice(failure, { effect: 'read' }).body
            }
            emphasis={t('homeGovernance.billing.person.readFailed')}
            action={{
              label: t('homeGovernance.billing.person.tryAgain'),
              onPress: refreshBilling,
            }}
          />
        ) : null}
        {person ? (
          <Item
            testID="home-billing-person-plan"
            title={homeBillingPlanTitle(person.effective.planId, plans)}
            titleMeta={
              <View style={styles.source} testID="home-billing-person-source">
                {sourceIcon ? (
                  <Icon
                    name={sourceIcon}
                    size={13}
                    color={theme.colors.text.secondary}
                  />
                ) : null}
                <Text variant="meta" style={styles.secondary}>
                  {homeBillingSourceLabel(person.effective.source) ??
                    t('homeGovernance.billing.person.sourceNone')}
                </Text>
              </View>
            }
            subtitle={homeBillingFacts(person, plans, {}, locale).join(' · ')}
            subtitleLines={0}
            {...(store
              ? {
                  bottomElement: (
                    <View
                      style={styles.store}
                      testID="home-billing-person-store"
                    >
                      <Icon
                        name="lock"
                        size={13}
                        color={theme.colors.text.secondary}
                      />
                      <Text variant="meta" style={styles.secondary}>
                        {t('homeGovernance.billing.person.storeCancelOnly', {
                          store,
                        })}
                      </Text>
                    </View>
                  ),
                  bottomElementInset: 'text' as const,
                }
              : {})}
            mode="info"
            showChevron={false}
          />
        ) : failure ? (
          <SurfaceStateCard
            testID="home-billing-person-failed"
            kind="error"
            size="line"
            title={t('homeGovernance.billing.person.loadFailed')}
            reason={
              homeGovernanceFailureNotice(failure, { effect: 'read' }).body
            }
            action={{
              label: t('homeGovernance.billing.person.tryAgain'),
              onPress: refreshBilling,
            }}
          />
        ) : (
          <ItemLoadStateRows
            testID="home-billing-person-loading"
            state={{ kind: 'loading' }}
            rows={1}
            accessibilityLabel={t('homeGovernance.loading')}
          />
        )}
        {resets.length > 0 ? (
          <PlanResetsRow testID="home-billing-person-resets" resets={resets} />
        ) : null}
      </ItemGroup>

      {subject ? (
        <ItemGroup surface="none">
          <SectionButtonRow
            footnote={footnote}
            footnoteTestID="home-billing-person-footnote"
          >
            <RoundButton
              testID="home-billing-person-set-plan"
              size="small"
              title={t('homeGovernance.billing.person.setPlan')}
              disabled={held || plans === null || props.billingStale || (
                (!!person?.polarSubscriptionId || cancelTargets?.includes('polar')) && polarHeld
              )}
              onPress={() => showHomeBillingSetPlanSheet({ subject })}
            />
            <RoundButton
              testID="home-billing-person-credits"
              size="small"
              display="secondary"
              title={t('homeGovernance.billing.person.adjustCredits')}
              onPress={() => showHomeBillingCreditsSheet({ subject })}
            />
            <RoundButton
              testID="home-billing-person-reset"
              size="small"
              display="secondary"
              title={t('homeGovernance.billing.person.resetLimits')}
              onPress={() => showHomeBillingResetSheet({ subject })}
            />
            {cancelTargets?.includes('polar') ? (
              <RoundButton
                testID="home-billing-person-cancel"
                size="small"
                display="secondary"
                title={t('homeGovernance.billing.person.cancelSubscription')}
                disabled={polarHeld || plans === null}
                onPress={() => showHomeBillingCancelSheet({ subject, target: 'polar' })}
              />
            ) : null}
            {person?.polarRefundRetrySubscriptionId ? (
              <RoundButton
                testID="home-billing-person-refund-retry"
                size="small"
                display="secondary"
                title={t('homeGovernance.billing.sheets.refund')}
                disabled={polarHeld || plans === null}
                onPress={() => showHomeBillingCancelSheet({ subject, target: 'polar',
                  retryRefundForSubscriptionId: person.polarRefundRetrySubscriptionId })}
              />
            ) : null}
            {cancelTargets?.includes('grant') ? (
              <RoundButton
                testID="home-billing-person-end-grant"
                size="small"
                display="secondary"
                title={t('homeGovernance.billing.person.endGrant')}
                disabled={held || plans === null}
                onPress={() => showHomeBillingCancelSheet({ subject, target: 'grant' })}
              />
            ) : null}
          </SectionButtonRow>
        </ItemGroup>
      ) : null}

      <ItemGroup
        testID="home-billing-person-limits"
        title={t('homeGovernance.billing.person.limitsTitle')}
        {...(person?.quota
          ? {
              description: t(
                'homeGovernance.billing.person.limitsDescription',
                { date: formatQuotaResetDay(person.quota.expiresAt, locale) },
              ),
            }
          : {})}
      >
        {person && !person.quota ? (
          <SurfaceStateCard
            testID="home-billing-person-limits-unavailable"
            kind="unavailable"
            size="line"
            title={t('homeGovernance.billing.person.limitsUnavailable')}
          />
        ) : person?.quota && quotaRows.length === 0 ? (
          <SurfaceStateCard
            testID="home-billing-person-limits-none"
            kind="empty"
            size="line"
            title={t('homeGovernance.billing.person.noMonthlyLimits')}
          />
        ) : (
          <UsageMeterGrid theme={pluginTheme} columns={2}>
            {quotaRows.map((row) => (
              <PlanLimitCell key={row.id} row={row} />
            ))}
          </UsageMeterGrid>
        )}
      </ItemGroup>

      <ItemGroup
        testID="home-billing-person-timeline"
        title={t('homeGovernance.billing.person.timelineTitle')}
        description={t('homeGovernance.billing.person.timelineDescription')}
        // The section's one quiet action keeps the title line on a phone, as the lab draws it.
        actionLayout="trailing"
        action={
          history.hasMore && !history.failure ? (
            <SectionActionButton
              testID="home-billing-person-timeline-all"
              title={t('homeGovernance.activity.showOlder')}
              onPress={history.loadMore}
              loading={history.status === 'loading_more'}
              disabled={history.status === 'loading_more'}
            />
          ) : undefined
        }
      >
        {ledger.length > 0 ? (
          <TwoLineTimelineList testID="home-billing-person-ledger">
            {ledger.map((entry) => (
              <TwoLineTimelineRow
                key={entry.id}
                testID={`home-billing-person-ledger:${entry.id}`}
                theme={pluginTheme}
                date={entry.date}
                glyph={
                  <Icon
                    name={entry.glyph}
                    size={TWO_LINE_TIMELINE_METRICS.glyphPx}
                    color={theme.colors.text.secondary}
                  />
                }
                title={entry.title}
                detail={entry.detail}
                {...(entry.amount ? { amount: entry.amount } : {})}
              />
            ))}
          </TwoLineTimelineList>
        ) : history.failure ? null : history.readAt !== null ? (
          <SurfaceStateCard
            testID="home-billing-person-timeline-empty"
            kind="empty"
            size="line"
            title={t('homeGovernance.billing.person.timelineEmpty')}
          />
        ) : (
          <ItemLoadStateRows
            testID="home-billing-person-timeline-loading"
            state={{ kind: 'loading' }}
            rows={2}
            accessibilityLabel={t('homeGovernance.loading')}
          />
        )}
        {history.failure ? (
          <HomePagedReadFailure
            testID="home-billing-person-timeline-failed"
            failure={history.failure}
            fallback={t('homeGovernance.billing.person.timelineFailed')}
            reload={history.reload}
            retry={history.hasMore ? history.loadMore : history.reload}
            serverId={scope.serverId}
          />
        ) : null}
      </ItemGroup>
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  source: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s4,
  },
  store: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s6,
  },
  secondary: {
    color: theme.colors.text.secondary,
  },
}));
