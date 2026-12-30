import * as React from 'react';

import { planetLightForProgress } from '@happier-dev/brand/planet';
import { resolveAccountPlanStandingV1 } from '@happier-dev/protocol/plans/accountPlanV1';
import type { HostedVoiceBalance, HostedVoiceFundingSplit } from '@happier-dev/protocol/voice/hostedVoice';

import {
  useAccountPlan,
  type AccountPlanEntry,
} from '@/sync/domains/plans/accountPlanResource';
import {
  useHostedVoiceBalance,
  type HostedVoiceBalanceEntry,
} from '@/sync/domains/voice/hostedVoiceBalanceResource';
import { formatMinorAmount } from '@/components/plans/planSurfaceCopy';
import { t } from '@/text';
import { supportsHappierVoicePackCheckout } from '@/sync/domains/purchases/purchaseFlow';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';

/**
 * Happier Voice minutes as every surface reads them (the Voice status card, Dictation's Happier Voice row, the
 * minutes sheet and the live dock). It projects the balance owner's facts; it decides nothing the server decides
 * (status, configured pack offers). Checkout availability also reflects the supported client platform.
 *
 * `remainingSeconds` is everything spendable; pack seconds are part of it and are spent after the month's own.
 */
export type HappierVoiceMinutes = Readonly<{
  remainingSeconds: number;
  month: Readonly<{
    includedSeconds: number;
    remainingSeconds: number;
    fillFraction: number;
    meterWeight: number;
  }> | null;
  packRemainingSeconds: number;
  packMeterWeight: number;
  sessionLimitSeconds?: number;
  lastCallFundingSplit?: HostedVoiceFundingSplit;
  maxConcurrentSessions: number | undefined;
  status: HostedVoiceBalance['status'];
  depletionCause?: HostedVoiceBalance['depletionCause'];
  canPurchaseTopUp: boolean;
  packOffers: NonNullable<HostedVoiceBalance['packOffers']>;
  packNextExpiry: Readonly<{ atMs: number; seconds: number }> | null;
  resetsAtMs: number;
  /** Daybreak progress for the planet: any minutes keep a crescent, none is night (lab v12 `lightLook`). */
  lightProgress: number;
}>;

const NO_PACK_OFFERS: NonNullable<HostedVoiceBalance['packOffers']> = [];

export function projectHappierVoiceMinutes(
  balance: HostedVoiceBalance,
  lastCallFundingSplit?: HostedVoiceFundingSplit,
): HappierVoiceMinutes {
  const packSeconds = Math.min(
    balance.packRemainingSeconds,
    balance.remainingSeconds,
  );
  const includedSeconds = balance.monthlyIncludedSeconds;
  const monthlyRemainingSeconds = balance.remainingSeconds - packSeconds;
  const capacity = includedSeconds + packSeconds;
  // Keep even a short pack legible as a segment.
  const meterWeight = (seconds: number) => seconds > 0 ? Math.max(seconds, capacity * 0.1) : 0;
  const fraction =
    capacity > 0 ? Math.min(1, balance.remainingSeconds / capacity) : 0;
  return {
    remainingSeconds: balance.remainingSeconds,
    month: includedSeconds > 0 ? {
      includedSeconds,
      remainingSeconds: monthlyRemainingSeconds,
      fillFraction: monthlyRemainingSeconds / includedSeconds,
      meterWeight: meterWeight(includedSeconds),
    } : null,
    packRemainingSeconds: packSeconds,
    packMeterWeight: meterWeight(packSeconds),
    ...(balance.sessionLimitSeconds === undefined ? {} : { sessionLimitSeconds: balance.sessionLimitSeconds }),
    ...(lastCallFundingSplit === undefined ? {} : { lastCallFundingSplit }),
    maxConcurrentSessions: balance.maxConcurrentSessions,
    status: balance.status,
    ...(balance.depletionCause === undefined ? {} : { depletionCause: balance.depletionCause }),
    canPurchaseTopUp: balance.canPurchaseTopUp && supportsHappierVoicePackCheckout() && Boolean(balance.packOffers?.length),
    packOffers: balance.packOffers ?? NO_PACK_OFFERS,
    packNextExpiry: balance.packNextExpiry ? {
      atMs: Date.parse(balance.packNextExpiry.at),
      seconds: balance.packNextExpiry.amount,
    } : null,
    resetsAtMs: Date.parse(balance.resetsAt),
    lightProgress: balance.sessionLimitSeconds !== undefined ? 1 : fraction > 0 ? 0.18 + 0.82 * fraction : 0,
  };
}

/** The planet's light for a balance; a surface with no balance to show keeps full light. */
export function happierVoiceMinutesLight(
  minutes: HappierVoiceMinutes | null,
): readonly [number, number, number] {
  return planetLightForProgress(
    minutes ? minutes.lightProgress : 1,
  );
}

/** A short amount, date or phrase that never breaks across two lines. */
const unbroken = (text: string) => text.replace(/ /g, '\u00a0');
const isUnderOneMinute = (seconds: number) => seconds > 0 && seconds < 60;

/**
 * Whole minutes from one minute up ("29 min"), seconds below it ("30 s"), so an amount above zero never reads as 0.
 */
export function formatHappierVoiceDuration(seconds: number): string {
  return unbroken(isUnderOneMinute(seconds)
    ? t('settingsVoice.pages.minutes.secondsValue', { seconds })
    : t('settingsVoice.pages.minutes.minutesValue', { minutes: Math.floor(seconds / 60) }));
}

/** What is left of the month beside its grant: "18" of "30 min". The unit is said once unless the two differ ("30 s" of "30 min"). */
export function formatHappierVoiceMonthPair(
  month: NonNullable<HappierVoiceMinutes['month']>,
): Readonly<{ left: string; total: string }> {
  const { remainingSeconds, includedSeconds } = month;
  const left = remainingSeconds === 0 || isUnderOneMinute(includedSeconds)
    ? String(remainingSeconds)
    : isUnderOneMinute(remainingSeconds)
      ? formatHappierVoiceDuration(remainingSeconds)
      : String(Math.floor(remainingSeconds / 60));
  return { left, total: formatHappierVoiceDuration(includedSeconds) };
}

/** What a call used rounds up, as what is left rounds down, so the two add up to the month. */
const usedDuration = (seconds: number) => formatHappierVoiceDuration(seconds < 60 ? seconds : Math.ceil(seconds / 60) * 60);

/** "Last call: 3 min from this month · 2 min from a pack", naming only what was used; `null` when there is nothing to say. */
export function formatHappierVoiceLastCall(minutes: HappierVoiceMinutes | null): string | null {
  const split = minutes?.lastCallFundingSplit;
  if (!split) return null;
  const parts = [
    ...(split.monthlySeconds > 0
      ? [t('settingsVoice.pages.minutes.lastCallMonth', { duration: usedDuration(split.monthlySeconds) })]
      : []),
    ...(split.packSeconds > 0
      ? [t('settingsVoice.pages.minutes.lastCallPack', { duration: usedDuration(split.packSeconds) })]
      : []),
  ];
  return parts.length > 0 ? t('settingsVoice.pages.minutes.lastCall', { parts: parts.map(unbroken).join(' · ') }) : null;
}

/** "Jan 1": the day the month's minutes come back. */
export function formatHappierVoiceResetDate(epochMs: number): string {
  return unbroken(formatWithCachedDateTimeFormatter(epochMs, undefined, {
    day: 'numeric',
    month: 'short',
  }));
}

export function formatHappierVoicePackExpiry(expiry: HappierVoiceMinutes['packNextExpiry']): string | null {
  if (!expiry || !Number.isFinite(expiry.atMs)) return null;
  return t('settingsVoice.pages.minutes.packExpires', {
    date: formatWithCachedDateTimeFormatter(expiry.atMs, undefined, {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    }),
    duration: formatHappierVoiceDuration(expiry.seconds),
  });
}

/**
 * The button that opens the minutes sheet: the pack the sheet opens on and its price once nothing is left, so the
 * person knows what talking again costs; a plain Add minutes while minutes remain.
 */
export function happierVoiceAddMinutesLabel(minutes: HappierVoiceMinutes | null): string {
  const pack = minutes?.remainingSeconds === 0 ? minutes.packOffers[0] : undefined;
  return pack
    ? t('settingsVoice.pages.minutes.addPack', {
        minutes: pack.minutes,
        amount: formatMinorAmount(pack.amountMinor, pack.currency),
      })
    : t('settingsVoice.pages.minutes.addMinutes');
}

const selectBalanceEntry = (entry: HostedVoiceBalanceEntry) => entry;

/**
 * The balance read while `enabled` (the surface is presented): zero requests otherwise. A failed refresh keeps the
 * last-known minutes, so the surface never flips to "no minutes" on a network error.
 */
export function useHappierVoiceMinutes(
  enabled: boolean,
): HappierVoiceMinutes | null {
  const { data: balance, lastCallFundingSplit } = useHostedVoiceBalance(selectBalanceEntry, enabled);
  return React.useMemo(
    () => (balance ? projectHappierVoiceMinutes(balance, lastCallFundingSplit) : null),
    [balance, lastCallFundingSplit],
  );
}

/** `''` = a confirmed account with no current plan (Free); `null` = the plan is not known (never read, or the read failed). */
const selectPlanName = (entry: AccountPlanEntry): string | null => {
  if (!entry.data) return null;
  const standing = resolveAccountPlanStandingV1(entry.data.plan);
  return standing.state === 'current' ? standing.plan.name : '';
};
/** The plan's name for minute copy. Never "Free" after a failed read: an unknown plan is `null`. */
export function useHappierVoicePlanName(enabled = true): string | null {
  const name = useAccountPlan(selectPlanName, { enabled });
  return name === null ? null : name || t('planSurface.free');
}
