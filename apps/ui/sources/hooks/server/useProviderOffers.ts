import * as React from 'react';
import { Platform } from 'react-native';

import type {
  ProviderOfferPlatformModeV1,
  PublicProviderOfferV1,
} from '@happier-dev/protocol/plans/providerOffersV1';

import { log } from '@/log';
import { fetchProviderOffers } from '@/sync/api/account/apiProviderOffers';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { readDeviceRegionCode } from '@/text/deviceRegion';
import { isDesktopHost } from '@/utils/platform/desktopHost';

/**
 * The one reader of `GET /v1/provider-offers` (C3): the Connect sheet's "No account yet?" block and
 * Plans › How Happier is funded. Demand-driven: a mounted consumer reads once, a second consumer
 * mounted meanwhile shares the read, and reopening shows the last answer for this Account at once
 * while the fresh read runs. Nothing polls.
 */

export type ProviderOffersEntry = Readonly<{
  status: 'off' | 'loading' | 'ready' | 'unavailable' | 'error';
  offers: readonly PublicProviderOfferV1[];
}>;

const NO_OFFERS: readonly PublicProviderOfferV1[] = Object.freeze([]);
const OFF: ProviderOffersEntry = Object.freeze({
  status: 'off',
  offers: NO_OFFERS,
});
const LOADING: ProviderOffersEntry = Object.freeze({
  status: 'loading',
  offers: NO_OFFERS,
});

const entries = new Map<string, ProviderOffersEntry>();
/** One read per Account lifetime: a retired lifetime's read is aborted and its replacement reads again. */
const inFlight = new Map<string, Readonly<{ account: ActiveServerAccountScopeLifetime; promise: Promise<void> }>>();
const listeners = new Set<() => void>();

export function readProviderOfferPlatformMode(): ProviderOfferPlatformModeV1 {
  if (Platform.OS === 'ios' || Platform.OS === 'android') return Platform.OS;
  return isDesktopHost() ? 'desktop' : 'web';
}

function publish(key: string, next: ProviderOffersEntry): void {
  if (entries.get(key) === next) return;
  entries.set(key, next);
  for (const listener of listeners) listener();
}

const keyOf = (account: ActiveServerAccountScopeLifetime) =>
  `${account.scope.serverId}\u0000${account.scope.accountId}`;

function load(account: ActiveServerAccountScopeLifetime): Promise<void> {
  const key = keyOf(account);
  const running = inFlight.get(key);
  if (running?.account === account) return running.promise;
  const controller = new AbortController();
  const retirement = account.onRetire(() => controller.abort());
  const promise = (async () => {
    try {
      const result = await fetchProviderOffers(
        {
          region: readDeviceRegionCode(),
          platformMode: readProviderOfferPlatformMode(),
        },
        controller.signal,
      );
      if (!account.isCurrent()) return;
      publish(
        key,
        result.kind === 'unavailable'
          ? { status: 'unavailable', offers: NO_OFFERS }
          : {
              status: 'ready',
              offers: result.offers.length === 0 ? NO_OFFERS : result.offers,
            },
      );
    } catch (error) {
      if (!account.isCurrent()) return;
      // A failed refresh keeps what was read before; with nothing read, the consumer says it failed.
      const previous = entries.get(key);
      if (!previous || previous.status === 'loading')
        publish(key, { status: 'error', offers: NO_OFFERS });
      log.log(
        `[provider-offers] read failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  })().finally(() => {
    retirement.dispose();
    if (inFlight.get(key)?.promise === promise) inFlight.delete(key);
  });
  inFlight.set(key, { account, promise });
  return promise;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Reads this Account's offers while `enabled` (the caller's Cloud plans decision) and the consumer is
 * mounted. Off returns `off` and reads nothing.
 */
export function useProviderOffers(
  enabled: boolean,
): Readonly<ProviderOffersEntry & { retry: () => void }> {
  const account = useActiveServerAccountScopeLifetime(enabled);
  const key = account ? keyOf(account) : null;
  React.useEffect(() => {
    if (account === null) return;
    const accountKey = keyOf(account);
    if (!entries.has(accountKey)) publish(accountKey, LOADING);
    void load(account);
  }, [account]);
  const read = React.useCallback(
    () => (key === null ? OFF : (entries.get(key) ?? LOADING)),
    [key],
  );
  const entry = React.useSyncExternalStore(subscribe, read, read);
  const retry = React.useCallback(() => {
    if (account === null) return;
    const accountKey = keyOf(account);
    if (entries.get(accountKey)?.status === 'error') publish(accountKey, LOADING);
    void load(account);
  }, [account]);
  return React.useMemo(() => ({ ...entry, retry }), [entry, retry]);
}

export function resetProviderOffersResourceForTests(): void {
  entries.clear();
  inFlight.clear();
  listeners.clear();
}
