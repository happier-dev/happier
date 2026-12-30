import * as React from 'react';

import { useAppPaneContext } from '@/components/appShell/panes/AppPaneProvider';
import { useAppPaneScope } from '@/components/appShell/panes/hooks/useAppPaneScope';
import type { RightPaneSelection } from '@/components/appShell/panes/model/appPaneReducer';
import { getRightSidebarBuiltinTab } from '@/components/appShell/rightSidebar/rightSidebarTabRegistry';
import { useDestinationPaneScopeId } from '@/components/appShell/workspace/DestinationInstanceHost';
import { computerScreenDetailsTabKey, createComputerScreenDetailsTab } from '@/components/computer/computerScreenDetailsTab';
import { useSessionMachineTarget } from '@/components/sessions/model/useSessionMachineTarget';
import { createSessionPaneScopeId } from '@/components/sessions/panes/sessionPaneScopeId';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import { usePreferredServerIdForSession } from '@/sync/runtime/orchestration/serverScopedRpc/usePreferredServerIdForSession';
import { sessionAddressKey } from '@/sync/domains/session/sessionAddress';
import { useSessionCockpitSurfaceNavigation } from '@/components/workspaceCockpit/session/SessionCockpitSurfaceNavigation';

import { SessionViewerControllerProvider } from './SessionViewerControllerProvider';
import type { SessionViewerSource } from './sessionViewerPresentation';
import { useBrowserSurfaceFeatureEnabled } from '@/components/browser/surfaces/browserSurfaceAvailability';
import { useSessionMachinePresenceId } from '@/components/sessions/model/useSessionMachineTarget';

/**
 * Mounts the Session's one viewer presentation owner around its panes and main column. Both
 * sources live on the Session's own machine (the Watch opener's rule); desktop dock presents the
 * same retained body in its pane (Computer in Details, Browser in the right pane). The Computer
 * is presentable whenever the Session has a Machine, reachable or not, so its viewer can say the
 * Machine isn't answering; the Browser needs a reachable one and its Home's Browser feature. A phone has no pane to dock into: its
 * dock is Chat's reading flow, and opening the viewer from another cockpit surface returns there.
 */
const selectNoPaneScopeState = () => null;
const selectAppPaneReadState = (value: ReturnType<typeof useAppPaneContext>) => value.getReadState;

export function SessionViewerScope(
  props: React.PropsWithChildren<
    Readonly<{
      sessionId: string;
      serverId: string | null;
    }>
  >,
): React.ReactElement {
  const phone = useDeviceType() === 'phone';
  const serverId = usePreferredServerIdForSession({ sessionId: props.sessionId, serverId: props.serverId });
  const machineId =
    useSessionMachineTarget(props.sessionId, serverId)?.machineId ?? null;
  const scopeId = useDestinationPaneScopeId(
    createSessionPaneScopeId(props.sessionId, serverId ?? undefined),
  );
  const pane = useAppPaneScope(scopeId, selectNoPaneScopeState);
  const getReadState = useAppPaneContext(selectAppPaneReadState);
  const paneRef = React.useRef({ pane, getReadState, scopeId });
  paneRef.current = { pane, getReadState, scopeId };
  const computerMachineId = useSessionMachinePresenceId(props.sessionId, serverId);
  const browserEnabled = useBrowserSurfaceFeatureEnabled(serverId);
  const canPresentSource = React.useCallback(
    (source: SessionViewerSource) =>
      source === 'computer' ? computerMachineId !== null : browserEnabled && machineId !== null,
    [browserEnabled, computerMachineId, machineId],
  );
  const surfaceNavigation = useSessionCockpitSurfaceNavigation();
  const surfaceNavigationRef = React.useRef(surfaceNavigation);
  surfaceNavigationRef.current = surfaceNavigation;
  // The right pane as it was before the Browser dock opened it, so floating returns to it.
  const rightBeforeDockRef = React.useRef<RightPaneSelection | null>(null);
  const openDocked = React.useCallback(
    (source: SessionViewerSource) => {
      if (phone) {
        // A phone docks the viewer into Chat's reading flow; from any other cockpit surface the
        // open request reveals that surface rather than presenting a second copy beside the page.
        surfaceNavigationRef.current?.switchSurface('chat');
        return;
      }
      if (source === 'computer') {
        if (!computerMachineId) return;
        paneRef.current.pane.openDetailsTab(
          createComputerScreenDetailsTab({
            machineId: computerMachineId,
            title: t('computerUse.presentation.tabFallback'),
          }),
          { intent: 'default' },
        );
        return;
      }
      if (!machineId) return;
      const right = paneRef.current.getReadState().scopes[paneRef.current.scopeId]?.right;
      const browserTabId = getRightSidebarBuiltinTab('browser').id;
      const selection = right?.selectedDestination;
      const isBrowserSelected = selection
        ? selection.kind === 'builtin' && selection.id === browserTabId
        : right?.activeTabId === browserTabId;
      if (!(right?.isOpen && isBrowserSelected)) {
        rightBeforeDockRef.current = right?.isOpen
          ? { activeTabId: right.activeTabId, selectedDestination: right.selectedDestination }
          : null;
      }
      paneRef.current.pane.openRight({ tabId: browserTabId, present: false });
    },
    [computerMachineId, machineId, phone],
  );
  // Floating the frame releases the pane that presented it: the Session returns to the panes it had
  // before the dock, and the transcript reads underneath. The tab-less Details closes with its last tab.
  const closeDocked = React.useCallback(
    (source: SessionViewerSource) => {
      if (source === 'computer') {
        if (computerMachineId)
          paneRef.current.pane.closeDetailsTab(computerScreenDetailsTabKey(computerMachineId));
        return;
      }
      const before = rightBeforeDockRef.current;
      rightBeforeDockRef.current = null;
      if (before) paneRef.current.pane.openRight({ selection: before, present: false });
      else paneRef.current.pane.closeRight();
    },
    [computerMachineId],
  );
  return (
    <SessionViewerControllerProvider
      key={serverId ? sessionAddressKey({ sessionId: props.sessionId, serverId }) : props.sessionId}
      sessionId={props.sessionId}
      serverId={serverId}
      phone={phone}
      canPresentSource={canPresentSource}
      openDocked={openDocked}
      closeDocked={closeDocked}
    >
      {props.children}
    </SessionViewerControllerProvider>
  );
}
