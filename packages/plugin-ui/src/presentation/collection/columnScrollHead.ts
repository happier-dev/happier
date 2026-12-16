import {
  createContext,
  createElement,
  Fragment,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';

/**
 * @internal Something a navigation column offers to the one owner that will draw it inside its scroll (owner 2026-12-10:
 * one scroll per sidebar column, the title row sticky). The owner `claim`s it while it draws it; an offer nobody
 * claims is drawn by the one who offered it, where it stood before, so it is never lost.
 */
export type HappierColumnOffer<T> = Readonly<{
  value: T;
  claim: () => () => void;
}>;

/**
 * @internal What stands above a column's title row and scrolls away with its rows: the shell's destination rows in the
 * `sidebarTop` navigation placement. The shell offers it; the column's list (`HappierCollectionList` with a
 * `scrollHead` host) claims it.
 */
export const HappierColumnLeadContext =
  createContext<HappierColumnOffer<ReactNode> | null>(null);

/**
 * @internal A column list's head offered to the virtualizer that scrolls its rows (`scrollContent`): `lead` (what scrolls
 * away above the title, ending with the rule's sentinel), `head` (the title row, which the virtualizer pins at the top)
 * and `below` (the head's further lines, which scroll with the rows).
 */
export type HappierColumnScrollHeadParts = Readonly<{
  lead: ReactNode;
  /** `pinned`: the head sticks itself (a scroller's direct child); otherwise the virtualizer pins the item holding it. */
  renderHead: (pinned: boolean) => ReactNode;
  below: ReactNode;
}>;
export const HappierColumnScrollHeadContext =
  createContext<HappierColumnOffer<HappierColumnScrollHeadParts> | null>(null);

/** The offerer's side: whether anyone holds the offer now, and the stable `claim` to put in it. */
export function useHappierColumnOfferClaims(): readonly [
  claimed: boolean,
  claim: () => () => void,
] {
  const [claims, setClaims] = useState(0);
  const claim = useCallback(() => {
    setClaims((count) => count + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      setClaims((count) => count - 1);
    };
  }, []);
  return [claims > 0, claim] as const;
}

/** @internal A column list's side of its head offer: whether it draws the head itself now, and what the drawer needs. */
export type HappierColumnHeadOfferState = Readonly<{
  drawsOwn: boolean;
  /** Changes when the list's own head gives way to a drawer's: the key of the title row and the lines under it. */
  handoffKey: number;
  claim: () => () => void;
}>;

/**
 * The offerer's side of a column's head. The head holds its owner's refs (the anchor of a menu or form opened from the
 * title, the focus boundary of its search), so it is mounted once: the list waits for its layout effect, which runs
 * after its drawer's claim and before paint, and draws its own head only when nobody claimed. A claim on first mount
 * then costs no further render, and a hidden Activity, whose layout effects do not run, never mounts a second head.
 *
 * A drawer that arrives while the list's own head stands draws beside it for that one commit (`useClaimHappierColumnOffer`).
 * React clears a shared ref when the own head leaves, after the drawer's attached to it, so `handoffKey` remounts the
 * drawer's title row and lines in that same commit and their refs attach last.
 */
export function useHappierColumnHeadOffer(offered: boolean): HappierColumnHeadOfferState {
  const claims = useRef(0);
  const [releases, setReleases] = useState(0);
  const [own, setOwn] = useState({ draws: false, handoffKey: 0 });
  const claim = useCallback(() => {
    claims.current += 1;
    setOwn((current) => current.draws ? { draws: false, handoffKey: current.handoffKey + 1 } : current);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      claims.current -= 1;
      setReleases((count) => count + 1);
    };
  }, []);
  // After every claim of the commit: a drawer replaced by another in one commit never brings the own head back.
  useLayoutEffect(() => {
    if (offered && claims.current === 0) setOwn((current) => current.draws ? current : { ...current, draws: true });
  }, [offered, releases]);
  return { drawsOwn: own.draws, handoffKey: own.handoffKey, claim };
}

/**
 * The drawer's side: holds `offer` while `enabled` (a presented, vertical scroll) and returns its value from its first
 * enabled render, so a hidden drawer draws nothing the offerer also draws. The claim lands in a layout effect, and an
 * offerer already drawing its own copy drops it before paint. Drawing only once held left the drawer one commit
 * without its head each time it was presented: a retained column's list flipped its header out and back, and Legend's
 * header-size adjustment moved the reader (live 2026-12-10, Sessions scrollTop 300 → 143).
 */
export function useClaimHappierColumnOffer<T>(
  offer: HappierColumnOffer<T> | null,
  enabled: boolean,
): T | null {
  const claim = enabled ? offer?.claim : undefined;
  useLayoutEffect(() => {
    if (!claim) return;
    return claim();
  }, [claim]);
  return offer && claim ? offer.value : null;
}

/**
 * @internal The column head for the scroll owner that draws it (a web vertical scroller or virtualizer that is presented),
 * or `null` when no column offers one here or another owner holds it.
 */
export function useHappierColumnScrollHead(enabled: boolean): HappierColumnScrollHeadParts | null {
  return useClaimHappierColumnOffer(useContext(HappierColumnScrollHeadContext), enabled);
}

/** @internal Read by a drawer that claims the column's lead. */
export function useHappierColumnLeadOffer(): HappierColumnOffer<ReactNode> | null {
  return useContext(HappierColumnLeadContext);
}

/**
 * @internal How a React Native VirtualizedList (FlatList, SectionList) draws a claimed head on the web: as its list
 * header, then the list's own header. The header's cell is `display: contents`, so its title row (sticky itself) sticks
 * against the whole scroll rather than inside its own cell, and the lead and the further lines scroll away around it.
 */
export const HAPPIER_COLUMN_HEAD_LIST_HEADER_STYLE = { display: 'contents' } as const;

export function renderHappierColumnHeadListHeader(head: HappierColumnScrollHeadParts, ownHeader?: ReactNode): ReactElement {
  return createElement(
    HappierColumnScrollHeadContext.Provider,
    { value: null },
    createElement(Fragment, null, head.lead, head.renderHead(true), head.below, ownHeader ?? null),
  );
}
