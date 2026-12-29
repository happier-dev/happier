import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  HappierField,
  HappierRadioChoiceList,
} from '@happier-dev/plugin-ui/presentation';

import {
  formatQuotaLastDay,
  metricCopy,
  toDisplayUnits,
} from '@/components/plans/planQuotaRows';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { ApiTokenRevealBody } from '@/components/settings/apiTokens/ApiTokenReveal';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import type { CustomModalInjectedProps } from '@/modal';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import {
  grantHomeBillingReset,
  issueHomeBillingResetToken,
} from '@/sync/ops/home/homeBillingOperations';
import { t } from '@/text';
import { getAppFormattingLocale, formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { randomUUID } from '@/platform/randomUUID';

import {
  formatHomeBillingDay,
} from '../../billing/homeBillingPresentation';
import {
  formatHomeBillingResetAmount,
  homeBillingMeterLabel,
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

const BILLING_RESET_NUMBER_OPTIONS: Intl.NumberFormatOptions = Object.freeze({
  maximumFractionDigits: 1,
});

type How = 'grant' | 'token';
type Done =
  | Readonly<{ kind: 'grant'; limit: string; expiresAt: number }>
  | Readonly<{ kind: 'token'; token: string; claimExpiresAt: number }>
  | Readonly<{ kind: 'redeemed' }>;

/**
 * Reset limits (lab `abSheets-RL`): one more full limit of one monthly allowance, on top of this period's. Applied now
 * it lasts until the period ends. For a personal allowance, the person can also claim a token when they
 * reach that limit. Only meters the period's quota limits are offered, each at one full limit.
 */
export function HomeBillingResetSheet(
  props: HomeBillingSheetProps & CustomModalInjectedProps,
) {
  const { subject, onClose, setChrome } = props;
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const gutter = useFlowSheetGutterPx();
  const reducedMotion = useReducedMotionPreference();
  const locale = getAppFormattingLocale();
  const quota = subject.person.quota;
  const meters = React.useMemo(
    () =>
      (quota?.meters ?? []).flatMap((meter) => {
        const amount = meter.baseLimit ?? meter.limit;
        return amount !== null && amount > 0 ? [{ meter, amount }] : [];
      }),
    [quota],
  );
  const [metric, setMetric] = React.useState<string | null>(
    meters[0]?.meter.metric ?? null,
  );
  const [preferredHow, setHow] = React.useState<How>('grant');
  const [note, setNote] = React.useState('');
  const [requestKey] = React.useState(randomUUID);
  const [done, setDone] = React.useState<Done | null>(null);
  const write = useHomeBillingWrite(subject, onClose);
  const chosen = meters.find((entry) => entry.meter.metric === metric) ?? null;
  const canGiveToken = chosen?.meter.ownerKind !== 'team';
  const how = canGiveToken ? preferredHow : 'grant';
  const periodEnd = quota ? formatQuotaLastDay(quota.expiresAt, locale) : '';
  const limit = chosen ? homeBillingMeterLabel(chosen.meter.metric) : '';

  const submit = React.useCallback(async () => {
    if (!chosen) return;
    const input = {
      scope: subject.scope,
      accountId: subject.accountId,
      meter: chosen.meter.metric,
      amount: chosen.amount,
      key: `${requestKey}:${how}:${chosen.meter.metric}`,
      ...homeBillingReason(note),
    };
    if (how === 'grant') {
      const value = await write.run(() => grantHomeBillingReset(input));
      if (value) setDone({ kind: 'grant', limit, expiresAt: value.expiresAt });
      return;
    }
    const value = await write.run(() => issueHomeBillingResetToken(input));
    if (!value) return;
    if ('token' in value) {
      setDone({ kind: 'token', token: value.token, claimExpiresAt: value.claimExpiresAt });
    } else {
      setDone({ kind: 'redeemed' });
    }
  }, [chosen, how, limit, note, requestKey, subject.accountId, subject.scope, write]);

  const primary =
    how === 'token'
      ? t('homeGovernance.billing.sheets.giveTokenAction')
      : t('homeGovernance.billing.sheets.resetUntil', {
          limit,
          date: periodEnd,
        });
  const status = chosen
    ? null
    : t('homeGovernance.billing.sheets.noResettable');
  let title = t('homeGovernance.billing.sheets.resetTitle');
  if (done?.kind === 'grant') title = t('homeGovernance.billing.sheets.resetDoneTitle', { limit: done.limit });
  if (done?.kind === 'token') title = t('homeGovernance.billing.sheets.tokenDoneTitle');
  if (done?.kind === 'redeemed') title = t('homeGovernance.billing.sheets.tokenRedeemedTitle');
  const subtitle =
    done?.kind === 'grant'
      ? t('homeGovernance.billing.sheets.resetDoneLine', {
          date: formatHomeBillingDay(done.expiresAt, locale),
        })
      : done
        ? undefined
        : t('homeGovernance.billing.sheets.resetLead');
  React.useEffect(() => {
    setChrome?.({
      kind: 'card',
      header: 'question',
      screenKey: done ? 'done' : 'choose',
      title,
      ...(subtitle ? { subtitle } : {}),
      testID: 'home-billing-reset',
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
  }, [
    done,
    onClose,
    primary,
    setChrome,
    status,
    submit,
    subtitle,
    title,
    write.busy,
  ]);

  if (done?.kind === 'token') {
    return (
      <View
        style={{ paddingHorizontal: gutter }}
        testID="home-billing-reset-token"
      >
        <ApiTokenRevealBody
          token={done.token}
          reducedMotion={reducedMotion}
          onCopied={() => {}}
          copy={{
            shownOnce: t('homeGovernance.billing.sheets.tokenDoneLine', {
              date: formatHomeBillingDay(done.claimExpiresAt, locale),
            }),
            copy: t('homeGovernance.billing.sheets.copyToken'),
          }}
        />
      </View>
    );
  }
  if (done) return <View testID="home-billing-reset-done" />;
  return (
    <HomeBillingSheetBody gutter={gutter} testID="home-billing-reset-body">
      <HomeBillingSheetWho subject={subject} />
      {meters.length === 0 ? (
        <SurfaceStateCard
          kind="empty"
          size="line"
          testID="home-billing-reset-none"
          title={t('homeGovernance.billing.sheets.noResettable')}
        />
      ) : (
        <HappierField
          label={t('homeGovernance.billing.sheets.limitLabel')}
          theme={pluginTheme}
        >
          <HappierRadioChoiceList<string>
            presentation="rows"
            theme={pluginTheme}
            accessibilityLabel={t('homeGovernance.billing.sheets.limitLabel')}
            testIDPrefix="home-billing-reset-meter"
            value={metric}
            disabled={write.busy}
            onChange={setMetric}
            options={meters.map(({ meter, amount }) => {
              const copy = metricCopy(meter.metric);
              const format = (value: number) =>
                formatWithCachedNumberFormatter(
                  toDisplayUnits(meter.metric, value),
                  locale,
                  BILLING_RESET_NUMBER_OPTIONS,
                );
              const used = format(meter.used);
              const of = meter.limit === null ? '' : format(meter.limit);
              return {
                id: meter.metric,
                title: copy.label,
                description: t('homeGovernance.billing.sheets.usedOf', {
                  used,
                  limit: of,
                }),
                trailing: formatHomeBillingResetAmount(
                  meter.metric,
                  amount,
                  locale,
                ),
              };
            })}
          />
        </HappierField>
      )}
      <Text
        variant="meta"
        style={styles.secondary}
        testID="home-billing-reset-capacity"
      >
        {t('homeGovernance.billing.sheets.capacityNote')}
      </Text>
      {chosen ? (
        <HappierField
          label={t('homeGovernance.billing.sheets.howLabel')}
          theme={pluginTheme}
        >
          <HappierRadioChoiceList<How>
            presentation="rows"
            theme={pluginTheme}
            accessibilityLabel={t('homeGovernance.billing.sheets.howLabel')}
            testIDPrefix="home-billing-reset-how"
            value={how}
            disabled={write.busy}
            onChange={setHow}
            options={[
              {
                id: 'grant',
                title: t('homeGovernance.billing.sheets.applyNow'),
                description: t('homeGovernance.billing.sheets.applyNowSub', {
                  date: periodEnd,
                }),
              },
              ...(canGiveToken ? [{
                id: 'token' as const,
                title: t('homeGovernance.billing.sheets.giveToken'),
                description: t('homeGovernance.billing.sheets.giveTokenSub'),
              }] : []),
            ]}
          />
        </HappierField>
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

export function showHomeBillingResetSheet(props: HomeBillingSheetProps): void {
  showHomeBillingSheet(HomeBillingResetSheet, props);
}

const styles = StyleSheet.create((theme) => ({
  secondary: {
    color: theme.colors.text.secondary,
  },
}));
