import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import type { AccountPlanQuotaV1 } from '@happier-dev/protocol/plans/accountPlanV1';

import {
  buildQuotaBalanceRows,
  buildQuotaMonthRows,
  prepaidCreditFromDisplay,
  type PrepaidCreditMeter,
} from '@/components/plans/planQuotaRows';
import { FieldValueItem } from '@/components/ui/forms/FieldValueItem';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { Text } from '@/components/ui/text/Text';
import type { CustomModalInjectedProps } from '@/modal';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import { randomUUID } from '@/platform/randomUUID';
import { adjustHomeBillingCredits } from '@/sync/ops/home/homeBillingOperations';
import { getPreferredLanguage, t } from '@/text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';

import { formatHomeBillingCreditAmount } from './homeBillingPresentation';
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

const METERS: readonly PrepaidCreditMeter[] = [
  'voice_seconds',
  'sandbox_credits',
];
/** One press of a stepper: ten voice minutes, an hour of sandbox. */
const STEP: Readonly<Record<PrepaidCreditMeter, number>> = {
  voice_seconds: 10,
  sandbox_credits: 60,
};

function meterTitle(meter: PrepaidCreditMeter): string {
  return meter === 'voice_seconds'
    ? t('homeGovernance.billing.sheets.voiceMinutes')
    : t('homeGovernance.billing.sheets.sandboxMinutes');
}

const BILLING_CREDIT_NUMBER_OPTIONS: Intl.NumberFormatOptions = Object.freeze({
  maximumFractionDigits: 1,
});

function meterAmount(
  meter: PrepaidCreditMeter,
  count: number,
  locale: string,
): string {
  const words = formatWithCachedNumberFormatter(
    Math.abs(count),
    locale,
    BILLING_CREDIT_NUMBER_OPTIONS,
  );
  return meter === 'voice_seconds'
    ? t('homeGovernance.billing.sheets.voiceAmount', { count: words })
    : t('homeGovernance.billing.sheets.sandboxAmount', { count: words });
}

/**
 * Each stepper's number as it stands, from the rows Plan & usage draws from the same read: voice against this
 * month's included minutes ("38 of 60 min"), sandbox as the minutes left. A balance the read does not carry says nothing.
 */
function currentNumbers(
  quota: AccountPlanQuotaV1 | null,
  locale: ReturnType<typeof getPreferredLanguage>,
): Readonly<Partial<Record<PrepaidCreditMeter, string>>> {
  const rows = [
    ...buildQuotaMonthRows(quota, locale),
    ...buildQuotaBalanceRows(quota, locale),
  ];
  const line = (id: string) => {
    const row = rows.find((candidate) => candidate.id === id);
    return row?.value ? `${row.value}${row.tail}` : undefined;
  };
  return {
    voice_seconds: line('voice_seconds'),
    sandbox_credits: line('sandboxMinutes'),
  };
}

function draftCount(text: string): number {
  const value = Number(text);
  return Number.isFinite(value) ? value : 0;
}

/**
 * Adjust credits (lab `abSheets-CR`): adds to or takes from a person's prepaid Voice and Sandbox balances, each with
 * its stepper. Each correction carries a key made once when the sheet opens, so a retry after a failure lands once.
 */
export function HomeBillingCreditsSheet(
  props: HomeBillingSheetProps & CustomModalInjectedProps,
) {
  const { subject, onClose, setChrome } = props;
  const gutter = useFlowSheetGutterPx();
  const locale = getPreferredLanguage();
  const [keys] = React.useState<Readonly<Record<PrepaidCreditMeter, string>>>(
    () => ({
      voice_seconds: randomUUID(),
      sandbox_credits: randomUUID(),
    }),
  );
  const [drafts, setDrafts] = React.useState<
    Readonly<Record<PrepaidCreditMeter, string>>
  >({ voice_seconds: '0', sandbox_credits: '0' });
  const [balances, setBalances] = React.useState<
    Readonly<Partial<Record<PrepaidCreditMeter, number>>>
  >({});
  const [note, setNote] = React.useState('');
  const write = useHomeBillingWrite(subject, onClose);
  const current = React.useMemo(
    () => currentNumbers(subject.person.quota, locale),
    [locale, subject.person.quota],
  );
  const changes = METERS.flatMap((meter) => {
    const count = draftCount(drafts[meter]);
    const amount = prepaidCreditFromDisplay(meter, count);
    return amount === 0 ? [] : [{ meter, count, amount }];
  });
  const pending = changes.filter(
    (change) => balances[change.meter] === undefined,
  );
  const done = changes.length > 0 && pending.length === 0;

  const submit = React.useCallback(async () => {
    for (const change of pending) {
      const value = await write.run(() =>
        adjustHomeBillingCredits({
          scope: subject.scope,
          accountId: subject.accountId,
          meter: change.meter,
          amount: change.amount,
          key: keys[change.meter],
          ...homeBillingReason(note),
        }),
      );
      if (!value) return;
      setBalances((current) => ({ ...current, [change.meter]: value.balance }));
    }
  }, [keys, note, pending, subject.accountId, subject.scope, write]);

  const single = changes.length === 1 ? changes[0]! : null;
  const primary = single
    ? single.count > 0
      ? t('homeGovernance.billing.sheets.addCredits', {
          amount: meterAmount(single.meter, single.count, locale),
        })
      : t('homeGovernance.billing.sheets.removeCredits', {
          amount: meterAmount(single.meter, single.count, locale),
        })
    : t('homeGovernance.billing.sheets.applyCredits');
  const status =
    changes.length === 0
      ? t('homeGovernance.billing.sheets.chooseAmount')
      : null;
  React.useEffect(() => {
    setChrome?.({
      kind: 'card',
      header: 'question',
      screenKey: done ? 'done' : 'choose',
      title: done
        ? t('homeGovernance.billing.sheets.creditsDoneTitle')
        : t('homeGovernance.billing.sheets.creditsTitle'),
      ...(done
        ? {}
        : { subtitle: t('homeGovernance.billing.sheets.creditsLead') }),
      testID: 'home-billing-credits',
      scrollHost: 'bounded',
      phonePresentation: 'sheet',
      dimensions: { size: 'md' },
      footer: (
        <HomeBillingSheetFooter
          done={done}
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
  }, [done, onClose, primary, setChrome, status, submit, write.busy]);

  if (done) {
    return (
      <View
        style={[styles.result, { paddingHorizontal: gutter }]}
        testID="home-billing-credits-done"
      >
        {changes.map((change) => (
          <Text
            key={change.meter}
            variant="body"
            style={styles.resultLine}
            testID={`home-billing-credits-balance:${change.meter}`}
          >
            {t('homeGovernance.billing.sheets.balanceNow', {
              what: meterTitle(change.meter),
              balance: formatHomeBillingCreditAmount(
                change.meter,
                balances[change.meter] ?? 0,
                locale,
              ),
            })}
          </Text>
        ))}
      </View>
    );
  }
  return (
    <HomeBillingSheetBody gutter={gutter} testID="home-billing-credits-body">
      <HomeBillingSheetWho subject={subject} />
      {/* The sheet's gutter is the edge: the meters' card adds no second page inset. */}
      <ListPresentationProvider value="page" pageInsets="contained">
        <ItemGroup header="none" constrainToContentWidth={false}>
          {METERS.map((meter) => (
            <FieldValueItem
              key={meter}
              testID={`home-billing-credits-row:${meter}`}
              fieldTestID={`home-billing-credits:${meter}`}
              title={meterTitle(meter)}
              {...(current[meter] ? { subtitle: current[meter] } : {})}
              kind="decimal"
              signed
              value={drafts[meter]}
              stepper={{ step: STEP[meter] }}
              compactStepper
              disabled={write.busy || balances[meter] !== undefined}
              onDraftChange={(text) =>
                setDrafts((current) => ({ ...current, [meter]: text }))
              }
              onCommit={(text) => {
                setDrafts((current) => ({ ...current, [meter]: text }));
                return text;
              }}
            />
          ))}
        </ItemGroup>
      </ListPresentationProvider>
      <HomeBillingNoteField
        value={note}
        onChange={setNote}
        disabled={write.busy}
      />
      <HomeBillingSheetMessage message={write.message} />
    </HomeBillingSheetBody>
  );
}

export function showHomeBillingCreditsSheet(
  props: HomeBillingSheetProps,
): void {
  showHomeBillingSheet(HomeBillingCreditsSheet, props);
}

const styles = StyleSheet.create((theme) => ({
  result: {
    gap: theme.space.s8,
    paddingBottom: theme.space.s16,
  },
  resultLine: {
    color: theme.colors.text.primary,
  },
}));
