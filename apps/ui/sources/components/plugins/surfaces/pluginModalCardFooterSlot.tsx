import * as React from 'react';

type FooterStore = Readonly<{
  set: (footer: React.ReactNode | null, captureDraft?: () => unknown) => void;
  captureDraft: () => unknown;
  hasDraft: () => boolean;
  get: () => React.ReactNode | null;
  subscribe: (listener: () => void) => () => void;
}>;

function createFooterStore(): FooterStore {
  let footer: React.ReactNode | null = null;
  let readDraft: (() => unknown) | undefined;
  const listeners = new Set<() => void>();
  return {
    set: (next, captureDraft) => {
      footer = next;
      readDraft = captureDraft;
      listeners.forEach((listener) => listener());
    },
    get: () => footer,
    captureDraft: () => readDraft?.(),
    hasDraft: () => readDraft !== undefined,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** A host card that offers its footer to the plugin form it hosts (`ModalCardFooterActions`). */
export const PluginModalCardFooterSlotContext = React.createContext<
  FooterStore['set'] | null
>(null);

/**
 * One footer store per host card: the plugin form publishes its footer actions, and the card's footer renders the
 * latest (or `fallback` until the form offers one), so the form's primary stays pinned beside the card's edge.
 */
export function usePluginModalCardFooterSlot() {
  const [store] = React.useState(createFooterStore);
  return store;
}

/** The footer the hosted form offers now, for a card that has none until its form does. */
export function useOfferedPluginModalCardFooter(store: FooterStore) {
  return React.useSyncExternalStore(store.subscribe, store.get, store.get);
}

export function PluginModalCardFooterSlot(
  props: Readonly<{ store: FooterStore; fallback: React.ReactNode }>,
) {
  const footer = useOfferedPluginModalCardFooter(props.store);
  return <>{footer ?? props.fallback}</>;
}
