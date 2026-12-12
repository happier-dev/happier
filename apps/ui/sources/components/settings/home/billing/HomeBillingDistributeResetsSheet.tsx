import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  HappierField,
  HappierMetadata,
  HappierRadioChoiceList,
  HappierTextField,
} from '@happier-dev/plugin-ui/presentation';

import {
  metricCopy,
  PLAN_QUOTA_MONTH_METRICS,
  type PlanQuotaMetric,
  fromDisplayUnits,
} from '@/components/plans/planQuotaRows';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import { useIsBottomSheet } from '@/modal/components/card/sheetDragDismiss';
import { randomUUID } from '@/platform/randomUUID';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import {
  applyHomeBillingBulk,
  previewHomeBillingBulk,
} from '@/sync/ops/home/homeBillingOperations';
import { getPreferredLanguage, t } from '@/text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';

import { homeGovernanceFailureNotice } from '../governance/homeGovernanceLabels';
import {
  homeBillingCatalogPlanId,
  homeBillingPlanName,
  homeBillingSourceLabel,
  type HomeBillingPeopleFilter,
} from './homeBillingPresentation';
import { useHomePlans } from './useHomeBillingReads';

export type HomeBillingDistributeResetsProps = Readonly<{
  scope: ServerAccountScope;
  /** The People filter as it stands: who the resets go to. A bulk grant evaluates plan and billing source only. */
  filter: HomeBillingPeopleFilter;
  onViewActivity: () => void;
  /** A shared-Action approval the Home asked for; the console keeps it reachable. */
  onApprovalPending?: (artifactId: string) => void;
}>;

type Phase =
  | Readonly<{ kind: 'edit' }>
  | Readonly<{ kind: 'applying' }>
  | Readonly<{ kind: 'done'; affectedCount: number }>;

type Count =
  | Readonly<{ kind: 'counting' }>
  | Readonly<{ kind: 'counted'; count: number }>
  | Readonly<{ kind: 'failed' }>;

/** The amount the person types, in the meter's own words (voice in minutes), as the Home's unit. */
function toMeterUnits(metric: PlanQuotaMetric, typed: string): number | null {
  const value = Number(typed.trim());
  if (!Number.isInteger(value) || value <= 0) return null;
  return fromDisplayUnits(metric, value);
}

/**
 * Distribute resets (lab `abPeople-D` / `T`): more of one monthly limit, until the month ends, for everyone the
 * People filter matches. Who is the filter as written with the Home's live count; the primary names the effect; the
 * result stays in the sheet with what it reached and a way to Activity. The batch id is made here and kept across
 * retries of the same reset, so a dropped answer resumes the batch instead of starting a second one.
 */
export function HomeBillingDistributeResetsSheet(
  props: HomeBillingDistributeResetsProps & CustomModalInjectedProps,
) {
  const {
    scope,
    filter,
    onClose,
    setChrome,
    onViewActivity,
    onApprovalPending,
  } = props;
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const gutter = useFlowSheetGutterPx();
  const phoneSheet = useIsBottomSheet();
  // The filter's plan reads by the name this Home gives it; the People page behind this sheet already holds the read.
  const plans = useHomePlans(scope, homeBillingCatalogPlanId(filter.planId ?? null) !== null);
  const [metric, setMetric] = React.useState<PlanQuotaMetric>(
    PLAN_QUOTA_MONTH_METRICS[0]!,
  );
  const [amount, setAmount] = React.useState('');
  const [note, setNote] = React.useState('');
  const [phase, setPhase] = React.useState<Phase>({ kind: 'edit' });
  const [message, setMessage] = React.useState<string | null>(null);
  const [count, setCount] = React.useState<Count>({ kind: 'counting' });
  const bulkFilter = React.useMemo(
    () => ({
      ...(filter.planId ? { planId: filter.planId } : {}),
      ...(filter.source ? { source: filter.source } : {}),
      ...(filter.nearLimit ? { nearLimit: true } : {}),
    }),
    [filter.nearLimit, filter.planId, filter.source],
  );
  const units = toMeterUnits(metric, amount);
  const trimmedNote = note.trim();
  // One batch per reset as written: a retry of the same reset keeps it; changing what is reset starts a new one.
  const batchKey = JSON.stringify([bulkFilter, metric, units, trimmedNote]);
  const batch = React.useRef({ key: batchKey, id: randomUUID() });
  if (batch.current.key !== batchKey)
    batch.current = { key: batchKey, id: randomUUID() };

  React.useEffect(() => {
    const controller = new AbortController();
    setCount({ kind: 'counting' });
    void previewHomeBillingBulk({
      scope,
      signal: controller.signal,
      filter: bulkFilter,
      grant: { meter: metric, amount: 1 },
    }).then((outcome) => {
      if (controller.signal.aborted) return;
      setCount(
        outcome.kind === 'succeeded'
          ? { kind: 'counted', count: outcome.value.matchCount }
          : { kind: 'failed' },
      );
    });
    return () => controller.abort();
  }, [bulkFilter, metric, scope]);

  const matchCount = count.kind === 'counted' ? count.count : null;
  const ready = units !== null && matchCount !== null && matchCount > 0;

  const apply = React.useCallback(async () => {
    if (!ready || units === null || phase.kind !== 'edit') return;
    setMessage(null);
    setPhase({ kind: 'applying' });
    const outcome = await applyHomeBillingBulk({
      scope,
      filter: bulkFilter,
      grant: { meter: metric, amount: units },
      ...(trimmedNote ? { note: trimmedNote } : {}),
      batchId: batch.current.id,
    });
    if (outcome.kind === 'succeeded')
      return setPhase({
        kind: 'done',
        affectedCount: outcome.value.affectedCount,
      });
    setPhase({ kind: 'edit' });
    if (outcome.kind === 'approval_pending') {
      onApprovalPending?.(outcome.artifactId);
      return onClose();
    }
    setMessage(homeGovernanceFailureNotice(outcome.failure).body);
  }, [
    bulkFilter,
    metric,
    onApprovalPending,
    onClose,
    phase.kind,
    ready,
    scope,
    trimmedNote,
    units,
  ]);

  const done = phase.kind === 'done';
  const title = done
    ? t('homeGovernance.billing.bulk.doneTitle', {
        count: phase.affectedCount,
      })
    : t('homeGovernance.billing.bulk.title');
  const subtitle = done
    ? t('homeGovernance.billing.bulk.doneLead')
    : t('homeGovernance.billing.bulk.lead');
  const primaryTitle =
    matchCount === null
      ? t('homeGovernance.billing.bulk.applyPending')
      : t('homeGovernance.billing.bulk.apply', {
          count: matchCount,
        });
  const recorded = React.useMemo(
    () => (
      <Text
        variant="meta"
        style={styles.secondary}
        testID="home-billing-bulk-recorded"
      >
        {t('homeGovernance.billing.bulk.recorded')}
      </Text>
    ),
    [],
  );

  React.useEffect(() => {
    setChrome?.({
      kind: 'card',
      header: 'question',
      title,
      subtitle,
      testID: 'home-billing-bulk',
      scrollHost: 'bounded',
      phonePresentation: 'sheet',
      dimensions: { size: 'md' },
      footer: done ? (
        <ModalCardFooterActions>
          <RoundButton
            size="small"
            display="inverted"
            title={t('homeGovernance.billing.bulk.viewActivity')}
            testID="home-billing-bulk-activity"
            onPress={() => {
              onClose();
              onViewActivity();
            }}
          />
          <RoundButton
            size="small"
            title={t('common.done')}
            testID="home-billing-bulk-done"
            onPress={onClose}
          />
        </ModalCardFooterActions>
      ) : (
        <ModalCardFooterActions {...(phoneSheet ? {} : { lead: recorded })}>
          <RoundButton
            size="small"
            display="inverted"
            title={t('common.cancel')}
            testID="home-billing-bulk-cancel"
            disabled={phase.kind === 'applying'}
            onPress={onClose}
          />
          <RoundButton
            size="small"
            testID="home-billing-bulk-apply"
            title={primaryTitle}
            disabled={!ready}
            loading={phase.kind === 'applying'}
            onPress={() => void apply()}
          />
        </ModalCardFooterActions>
      ),
    });
  }, [
    apply,
    done,
    onClose,
    onViewActivity,
    phase.kind,
    phoneSheet,
    primaryTitle,
    ready,
    recorded,
    setChrome,
    subtitle,
    title,
  ]);

  if (done) {
    // The receipt of what every match got; the head says until when and where to see who.
    const added = `+${formatWithCachedNumberFormatter(
      Number(amount.trim()),
      getPreferredLanguage(),
    )}${metric === 'voice_seconds' ? ` ${t('planSurface.quota.minutesUnit')}` : ''}`;
    return (
      <CorePluginUiPresentationScope>
        <View
          style={[styles.result, { paddingHorizontal: gutter }]}
          testID="home-billing-bulk-result"
        >
          <HappierMetadata
            presentation="leaders"
            theme={pluginTheme}
            testID="home-billing-bulk-result-facts"
            entries={[{ label: metricCopy(metric).label, value: added }]}
          />
        </View>
      </CorePluginUiPresentationScope>
    );
  }

  // Who, as the People filter reads it: each condition under its field's own label ("Plan · Pro").
  const who = [
    filter.planId
      ? {
          label: t('homeGovernance.billing.filters.plan'),
          value: homeBillingPlanName(filter.planId, plans),
        }
      : null,
    filter.source
      ? {
          label: t('homeGovernance.billing.filters.source'),
          value: homeBillingSourceLabel(filter.source) ?? filter.source,
        }
      : null,
    filter.nearLimit
      ? { label: null, value: t('homeGovernance.billing.filters.nearLimit') }
      : null,
  ].filter(
    (part): part is Readonly<{ label: string | null; value: string }> =>
      part !== null,
  );
  const busy = phase.kind === 'applying';
  return (
    <CorePluginUiPresentationScope>
      <View
        style={[styles.body, { paddingHorizontal: gutter }]}
        testID="home-billing-bulk-body"
      >
        <HappierField
          label={t('homeGovernance.billing.bulk.who')}
          theme={pluginTheme}
        >
          <View style={styles.who}>
            <Text
              variant="body"
              style={styles.whoText}
              testID="home-billing-bulk-who"
            >
              {who.length > 0
                ? who.map((part, index) => (
                    <React.Fragment key={part.label ?? part.value}>
                      {index > 0 ? ', ' : ''}
                      {part.label ? <Text variant="body" style={styles.secondary}>
                        {`${part.label} · `}
                      </Text> : null}
                      {part.value}
                    </React.Fragment>
                  ))
                : t('homeGovernance.billing.bulk.everyone')}
            </Text>
            <Text
              variant="body"
              style={styles.secondary}
              testID="home-billing-bulk-count"
            >
              {count.kind === 'counted'
                ? t('homeGovernance.billing.bulk.matchCount', {
                    count: count.count,
                  })
                : count.kind === 'failed'
                  ? t('homeGovernance.billing.bulk.countFailed')
                  : t('homeGovernance.billing.bulk.counting')}
            </Text>
          </View>
        </HappierField>
        <HappierRadioChoiceList<PlanQuotaMetric>
          presentation="rows"
          theme={pluginTheme}
          accessibilityLabel={t('homeGovernance.billing.bulk.which')}
          testIDPrefix="home-billing-bulk-meter"
          value={metric}
          disabled={busy}
          onChange={setMetric}
          options={PLAN_QUOTA_MONTH_METRICS.map((id) => ({
            id,
            title: metricCopy(id).label,
            description: metricCopy(id).sub,
          }))}
        />
        <HappierField
          label={
            metric === 'voice_seconds'
              ? t('homeGovernance.billing.bulk.amountMinutes')
              : t('homeGovernance.billing.bulk.amount')
          }
          theme={pluginTheme}
        >
          <HappierTextField
            label={t('homeGovernance.billing.bulk.amount')}
            value={amount}
            onChangeText={setAmount}
            keyboardType="numeric"
            disabled={busy}
            theme={pluginTheme}
            testID="home-billing-bulk-amount"
          />
        </HappierField>
        <HappierField
          label={t('homeGovernance.billing.bulk.note')}
          aside={t('homeGovernance.billing.bulk.optional')}
          theme={pluginTheme}
        >
          <HappierTextField
            label={t('homeGovernance.billing.bulk.note')}
            value={note}
            onChangeText={setNote}
            disabled={busy}
            theme={pluginTheme}
            testID="home-billing-bulk-note"
          />
        </HappierField>
        {message ? (
          <Text
            variant="body"
            style={styles.error}
            testID="home-billing-bulk-message"
          >
            {message}
          </Text>
        ) : null}
        {phoneSheet ? recorded : null}
      </View>
    </CorePluginUiPresentationScope>
  );
}

export function showHomeBillingDistributeResets(
  params: HomeBillingDistributeResetsProps,
): void {
  Modal.show({
    component: HomeBillingDistributeResetsSheet,
    webPlacement: 'top',
    chrome: {
      kind: 'card',
      header: 'question',
      phonePresentation: 'sheet',
      scrollHost: 'bounded',
      dimensions: { size: 'md' },
    },
    props: params,
  });
}

const styles = StyleSheet.create((theme) => ({
  body: { gap: theme.space.s20, paddingBottom: theme.space.s16 },
  who: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: theme.space.s12,
    flexWrap: 'wrap',
  },
  whoText: { flexShrink: 1, color: theme.colors.text.primary },
  secondary: { color: theme.colors.text.secondary },
  result: { paddingBottom: theme.space.s16 },
  error: { color: theme.colors.state.danger.foreground },
}));
