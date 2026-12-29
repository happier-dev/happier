import * as React from 'react';

import { useOptionalDetailsTabOpener, type AppPaneScopeApi } from '@/components/appShell/panes/hooks/useAppPaneScope';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useAskSessionReveal } from '@/components/ui/code/selection/useAskSessionReveal';
import { AskSelectionControls } from '@/components/ui/code/selection/AskSelectionControls';
import type { AskSelection } from '@/components/ui/code/selection/useAskSelection';
import type { WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';

export type TerminalAskSelectionTarget = Readonly<{
  scopeId: string;
  workspaceScope: WorkspaceScopeBase;
  /** The Session whose composer receives the quote; null asks outside a Session (side run or new session). */
  sessionId: string | null;
}>;

const NOOP_OPEN_DETAILS_TAB: AppPaneScopeApi['openDetailsTab'] = () => {};

export function useTerminalSelectionNotifications() {
  const listeners = React.useRef(new Set<() => void>());
  const notifySelection = React.useCallback(() => {
    for (const listener of listeners.current) listener();
  }, []);
  const subscribeSelection = React.useCallback((listener: () => void) => {
    listeners.current.add(listener);
    return () => { listeners.current.delete(listener); };
  }, []);
  return { notifySelection, subscribeSelection };
}

export function TerminalAskSelectionControls(
  props: Readonly<{
    target: TerminalAskSelectionTarget;
    getSelection: () => AskSelection | null;
    subscribeSelection: (listener: () => void) => () => void;
    active: boolean;
  }>,
): React.ReactElement | null {
  const openDetailsTab = useOptionalDetailsTabOpener(props.target.scopeId) ?? NOOP_OPEN_DETAILS_TAB;
  const revealSessionColumn = useAskSessionReveal();
  const presented = useLayoutPresentationActive();
  const sessionTarget = React.useMemo(
    () =>
      props.target.sessionId
        ? { sessionId: props.target.sessionId, revealSessionColumn }
        : null,
    [props.target.sessionId, revealSessionColumn],
  );
  return (
    <AskSelectionControls
      scopeId={props.target.scopeId}
      workspaceScope={props.target.workspaceScope}
      source="terminal"
      getSelection={props.getSelection}
      subscribeSelection={props.subscribeSelection}
      sessionTarget={sessionTarget}
      openDetailsTab={openDetailsTab}
      active={props.active && presented}
      testID="terminal-selection-toolbar"
    />
  );
}
