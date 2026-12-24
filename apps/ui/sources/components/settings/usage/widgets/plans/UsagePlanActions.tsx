import { USAGE_CALENDAR_EXPORT_ACTION_ID_V1 } from '@happier-dev/protocol/usage/usageActionIdsV1';
import { CONNECTED_SUBSCRIPTION_PRICE_SET_ACTION_ID_V1 } from '@happier-dev/protocol/connect/configurationActionIdsV1';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Typography } from '@/constants/Typography';
import { UsageFileResultSchema } from '@happier-dev/protocol/usage/usageExport';
import type { UsageCalendarExportInput } from '@happier-dev/protocol/usage/usageCalendarExport';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { NoticeLine } from '@/components/ui/lists/NoticeLine';
import { TechnicalDetailsDisclosure } from '@/components/ui/lists/TechnicalDetailsDisclosure';
import { Text } from '@/components/ui/text/Text';
import { FieldItem } from '@/components/ui/forms/FieldItem';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { ProviderAccountSubscriptionMonthlyPriceV1Schema, type ProviderAccountSubscriptionMonthlyPriceV1 } from '@happier-dev/protocol/connect/accountSubscription';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { alertActionExecutionFailure } from '@/sync/ops/actions/alertActionExecutionFailure';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { UsagePlanDisclosure } from './UsagePlanParts';
import { t } from '@/text';
import { exportUsageTextDocument } from '../../usageExportFile';
import { isActionApprovalDeclinedErrorCode, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { useUsageSelectorMachineId } from './useUsagePlans';
import { useProjectedConnectedServicesRegistry } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import type { UsagePlanAccount } from './usagePlansModel';

type OwnedPlanAccount = UsagePlanAccount & { source: NonNullable<UsagePlanAccount['source']> };

/** A write's outcome line: a failure is announced; a waiting approval says it is waiting. */
function PlanNotice(props: Readonly<{ kind: 'error' | 'pending'; message: string; testID: string; failure?: ActionExecuteFailure | null }>) {
  const { theme } = useUnistyles();
  const failure = props.failure ? presentActionExecutionFailure(props.failure, props.message) : null;
  const line = <NoticeLine testID={props.testID} iconName={props.kind === 'error' ? 'warning' : 'info'}
    iconColor={props.kind === 'error' ? theme.colors.state.danger.foreground : theme.colors.text.secondary} title={failure?.reason ?? props.message} />;
  if (props.kind === 'pending') return line;
  return <>
    <View accessibilityRole="alert">{line}</View>
    {failure && failure.technicalDetails.length > 0 ? <TechnicalDetailsDisclosure title={t('approvals.technicalDetails')}
      testID={`${props.testID}.technicalDetails`} lines={failure.technicalDetails} /> : null}
  </>;
}

/** Save is an explicit local operation after the same authorized, selected-fact Action read. */
export function UsageCalendarExportButton(props: Readonly<{ input: UsageCalendarExportInput; serverId: string; testID: string }>) {
  const [state, setState] = React.useState<'idle' | 'pending' | 'failed' | 'saved'>('idle');
  const pending = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => { pending.current?.abort(); }, []);
  const { execute, isCurrent } = useMountedActionExecution(props.serverId);
  const save = async () => {
    if (!isCurrent()) { setState('failed'); return; }
    setState('pending');
    const controller = new AbortController();
    pending.current?.abort();
    pending.current = controller;
    const current = () => !controller.signal.aborted && isCurrent();
    try {
      const result = await execute(USAGE_CALENDAR_EXPORT_ACTION_ID_V1, props.input, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (!isCurrent()) { setState('idle'); return; }
      if (!result.ok) {
        setState('idle');
        if (!isActionApprovalDeclinedErrorCode(result.errorCode)) {
          alertActionExecutionFailure(result, { fallbackMessage: t('usage.board.plans.calendarFailed') });
        }
        return;
      }
      const file = UsageFileResultSchema.safeParse(result.result);
      if (!file.success || file.data.mediaType !== 'text/calendar') { setState('failed'); return; }
      const saved = await exportUsageTextDocument({ content: new TextDecoder().decode(decodeBase64(file.data.base64)),
        fileName: file.data.fileName, mimeType: file.data.mediaType, isCurrent: current });
      if (current()) setState(saved ? 'saved' : 'failed');
    } catch { if (current()) setState('failed'); }
    finally { if (pending.current === controller) pending.current = null; }
  };
  return <View>
    {/* A quiet link under the resets it saves (lab ureset): the card's figures stay the heaviest thing in it. */}
    <View style={priceStyles.exportLink}>
      <TextLinkButton testID={props.testID} label={t('usage.board.plans.calendarExport')}
        disabled={state === 'pending'} onPress={() => { void save(); }} />
    </View>
    {state === 'failed' ? <PlanNotice kind="error" testID={`${props.testID}.failed`} message={t('usage.board.plans.calendarFailed')} /> : null}
    {state === 'saved' ? <Text style={priceStyles.note}>{t('usage.board.plans.calendarSaved')}</Text> : null}
  </View>;
}

/** No browser destination is derived here: the admitted Connected Account descriptor owns it. */
export function UsageBillingButton(props: Readonly<{ account: OwnedPlanAccount; serverId: string; testID: string }>) {
  const machineId = useUsageSelectorMachineId();
  const registry = useProjectedConnectedServicesRegistry();
  const destinationKnown = registry.entries.some(entry => entry.service?.pluginId === props.account.service.pluginId
    && entry.service.localId === props.account.service.localId && entry.projectionStatus === 'ready' && entry.projectedDescriptor?.billingUrl);
  const [state, setState] = React.useState<'idle' | 'pending' | 'failed'>('idle');
  const pending = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => { pending.current?.abort(); }, []);
  const { execute, isCurrent } = useMountedActionExecution(props.serverId);
  const open = async () => {
    if (!machineId || !destinationKnown || !isCurrent()) { setState('failed'); return; }
    setState('pending');
    const controller = new AbortController();
    pending.current?.abort();
    pending.current = controller;
    try {
      const result = await execute('connectedServices.billing.open', { account: props.account.source.ref, machineId },
        { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (!isCurrent()) { setState('idle'); return; }
      setState('idle');
      if (!result.ok && !isActionApprovalDeclinedErrorCode(result.errorCode)) {
        alertActionExecutionFailure(result, { fallbackMessage: t('usage.board.plans.billingUnavailable') });
      }
    } catch { if (!controller.signal.aborted && isCurrent()) setState('failed'); }
    finally { if (pending.current === controller) pending.current = null; }
  };
  return <View style={priceStyles.billing}>
    <RoundButton size="small" display="secondary" testID={props.testID} title={t('usage.board.plans.billingOpen')}
      loading={state === 'pending'} disabled={!machineId || !destinationKnown || state === 'pending'} onPress={() => { void open(); }} />
    {!machineId || !destinationKnown || state === 'failed' ? <Text style={priceStyles.note}>{t('usage.board.plans.billingUnavailable')}</Text> : null}
  </View>;
}

export type UsagePlanActionState = 'idle' | 'pending' | 'approval' | 'failed';
type UsagePlanWriteActionId = 'session.pending.resetStart.set' | 'session.pending.resetStart.cancel' | typeof CONNECTED_SUBSCRIPTION_PRICE_SET_ACTION_ID_V1;

/**
 * One approval-gated Plans write through the mounted Action owner, under the Account lifetime it
 * binds: the same call for binding a pending start to a reset and for cancelling it. The owner
 * presents the approval and settles with its terminal result; until then the row waits and nothing
 * is applied locally.
 */
export function useUsagePlanAction(expectedServerId?: string): Readonly<{
  state: UsagePlanActionState;
  failureMessage: string | null;
  failure: ActionExecuteFailure | null;
  run(actionId: UsagePlanWriteActionId, input: unknown, onSettled: (result: unknown) => void): Promise<void>;
}> {
  const viewer = useActiveServerAccountScope();
  const scopeKey = JSON.stringify([viewer?.serverId ?? null, viewer?.accountId ?? null]);
  const [presentation, setPresentation] = React.useState<Readonly<{ scopeKey: string; state: UsagePlanActionState; failure?: ActionExecuteFailure }>>({ scopeKey, state: 'idle' });
  const pending = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => { pending.current?.abort(); }, []);
  const state = presentation.scopeKey === scopeKey ? presentation.state : 'idle';
  const onApprovalPending = React.useCallback(() => setPresentation({ scopeKey, state: 'approval' }), [scopeKey]);
  const { execute, isCurrent } = useMountedActionExecution(expectedServerId ?? viewer?.serverId ?? null,
    { onApprovalPending });
  const run = React.useCallback(async (actionId: UsagePlanWriteActionId, input: unknown, onSettled: (result: unknown) => void) => {
    const setState = (next: UsagePlanActionState, failure?: ActionExecuteFailure) => setPresentation({ scopeKey, state: next, failure });
    if (!isCurrent()) { setState('failed'); return; }
    setState('pending');
    const controller = new AbortController();
    pending.current?.abort();
    pending.current = controller;
    try {
      const result = await execute(actionId, input, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (!isCurrent()) { setState('idle'); return; }
      if (result.ok) { setState('idle'); onSettled(result.result); return; }
      setState('failed', result);
    } catch { if (!controller.signal.aborted && isCurrent()) setState('failed'); }
    finally { if (pending.current === controller) pending.current = null; }
  }, [execute, isCurrent, scopeKey]);
  const failure = state === 'failed' ? presentation.failure ?? null : null;
  const failureMessage = isActionApprovalDeclinedErrorCode(failure?.errorCode)
    ? t('usage.board.plans.approvalDeclined') : null;
  return { state, failure, failureMessage, run };
}

/** The entered price is personal metadata. Its Action owns Account-mode sealing and persistence. */
export function UsageSubscriptionPriceEditor(props: Readonly<{
  account: OwnedPlanAccount; serverId: string; testID: string; onSettled?(): void;
  enteredMonthlyPrice?: ProviderAccountSubscriptionMonthlyPriceV1 | null;
}>) {
  const viewer = useActiveServerAccountScope();
  const scopeKey = JSON.stringify([props.serverId, viewer?.accountId ?? null, props.account.key]);
  return <UsagePlanDisclosure title={t('usage.board.plans.monthlyPrice')} testID={props.testID}>
    <SubscriptionPriceFields key={scopeKey} {...props} />
  </UsagePlanDisclosure>;
}

function SubscriptionPriceFields(props: React.ComponentProps<typeof UsageSubscriptionPriceEditor>) {
  const entered = props.enteredMonthlyPrice === undefined ? props.account.subscription?.enteredMonthlyPrice : props.enteredMonthlyPrice;
  const [amount, setAmount] = React.useState(entered ? String(entered.amount) : '');
  const [currency, setCurrency] = React.useState(entered?.currency ?? '');
  useCurrentUiContextLocalCommands([
    { key: 'amount', title: t('usage.board.plans.monthlyPriceAmount'), invoke: value => {
      if (typeof value !== 'string') return false;
      setAmount(value);
    } },
    { key: 'currency', title: t('usage.board.plans.monthlyPriceCurrency'), invoke: value => {
      if (typeof value !== 'string') return false;
      setCurrency(value);
    } },
  ]);
  const { state, failure, failureMessage, run } = useUsagePlanAction(props.serverId);
  const viewer = useActiveServerAccountScope();
  const price = ProviderAccountSubscriptionMonthlyPriceV1Schema.safeParse({
    amount: amount.trim() ? Number(amount) : NaN, currency: currency.trim().toUpperCase(), enteredAtMs: Date.now(),
  });
  const available = viewer?.serverId === props.serverId && state !== 'pending' && state !== 'approval';
  // One line: amount, currency, then Save (and Clear). The fields keep a field's width, never the row's.
  return <View style={priceStyles.root}>
    <View style={priceStyles.line}>
      <FieldItem label={t('usage.board.plans.monthlyPriceAmount')} style={priceStyles.amount}>
        <FieldTextInput testID={`${props.testID}.amount`} value={amount} onChangeText={setAmount}
          accessibilityLabel={t('usage.board.plans.monthlyPriceAmount')} keyboardType="decimal-pad" inputMode="decimal" />
      </FieldItem>
      <FieldItem label={t('usage.board.plans.monthlyPriceCurrency')} style={priceStyles.currency}>
        <FieldTextInput testID={`${props.testID}.currency`} value={currency} onChangeText={setCurrency}
          accessibilityLabel={t('usage.board.plans.monthlyPriceCurrency')} autoCapitalize="characters" />
      </FieldItem>
      <View style={priceStyles.actions}>
        <RoundButton size="small" display="secondary" testID={`${props.testID}.save`} title={t('common.save')}
          disabled={!available || !price.success} loading={state === 'pending'} action={async () => {
            if (!price.success || !available) return;
            return run(CONNECTED_SUBSCRIPTION_PRICE_SET_ACTION_ID_V1, { account: props.account.source.ref,
              price: { amount: price.data.amount, currency: price.data.currency } }, () => props.onSettled?.());
          }} />
        {entered ? <RoundButton size="small" display="secondary" testID={`${props.testID}.clear`} title={t('usage.board.plans.monthlyPriceClear')}
          disabled={!available} action={() => run(CONNECTED_SUBSCRIPTION_PRICE_SET_ACTION_ID_V1,
            { account: props.account.source.ref, price: null }, () => { setAmount(''); setCurrency(''); props.onSettled?.(); })} /> : null}
      </View>
    </View>
    <Text style={priceStyles.note}>{t('usage.board.plans.monthlyPriceNote')}</Text>
    {state === 'failed' ? <PlanNotice kind="error" testID={`${props.testID}.failed`} message={failureMessage ?? t('common.saveError')}
      failure={failureMessage ? null : failure} /> : null}
    {state === 'approval' ? <PlanNotice kind="pending" testID={`${props.testID}.approval`} message={t('usage.board.plans.waitingApproval')} /> : null}
  </View>;
}

const priceStyles = StyleSheet.create((theme) => ({
  root: { gap: theme.space.s6 },
  // A small secondary button hugs its label at the leading edge; its reason sits beneath it.
  billing: { gap: theme.space.s6, alignItems: 'flex-start' },
  exportLink: { alignItems: 'flex-start' },
  line: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', gap: theme.space.s12 },
  amount: { width: 160 },
  currency: { width: 96 },
  actions: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, paddingBottom: theme.space.s2 },
  note: {  color: theme.colors.text.secondary, ...Typography.variant('meta') },
}));
