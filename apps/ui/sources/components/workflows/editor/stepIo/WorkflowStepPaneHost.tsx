import * as React from 'react';
import { Platform, StyleSheet, View } from 'react-native';

import { usePopoverScrollSourceRef } from '@/components/ui/popover';
import { revealInScrollSource } from '@/components/ui/popover/revealInScrollSource';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';

import type { WorkflowStepIoRoom } from './workflowStepIoLayout';

/** What an open step's or trigger's pane needs from the page it opens over. */
export type WorkflowStepPaneHostValue = Readonly<{
  /** Where the page's tool band ends; the pane and its room start below it. */
  topInsetPx: number;
  /** The box a pane opened from deeper in the page is drawn in (web). */
  target: HTMLElement | null;
  /** The room as the last pane measured it, so the next one is drawn in place at once. */
  room: { current: WorkflowStepIoRoom | null };
  /** How much of the page's foot the pane covers now; `0` while it covers all of it or is closed. */
  cover: (px: number) => void;
  /** One pane at a time: opening one closes the other. Returns what its own closing calls. */
  claim: (close: () => void) => () => void;
}>;

const WorkflowStepPaneHostContext = React.createContext<WorkflowStepPaneHostValue | null>(null);
const WorkflowStepPaneCoveredContext = React.createContext(0);

export function useWorkflowStepPaneHost(): WorkflowStepPaneHostValue | null {
  return React.useContext(WorkflowStepPaneHostContext);
}

/** How much of the page's foot an open pane covers, so the Canvas and the document keep their last step above it. */
export function useWorkflowStepPaneCoveredPx(): number {
  return React.useContext(WorkflowStepPaneCoveredContext);
}

/** The page, or the wide Sentence builder, whose lower part an opened step or trigger takes. */
export function WorkflowStepPaneHost(
  { topInsetPx = 0, children }: React.PropsWithChildren<{ topInsetPx?: number }>,
): React.ReactElement {
  const [target, setTarget] = React.useState<HTMLElement | null>(null);
  const [covered, cover] = React.useState(0);
  const [room] = React.useState(() => ({ current: null as WorkflowStepIoRoom | null }));
  const [open] = React.useState(() => ({ close: null as (() => void) | null }));
  const claim = React.useCallback((close: () => void) => {
    const other = open.close;
    open.close = close;
    other?.();
    return () => {
      if (open.close === close) open.close = null;
    };
  }, [open]);
  const attach = React.useCallback((node: HTMLDivElement | null) => {
    // Activity disconnects refs. The same DOM target remains mounted until the host goes away.
    if (node !== null) setTarget(node);
  }, []);
  const value = React.useMemo(() => ({ topInsetPx, target, room, cover, claim }), [claim, room, target, topInsetPx]);
  return (
    <WorkflowStepPaneHostContext.Provider value={value}>
      <WorkflowStepPaneCoveredContext.Provider value={covered}>
        {children}
        {Platform.OS === 'web' ? <div ref={attach} style={{ display: 'contents' }} /> : null}
      </WorkflowStepPaneCoveredContext.Provider>
    </WorkflowStepPaneHostContext.Provider>
  );
}

const REVEAL_MARGIN_PX = 16;

/** Keeps `ref` in the part of its scroller an open pane leaves free: when the pane opens and when its height settles. */
export function useRevealAboveWorkflowStepPane(ref: React.RefObject<View | null>, topClearPx = 0, bottomClearPx = REVEAL_MARGIN_PX): void {
  const covered = useWorkflowStepPaneCoveredPx();
  const scrollSource = usePopoverScrollSourceRef();
  const reducedMotion = useReducedMotionPreference();
  const reveal = useEventCallback(() => {
    const host: unknown = ref.current;
    if (Platform.OS === 'web' && typeof HTMLElement !== 'undefined' && host instanceof HTMLElement) {
      // The pane lies over the scroller, so the browser is told how much of it to keep clear.
      host.style.scrollMarginTop = `${topClearPx + REVEAL_MARGIN_PX}px`;
      host.style.scrollMarginBottom = `${covered + bottomClearPx}px`;
    }
    revealInScrollSource(host, scrollSource, { reducedMotion, nearest: true });
  });
  React.useEffect(() => {
    if (covered > 0) reveal();
  }, [covered, reveal]);
}

/** Stands over the open step's card, on the Canvas and in the List, and brings it above the pane. */
export function WorkflowOpenStepAnchor(props: Readonly<{ topClearPx?: number; bottomClearPx?: number }>): React.ReactElement {
  const ref = React.useRef<View | null>(null);
  useRevealAboveWorkflowStepPane(ref, props.topClearPx, props.bottomClearPx);
  return <View ref={ref} collapsable={false} pointerEvents="none" style={StyleSheet.absoluteFill} />;
}

/** The end of a scrolled document while a pane covers its foot: its last step still scrolls clear. */
export function WorkflowStepPaneSpacer(): React.ReactElement | null {
  const covered = useWorkflowStepPaneCoveredPx();
  return covered === 0 ? null : <View style={{ height: covered }} />;
}
