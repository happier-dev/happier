import * as React from 'react';

import { useSessionWorkspacePreviewTarget } from '@/components/sessions/model/useSessionMachineTarget';
import { useHydrateSession } from '@/hooks/session/useHydrateSessionForRoute';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { workspaceFileSystemTargetFromScope } from '@/sync/ops/workspaceFileSystem/workspaceTarget';

import { readExistingAppFeaturePages } from './appMap/readExistingAppFeaturePages';
import { readTryItFeaturePageFace, type TryItFeaturePages } from './ReviewTryItFeatures';

/** Read the map from the reviewed checkout. Session reviews and older rounds can find it through the tester. */
export function useTryItFeaturePages(input: Readonly<{
  checkout: Readonly<{ machineId: string; rootPath: string }> | null;
  sessionId: string | null;
  lifetime: ServerAccountScopeLifetime | null;
}>): TryItFeaturePages | undefined {
  const { lifetime } = input;
  const { machineId, rootPath } = input.checkout ?? {};
  const sessionId = lifetime && !input.checkout ? input.sessionId : null;
  const serverId = lifetime?.scope.serverId;
  useHydrateSession(sessionId ?? '', 'TryItFeaturePages', { serverId, hydrateMessages: false });
  const target = useSessionWorkspacePreviewTarget(sessionId, serverId);
  const ready = target?.status === 'ready' ? target : null;
  const project = React.useMemo(() => {
    if (serverId && machineId && rootPath) return { serverId, machineId, rootPath };
    return ready ? { serverId: ready.serverId, machineId: ready.machineId, rootPath: ready.rootPath,
      ...(ready.workspace ? { workspace: ready.workspace } : {}) } : null;
  }, [serverId, machineId, rootPath, ready?.machineId, ready?.rootPath, ready?.serverId, ready?.workspace]); // eslint-disable-line react-hooks/exhaustive-deps
  const [faces, setFaces] = React.useState<TryItFeaturePages>();
  React.useEffect(() => {
    setFaces(undefined);
    if (!project || !lifetime) return undefined;
    const controller = new AbortController();
    const retirement = lifetime.onRetire(() => controller.abort());
    readExistingAppFeaturePages(workspaceFileSystemTargetFromScope(project), controller.signal).then(read => {
      if (controller.signal.aborted || read.state !== 'ready') return;
      setFaces(new Map(read.pages.flatMap(({ page }) => {
        const face = readTryItFeaturePageFace(page, project);
        return face ? [[page.name, face] as const] : [];
      })));
    }, () => undefined);
    return () => { controller.abort(); retirement.dispose(); };
  }, [lifetime, project]);
  return faces;
}
