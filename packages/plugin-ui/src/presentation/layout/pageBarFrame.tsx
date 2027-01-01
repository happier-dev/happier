import {
  Fragment,
  createContext,
  useContext,
  useId,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from 'react';

/**
 * The frame a page's one bottom bar floats over: a page, or one pane of a list and detail split. A bar authored in its
 * list's footer (inside the scroll content) hands its pinned frame up to the nearest one, so it stands over the bottom
 * of the page it acts on, as a core page bar does, instead of scrolling with the rows (owner 12-01).
 */
export type HappierPageBarFrame = Readonly<{
  setPortalNode(id: string, node: ReactNode): void;
  removePortalNode(id: string): void;
}>;

const HappierPageBarFrameContext = createContext<HappierPageBarFrame | null>(
  null,
);

type FrameStore = HappierPageBarFrame &
  Readonly<{
    subscribe(listener: () => void): () => void;
    read(): ReadonlyMap<string, ReactNode>;
  }>;

function createFrameStore(): FrameStore {
  let nodes: ReadonlyMap<string, ReactNode> = new Map();
  const listeners = new Set<() => void>();
  const write = (next: Map<string, ReactNode>) => {
    nodes = next;
    for (const listener of listeners) listener();
  };
  return {
    setPortalNode(id, node) {
      write(new Map(nodes).set(id, node));
    },
    removePortalNode(id) {
      if (!nodes.has(id)) return;
      const next = new Map(nodes);
      next.delete(id);
      write(next);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    read: () => nodes,
  };
}

/**
 * Marks its parent view as a page bar frame. It adds no view of its own: the bars handed up draw as the parent's last
 * children (each positions itself), and only they render when one arrives or leaves.
 * `scope` keeps one tree shape for the other two cases: `inherit` hands bars on to the enclosing frame (a list in its
 * page's scroll content), `none` keeps them in their seat (a list footer outside its own scroller never scrolls, so a
 * bar seated there already stands at the bottom of its list).
 */
export function HappierPageBarFrameProvider(props: Readonly<{ scope?: 'frame' | 'inherit' | 'none'; children?: ReactNode }>): ReactElement {
  const [store] = useState(createFrameStore);
  const enclosing = useContext(HappierPageBarFrameContext);
  const scope = props.scope ?? 'frame';
  return (
    <HappierPageBarFrameContext.Provider value={scope === 'frame' ? store : scope === 'inherit' ? enclosing : null}>
      {props.children}
      {scope === 'frame' ? <FrameBars store={store} /> : null}
    </HappierPageBarFrameContext.Provider>
  );
}

function FrameBars({
  store,
}: Readonly<{ store: FrameStore }>): ReactElement | null {
  const nodes = useSyncExternalStore(store.subscribe, store.read, store.read);
  if (nodes.size === 0) return null;
  return (
    <>
      {Array.from(nodes, ([id, node]) => (
        <Fragment key={id}>{node}</Fragment>
      ))}
    </>
  );
}

const HappierScrollOutletContext = createContext<HappierPageBarFrame | null>(null);

/**
 * @internal The place beside a page's outermost scroll area for what is written inside its content but must not scroll
 * with it: a pushed detail covers the visible page there, and a detail's footer ends it.
 */
export function HappierScrollOutletProvider(props: Readonly<{ children?: ReactNode }>): ReactElement {
  const [store] = useState(createFrameStore);
  return (
    <>
      <HappierScrollOutletContext.Provider value={store}>{props.children}</HappierScrollOutletContext.Provider>
      <FrameBars store={store} />
    </>
  );
}

/** @internal Draws `node` beside the scroll area its author stands in. `false` outside one: draw it in place. */
export function useHappierScrollOutlet(node: ReactNode): boolean {
  const outlet = useContext(HappierScrollOutletContext);
  const id = useId();
  useLayoutEffect(() => { outlet?.setPortalNode(id, node); });
  useLayoutEffect(() => () => { outlet?.removePortalNode(id); }, [id, outlet]);
  return outlet !== null;
}

/** The nearest page bar frame, or null outside one (a dialog, a side panel): the bar then stays where it is authored. */
export function useHappierPageBarFrame(): HappierPageBarFrame | null {
  return useContext(HappierPageBarFrameContext);
}
