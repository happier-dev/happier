import * as React from 'react';
import { useHostDatabaseWorkbench } from '@happier-dev/plugin-ui/hostApi';
import type { WorkbenchLaunchInput } from './launch.js';

function useNoWorktreeTargetChanges() {}

/** Mount cleanup is deferred through StrictMode's synchronous effect reconnect. */
export function useWorkbenchMountLifetime(
  mounted: { close(): void } | null,
  discoveryScope: Extract<WorkbenchLaunchInput['scope'], { kind: 'worktree' }> | null,
  invalidate: () => void,
) {
  const host = useHostDatabaseWorkbench();
  const useWorktreeTargetChanges = host?.useWorktreeTargetChanges ?? useNoWorktreeTargetChanges;
  useWorktreeTargetChanges(discoveryScope, invalidate, { replayHeldMembership: false });

  const attached = React.useRef<typeof mounted>(null);
  React.useEffect(() => {
    if (!mounted) return;
    attached.current = mounted;
    return () => {
      if (attached.current === mounted) attached.current = null;
      queueMicrotask(() => { if (attached.current !== mounted) mounted.close(); });
    };
  }, [mounted]);
}
