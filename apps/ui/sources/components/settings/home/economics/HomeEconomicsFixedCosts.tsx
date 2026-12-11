import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  HappierField,
  HappierFieldRow,
  HappierTextField,
} from '@happier-dev/plugin-ui/presentation';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { HomeEconomicsFixedCostsApplyInputV1 } from '@happier-dev/protocol/home/economics';

import { formatMinorAmount } from '@/components/plans/planSurfaceCopy';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import type { HomeAdministrationContext } from '@/components/settings/home/governance/homeAdministrationContext';
import { homeGovernanceFailureNotice } from '@/components/settings/home/governance/homeGovernanceLabels';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import { randomUUID } from '@/platform/randomUUID';
import {
  applyHomeEconomicsFixedCost,
  readHomeEconomicsFixedCosts,
} from '@/sync/ops/home/homeEconomicsOperations';
import { t } from '@/text';

import type { HomeEconomicsMonth } from './homeEconomicsStatement';

type FixedCostsRead = Awaited<ReturnType<typeof readHomeEconomicsFixedCosts>>;
type FixedCostEntry = Extract<
  FixedCostsRead,
  { kind: 'succeeded' }
>['value']['entries'][number];

/**
 * Fixed costs (C-COR-4): what ran this Home in the selected month outside metered services, entered by an owner.
 * Each entry is one row; a row opens its sheet to change or remove it. Operating profit on Overview counts them, so
 * every change reads that month's statement again.
 */
export function HomeEconomicsFixedCosts({
  context,
  month,
  onChanged,
}: Readonly<{
  context: HomeAdministrationContext;
  month: HomeEconomicsMonth;
  /** The month's statement reads again: its operating profit counts these costs. */
  onChanged: () => void;
}>) {
  const [read, setRead] = React.useState<Readonly<{
    monthKey: string;
    result: FixedCostsRead;
  }> | null>(null);
  const [attempt, setAttempt] = React.useState(0);
  const { scope } = context;
  React.useEffect(() => {
    const controller = new AbortController();
    void readHomeEconomicsFixedCosts(scope, month.key, controller.signal)
      // A read that ends without an answer is a failed read the person can retry; one abandoned by
      // leaving the tab or month is nobody's to show.
      .catch((): FixedCostsRead => ({
        kind: 'failed',
        failure: { kind: 'unreachable', retryable: true, code: null },
      }))
      .then((result) => {
        if (!controller.signal.aborted)
          setRead({ monthKey: month.key, result });
      });
    return () => controller.abort();
  }, [scope, month.key, attempt]);
  const reread = React.useCallback(
    () => setAttempt((previous) => previous + 1),
    [],
  );
  const changed = React.useCallback(() => {
    reread();
    onChanged();
  }, [onChanged, reread]);

  // A month read before keeps its rows while it reads again; another month waits for its own answer.
  const current = read?.monthKey === month.key ? read.result : null;
  const canEdit = context.mutationsAvailable && !context.approvalPending;
  const open = (entry: FixedCostEntry | null) =>
    showFixedCostSheet({ context, month, entry, onChanged: changed });
  const header = {
    title: t('homeGovernance.economics.fixedCosts'),
    description: t('homeGovernance.economics.fixedCostsMonthBody', {
      month: month.label,
    }),
  };

  if (!current) {
    return (
      <ItemGroup {...header}>
        <ItemLoadStateRows state={{ kind: 'loading' }} rows={2} />
      </ItemGroup>
    );
  }
  if (current.kind === 'failed') {
    const notice = homeGovernanceFailureNotice(current.failure, {
      effect: 'read',
    });
    return (
      <ItemGroup {...header}>
        <SurfaceStateCard
          testID="home-economics-fixed-costs-failed"
          kind={current.failure.kind === 'forbidden' ? 'denied' : 'error'}
          size="line"
          title={t('homeGovernance.economics.fixedCostsReadFailed', {
            month: month.label,
          })}
          reason={notice.body}
          action={{ label: t('homeGovernance.retry'), onPress: reread }}
        />
      </ItemGroup>
    );
  }
  const { entries } = current.value;
  return (
    <ItemGroup
      testID="home-economics-fixed-costs"
      {...header}
      actionLayout="trailing"
      action={
        <SectionActionButton
          testID="home-economics-fixed-cost-add"
          icon="plus"
          title={t('homeGovernance.economics.fixedCostAdd')}
          disabled={!canEdit}
          onPress={() => open(null)}
        />
      }
    >
      {entries.length === 0 ? (
        <Item
          testID="home-economics-fixed-costs-none"
          mode="info"
          showChevron={false}
          title={t('homeGovernance.economics.fixedCostsNone', {
            month: month.label,
          })}
        />
      ) : (
        entries.map((entry) => (
          <Item
            key={entry.id}
            testID={`home-economics-fixed-cost:${entry.id}`}
            title={entry.category}
            detail={formatMinorAmount(
              entry.amountCents,
              entry.currency,
              undefined,
              { exact: true },
            )}
            {...(canEdit
              ? { onPress: () => open(entry) }
              : { mode: 'info' as const, showChevron: false })}
          />
        ))
      )}
    </ItemGroup>
  );
}

type FixedCostSheetProps = Readonly<{
  context: HomeAdministrationContext;
  month: HomeEconomicsMonth;
  /** The entry being changed; none adds one. */
  entry: FixedCostEntry | null;
  onChanged: () => void;
}>;

function showFixedCostSheet(props: FixedCostSheetProps): void {
  Modal.show({
    component: FixedCostSheet,
    webPlacement: 'top',
    chrome: {
      kind: 'card',
      header: 'question',
      phonePresentation: 'sheet',
      scrollHost: 'bounded',
      dimensions: { size: 'md' },
    },
    props,
  });
}

/** "12.50" or "12,5" as cents; anything else is not an amount. */
function parseCents(text: string): number | null {
  const match = /^(\d+)(?:[.,](\d{1,2}))?$/.exec(text.trim());
  if (!match) return null;
  const cents =
    Number(match[1]) * 100 + Number((match[2] ?? '0').padEnd(2, '0'));
  return Number.isSafeInteger(cents) && cents <= 2_147_483_647 ? cents : null;
}

function centsText(cents: number): string {
  return cents % 100 === 0 ? String(cents / 100) : (cents / 100).toFixed(2);
}

function FixedCostSheet(props: FixedCostSheetProps & CustomModalInjectedProps) {
  const { context, month, entry, onChanged, onClose, setChrome } = props;
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const gutter = useFlowSheetGutterPx();
  // A new cost gets its id once, so a retry after a failure sets the same entry.
  const [id] = React.useState(() => entry?.id ?? randomUUID());
  const [name, setName] = React.useState(entry?.category ?? '');
  const [amount, setAmount] = React.useState(
    entry ? centsText(entry.amountCents) : '',
  );
  const [currency, setCurrency] = React.useState(entry?.currency ?? 'usd');
  const [busy, setBusy] = React.useState<'save' | 'remove' | null>(null);
  const [message, setMessage] = React.useState<string | null>(null);

  const cents = parseCents(amount);
  const code = currency.trim().toLowerCase();
  const category = name.trim();
  const valid =
    category.length > 0 &&
    category.length <= 191 &&
    cents !== null &&
    /^[a-z]{3}$/.test(code);

  const apply = React.useCallback(
    async (
      input: HomeEconomicsFixedCostsApplyInputV1,
      kind: 'save' | 'remove',
    ) => {
      if (busy) return;
      const lifetime = context.credentialLifetime;
      setBusy(kind);
      setMessage(null);
      try {
        const outcome = await applyHomeEconomicsFixedCost(context.scope, input);
        if (lifetime?.isCurrent() === false) return;
        if (outcome.kind === 'succeeded') {
          onChanged();
          onClose();
        } else if (outcome.kind === 'failed') {
          if (!isActionApprovalDeclinedErrorCode(outcome.failure.code)) {
            setMessage(
              homeGovernanceFailureNotice(outcome.failure, { effect: 'write' })
                .body,
            );
          }
        } else {
          context.refresh();
          onClose();
        }
      } catch {
        if (lifetime?.isCurrent() !== false)
          setMessage(t('homeGovernance.economics.fixedCostSaveFailed'));
      } finally {
        setBusy(null);
      }
    },
    [busy, context, onChanged, onClose],
  );

  const save = React.useCallback(() => {
    if (!valid || cents === null) return;
    void apply(
      {
        operation: 'set',
        entry: {
          id,
          monthKey: month.key,
          category,
          amountCents: cents,
          currency: code,
        },
      },
      'save',
    );
  }, [apply, category, cents, code, id, month.key, valid]);
  const remove = React.useCallback(() => {
    void apply({ operation: 'remove', id }, 'remove');
  }, [apply, id]);

  React.useEffect(() => {
    setChrome?.({
      kind: 'card',
      header: 'question',
      screenKey: 'edit',
      title: entry
        ? t('homeGovernance.economics.fixedCostEditTitle')
        : t('homeGovernance.economics.fixedCostAddTitle'),
      subtitle: month.label,
      testID: 'home-economics-fixed-cost-sheet',
      scrollHost: 'bounded',
      phonePresentation: 'sheet',
      dimensions: { size: 'md' },
      footer: (
        <ModalCardFooterActions
          cancel={{ onPress: onClose }}
          status={valid ? null : t('homeGovernance.economics.fixedCostInvalid')}
        >
          {entry ? (
            <RoundButton
              size="small"
              display="secondary"
              testID="home-economics-fixed-cost-remove"
              title={t('homeGovernance.economics.fixedCostRemove')}
              loading={busy === 'remove'}
              disabled={busy !== null}
              onPress={remove}
            />
          ) : null}
          <RoundButton
            size="small"
            testID="home-economics-fixed-cost-save"
            title={t('homeGovernance.economics.fixedCostSave')}
            loading={busy === 'save'}
            disabled={!valid || busy !== null}
            onPress={save}
          />
        </ModalCardFooterActions>
      ),
    });
  }, [busy, entry, month.label, onClose, remove, save, setChrome, valid]);

  return (
    <View testID="home-economics-fixed-cost-body" style={[styles.body, { paddingHorizontal: gutter }]}>
      <HappierField
        label={t('homeGovernance.economics.fixedCostName')}
        theme={pluginTheme}
      >
        <HappierTextField
          label={t('homeGovernance.economics.fixedCostName')}
          value={name}
          theme={pluginTheme}
          placeholder={t('homeGovernance.economics.fixedCostNamePlaceholder')}
          disabled={busy !== null}
          testID="home-economics-fixed-cost-name"
          onChangeText={setName}
        />
      </HappierField>
      <HappierFieldRow proportion="even">
        <HappierField
          label={t('homeGovernance.economics.fixedCostAmount')}
          theme={pluginTheme}
        >
          <HappierTextField
            label={t('homeGovernance.economics.fixedCostAmount')}
            value={amount}
            theme={pluginTheme}
            keyboardType="decimal-pad"
            placeholder="0.00"
            disabled={busy !== null}
            testID="home-economics-fixed-cost-amount"
            onChangeText={setAmount}
          />
        </HappierField>
        <HappierField
          label={t('homeGovernance.economics.fixedCostCurrency')}
          theme={pluginTheme}
        >
          <HappierTextField
            label={t('homeGovernance.economics.fixedCostCurrency')}
            value={currency}
            theme={pluginTheme}
            autoCapitalize="none"
            autoCorrect={false}
            disabled={busy !== null}
            testID="home-economics-fixed-cost-currency"
            onChangeText={setCurrency}
          />
        </HappierField>
      </HappierFieldRow>
      {message ? <SurfaceStateCard kind="error" size="line" testID="home-economics-fixed-cost-refusal" title={message} /> : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  body: {
    gap: theme.space.s20,
    paddingBottom: theme.space.s16,
  },
}));
