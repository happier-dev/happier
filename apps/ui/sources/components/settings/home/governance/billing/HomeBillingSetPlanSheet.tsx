import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  HappierField,
  HappierMetadata,
  HappierRadioChoiceList,
  resolveHappierFutureLocalDateTime,
  toHappierLocalDateTimeDraft,
  type HappierLocalDateTimeDraft,
} from '@happier-dev/plugin-ui/presentation';
import type { HomeBillingPersonGetResultV1, HomeBillingPlanSetResultV1 } from '@happier-dev/protocol/home/governance';
import { billingPlanChangeSourceV1 } from '@happier-dev/protocol/plans/accountPlanV1';

import { planShortName } from '@/components/plans/planSurfaceCopy';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { LocalDateTimeEditor } from '@/components/ui/dateTime/LocalDateTimeEditor';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import type { CustomModalInjectedProps } from '@/modal';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import { setHomeBillingPlan } from '@/sync/ops/home/homeBillingOperations';
import { t } from '@/text';
import { getAppFormattingLocale } from '@/utils/datetime/cachedIntlFormatters';

import {
  formatHomeBillingDay,
  homeBillingSourceLabel,
  isStoreBillingSource,
} from '../../billing/homeBillingPresentation';
import {
  homeBillingCancelTargets,
  homeBillingNoCharge,
  homeBillingPayerPrice,
  homeBillingPlanChoices,
  homeBillingPlanRank,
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

/** A grant's end, when picked: thirty days on, a round span an owner usually means. */
const GRANT_END_START_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * How a plan change reaches this person: through their Polar subscription (now or at renewal), as a Home grant on top
 * of a store subscription (only above the store's plan), or as a grant for someone who doesn't pay. The Home decides;
 * this only offers the shape that can succeed.
 */
type SetPlanMode =
  | Readonly<{ kind: 'polar'; payer: HomeBillingPersonGetResultV1['providerPlans'][number] | null }>
  | Readonly<{ kind: 'store'; store: string; storePlanId: string }>
  | Readonly<{ kind: 'grant' }>;

function setPlanMode(person: HomeBillingPersonGetResultV1): SetPlanMode {
  if (homeBillingCancelTargets(person).includes('polar')) {
    return { kind: 'polar', payer: person.providerPlans.find((plan) => plan.source === 'polar') ?? null };
  }
  const store = person.providerPlans.find((plan) =>
    isStoreBillingSource(plan.source),
  );
  if (store)
    return {
      kind: 'store',
      store: homeBillingSourceLabel(store.source) ?? store.source,
      storePlanId: store.planId,
    };
  if (
    isStoreBillingSource(person.effective.source) &&
    person.effective.planId !== null
  ) {
    return {
      kind: 'store',
      store:
        homeBillingSourceLabel(person.effective.source) ??
        person.effective.source,
      storePlanId: person.effective.planId,
    };
  }
  return { kind: 'grant' };
}

type Ends =
  | Readonly<{ kind: 'none' }>
  | Readonly<{ kind: 'date'; nowMs: number; time: HappierLocalDateTimeDraft }>;

/**
 * Set plan (lab `abSheets-SP/SG/SA`): the plans this Home sells, what changes against what they're on, and, where
 * this app shows prices, what it costs them. A Polar payer changes now or at renewal; a non-payer is granted the
 * plan, with an optional end; an App Store or Google Play payer can only be granted a higher plan on top, and the
 * store keeps billing.
 */
export function HomeBillingSetPlanSheet(
  props: HomeBillingSheetProps & CustomModalInjectedProps,
) {
  const { subject, onClose, setChrome } = props;
  const { person } = subject;
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const gutter = useFlowSheetGutterPx();
  const locale = getAppFormattingLocale();
  const mode = React.useMemo(() => setPlanMode(person), [person]);
  const payer = mode.kind === 'polar' ? mode.payer : null;
  const renewsAt = payer?.renews ? payer.endsAt : null;
  const changesToMonthly = payer?.interval === 'year';
  const plans = React.useMemo(
    () => homeBillingPlanChoices(subject.plans, locale),
    [locale, subject.plans],
  );
  const currentPlanId = mode.kind === 'polar' ? payer?.planId ?? null : person.effective.planId;
  const currentPlan =
    plans.find((plan) => plan.id === currentPlanId) ??
    plans[0] ??
    null;
  const [planId, setPlanId] = React.useState<string | null>(null);
  const [chosenTiming, setWhen] = React.useState<'now' | 'renewal'>('now');
  const [ends, setEnds] = React.useState<Ends>({ kind: 'none' });
  const [note, setNote] = React.useState('');
  const [done, setDone] = React.useState<Readonly<{
    plan: string;
    recovery: boolean;
  }> | null>(null);
  const write = useHomeBillingWrite(subject, onClose);
  const target =
    plans.find((plan) => plan.id === planId && plan.id !== null) ?? null;
  // Polar changes the same plan from yearly to monthly at renewal.
  const atRenewalOnly = changesToMonthly && target?.id === currentPlanId;
  const when = atRenewalOnly ? 'renewal' : chosenTiming;
  const endsAt =
    ends.kind === 'date'
      ? resolveHappierFutureLocalDateTime(ends.time, ends.nowMs)
      : null;
  const endInPast = ends.kind === 'date' && endsAt === null;
  // "$0" where this app shows prices; without it the sheet names the change and draws no amounts.
  const noCharge = homeBillingNoCharge(subject.plans, locale);

  const primary = !target
    ? t('homeGovernance.billing.sheets.setPlanTitle')
    : mode.kind === 'polar'
      ? when === 'renewal'
        ? t('homeGovernance.billing.sheets.changeAtRenewal', {
            plan: planShortName(target.name),
          })
        : t('homeGovernance.billing.sheets.changeNow', {
            plan: planShortName(target.name),
          })
      : endsAt !== null
        ? t('homeGovernance.billing.sheets.grantPlanUntil', {
            plan: planShortName(target.name),
            date: formatHomeBillingDay(endsAt, locale),
          })
        : t('homeGovernance.billing.sheets.grantPlan', {
            plan: planShortName(target.name),
          });
  const status = !target
    ? t('homeGovernance.billing.sheets.choosePlan')
    : endInPast
      ? t('homeGovernance.billing.sheets.endInPast')
      : null;

  const submit = React.useCallback(async () => {
    if (!target?.id || endInPast) return;
    const targetPlanId = target.id;
    const value = await write.run<HomeBillingPlanSetResultV1>(async () => {
      const reviewedSource = payer
        ? billingPlanChangeSourceV1({ ...payer, subscriptionId: person.polarSubscriptionId })
        : undefined;
      if (mode.kind === 'polar' && !reviewedSource) {
        return { kind: 'failed', failure: { kind: 'conflict', retryable: false, code: 'home_billing_plan_changed' } };
      }
      return setHomeBillingPlan({
        scope: subject.scope,
        accountId: subject.accountId,
        planId: targetPlanId,
        ...(mode.kind === 'polar' ? { effectiveAt: when, reviewedSource } : { endsAt }),
        ...homeBillingReason(note),
      });
    });
    if (value)
      setDone({ plan: target.name, recovery: value.providerRecoveryNeeded });
  }, [
    endInPast,
    endsAt,
    mode.kind,
    note,
    payer,
    person.polarSubscriptionId,
    subject.accountId,
    subject.scope,
    target,
    when,
    write,
  ]);

  const subtitle = done
    ? done.recovery
      ? t('homeGovernance.billing.sheets.providerRecoveryNeeded')
      : undefined
    : mode.kind === 'polar'
      ? [t('homeGovernance.billing.sheets.setPlanPolar'), ...(changesToMonthly ? [t('homeGovernance.billing.sheets.changesToMonthly')] : [])].join(' ')
      : mode.kind === 'store'
        ? t('homeGovernance.billing.sheets.setPlanStore', { store: mode.store })
        : t('homeGovernance.billing.sheets.setPlanGrant');
  React.useEffect(() => {
    setChrome?.({
      kind: 'card',
      header: 'question',
      screenKey: done ? 'done' : 'choose',
      title: done
        ? t('homeGovernance.billing.sheets.planSetTitle', { plan: done.plan })
        : t('homeGovernance.billing.sheets.setPlanTitle'),
      ...(subtitle ? { subtitle } : {}),
      testID: 'home-billing-set-plan',
      scrollHost: 'bounded',
      phonePresentation: 'sheet',
      dimensions: { size: 'md' },
      footer: (
        <HomeBillingSheetFooter
          done={done !== null}
          busy={write.busy}
          primary={primary}
          status={status}
          onPrimary={() => {
            void submit();
          }}
          onClose={onClose}
        />
      ),
    });
  }, [done, onClose, primary, setChrome, status, submit, subtitle, write.busy]);

  if (done) return <View testID="home-billing-set-plan-done" />;

  const storeRank =
    mode.kind === 'store'
      ? homeBillingPlanRank(mode.storePlanId, subject.plans)
      : -1;
  const options = plans.flatMap((plan) => {
    if (plan.id === null) return [];
    const current = plan.id === currentPlanId && !changesToMonthly;
    const lower =
      mode.kind === 'store' &&
      homeBillingPlanRank(plan.id, subject.plans) <= storeRank;
    const priced = plan.price
      ? mode.kind === 'polar'
        ? t('homeGovernance.billing.sheets.perMonth', { price: plan.price })
        : t('homeGovernance.billing.sheets.worth', { price: plan.price })
      : undefined;
    const description =
      mode.kind === 'store' && plan.id === mode.storePlanId
        ? `${t('homeGovernance.billing.sheets.current')} · ${mode.store}`
        : lower
          ? t('homeGovernance.billing.sheets.lowerThanStore', {
              store: mode.kind === 'store' ? mode.store : '',
            })
          : current
            ? t('homeGovernance.billing.sheets.current')
            : undefined;
    return [
      {
        id: plan.id,
        title: plan.name,
        ...(description ? { description } : {}),
        ...(priced && !lower ? { trailing: priced } : {}),
        disabled: lower || (mode.kind === 'polar' && (current || !plan.monthlyAvailable)),
      },
    ];
  });
  const currentPrice = homeBillingPayerPrice(payer, subject.plans, locale)
    ?? (changesToMonthly ? null : currentPlan?.price ?? noCharge);
  // A grant always says when it ends, and what it is worth where prices show.
  const prices =
    !target || !currentPlan
      ? null
      : mode.kind !== 'polar'
        ? ({ kind: 'grant', target, noCharge } as const)
        : target.price !== null && noCharge !== null
          ? ({
              kind: 'polar',
              target,
              price: target.price,
              current: currentPlan.name,
              currentPrice,
            } as const)
          : null;
  return (
    <HomeBillingSheetBody gutter={gutter} testID="home-billing-set-plan-body">
      <HomeBillingSheetWho subject={subject} />
      <HappierField
        label={t('homeGovernance.billing.sheets.planLabel')}
        theme={pluginTheme}
      >
        <HappierRadioChoiceList<string>
          presentation="rows"
          theme={pluginTheme}
          accessibilityLabel={t('homeGovernance.billing.sheets.planLabel')}
          testIDPrefix="home-billing-set-plan-plan"
          value={planId}
          disabled={write.busy}
          onChange={setPlanId}
          options={options}
        />
      </HappierField>
      {mode.kind === 'polar' ? (
        <HappierField
          label={t('homeGovernance.billing.sheets.whenLabel')}
          theme={pluginTheme}
        >
          <SegmentedTabBar<'now' | 'renewal'>
            role="radiogroup"
            accessibilityLabel={t('homeGovernance.billing.sheets.whenLabel')}
            testIDPrefix="home-billing-set-plan-when"
            labelSize="field"
            disabled={write.busy || atRenewalOnly}
            activeTabId={when}
            onSelectTab={setWhen}
            tabs={[
              { id: 'now', label: t('homeGovernance.billing.sheets.now') },
              {
                id: 'renewal',
                label:
                  renewsAt === null
                    ? t('homeGovernance.billing.sheets.atRenewal')
                    : t('homeGovernance.billing.sheets.atRenewalOn', {
                        date: formatHomeBillingDay(renewsAt, locale),
                      }),
              },
            ]}
          />
        </HappierField>
      ) : (
        <HappierField
          label={t('homeGovernance.billing.sheets.endsLabel')}
          theme={pluginTheme}
        >
          <View style={styles.ends}>
            <SegmentedTabBar<'none' | 'date'>
              role="radiogroup"
              accessibilityLabel={t('homeGovernance.billing.sheets.endsLabel')}
              testIDPrefix="home-billing-set-plan-ends"
              labelSize="field"
              disabled={write.busy}
              activeTabId={ends.kind}
              onSelectTab={(kind) => {
                if (kind === 'none') return setEnds({ kind: 'none' });
                const nowMs = Date.now();
                setEnds({
                  kind: 'date',
                  nowMs,
                  time: toHappierLocalDateTimeDraft(
                    new Date(nowMs + GRANT_END_START_MS),
                  ),
                });
              }}
              tabs={[
                {
                  id: 'none',
                  label: t('homeGovernance.billing.sheets.noEndDate'),
                },
                {
                  id: 'date',
                  label: t('homeGovernance.billing.sheets.onDate'),
                },
              ]}
            />
            {ends.kind === 'date' ? (
              <LocalDateTimeEditor
                nowMs={ends.nowMs}
                value={ends.time}
                onChange={(time) => setEnds({ ...ends, time })}
                testIDPrefix="home-billing-set-plan-end"
                labels={{
                  date: t('homeGovernance.billing.sheets.endDate'),
                  time: t('homeGovernance.billing.sheets.endTime'),
                  pastInstant: t('homeGovernance.billing.sheets.endInPast'),
                }}
              />
            ) : null}
          </View>
        </HappierField>
      )}
      {target && currentPlan ? (
        <HomeBillingPlanChanges
          from={currentPlan}
          to={target}
          toColumn={t('planSurface.withColumn', {
            plan: planShortName(target.name),
          })}
          testID="home-billing-set-plan-changes"
        />
      ) : null}
      {prices ? (
        <HappierMetadata
          presentation="prices"
          theme={pluginTheme}
          testID="home-billing-set-plan-prices"
          entries={
            prices.kind === 'polar'
              ? [
                  {
                    label: prices.target.name,
                    value: prices.price,
                    unit: t('planSurface.perMonthShort'),
                    ...(prices.currentPrice !== null ? {
                      description: t(when === 'renewal'
                        ? 'homeGovernance.billing.sheets.replacesAtRenewal'
                        : 'homeGovernance.billing.sheets.replacesNow', {
                        plan: prices.current,
                        price: prices.currentPrice,
                      }),
                    } : {}),
                  },
                ]
              : [
                  ...(prices.noCharge
                    ? [
                        {
                          label: t('homeGovernance.billing.sheets.granted', {
                            plan: prices.target.name,
                          }),
                          value: prices.noCharge,
                          ...(prices.target.price
                            ? {
                                description: t(
                                  'homeGovernance.billing.sheets.grantWorth',
                                  { price: prices.target.price },
                                ),
                              }
                            : {}),
                        },
                      ]
                    : []),
                  {
                    label:
                      endsAt !== null
                        ? t('homeGovernance.billing.sheets.grantEndsOn', {
                            date: formatHomeBillingDay(endsAt, locale),
                          })
                        : t('homeGovernance.billing.sheets.grantNoEnd'),
                    value: '',
                    description: t(
                      'homeGovernance.billing.sheets.grantEndsBody',
                    ),
                  },
                ]
          }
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

export function showHomeBillingSetPlanSheet(
  props: HomeBillingSheetProps,
): void {
  showHomeBillingSheet(HomeBillingSetPlanSheet, props);
}

const styles = StyleSheet.create((theme) => ({
  ends: {
    gap: theme.space.s12,
  },
}));
