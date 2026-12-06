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
import type { HomeBillingPersonGetResultV1 } from '@happier-dev/protocol/home/governance';

import { PLAN_FACT_GLYPHS } from '@/components/plans/offer/PlanUpgradeSheet';
import {
  formatMinorAmount,
  planCompareRows,
  planShortName,
  type PlanLadderColumn,
} from '@/components/plans/planSurfaceCopy';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { LocalDateTimeEditor } from '@/components/ui/dateTime/LocalDateTimeEditor';
import { Icon } from '@/components/ui/icons/Icon';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import type { CustomModalInjectedProps } from '@/modal';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import { setHomeBillingPlan } from '@/sync/ops/home/homeBillingOperations';
import { getPreferredLanguage, t } from '@/text';

import {
  formatHomeBillingDay,
  homeBillingSourceLabel,
} from '../../billing/homeBillingPresentation';
import {
  type HomeBillingCatalogPlan,
  homeBillingCancelTarget,
  homeBillingCatalogPlans,
  homeBillingPlanRank,
  isStoreBillingSource,
} from './homeBillingPresentation';
import {
  HomeBillingNoteField,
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
  | Readonly<{ kind: 'polar'; renewsAt: number | null }>
  | Readonly<{ kind: 'store'; store: string; storePlanId: string }>
  | Readonly<{ kind: 'grant' }>;

function setPlanMode(person: HomeBillingPersonGetResultV1): SetPlanMode {
  if (homeBillingCancelTarget(person) === 'polar') {
    const polar = person.providerPlans.find((plan) => plan.source === 'polar');
    return { kind: 'polar', renewsAt: polar?.renews ? polar.endsAt : null };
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

function column(
  plan: HomeBillingCatalogPlan,
  current: boolean,
): PlanLadderColumn {
  return {
    id: plan.id ?? 'free',
    name: plan.name,
    price: plan.monthly,
    limits: plan.limits,
    current,
  };
}

/**
 * Set plan (lab `abSheets-SP/SG/SA`): the catalog's plans, what changes against what they're on, and what it costs
 * them. A Polar payer changes now or at renewal; a non-payer is granted the plan, with an optional end; an App Store
 * or Google Play payer can only be granted a higher plan on top, and the store keeps billing.
 */
export function HomeBillingSetPlanSheet(
  props: HomeBillingSheetProps & CustomModalInjectedProps,
) {
  const { subject, onClose, setChrome } = props;
  const { person } = subject;
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const gutter = useFlowSheetGutterPx();
  const locale = getPreferredLanguage();
  const mode = React.useMemo(() => setPlanMode(person), [person]);
  const plans = React.useMemo(() => homeBillingCatalogPlans(locale), [locale]);
  const currentPlan =
    plans.find((plan) => plan.id === person.effective.planId) ?? plans[0]!;
  const [planId, setPlanId] = React.useState<string | null>(null);
  const [when, setWhen] = React.useState<'now' | 'renewal'>('now');
  const [ends, setEnds] = React.useState<Ends>({ kind: 'none' });
  const [note, setNote] = React.useState('');
  const [done, setDone] = React.useState<Readonly<{
    plan: string;
    recovery: boolean;
  }> | null>(null);
  const write = useHomeBillingWrite(subject, onClose);
  const target =
    plans.find((plan) => plan.id === planId && plan.id !== null) ?? null;
  const endsAt =
    ends.kind === 'date'
      ? resolveHappierFutureLocalDateTime(ends.time, ends.nowMs)
      : null;
  const endInPast = ends.kind === 'date' && endsAt === null;
  const zero =
    currentPlan.monthly ?? plans.find((plan) => plan.monthly)?.monthly ?? null;
  const zeroPrice = zero ? formatMinorAmount(0, zero.currency, locale) : '';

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
    const value = await write.run(() =>
      setHomeBillingPlan({
        scope: subject.scope,
        accountId: subject.accountId,
        planId: target.id!,
        ...(mode.kind === 'polar' ? { effectiveAt: when } : { endsAt }),
        ...homeBillingReason(note),
      }),
    );
    if (value)
      setDone({ plan: target.name, recovery: value.providerRecoveryNeeded });
  }, [
    endInPast,
    endsAt,
    mode.kind,
    note,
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
      ? t('homeGovernance.billing.sheets.setPlanPolar')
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
    mode.kind === 'store' ? homeBillingPlanRank(mode.storePlanId) : -1;
  const options = plans.flatMap((plan) => {
    if (plan.id === null) return [];
    const current = plan.id === person.effective.planId;
    const lower =
      mode.kind === 'store' && homeBillingPlanRank(plan.id) <= storeRank;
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
        disabled: lower || (mode.kind === 'polar' && current),
      },
    ];
  });
  const rows = target
    ? planCompareRows([column(currentPlan, true), column(target, false)])
    : [];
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
          value={planId ?? undefined}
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
            disabled={write.busy}
            activeTabId={when}
            onSelectTab={setWhen}
            tabs={[
              { id: 'now', label: t('homeGovernance.billing.sheets.now') },
              {
                id: 'renewal',
                label:
                  mode.renewsAt === null
                    ? t('homeGovernance.billing.sheets.atRenewal')
                    : t('homeGovernance.billing.sheets.atRenewalOn', {
                        date: formatHomeBillingDay(mode.renewsAt, locale),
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
      {target ? (
        <View style={styles.block} testID="home-billing-set-plan-changes">
          <Text style={styles.blockTitle}>{t('planSurface.whatChanges')}</Text>
          <HappierMetadata
            presentation="compare"
            theme={pluginTheme}
            title={t('planSurface.whatChanges')}
            columns={[
              t('planSurface.nowColumn', {
                plan: planShortName(currentPlan.name),
              }),
              t('planSurface.withColumn', { plan: planShortName(target.name) }),
            ]}
            entries={rows.map((row) => ({
              label: row.key,
              value: row.value(currentPlan.limits),
              nextValue: row.value(target.limits),
              glyph: (
                <Icon
                  name={PLAN_FACT_GLYPHS[row.id]}
                  size={13}
                  color={theme.colors.text.secondary}
                />
              ),
              testID: `home-billing-set-plan-fact-${row.id}`,
            }))}
          />
        </View>
      ) : null}
      {target ? (
        <HappierMetadata
          presentation="prices"
          theme={pluginTheme}
          testID="home-billing-set-plan-prices"
          entries={
            mode.kind === 'polar'
              ? [
                  {
                    label: target.name,
                    value: target.price ?? '',
                    unit: t('planSurface.perMonthShort'),
                    description:
                      when === 'renewal'
                        ? t('homeGovernance.billing.sheets.replacesAtRenewal', {
                            plan: currentPlan.name,
                            price: currentPlan.price ?? zeroPrice,
                          })
                        : t('homeGovernance.billing.sheets.replacesNow', {
                            plan: currentPlan.name,
                            price: currentPlan.price ?? zeroPrice,
                          }),
                  },
                ]
              : [
                  {
                    label: t('homeGovernance.billing.sheets.granted', {
                      plan: target.name,
                    }),
                    value: zeroPrice,
                    ...(target.price
                      ? {
                          description: t(
                            'homeGovernance.billing.sheets.grantWorth',
                            { price: target.price },
                          ),
                        }
                      : {}),
                  },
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
  block: {
    gap: theme.space.s6,
  },
  blockTitle: {
    ...Typography.variant('label'),
    color: theme.colors.text.primary,
  },
}));
