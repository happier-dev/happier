import * as React from 'react';

/**
 * The sentence's "on ⟨Machine⟩ in ⟨folder⟩" line holds what the When clause says about that Machine: why it can't watch
 * for the event yet ("That Machine isn't answering…"), or that running there unattended needs the person's choice. The
 * When clause still decides what to say; the sentence only decides where it stands. Outside a sentence it stays under
 * its clause.
 */
type WhereStatusSlot = Readonly<{
  read: () => React.ReactNode;
  subscribe: (listener: () => void) => () => void;
  publish: (owner: object, node: React.ReactNode) => void;
  retract: (owner: object) => void;
}>;

function createWhereStatusSlot(): WhereStatusSlot {
  let current: Readonly<{ owner: object; node: React.ReactNode }> | null = null;
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());
  return {
    read: () => current?.node ?? null,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    publish: (owner, node) => {
      current = { owner, node };
      notify();
    },
    retract: (owner) => {
      if (current?.owner !== owner) return;
      current = null;
      notify();
    },
  };
}

const WhereStatusContext = React.createContext<WhereStatusSlot | null>(null);

/** The sentence provides the slot around its clauses and draws it with `WorkflowSentenceWhereStatus`. */
export function useWorkflowSentenceWhereStatusSlot(): WhereStatusSlot {
  return React.useState(createWhereStatusSlot)[0];
}

export const WorkflowSentenceWhereStatusProvider = WhereStatusContext.Provider;

/** Under the "on ⟨Machine⟩" line: what the When clause published, if anything. */
export function WorkflowSentenceWhereStatus(
  props: Readonly<{ slot: WhereStatusSlot }>,
): React.ReactElement | null {
  const node = React.useSyncExternalStore(
    props.slot.subscribe,
    props.slot.read,
    props.slot.read,
  );
  return node === null ? null : <>{node}</>;
}

/** What the When clause says about the Machine: under the "on" line inside a sentence, under the clause elsewhere. */
export function WorkflowSentenceWhereStatusPlace(
  props: Readonly<{ children: React.ReactNode }>,
): React.ReactElement | null {
  const slot = React.useContext(WhereStatusContext);
  const { children } = props;
  React.useLayoutEffect(() => {
    if (slot === null) return undefined;
    const owner = {};
    slot.publish(owner, children);
    return () => slot.retract(owner);
  }, [slot, children]);
  return slot === null ? <>{children}</> : null;
}
