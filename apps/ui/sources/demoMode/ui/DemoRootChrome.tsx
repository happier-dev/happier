import * as React from 'react';
import { QA_BED_DEMO_STORY } from '@happier-dev/protocol/demo/story';

import {
  useOptionalAppPaneContext,
  type AppPaneContextValue,
} from '@/components/appShell/panes/AppPaneContext';
import { useCurrentRoutePathname } from '@/components/appShell/workspace/currentRouteLocation';
import { storage, useStorage } from '@/sync/domains/state/storage';

import { isDemoCaptureStill } from './demoCapture';
import { DemoTryThisFloating } from './DemoTryThisCard';
import {
  classifyDemoTryThisPanes,
  classifyDemoTryThisRoute,
  recordDemoTryThisSignal,
  type DemoTryThisSignal,
} from './tryThisProgress';

const FEATURED_SESSION_ID = QA_BED_DEMO_STORY.sessions.find(
  (session) => session.featured,
)!.id;
type StorageState = ReturnType<typeof storage.getState>;
const selectFeaturedCompletedRequests = (state: StorageState) =>
  state.sessions[FEATURED_SESSION_ID]?.agentState?.completedRequests;
/** The focused pane scope's outcomes as one string, so unrelated pane edits do not re-render. */
const selectPaneSignals = (value: AppPaneContextValue) =>
  classifyDemoTryThisPanes(value.state).join(' ');

/**
 * The demo's root-level presentation, mounted once from the literal-gated app root: it records the visitor's
 * outcomes for the Try this goals and floats the checklist in the desktop page's bottom-right corner, outside
 * the Sessions column. On a phone, or once hidden, the Demo menu carries the checklist instead.
 */
export function DemoRootChrome(): React.ReactElement | null {
  if (isDemoCaptureStill()) return null;
  return (
    <>
      <DemoTryThisRecorder />
      <DemoTryThisFloating />
    </>
  );
}

function DemoTryThisRecorder(): null {
  const completed = useStorage(selectFeaturedCompletedRequests);
  const pathname = useCurrentRoutePathname();
  const paneSignals = useOptionalAppPaneContext(selectPaneSignals) ?? '';
  React.useEffect(() => {
    if (
      completed &&
      Object.values(completed).some((request) => request.status === 'approved')
    ) {
      recordDemoTryThisSignal('approve');
    }
  }, [completed]);
  React.useEffect(() => {
    const signal = classifyDemoTryThisRoute(pathname);
    if (signal) recordDemoTryThisSignal(signal);
  }, [pathname]);
  React.useEffect(() => {
    if (!paneSignals) return;
    for (const signal of paneSignals.split(' '))
      recordDemoTryThisSignal(signal as DemoTryThisSignal);
  }, [paneSignals]);
  return null;
}
