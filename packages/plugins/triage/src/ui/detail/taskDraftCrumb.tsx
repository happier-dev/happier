import * as React from 'react';

/**
 * Where a New task goes, said in the pane's header band as its first crumb ("[mark] Happier tasks ▾ › New task",
 * polish-1130 §4). The draft owns the destination menu's state, while the band is drawn by the host from the page's
 * detail header, outside the draft's tree: the draft publishes its crumb here and the header's leading slot draws it.
 */
export type TriageTaskDraftCrumbSlotV1 = Readonly<{
  /** The draft is its own page: its head shows the place as a control (lab `11-3`), on a phone too. */
  ownPage: boolean;
  publish(node: React.ReactNode): void;
  read(): React.ReactNode;
  subscribe(listener: () => void): () => void;
}>;

export function createTriageTaskDraftCrumbSlotV1(ownPage = false): TriageTaskDraftCrumbSlotV1 {
  let node: React.ReactNode = null;
  const listeners = new Set<() => void>();
  return {
    ownPage,
    publish(next) {
      if (next === node) return;
      node = next;
      listeners.forEach((listener) => listener());
    },
    read: () => node,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** The page's slot, given to the draft it hosts. Without one the draft leads its own body with the crumb. */
export const TriageTaskDraftCrumbSlotContext =
  React.createContext<TriageTaskDraftCrumbSlotV1 | null>(null);

/** The header band's leading part while a draft is open: whatever the draft published, nothing before it has. */
export function TriageTaskDraftCrumb(
  props: Readonly<{ slot: TriageTaskDraftCrumbSlotV1 }>,
): React.ReactElement {
  const node = React.useSyncExternalStore(
    props.slot.subscribe,
    props.slot.read,
    props.slot.read,
  );
  return <>{node}</>;
}
