import * as React from 'react';

import type { PopoverAnchor } from '@/components/ui/popover';

import type {
  MarkdownEditorController,
  MarkdownSelectionRect,
} from '../markdownEditorTypes';

export type MarkdownSelectionBubbleState = Readonly<{
  open: boolean;
  anchor: Extract<PopoverAnchor, { kind: 'rect' }>;
  onRequestClose: () => void;
}>;

const CLOSED_ANCHOR: Extract<PopoverAnchor, { kind: 'rect' }> = {
  kind: 'rect',
  rect: { left: 0, top: 0, width: 0, height: 0 },
};

/**
 * Host-side hook for the selection bubble: open while the surface reports a non-empty text selection
 * (`subscribeSelectionRect`), anchored to its bounds. Dismissing it (Escape, a press outside) keeps it
 * closed until the selection changes. A `null` controller (read-only, or no bubble here) never opens.
 * Sibling of `useMarkdownLinkBubble` and `useMarkdownSlashMenu`: the controller is the one integration point.
 */
export function useMarkdownSelectionBubble(
  controller: MarkdownEditorController | null,
): MarkdownSelectionBubbleState {
  const [rect, setRect] = React.useState<MarkdownSelectionRect | null>(null);
  const [dismissedRect, setDismissedRect] =
    React.useState<MarkdownSelectionRect | null>(null);

  React.useEffect(() => {
    if (!controller?.subscribeSelectionRect) {
      setRect(null);
      return;
    }
    const unsubscribe = controller.subscribeSelectionRect(setRect);
    return () => {
      unsubscribe();
      setRect(null);
    };
  }, [controller]);

  // The surface publishes a new rect only when the selection's bounds change, so a dismissal holds
  // exactly until the person selects something else.
  const onRequestClose = React.useCallback(
    () => setDismissedRect(rect),
    [rect],
  );
  const anchor = React.useMemo<Extract<PopoverAnchor, { kind: 'rect' }>>(
    () => (rect ? { kind: 'rect', rect } : CLOSED_ANCHOR),
    [rect],
  );

  return {
    open: rect !== null && rect !== dismissedRect,
    anchor,
    onRequestClose,
  };
}
