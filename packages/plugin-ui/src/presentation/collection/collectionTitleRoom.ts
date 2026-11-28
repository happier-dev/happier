import { createContext } from 'react';

/** A title row uses the whole title's natural width to yield adjacent controls before truncating it. */
export const CollectionTitleNaturalWidthContext = createContext<((widthPx: number) => void) | null>(null);

/**
 * Whether a compact control still fits beside a column's title (a view switch: Projects | Recent,
 * Definitions | Runs). The title never collapses to a letter: below its floor the control yields — to
 * View options or to the band under the title — and it returns only when the title's floor and the
 * control's measured width both fit, so a width on the boundary does not flicker. Decided on layout
 * events only, never per frame. A measured one-line title (`titleNaturalWidth`, with its count) raises the
 * floor: a name the control would squeeze wraps, and a word wider than its room breaks inside itself
 * ("All deployme / nts"), so the control yields first.
 */
export function resolveHappierCollectionTitleAccessoryFits(input: Readonly<{
  shown: boolean;
  titleWidth: number | null;
  accessoryWidth: number | null;
  titleFloor: number;
  titleNaturalWidth?: number;
  gap: number;
}>): boolean {
  const floor = Math.max(input.titleFloor, input.titleNaturalWidth ?? 0);
  if (input.titleWidth === null) return input.shown;
  if (input.shown) return input.titleWidth >= floor;
  if (input.accessoryWidth === null) return true;
  return input.titleWidth - input.accessoryWidth - input.gap >= floor;
}
