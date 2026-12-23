import * as React from 'react';

import { planetLightForProgress } from '@happier-dev/brand/planet';
import { resolveAccountPlanStandingV1 } from '@happier-dev/protocol/plans/accountPlanV1';
import type { HostedVoiceBalance } from '@happier-dev/protocol/voice/hostedVoice';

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
  leftMinutes: number;
  monthlyLeftMinutes: number;
  monthlyIncludedMinutes: number;
  packMinutes: number;
  sessionLimitMinutes?: number;
  maxConcurrentSessions: number | undefined;
  status: HostedVoiceBalance['status'];
  depletionCause?: HostedVoiceBalance['depletionCause'];
  canPurchaseTopUp: boolean;
  packOffers: NonNullable<HostedVoiceBalance['packOffers']>;
  packNextExpiry: Readonly<{ atMs: number; minutes: number }> | null;
  resetsAtMs: number;
  /** Daybreak progress for the planet: any minutes keep a crescent, none is night (lab v12 `lightLook`). */
  lightProgress: number;
}>;

/** A part minute still counts: 0 is shown only when nothing is left. */
const toMinutes = (seconds: number) => Math.ceil(seconds / 60);
const NO_PACK_OFFERS: NonNullable<HostedVoiceBalance['packOffers']> = [];

export function projectHappierVoiceMinutes(
  balance: HostedVoiceBalance,
): HappierVoiceMinutes {
  const packSeconds = Math.min(
    balance.packRemainingSeconds,
    balance.remainingSeconds,
  );
  const capacity = balance.monthlyIncludedSeconds + packSeconds;
  const fraction =
    capacity > 0 ? Math.min(1, balance.remainingSeconds / capacity) : 0;
  return {
    leftMinutes: toMinutes(balance.remainingSeconds),
    monthlyLeftMinutes: toMinutes(balance.remainingSeconds - packSeconds),
    monthlyIncludedMinutes: Math.floor(balance.monthlyIncludedSeconds / 60),
    packMinutes: toMinutes(packSeconds),
    ...(balance.sessionLimitSeconds === undefined ? {} : {
      sessionLimitMinutes: toMinutes(balance.sessionLimitSeconds),
    }),
    maxConcurrentSessions: balance.maxConcurrentSessions,
    status: balance.status,
    ...(balance.depletionCause === undefined ? {} : { depletionCause: balance.depletionCause }),
    canPurchaseTopUp: balance.canPurchaseTopUp && supportsHappierVoicePackCheckout() && Boolean(balance.packOffers?.length),
    packOffers: balance.packOffers ?? NO_PACK_OFFERS,
    packNextExpiry: balance.packNextExpiry ? {
      atMs: Date.parse(balance.packNextExpiry.at),
      minutes: toMinutes(balance.packNextExpiry.amount),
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

/** "Jan 1": the day the month's minutes come back. */
export function formatHappierVoiceResetDate(epochMs: number): string {
  return formatWithCachedDateTimeFormatter(epochMs, undefined, {
    day: 'numeric',
    month: 'short',
  });
}

export function formatHappierVoicePackExpiry(expiry: HappierVoiceMinutes['packNextExpiry']): string | null {
  if (!expiry || !Number.isFinite(expiry.atMs)) return null;
  return t('settingsVoice.pages.minutes.packExpires', {
    date: formatWithCachedDateTimeFormatter(expiry.atMs, undefined, {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    }),
    minutes: expiry.minutes,
  });
}

/**
 * The button that opens the minutes sheet: the pack the sheet opens on and its price once nothing is left, so the
 * person knows what talking again costs; a plain Add minutes while minutes remain.
 */
export function happierVoiceAddMinutesLabel(minutes: HappierVoiceMinutes | null): string {
  const pack = minutes?.leftMinutes === 0 ? minutes.packOffers[0] : undefined;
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
  const balance = useHostedVoiceBalance(selectBalanceEntry, enabled).data;
  return React.useMemo(
    () => (balance ? projectHappierVoiceMinutes(balance) : null),
    [balance],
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
