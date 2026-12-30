import * as React from 'react';
import {
  ActivityIndicator,
  View,
} from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { HappierMetadata } from '@happier-dev/plugin-ui/presentation';
import { BILLING_CHECKOUT_OPEN_ACTION_ID_V1, BILLING_REFRESH_ACTION_ID_V1 } from '@happier-dev/protocol/actions';
import { BillingCheckoutIdV1Schema, BillingRefreshResultV1Schema } from '@happier-dev/protocol/plans/accountPlanV1';
import { hostedVoicePackOfferIdV1 } from '@happier-dev/protocol/voice/hostedVoice';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { formatMinorAmount, formatPlanCheckoutActionError } from '@/components/plans/planSurfaceCopy';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Text } from '@/components/ui/text/Text';
import { VoiceMarkArt } from '@/components/voice/presence/VoiceMark';
import { Typography } from '@/constants/Typography';
import type { CustomModalInjectedProps } from '@/modal';
import { ModalCloseButton } from '@/modal/components/card/ModalCloseButton';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';
import { t } from '@/text';
import { useWindowWidthAtLeast } from '@/utils/platform/useViewportClass';

import {
  formatHappierVoiceDuration,
  formatHappierVoiceLastCall,
  formatHappierVoiceMonthPair,
  formatHappierVoicePackExpiry,
  formatHappierVoiceResetDate,
  happierVoiceMinutesLight,
  useHappierVoiceMinutes,
  useHappierVoicePlanName,
  type HappierVoiceMinutes,
} from './happierVoiceMinutes';

/** Stage beside the pane needs the lab's 780 pt dialog; narrower windows stack the stage over the pane. */
const SPLIT_MIN_WINDOW_PX = 760;
const SHEET_WIDTH_PX = 780;

type CheckoutProgress =
  | { screen: 'pending'; id: string; checked: boolean }
  | { screen: 'added'; minutes: number };

export type HappierVoiceMinutesSheetProps = CustomModalInjectedProps &
  Readonly<{
    account: ActiveServerAccountScopeLifetime;
    /** From a stopped conversation: the result's action picks it up again. */
    onResume?: () => void;
  }>;

/**
 * The stage displays the current Account balance. The result pane displays the minutes credited by this checkout.
 */
export function HappierVoiceMinutesSheet(props: HappierVoiceMinutesSheetProps) {
  const { account } = props;
  const split = useWindowWidthAtLeast(SPLIT_MIN_WINDOW_PX);
  const minutes = useHappierVoiceMinutes(account.isCurrent());
  const planName = useHappierVoicePlanName();
  const [checkout, setCheckout] = React.useState<CheckoutProgress | null>(null);
  const [selectedPackMinutes, setSelectedPackMinutes] = React.useState<number | null>(null);
  const offer = minutes?.canPurchaseTopUp
    ? minutes.packOffers.find((candidate) => candidate.minutes === selectedPackMinutes) ?? minutes.packOffers[0] ?? null
    : null;
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const screen = checkout?.screen ?? 'add';
  const added = checkout?.screen === 'added' ? checkout.minutes : null;

  const chrome = React.useMemo(
    () => ({
      kind: 'card' as const,
      header: 'none' as const,
      title:
        screen === 'added' && added !== null
          ? t('settingsVoice.pages.minutes.addedTitle', { minutes: added })
          : screen === 'pending'
            ? t('settingsVoice.pages.minutes.pendingTitle')
            : t('settingsVoice.pages.minutes.addMinutes'),
      testID: 'voice-minutes-sheet',
      phonePresentation: 'sheet' as const,
      scrollHost: 'bounded' as const,
      screenKey: screen,
      bodyScroll: 'auto' as const,
      dimensions: {
        width: SHEET_WIDTH_PX,
        maxHeightRatio: 0.9,
        size: 'lg' as const,
      },
    }),
    [added, screen],
  );
  useModalCardChrome(props.setChrome, chrome);

  const pickPack = React.useCallback((value: string) => {
    setSelectedPackMinutes(Number(value));
  }, []);

  const pay = React.useCallback(async () => {
    if (!account.isCurrent() || !offer) return;
    setBusy(true);
    setError(null);
    try {
      const result = await scopedHomeActionExecutor(account.scope).confirmed(
        BILLING_CHECKOUT_OPEN_ACTION_ID_V1,
        { offerId: hostedVoicePackOfferIdV1(offer.minutes), interval: 'once' },
        { surface: 'ui' },
      );
      if (!account.isCurrent()) return;
      if (!result.ok) {
        setError(formatPlanCheckoutActionError(result.errorCode));
        return;
      }
      const output = result.result;
      const id = BillingCheckoutIdV1Schema.safeParse(
        output && typeof output === 'object' && 'checkoutId' in output ? output.checkoutId : undefined,
      );
      if (!id.success) {
        setError(t('planSurface.checkoutUnavailable'));
        return;
      }
      setCheckout({ screen: 'pending', id: id.data, checked: false });
    } catch {
      if (account.isCurrent()) setError(t('planSurface.checkoutOpenFailed'));
    } finally {
      setBusy(false);
    }
  }, [account, offer]);

  const checkAgain = React.useCallback(async () => {
    if (!account.isCurrent() || checkout?.screen !== 'pending') return;
    setBusy(true);
    setError(null);
    try {
      const result = await scopedHomeActionExecutor(account.scope)(
        BILLING_REFRESH_ACTION_ID_V1, { checkoutId: checkout.id, includeVoiceBalance: true }, { surface: 'ui' },
      );
      if (!account.isCurrent()) return;
      if (!result.ok) {
        setError(t('planSurface.checkFailed'));
        return;
      }
      const { checkoutReceipt } = BillingRefreshResultV1Schema.parse(result.result);
      if (checkoutReceipt?.status === 'pending') {
        setCheckout({ ...checkout, checked: true });
      } else if (checkoutReceipt?.status === 'settled' && checkoutReceipt.purchasedMinutes !== undefined) {
        setCheckout({ screen: 'added', minutes: checkoutReceipt.purchasedMinutes });
      } else if (checkoutReceipt?.status === 'refused') {
        if (checkoutReceipt.reason === 'checkout_failed') {
          setCheckout(null);
          setError(t('settingsVoice.pages.minutes.paymentFailed'));
        } else {
          setError(t('planSurface.checkoutUnavailable'));
        }
      } else {
        setError(t('planSurface.checkFailed'));
      }
    } catch {
      if (account.isCurrent()) setError(t('planSurface.checkFailed'));
    } finally {
      setBusy(false);
    }
  }, [account, checkout]);

  // The Home credits the pack while this sheet waits; the added seconds signal a receipt read.
  const packSeconds = minutes?.packRemainingSeconds ?? null;
  const seenPackSeconds = React.useRef(packSeconds);
  React.useEffect(() => {
    if (busy) return;
    const seen = seenPackSeconds.current;
    seenPackSeconds.current = packSeconds;
    if (seen !== null && packSeconds !== null && packSeconds > seen) void checkAgain();
  }, [busy, checkAgain, packSeconds]);

  const { onClose, onResume } = props;
  const finish = React.useCallback(() => {
    onClose();
    onResume?.();
  }, [onClose, onResume]);

  return (
    <HappierVoiceMinutesSheetBody
      screen={screen}
      added={added}
      minutes={minutes}
      planName={planName}
      split={split}
      packMinutes={offer?.minutes ?? null}
      busy={busy}
      error={error}
      checked={checkout?.screen === 'pending' && checkout.checked}
      resume={onResume !== undefined}
      onPickPack={pickPack}
      onPay={pay}
      onCheckAgain={checkAgain}
      onFinish={finish}
      onClose={onClose}
    />
  );
}

export type HappierVoiceMinutesScreen = 'add' | 'pending' | 'added';

/**
 * The sheet's drawing at given facts: the stage and the step's pane. The sheet above owns the state and the
 * reads; a design specimen mounts this with fixture minutes.
 */
export function HappierVoiceMinutesSheetBody(props: Readonly<{
  screen: HappierVoiceMinutesScreen;
  added: number | null;
  minutes: HappierVoiceMinutes | null;
  planName: string | null;
  split: boolean;
  packMinutes: number | null;
  busy: boolean;
  error: string | null;
  checked: boolean;
  resume: boolean;
  onPickPack: (value: string) => void;
  onPay: () => void;
  onCheckAgain: () => void;
  onFinish: () => void;
  onClose: () => void;
}>) {
  const { screen, added, minutes, planName, split } = props;
  const stepNumber = screen === 'add' ? 1 : screen === 'pending' ? 2 : 3;
  return (
    <View
      style={[styles.root, split ? styles.rootSplit : null]}
      testID={`voice-minutes-${screen}`}
    >
      <MinutesStage
        minutes={minutes}
        planName={planName}
        step={stepNumber}
        split={split}
      />
      <View style={[styles.pane, split ? styles.paneSplit : null]}>
        <View style={styles.paneHead}>
          <Text style={styles.title} accessibilityRole="header">
            {screen === 'added' && added !== null
              ? t('settingsVoice.pages.minutes.addedTitle', { minutes: added })
              : screen === 'pending'
                ? t('settingsVoice.pages.minutes.pendingTitle')
                : t('settingsVoice.pages.minutes.addMinutes')}
          </Text>
          <ModalCloseButton onPress={props.onClose} testID="voice-minutes-close" />
        </View>
        {screen === 'add' ? (
          <AddMinutesPane
            minutes={minutes}
            packMinutes={props.packMinutes}
            onPickPack={props.onPickPack}
            busy={props.busy}
            error={props.error}
            onPay={props.onPay}
            split={split}
          />
        ) : screen === 'pending' ? (
          <PendingPane
            busy={props.busy}
            error={props.error}
            checked={props.checked}
            onCheckAgain={props.onCheckAgain}
            split={split}
          />
        ) : (
          <AddedPane
            added={added}
            minutes={minutes}
            onFinish={props.onFinish}
            resume={props.resume}
            split={split}
          />
        )}
      </View>
    </View>
  );
}

/** "18 / 30 min": the month's minutes where the row or line already says what they are. */
function monthRatio(month: NonNullable<HappierVoiceMinutes['month']>): string {
  const { left, total } = formatHappierVoiceMonthPair(month);
  return `${left} / ${total}`;
}

function MinutesStage(
  props: Readonly<{
    minutes: HappierVoiceMinutes | null;
    planName: string | null;
    step: number;
    split: boolean;
  }>,
) {
  const { minutes } = props;
  const identity = [
    props.planName,
    minutes
      ? t('settingsVoice.pages.minutes.minLeft', {
          duration: formatHappierVoiceDuration(minutes.remainingSeconds),
        })
      : null,
  ]
    .filter((part): part is string => part !== null)
    .join(' · ');
  const tele = minutes
    ? [
        formatHappierVoiceDuration(minutes.remainingSeconds),
        minutes.month
          ? monthRatio(minutes.month)
          : null,
        Number.isFinite(minutes.resetsAtMs)
          ? t('settingsVoice.pages.minutes.resets', {
              date: formatHappierVoiceResetDate(minutes.resetsAtMs),
            })
          : null,
        formatHappierVoicePackExpiry(minutes.packNextExpiry),
      ]
        .filter((part): part is string => part !== null)
    : null;
  const lastCall = formatHappierVoiceLastCall(minutes);
  const out = minutes !== null && minutes.remainingSeconds === 0;
  return (
    <View
      style={[
        styles.stage,
        props.split ? styles.stageSplit : styles.stageStacked,
      ]}
      testID="voice-minutes-stage"
    >
      <View style={[styles.stageCaption, props.split ? null : styles.stageCaptionStacked]}>
        <Text style={styles.caption}>
          {t('settingsVoice.pages.dictation.hostedTitle')}
        </Text>
        <Text style={styles.caption}>
          {t('settingsVoice.pages.minutes.step', {
            step: props.step,
            total: 3,
          })}
        </Text>
      </View>
      <View style={props.split ? styles.planetSplit : styles.planetStacked}>
        <VoiceMarkArt
          pose="ready"
          size={props.split ? 208 : 88}
          light={happierVoiceMinutesLight(minutes)}
          still
        />
      </View>
      <View style={props.split ? styles.identitySplit : styles.identityStacked}>
        <Text style={styles.stageName}>
          {t('settingsVoice.pages.dictation.hostedTitle')}
        </Text>
        {identity ? <Text style={styles.stageFacts}>{identity}</Text> : null}
        {tele ? (
          <Text
            style={[
              styles.stageTele,
              props.split ? styles.stageTeleRule : null,
            ]}
          >
            <Text style={[styles.stageTeleLead, out ? styles.attention : null]}>{tele[0]}</Text>
            {tele.slice(1).map((part) => ` · ${part}`).join('')}
          </Text>
        ) : null}
        {lastCall ? <Text style={styles.fine} testID="voice-minutes-last-call">{lastCall}</Text> : null}
      </View>
    </View>
  );
}

function AddMinutesPane(
  props: Readonly<{
    minutes: HappierVoiceMinutes | null;
    packMinutes: number | null;
    onPickPack: (value: string) => void;
    busy: boolean;
    error: string | null;
    onPay: () => void;
    split: boolean;
  }>,
) {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const leftSeconds = props.minutes?.remainingSeconds ?? 0;
  const offer = props.minutes?.canPurchaseTopUp
    ? props.minutes.packOffers.find((candidate) => candidate.minutes === props.packMinutes) ?? null
    : null;
  return (
    <View style={styles.paneBody}>
      <Text style={styles.lede}>
        {offer
          ? t('settingsVoice.pages.minutes.sheetLede')
          : t('planSurface.checkoutUnavailable')}
      </Text>
      {offer && props.minutes ? (
        <>
          <View style={styles.column} testID="voice-minutes-pack">
            <View>
              <Text style={styles.columnTitle}>
                {t('settingsVoice.pages.minutes.packTitle')}
              </Text>
              <Text style={styles.columnPrice} testID="voice-minutes-price">
                {formatMinorAmount(offer.amountMinor, offer.currency)}
              </Text>
            </View>
            <SegmentedTabBar
              testIDPrefix="voice-minutes-pack-size"
              tabs={props.minutes.packOffers.map((candidate) => ({
                id: String(candidate.minutes),
                label: String(candidate.minutes),
              }))}
              activeTabId={String(offer.minutes)}
              onSelectTab={props.onPickPack}
              compact
              segmentSizing="content"
            />
            <HappierMetadata
              presentation="leaders"
              entries={[{
                label: t('settingsVoice.pages.minutes.perMinute'),
                value: formatMinorAmount(offer.amountMinor / offer.minutes, offer.currency),
                glyph: <Icon name="currency-dollar" size={14} color={theme.colors.text.secondary} />,
              }]}
              theme={pluginTheme}
              testID="voice-minutes-rate"
            />
            <Text style={styles.fine}>{t('settingsVoice.pages.minutes.packConnectionFine')}</Text>
          </View>
          <View style={[styles.recap, { borderColor: theme.colors.border.default }]}>
            <HappierMetadata
              presentation="leaders"
              entries={[
                {
                  label: t('settingsVoice.pages.minutes.leftNow'),
                  value: formatHappierVoiceDuration(leftSeconds),
                  glyph: <Icon name="waveform" size={14} color={theme.colors.text.secondary} />,
                },
                {
                  label: t('settingsVoice.pages.minutes.thisPack'),
                  value: t('settingsVoice.pages.minutes.plusMinutesValue', { minutes: offer.minutes }),
                  glyph: <Icon name="stack" size={14} color={theme.colors.text.secondary} />,
                },
              ]}
              total={{
                label: t('settingsVoice.pages.minutes.afterYouPay'),
                value: formatHappierVoiceDuration(leftSeconds + offer.minutes * 60),
              }}
              theme={pluginTheme}
              testID="voice-minutes-recap"
            />
          </View>
        </>
      ) : null}
      {props.error ? (
        <Text style={styles.error} testID="voice-minutes-error">
          {props.error}
        </Text>
      ) : null}
      {/* Nothing to buy: the lede says so, and the sheet only closes. */}
      {offer ? (
        <SheetFooter split={props.split} fine={t('settingsVoice.pages.minutes.packFine')}>
          <RoundButton
            testID="voice-minutes-pay"
            size="normal"
            title={t('settingsVoice.pages.minutes.pay', { amount: formatMinorAmount(offer.amountMinor, offer.currency) })}
            trailing={<Icon name="arrow-square-out" size={14} color={theme.colors.button.primary.tint} />}
            loading={props.busy}
            disabled={props.busy}
            onPress={props.onPay}
          />
        </SheetFooter>
      ) : null}
    </View>
  );
}

function PendingPane(
  props: Readonly<{
    busy: boolean;
    error: string | null;
    checked: boolean;
    onCheckAgain: () => void;
    split: boolean;
  }>,
) {
  const { theme } = useUnistyles();
  const steps = [
    {
      key: 'opened',
      label: t('settingsVoice.pages.minutes.stepCheckoutOpened'),
      state: 'done' as const,
    },
    {
      key: 'payment',
      label: t('settingsVoice.pages.minutes.stepPayment'),
      state: 'now' as const,
    },
    {
      key: 'added',
      label: t('settingsVoice.pages.minutes.stepMinutesAdded'),
      state: 'todo' as const,
    },
  ];
  return (
    <View style={styles.paneBody}>
      <Text style={styles.lede}>
        {t('settingsVoice.pages.minutes.pendingLede')}
      </Text>
      <View style={styles.steps}>
        {steps.map((item) => (
          <View key={item.key} style={styles.stepRow}>
            <View style={styles.stepMark}>
              {item.state === 'done' ? (
                <Icon
                  name="check-circle"
                  size={16}
                  color={theme.colors.text.primary}
                />
              ) : item.state === 'now' ? (
                <ActivityIndicator
                  size="small"
                  color={theme.colors.text.secondary}
                />
              ) : (
                <Icon
                  name="circle"
                  size={16}
                  color={theme.colors.text.tertiary}
                />
              )}
            </View>
            <Text
              style={[
                styles.stepLabel,
                item.state === 'todo' ? styles.stepLabelQuiet : null,
              ]}
            >
              {item.label}
            </Text>
            {item.state === 'now' ? (
              <Text style={styles.stepMeta}>
                {t('settingsVoice.pages.minutes.stepWaiting')}
              </Text>
            ) : null}
          </View>
        ))}
      </View>
      {props.error ? (
        <Text style={styles.error} testID="voice-minutes-error">
          {props.error}
        </Text>
      ) : props.checked ? (
        <Text style={styles.fine} testID="voice-minutes-not-yet">
          {t('settingsVoice.pages.minutes.notConfirmedYet')}
        </Text>
      ) : null}
      <SheetFooter split={props.split} fine={t('settingsVoice.pages.minutes.pendingFine')}>
        <RoundButton
          testID="voice-minutes-check-again"
          size="normal"
          display="secondary"
          title={t('planSurface.checkAgain')}
          loading={props.busy}
          disabled={props.busy}
          onPress={props.onCheckAgain}
        />
      </SheetFooter>
    </View>
  );
}

function AddedPane(
  props: Readonly<{
    added: number | null;
    minutes: HappierVoiceMinutes | null;
    onFinish: () => void;
    resume: boolean;
    split: boolean;
  }>,
) {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const minutes = props.minutes;
  const entries = minutes
    ? [
        {
          label: t('settingsVoice.pages.minutes.leftNow'),
          value: formatHappierVoiceDuration(minutes.remainingSeconds),
          glyph: (
            <Icon
              name="waveform"
              size={14}
              color={theme.colors.text.secondary}
            />
          ),
        },
        ...(minutes.month
          ? [
              {
                label: t('settingsVoice.pages.minutes.thisMonth'),
                value: monthRatio(minutes.month),
                glyph: (
                  <Icon
                    name="calendar"
                    size={14}
                    color={theme.colors.text.secondary}
                  />
                ),
              },
            ]
          : []),
        ...(props.added !== null
          ? [
              {
                label: t('settingsVoice.pages.minutes.thisPack'),
                value: t('settingsVoice.pages.minutes.minutesValue', {
                  minutes: props.added,
                }),
                glyph: (
                  <Icon
                    name="stack"
                    size={14}
                    color={theme.colors.text.secondary}
                  />
                ),
              },
            ]
          : []),
      ]
    : [];
  return (
    <View style={styles.paneBody}>
      <Text style={styles.lede}>
        {t('settingsVoice.pages.minutes.addedLede')}
      </Text>
      {entries.length > 0 ? (
        <View
          style={[styles.recap, { borderColor: theme.colors.border.default }]}
        >
          <HappierMetadata
            presentation="leaders"
            entries={entries}
            theme={pluginTheme}
            testID="voice-minutes-added-recap"
          />
        </View>
      ) : null}
      <SheetFooter split={props.split} fine={null}>
        <RoundButton
          testID="voice-minutes-finish"
          size="normal"
          title={
            props.resume
              ? t('voicePresence.resumeConversation')
              : t('planSurface.done')
          }
          onPress={props.onFinish}
        />
      </SheetFooter>
    </View>
  );
}

/**
 * The step's footer: a quiet note and its one action on one row beside the stage; on a phone the action spans
 * the sheet with the note under it, where the thumb reaches.
 */
function SheetFooter(props: Readonly<{ split: boolean; fine: string | null; children: React.ReactNode }>) {
  if (!props.split) {
    return (
      <View style={styles.footerStacked}>
        <View style={styles.footerAction}>{props.children}</View>
        {props.fine ? <Text style={[styles.fine, styles.fineCentered]}>{props.fine}</Text> : null}
      </View>
    );
  }
  return (
    <View style={[styles.footer, props.fine ? null : styles.footerEnd]}>
      {props.fine ? <Text style={styles.fine}>{props.fine}</Text> : null}
      {props.children}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  root: {
    flexDirection: 'column',
  },
  rootSplit: {
    flexDirection: 'row',
    minHeight: 500,
  },
  stage: {
    backgroundColor: theme.colors.surface.inset,
    paddingHorizontal: theme.space.s20,
    paddingVertical: theme.space.s20,
  },
  stageSplit: {
    width: 320,
    justifyContent: 'space-between',
  },
  stageStacked: {
    minHeight: 132,
  },
  stageCaptionStacked: {
    justifyContent: 'flex-start',
    gap: theme.space.s12,
  },
  stageCaption: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  caption: {
    ...Typography.variant('micro'),
    ...Typography.mono(),
    color: theme.colors.text.secondary,
  },
  planetSplit: {
    alignItems: 'center',
    justifyContent: 'center',
    flex: 1,
    paddingVertical: theme.space.s24,
  },
  planetStacked: {
    position: 'absolute',
    right: theme.space.s24,
    top: theme.space.s20,
  },
  identitySplit: {
    gap: theme.space.s4,
  },
  identityStacked: {
    gap: theme.space.s2,
    marginTop: theme.space.s16,
    paddingRight: 120,
  },
  stageName: {
    ...Typography.variant('heading'),
    color: theme.colors.text.primary,
  },
  stageFacts: {
    ...Typography.variant('meta'),
    ...Typography.mono(),
    color: theme.colors.text.secondary,
  },
  stageTele: {
    ...Typography.variant('meta'),
    ...Typography.mono(),
    color: theme.colors.text.secondary,
  },
  // A nested figure takes the app's own face unless it names one: keep it on its line's mono.
  stageTeleLead: {
    ...Typography.mono(),
    color: theme.colors.text.primary,
  },
  stageTeleRule: {
    marginTop: theme.space.s12,
    paddingTop: theme.space.s12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.default,
  },
  attention: {
    color: theme.colors.state.attention.foreground,
  },
  pane: {
    paddingHorizontal: theme.space.s20,
    paddingTop: theme.space.s20,
    paddingBottom: theme.space.s20,
    gap: theme.space.s4,
  },
  paneSplit: {
    flex: 1,
    paddingHorizontal: theme.space.s24,
  },
  paneHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.space.s12,
  },
  title: {
    ...Typography.variant('heading', 'semiBold'),
    color: theme.colors.text.primary,
    flexShrink: 1,
  },
  paneBody: {
    flex: 1,
    gap: theme.space.s16,
  },
  lede: {
    ...Typography.variant('body'),
    color: theme.colors.text.secondary,
  },
  column: {
    gap: theme.space.s8,
  },
  columnTitle: {
    ...Typography.variant('label', 'semiBold'),
    color: theme.colors.text.primary,
  },
  columnPrice: {
    ...Typography.variant('title', 'semiBold'),
    color: theme.colors.text.primary,
    fontVariant: ['tabular-nums'],
  },
  recap: {
    paddingVertical: theme.space.s8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  steps: {
    gap: theme.space.s10,
  },
  stepRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s10,
  },
  stepMark: {
    width: 18,
    alignItems: 'center',
  },
  stepLabel: {
    ...Typography.variant('body'),
    color: theme.colors.text.primary,
    flex: 1,
  },
  stepLabelQuiet: {
    color: theme.colors.text.tertiary,
  },
  stepMeta: {
    ...Typography.variant('meta'),
    ...Typography.mono(),
    color: theme.colors.text.secondary,
  },
  error: {
    ...Typography.variant('body'),
    color: theme.colors.state.danger.foreground,
  },
  footer: {
    marginTop: 'auto',
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.space.s12,
    paddingTop: theme.space.s8,
  },
  footerStacked: {
    marginTop: 'auto',
    gap: theme.space.s10,
    paddingTop: theme.space.s8,
  },
  footerAction: {
    alignSelf: 'stretch',
  },
  fineCentered: {
    textAlign: 'center',
  },
  footerEnd: {
    justifyContent: 'flex-end',
  },
  fine: {
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
    flexShrink: 1,
  },
}));
