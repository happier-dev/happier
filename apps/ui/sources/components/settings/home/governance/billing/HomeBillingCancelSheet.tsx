import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  HappierField,
  HappierRadioChoiceList,
} from '@happier-dev/plugin-ui/presentation';
import type { HomeBillingPlanCancelResultV1 } from '@happier-dev/protocol/home/governance';

import { formatMinorAmount } from '@/components/plans/planSurfaceCopy';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { ManagedFlowSwitchLine } from '@/components/settings/machines/managed/ManagedFlowSwitchLine';
import { Text } from '@/components/ui/text/Text';
import type { CustomModalInjectedProps } from '@/modal';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import { cancelHomeBillingPlan } from '@/sync/ops/home/homeBillingOperations';
import { getPreferredLanguage, t } from '@/text';

import {
  formatHomeBillingDay,
  homeBillingPlanName,
} from '../../billing/homeBillingPresentation';
import {
  homeBillingCancelTarget,
  homeBillingCurrency,
  homeBillingPlanChoices,
} from './homeBillingPresentation';
import {
  HomeBillingNoteField,
  HomeBillingPlanChanges,
  HomeBillingSheetBody,
  HomeBillingSheetFooter,
  HomeBillingSheetMessage,
  HomeBillingSheetWho,
  homeBillingReason,
  showHomeBillingSheet,
  useHomeBillingWrite,
  type HomeBillingSheetProps,
} from './HomeBillingSheetParts';

type Refund = Extract<
  HomeBillingPlanCancelResultV1,
  { kind: 'polar' }
>['refund'];
type RefusedReason = Extract<Refund, { status: 'refused' }>['reason'];

function refundReason(reason: RefusedReason): string {
  switch (reason) {
    case 'no_verified_order':
      return t('homeGovernance.billing.sheets.refundReasonNoVerifiedOrder');
    case 'already_refunded':
      return t('homeGovernance.billing.sheets.refundReasonAlreadyRefunded');
    case 'provider_mismatch':
      return t('homeGovernance.billing.sheets.refundReasonProviderMismatch');
    case 'attempt_already_started':
      return t('homeGovernance.billing.sheets.refundReasonAttemptStarted');
    case 'provider_unavailable':
      return t('homeGovernance.billing.sheets.refundReasonProviderUnavailable');
    case 'provider_rejected':
      return t('homeGovernance.billing.sheets.refundReasonProviderRejected');
  }
}

/**
 * What happened to the refund, as Polar answered it: sent, done, refused with its reason, or unconfirmed. The amount
 * is what the owner just paid back, not a price on offer, so it reads on every platform.
 */
function refundLine(
  refund: Refund,
  currency: string,
  locale: string,
): string | null {
  switch (refund.status) {
    case 'not_requested':
      return null;
    case 'submitted': {
      const amount = formatMinorAmount(refund.amountCents, currency, locale, {
        exact: true,
      });
      return refund.providerStatus === 'succeeded'
        ? t('homeGovernance.billing.sheets.refundSucceeded', { amount })
        : t('homeGovernance.billing.sheets.refundSubmitted', { amount });
    }
    case 'refused':
      return t('homeGovernance.billing.sheets.refundRefused', {
        reason: refundReason(refund.reason),
      });
    case 'outcome_unknown':
      return t('homeGovernance.billing.sheets.refundOutcomeUnknown');
  }
}

/**
 * Cancel subscription (lab `abSheets-C`): a Polar subscription ends at period end or now, now optionally refunding
 * the last order; a Home grant ends now and refunds nothing. The refund's answer is shown as Polar gave it.
 */
export function HomeBillingCancelSheet(
  props: HomeBillingSheetProps & CustomModalInjectedProps,
) {
  const { subject, onClose, setChrome } = props;
  const { person } = subject;
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const gutter = useFlowSheetGutterPx();
  const locale = getPreferredLanguage();
  const target = homeBillingCancelTarget(person);
  const plan = homeBillingPlanName(person.effective.planId, subject.plans);
  const polar =
    person.providerPlans.find((entry) => entry.source === 'polar') ?? null;
  const [timing, setTiming] = React.useState<'period_end' | 'now'>(
    target === 'polar' ? 'period_end' : 'now',
  );
  const [refund, setRefund] = React.useState(false);
  const [note, setNote] = React.useState('');
  const [done, setDone] = React.useState<Readonly<{
    refund: string | null;
    recovery: boolean;
  }> | null>(null);
  const write = useHomeBillingWrite(subject, onClose);
  const refunds = target === 'polar' && timing === 'now' && refund;
  // What they lose against Cloud Free, from the day it starts: today, or the day the paid period ends.
  const plans = React.useMemo(
    () => homeBillingPlanChoices(subject.plans, locale),
    [locale, subject.plans],
  );
  const currentPlan = plans.find(
    (entry) => entry.id !== null && entry.id === person.effective.planId,
  );
  const cloudFree = plans.find((entry) => entry.id === null) ?? null;
  const changesFrom =
    timing === 'period_end' && polar?.endsAt
      ? t('homeGovernance.billing.sheets.fromDate', {
          date: formatHomeBillingDay(polar.endsAt, locale),
        })
      : t('homeGovernance.billing.sheets.fromToday');

  const submit = React.useCallback(async () => {
    const value = await write.run(() =>
      cancelHomeBillingPlan({
        scope: subject.scope,
        accountId: subject.accountId,
        timing,
        ...(refunds ? { refundLastOrder: true } : {}),
        ...homeBillingReason(note),
      }),
    );
    if (value) {
      setDone({
        refund:
          value.kind === 'polar'
            ? refundLine(
                value.refund,
                homeBillingCurrency(subject.plans),
                locale,
              )
            : null,
        recovery: value.providerRecoveryNeeded,
      });
    }
  }, [
    locale,
    note,
    refunds,
    subject.accountId,
    subject.plans,
    subject.scope,
    timing,
    write,
  ]);

  const primary =
    target === 'grant'
      ? t('homeGovernance.billing.sheets.endGrantAction')
      : timing === 'period_end'
        ? t('homeGovernance.billing.sheets.cancelAtPeriodEnd')
        : refunds
          ? t('homeGovernance.billing.sheets.cancelNowAndRefund')
          : t('homeGovernance.billing.sheets.cancelNow');
  const title = done
    ? target === 'grant'
      ? t('homeGovernance.billing.sheets.grantEndedTitle')
      : t('homeGovernance.billing.sheets.cancelledTitle')
    : target === 'grant'
      ? t('homeGovernance.billing.sheets.endGrantTitle')
      : t('homeGovernance.billing.sheets.cancelTitle');
  const subtitle = done
    ? [
        done.refund,
        done.recovery
          ? t('homeGovernance.billing.sheets.providerRecoveryNeeded')
          : null,
      ]
        .filter(Boolean)
        .join(' ') || undefined
    : target === 'grant'
      ? t('homeGovernance.billing.sheets.endGrantLead', { plan })
      : undefined;
  React.useEffect(() => {
    setChrome?.({
      kind: 'card',
      header: 'question',
      screenKey: done ? 'done' : 'choose',
      title,
      ...(subtitle ? { subtitle } : {}),
      testID: 'home-billing-cancel',
      scrollHost: 'bounded',
      phonePresentation: 'sheet',
      dimensions: { size: 'md' },
      footer: (
        <HomeBillingSheetFooter
          done={done !== null}
          busy={write.busy}
          primary={primary}
          primaryDisplay="destructive"
          cancelLabel={
            target === 'polar'
              ? t('homeGovernance.billing.sheets.keepSubscription')
              : undefined
          }
          onPrimary={() => {
            void submit();
          }}
          onClose={onClose}
        />
      ),
    });
  }, [
    done,
    onClose,
    primary,
    setChrome,
    submit,
    subtitle,
    target,
    title,
    write.busy,
  ]);

  if (done) {
    return (
      <View testID="home-billing-cancel-done">
        {done.refund ? (
          <Text
            variant="body"
            style={[styles.result, { paddingHorizontal: gutter }]}
            testID="home-billing-cancel-refund"
          >
            {done.refund}
          </Text>
        ) : null}
      </View>
    );
  }
  return (
    <HomeBillingSheetBody gutter={gutter} testID="home-billing-cancel-body">
      <HomeBillingSheetWho subject={subject} />
      {target === 'polar' ? (
        <HappierField
          label={t('homeGovernance.billing.sheets.whenLabel')}
          theme={pluginTheme}
        >
          <HappierRadioChoiceList<'period_end' | 'now'>
            presentation="rows"
            theme={pluginTheme}
            accessibilityLabel={t('homeGovernance.billing.sheets.whenLabel')}
            testIDPrefix="home-billing-cancel-timing"
            value={timing}
            disabled={write.busy}
            onChange={setTiming}
            options={[
              {
                id: 'period_end',
                title: polar?.endsAt
                  ? t('homeGovernance.billing.sheets.periodEndOn', {
                      date: formatHomeBillingDay(polar.endsAt, locale),
                    })
                  : t('homeGovernance.billing.sheets.periodEnd'),
                description: t('homeGovernance.billing.sheets.periodEndSub', {
                  plan,
                }),
              },
              {
                id: 'now',
                title: t('homeGovernance.billing.sheets.now'),
                description: t('homeGovernance.billing.sheets.cancelNowSub', {
                  plan,
                }),
                ...(timing === 'now'
                                    ? { detail: (
                  <ManagedFlowSwitchLine
                    label={t('homeGovernance.billing.sheets.refund')}
                    description={t('homeGovernance.billing.sheets.refundSub')}
                    value={refund}
                    disabled={write.busy}
                    onChange={setRefund}
                    testID="home-billing-cancel-refund-switch"
                  />
                ) }
                                    : {}),
              },
            ]}
          />
        </HappierField>
      ) : null}
      {currentPlan && cloudFree ? (
        <HomeBillingPlanChanges
          from={currentPlan}
          to={cloudFree}
          toColumn={changesFrom}
          testID="home-billing-cancel-changes"
        />
      ) : null}
      <HomeBillingNoteField
        value={note}
        onChange={setNote}
        disabled={write.busy}
      />
      <HomeBillingSheetMessage message={write.message} />
    </HomeBillingSheetBody>
  );
}

export function showHomeBillingCancelSheet(props: HomeBillingSheetProps): void {
  showHomeBillingSheet(HomeBillingCancelSheet, props);
}

const styles = StyleSheet.create((theme) => ({
  result: {
    color: theme.colors.text.primary,
    paddingBottom: theme.space.s16,
  },
}));
