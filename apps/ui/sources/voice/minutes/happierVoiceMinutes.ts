import * as React from 'react';

import { planetLightForProgress } from '@happier-dev/brand/planet';
import type { HostedVoiceBalance } from '@happier-dev/protocol/voice/hostedVoice';

import {
  useHostedVoiceBalance,
  type HostedVoiceBalanceEntry,
} from '@/sync/domains/voice/hostedVoiceBalanceResource';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';

/**
 * Happier Voice minutes as every surface reads them (the Voice status card, Dictation's Happier Voice row, the
 * minutes sheet and the live dock). It projects the balance owner's facts; it decides nothing the server decides
 * (status and remaining time). Purchasing is unavailable in this client.
 *
 * `remainingSeconds` is everything spendable; pack seconds are part of it and are spent after the month's own.
 */
export type HappierVoiceMinutes = Readonly<{
  leftMinutes: number;
  monthlyLeftMinutes: number;
  monthlyIncludedMinutes: number;
  packMinutes: number;
  status: HostedVoiceBalance['status'];
  canPurchaseTopUp: boolean;
  resetsAtMs: number;
  /** Daybreak progress for the planet: any minutes keep a crescent, none is night (lab v12 `lightLook`). */
  lightProgress: number;
}>;

/** A part minute still counts: 0 is shown only when nothing is left. */
const toMinutes = (seconds: number) => Math.ceil(seconds / 60);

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
    status: balance.status,
    canPurchaseTopUp: false,
    resetsAtMs: Date.parse(balance.resetsAt),
    lightProgress: fraction > 0 ? 0.18 + 0.82 * fraction : 0,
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

const selectBalanceEntry = (entry: HostedVoiceBalanceEntry) => entry;

/**
 * The balance read while `enabled` (the surface is presented): zero requests otherwise. A failed refresh keeps the
 * last-known minutes, so the surface never flips to "no minutes" on a network error.
 */
export function useHappierVoiceMinutes(
  enabled: boolean,
): HappierVoiceMinutes | null {
  const entry = useHostedVoiceBalance(selectBalanceEntry, enabled);
  return React.useMemo(
    () => (entry.data ? projectHappierVoiceMinutes(entry.data) : null),
    [entry.data],
  );
}
