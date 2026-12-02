import * as React from 'react';

/**
 * The desktop Sessions column's bottom-right slot. The floating "+" holds it at rest; the column's selection
 * bar takes it while it shows, and the "+" steps aside (owner 12-01 S2), so the two never stack. One presence
 * fact, reported by the bar and read by the "+". Outside a column that provides the slot, a claim is a no-op.
 */
type SlotReporter = Readonly<{
  report: (delta: 1 | -1) => void;
  bottomPx: number;
}>;

const SlotClaimedContext = React.createContext(false);
const SlotReporterContext = React.createContext<SlotReporter | null>(null);

/**
 * `bottomPx`: where the slot's bottom edge sits, measured up from the bottom of the column's list (the list fills the
 * column and the "+" floats over it), so a bar inside the list lands exactly where the "+" sat.
 */
export function SidebarNewSessionSlotProvider(
  props: Readonly<{ bottomPx: number; children: React.ReactNode }>,
): React.ReactElement {
  // Counted, so a bar replacing another never lets the "+" flash back between them.
  const [claims, setClaims] = React.useState(0);
  const report = React.useCallback(
    (delta: 1 | -1) => setClaims((count) => count + delta),
    [],
  );
  const reporter = React.useMemo<SlotReporter>(
    () => ({ report, bottomPx: props.bottomPx }),
    [props.bottomPx, report],
  );
  return (
    <SlotReporterContext.Provider value={reporter}>
      <SlotClaimedContext.Provider value={claims > 0}>
        {props.children}
      </SlotClaimedContext.Provider>
    </SlotReporterContext.Provider>
  );
}

/**
 * The column's selection bar holds the slot while it shows, and hands it back when it hides or unmounts. Returns
 * the slot's bottom offset (see the provider) for the bar to sit at, or `null` where no column provides the slot.
 */
export function useClaimSidebarNewSessionSlot(active: boolean): number | null {
  const reporter = React.useContext(SlotReporterContext);
  const report = reporter?.report;
  React.useLayoutEffect(() => {
    if (!active || !report) return;
    report(1);
    return () => report(-1);
  }, [active, report]);
  return reporter?.bottomPx ?? null;
}

/** Draws the "+" unless the column's selection bar holds its slot. */
export function SidebarNewSessionSlot(
  props: Readonly<{ children: React.ReactNode }>,
): React.ReactElement | null {
  return React.useContext(SlotClaimedContext) ? null : <>{props.children}</>;
}
