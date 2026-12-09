import * as React from 'react';

/**
 * The height a bounded card keeps while a step is presented (`ModalCardFrame` owns the policy). Content reaches it
 * through two intents: a placeholder that leaves keeps the height it stood at, and a disclosure the person closes
 * gives its room back. Outside a bounded card both are absent and these hooks do nothing.
 */
export type ModalCardShownHeight = Readonly<{
  keep: () => void;
  /** Absent where the card does not give room back on close (a centred card keeps its height so it never re-centres). */
  giveBack: (() => void) | null;
}>;

export const ModalCardShownHeightContext =
  React.createContext<ModalCardShownHeight | null>(null);

/**
 * For a placeholder that stands in for content still being read (a step's skeleton): when it leaves, a fitted card
 * keeps the height it stood at, so a shorter answer never shrinks the step under the eye. The card still grows for a
 * taller answer, and a new step fits its own content.
 */
export function useKeepModalCardHeightOnLeave(): void {
  const keep = React.useContext(ModalCardShownHeightContext)?.keep;
  React.useLayoutEffect(() => (keep ? () => keep() : undefined), [keep]);
}

/**
 * For a disclosure (More settings, an Advanced section): when the person closes it, a phone flow sheet fits its
 * content again, so the closed section leaves no empty room under the step (REREVIEW-E-1208 owner item 5). Other
 * presses keep the sheet's height, so a search narrowing a list never shrinks it under the finger.
 */
export function useGiveBackModalCardHeightOnClose(open: boolean): void {
  const giveBack =
    React.useContext(ModalCardShownHeightContext)?.giveBack ?? null;
  const wasOpen = React.useRef(open);
  React.useLayoutEffect(() => {
    const closed = wasOpen.current && !open;
    wasOpen.current = open;
    if (closed) giveBack?.();
  }, [open, giveBack]);
}
