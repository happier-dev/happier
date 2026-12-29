import { createContext, type ReactNode } from 'react';

import type { HappierFieldFact } from '../presentation/form/FieldBoxFact.js';

/**
 * Package-private: draws the enclosing Dropdown's built-in trigger as a page-row
 * field box (the chosen option, or a placeholder, and a chevron) instead of one
 * of the public `triggerAppearance` looks. Only the field `Select` provides it,
 * so the public trigger vocabulary stays `text | control | primary`.
 */
export type OverlayFieldTrigger = Readonly<{
  /** The chosen option's label; `null` asks for a choice with `placeholder`. */
  value: string | null;
  placeholder: string;
  /** The chosen value's own mark before it (a caretaker's laptop). */
  leading?: ReactNode;
  /** One quiet fact about the chosen value before the chevron ("Free", "Uses 2 of 3"). */
  fact?: HappierFieldFact | null;
  /**
   * The menu's width, declared by the field that owns its rows: plain label rows keep the box's width (`anchor`); rows
   * that tell themselves apart by a subtitle (a caretaker's) open at the width that reads it (`content`).
   */
  menuWidth: 'anchor' | 'content';
  /** `chip`: the borderless pill among quiet facts (`HappierFieldBoxTrigger`), as wide as its choice. */
  density?: 'chip';
}>;

export const OverlayFieldTriggerContext = createContext<OverlayFieldTrigger | null>(null);

/** A shortcut owned by the trigger, scoped away from the popover's contents. */
export const PopoverTriggerShortcutContext = createContext<string | null>(null);
