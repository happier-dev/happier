import * as React from 'react';
import { Platform } from 'react-native';

import type {
  ProviderOfferPlatformModeV1,
  PublicProviderOfferV1,
} from '@happier-dev/protocol/plans/providerOffersV1';

import { log } from '@/log';
import { fetchProviderOffers } from '@/sync/api/account/apiProviderOffers';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { readDeviceRegionCode } from '@/text/deviceRegion';
import { isDesktopHost } from '@/utils/platform/desktopHost';

/**
 * The one reader of `GET /v1/provider-offers` (C3): the Connect sheet's "No account yet?" block and
 * Plans › How Happier is funded. The first mounted consumer opens demand and later consumers share
 * its answer. The answer belongs to the demand that read it: after demand ends, a reopen starts from
 * `loading` and a failed fresh read says `error`, never the earlier answer.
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

let entries = new WeakMap<ActiveServerAccountScopeLifetime, ProviderOffersEntry>();
let inFlight = new WeakMap<ActiveServerAccountScopeLifetime, Promise<void>>();
let demand = new WeakMap<ActiveServerAccountScopeLifetime, number>();
const listeners = new Set<() => void>();

export function readProviderOfferPlatformMode(): ProviderOfferPlatformModeV1 {
  if (Platform.OS === 'ios' || Platform.OS === 'android') return Platform.OS;
  return isDesktopHost() ? 'desktop' : 'web';
}

function publish(account: ActiveServerAccountScopeLifetime, next: ProviderOffersEntry): void {
  const previous = entries.get(account);
  const result = retainDeep(previous, next);
  if (previous === result) return;
  entries.set(account, result);
  notify();
}

function notify(): void {
  for (const listener of listeners) listener();
}

function load(account: ActiveServerAccountScopeLifetime): Promise<void> {
  const running = inFlight.get(account);
  if (running) return running;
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
      // An answer nobody waits for anymore is dropped, so a later reopen never starts from it.
      if (!account.isCurrent() || !demand.has(account)) return;
      publish(
        account,
        result.kind === 'unavailable'
          ? { status: 'unavailable', offers: NO_OFFERS }
          : {
              status: 'ready',
              offers: result.offers.length === 0 ? NO_OFFERS : result.offers,
            },
      );
    } catch (error) {
      if (!account.isCurrent() || !demand.has(account)) return;
      // A failed refresh keeps what was read before; with nothing read, the consumer says it failed.
      const previous = entries.get(account);
      if (!previous || previous.status === 'loading')
        publish(account, { status: 'error', offers: NO_OFFERS });
      log.log(
        `[provider-offers] read failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  })().finally(() => {
    retirement.dispose();
    if (inFlight.get(account) === promise) inFlight.delete(account);
  });
  inFlight.set(account, promise);
  return promise;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function retain(account: ActiveServerAccountScopeLifetime): () => void {
  const previous = demand.get(account) ?? 0;
  demand.set(account, previous + 1);
  if (previous === 0 || entries.get(account)?.status === 'error') void load(account);
  return () => {
    const remaining = (demand.get(account) ?? 1) - 1;
    if (remaining > 0) demand.set(account, remaining);
    else {
      demand.delete(account);
      if (entries.delete(account)) notify();
    }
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
  React.useEffect(() => (account === null ? undefined : retain(account)), [account]);
  const read = React.useCallback(
    () => (account === null ? OFF : (entries.get(account) ?? LOADING)),
    [account],
  );
  const entry = React.useSyncExternalStore(subscribe, read, read);
  const retry = React.useCallback(() => {
    if (account === null) return;
    if (entries.get(account)?.status === 'error') publish(account, LOADING);
    void load(account);
  }, [account]);
  return React.useMemo(() => ({ ...entry, retry }), [entry, retry]);
}

export function resetProviderOffersResourceForTests(): void {
  entries = new WeakMap();
  inFlight = new WeakMap();
  demand = new WeakMap();
  listeners.clear();
}
