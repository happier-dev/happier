import { createContext } from 'react';

/** The row owns placement; its field box consumes that placement without a second fit decision. */
export type HappierPageRowFieldLayout = Readonly<{
  maxWidthPx: number | null;
  stacked: boolean;
  /**
   * The field box reports that its value filled the room beside the label (`maxWidthPx`), so the row
   * moves the field beneath where the value reads in full (`resolveHappierPageRowFieldMaxWidth`).
   */
  onFieldSaturated?: (maxWidthPx: number) => void;
  /**
   * On a phone, with the control under its label: a select or a segmented choice takes the row's whole width
   * (lab presets-crews-final R8 S1).
   */
  fillsRow?: boolean;
}>;

/** A sheet's form: every field stands under its label across the column, selects included. */
export const HAPPIER_STACKED_FIELD_LAYOUT: HappierPageRowFieldLayout = Object.freeze({ maxWidthPx: null, stacked: true });

/** A row outside a page section names its control too, and leaves the control's size alone. */
export const HAPPIER_NAMED_ROW_FIELD_LAYOUT: HappierPageRowFieldLayout = Object.freeze({ maxWidthPx: null, stacked: false });

/** A page row names the field it places; a form's column only places it, so the field still draws its own label. */
export function isHappierFieldNamedByRow(layout: HappierPageRowFieldLayout | null): boolean {
  return layout !== null && layout !== HAPPIER_STACKED_FIELD_LAYOUT;
}

export const HappierPageRowFieldLayoutContext = createContext<HappierPageRowFieldLayout | null>(null);
