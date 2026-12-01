import * as React from 'react';

import type { WelcomeHomeStatus } from '@/components/onboarding/preAuth/WelcomeActionCard';

import type { RelayRetentionDisclosureModel } from './RelayRetentionDisclosure';

export type ShellCornerDoor = Readonly<{
  testID: string;
  label: string;
  onPress?: () => void;
  /** The chosen Home can't be reached: said on one line under its address. */
  status?: WelcomeHomeStatus;
  onStatusAction?: (testID: string) => void;
}>;

type ShellCornerSlot = (door: ShellCornerDoor | null) => void;

/** The page's top-right corner on a computer, provided by `WorkflowPanel`; absent on a phone. */
export const ShellCornerContext = React.createContext<ShellCornerSlot | null>(
  null,
);

/** Space the shell actually has above Welcome and below its header. */
export const ShellHeaderClearanceContext = React.createContext(0);

/** Height added after the Welcome controls that the scroll column can extend by. */
export const ShellWelcomeOverflowContext = React.createContext<((height: number) => void) | null>(null);

const useIsomorphicLayoutEffect =
  typeof window === 'undefined' ? React.useEffect : React.useLayoutEffect;

/**
 * Direction A puts the welcome's "Run your own Home" door in the page's top-right corner on a computer (lab
 * `final/shots/open-mac-welcome-*`) and under the column on a phone. The welcome step hands its door to the shell
 * here; returns whether the shell placed it, so the step draws it in its column otherwise.
 */
export function useShellCornerDoor(door: ShellCornerDoor | null): boolean {
  const slot = React.useContext(ShellCornerContext);
  const onPress = React.useRef(door?.onPress);
  onPress.current = door?.onPress;
  const onStatusAction = React.useRef(door?.onStatusAction);
  onStatusAction.current = door?.onStatusAction;
  const testID = door?.testID ?? null;
  const label = door?.label ?? null;
  const interactive = door?.onPress !== undefined;
  const statusActive = door?.onStatusAction !== undefined;
  // The status is plain data: its words key the slot, so an equal status re-rendered does not re-place the door.
  const statusKey = door?.status ? JSON.stringify(door.status) : null;
  useIsomorphicLayoutEffect(() => {
    if (!slot || testID === null || label === null) return undefined;
    const status = statusKey === null ? undefined : JSON.parse(statusKey) as WelcomeHomeStatus;
    slot({
      testID, label, onPress: interactive ? () => onPress.current?.() : undefined,
      ...(status ? { status, onStatusAction: statusActive ? (id: string) => onStatusAction.current?.(id) : undefined } : {}),
    });
    return () => slot(null);
  }, [interactive, slot, statusActive, statusKey, testID, label]);
  return slot !== null && door !== null;
}

/** The Home's data-retention line at the shell's footer edge. */
export type ShellCornerNote = Readonly<{ disclosure: RelayRetentionDisclosureModel; onRetry?: () => void }>;

type ShellCornerNoteSlot = (note: ShellCornerNote | null) => void;

/** Provided by the Welcome workflow on both widths. */
export const ShellCornerNoteContext = React.createContext<ShellCornerNoteSlot | null>(null);

/**
 * Register the disclosure with the shell and report whether it owns the placement.
 */
export function useShellCornerNote(note: ShellCornerNote | null): boolean {
  const slot = React.useContext(ShellCornerNoteContext);
  const onRetry = React.useRef(note?.onRetry);
  onRetry.current = note?.onRetry;
  const kind = note?.disclosure.kind ?? null;
  const summary = note?.disclosure.kind === 'summary' ? note.disclosure.summary : null;
  const retryable = note?.onRetry !== undefined;
  useIsomorphicLayoutEffect(() => {
    if (!slot || kind === null) return undefined;
    slot({
      disclosure: kind === 'summary' ? { kind, summary: summary ?? '' } : { kind: 'unreadable' },
      onRetry: retryable ? () => onRetry.current?.() : undefined,
    });
    return () => slot(null);
  }, [kind, retryable, slot, summary]);
  return slot !== null && note !== null;
}
