import { useMemo, useRef, type ReactElement, type ReactNode } from 'react';

import { useOptionalPluginUiPresentationHost, type PluginUiPaneHeaderLineSegment } from '../presentationHost/context.js';
import { usePluginUiSurfaceBridge } from './surfaceBridge.js';

export type PaneHeaderContentProps = Readonly<{
  /**
   * The pane's one live line under its title, as facts the host joins with " · " ("1 needs you",
   * "2 live"). An attention fact is `{ text, attention: true }`; the host owns its emphasis.
   * Omit it, or pass an empty list, when there is nothing to say; healthy stays quiet.
   */
  line?: readonly PaneHeaderContentLineSegment[];
  /**
   * The header's trailing actions, before the host's own controls: the tab's "+" (with its menu or
   * picker) and at most one more. Icon buttons, not text.
   */
  actions?: ReactNode;
  /**
   * Inside a widget frame, the frame's title when the widget is named by what it shows ("p95 request time ·
   * POST /checkout") rather than by its definition ("Metric"). A name the person gave the widget still wins.
   * Tab headers keep the tab's own title and ignore it.
   */
  title?: string;
  /**
   * Inside a widget frame, the quiet source the frame says beside the widget's title, in place of the
   * plugin's name: the part of the plugin this widget comes from ("Tasks" for a plugin that also has
   * "PRs & Issues"). Tab headers have no such slot and ignore it.
   */
  caption?: string;
  /**
   * Inside a widget frame, opens the page `caption` names: the frame draws it as its one footer link, "Open
   * Tasks", the way to everything the glance leaves out (a list capped to the rows its card has room for). Give it
   * with `caption`. Tab headers have no footer and ignore it.
   */
  onOpen?: () => void;
  /** An attention fact before the widget’s Open link label, such as “5 need you”. */
  openAttention?: string;
}>;

export type PaneHeaderContentLineSegment = PluginUiPaneHeaderLineSegment;

/**
 * What this tab puts in the pane header the host already draws for it — the session sidebar's band on
 * desktop, the large title on a phone, a widget's frame header on Home or a Board — exactly where
 * Happier's own tabs and widgets put their "+" and their live line. The surface never draws a header of
 * its own; the host keeps the title (the tab's or widget's name), the layout and what fits.
 *
 * The actions render in the header, outside this surface's own React tree, yet keep this plugin's
 * context (theme, translation, the surface context, the Host API and every public component). React
 * context your own components provide above `PaneHeaderContent` does not reach them.
 *
 * Where the host placed the surface under no such header (a page) it renders nothing, so a surface
 * that is also mounted elsewhere keeps its add path in its body (an empty state's action).
 *
 * ```tsx
 * <PaneHeaderContent line={needsYou > 0 ? [{ text: `${needsYou} needs you`, attention: true }] : []} actions={<LinkMenu />} />
 * ```
 */
function samePaneHeaderLine(
  left: readonly PaneHeaderContentLineSegment[] | null,
  right: readonly PaneHeaderContentLineSegment[] | undefined,
): boolean {
  if (right === undefined || right.length === 0) return left === null;
  if (left === null || left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    const a = left[i]!;
    const b = right[i]!;
    if (a === b) continue;
    if (typeof a === 'string' || typeof b === 'string') return false;
    if (a.text !== b.text || a.attention !== b.attention) return false;
  }
  return true;
}

export function PaneHeaderContent(props: PaneHeaderContentProps): ReactElement | null {
  const binding = useOptionalPluginUiPresentationHost()?.paneHeader ?? null;
  const bridge = usePluginUiSurfaceBridge();
  // The line is compared by value, so a tab that re-renders with the same facts does not republish.
  const lineRef = useRef<readonly PaneHeaderContentLineSegment[] | null>(null);
  if (!samePaneHeaderLine(lineRef.current, props.line)) {
    lineRef.current = props.line === undefined || props.line.length === 0 ? null : Object.freeze([...props.line]);
  }
  const line = lineRef.current;
  const actions = useMemo(
    () => (props.actions === undefined || props.actions === null ? null : bridge(props.actions)),
    [bridge, props.actions],
  );
  if (binding === null) return null;
  return <>{binding.renderPaneHeader({ line, actions, title: props.title ?? null, caption: props.caption ?? null, open: props.onOpen ?? null, openAttention: props.openAttention ?? null })}</>;
}
