import * as React from 'react';

import { useSessionWorkspacePreviewTarget } from '@/components/sessions/model/useSessionMachineTarget';
import { useHydrateSession } from '@/hooks/session/useHydrateSessionForRoute';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { workspaceFileSystemTargetFromScope } from '@/sync/ops/workspaceFileSystem/workspaceTarget';

import { readReviewAppMap } from '../start/readReviewAppMap';
import { appMapReadIssue, type AppMapReadIssue } from './appMap/AppMapReadWarning';
import { readExistingAppFeaturePages } from './appMap/readExistingAppFeaturePages';
import { readTryItFeaturePageFace, type TryItFeaturePages } from './ReviewTryItFeatures';

type FeaturePages = Readonly<{ faces: TryItFeaturePages; issue?: AppMapReadIssue }>;
const NO_FACES: TryItFeaturePages = new Map();

/** Read the map from the reviewed checkout. Session reviews and older rounds can find it through the tester. */
export function useTryItFeaturePages(input: Readonly<{
  checkout: Readonly<{ machineId: string; rootPath: string; workspaceId?: string }> | null;
  sessionId: string | null;
  lifetime: ServerAccountScopeLifetime | null;
}>): FeaturePages & Readonly<{ retry(): void; retrying: boolean }> | undefined {
  const { lifetime } = input;
  const { machineId, rootPath, workspaceId } = input.checkout ?? {};
  const sessionId = lifetime && !input.checkout ? input.sessionId : null;
  const serverId = lifetime?.scope.serverId;
  useHydrateSession(sessionId ?? '', 'TryItFeaturePages', { serverId, hydrateMessages: false });
  const target = useSessionWorkspacePreviewTarget(sessionId, serverId);
  const ready = target?.status === 'ready' ? target : null;
  const project = React.useMemo(() => {
    if (serverId && machineId && rootPath) return { serverId, machineId, rootPath, workspaceId };
    return ready ? { serverId: ready.serverId, machineId: ready.machineId, rootPath: ready.rootPath, workspaceId: undefined,
      ...(ready.workspace ? { workspace: ready.workspace } : {}) } : null;
  }, [serverId, machineId, rootPath, workspaceId, ready?.machineId, ready?.rootPath, ready?.serverId, ready?.workspace]); // eslint-disable-line react-hooks/exhaustive-deps
  const [read, setRead] = React.useState<{
    lifetime: ServerAccountScopeLifetime;
    project: NonNullable<typeof project>;
    result: FeaturePages;
    attempt: number;
  }>();
  const [attempt, setAttempt] = React.useState(0);
  const retry = React.useCallback(() => setAttempt(count => count + 1), []);
  React.useEffect(() => {
    if (!project || !lifetime) return undefined;
    const controller = new AbortController();
    const retirement = lifetime.onRetire(() => controller.abort());
    const readPages = async () => {
      if (project.workspaceId) {
        const result = await readReviewAppMap(lifetime.scope,
          { workspaceId: project.workspaceId, machineId: project.machineId }, controller.signal);
        return { pages: result?.state === 'ready' ? result.pages : [], issue: appMapReadIssue(result) };
      }
      const result = await readExistingAppFeaturePages(workspaceFileSystemTargetFromScope(project), controller.signal);
      return { pages: result.state === 'ready' ? result.pages.map(({ page }) => page) : [], issue: appMapReadIssue(result) };
    };
    void readPages().then(({ pages, issue }) => {
      if (controller.signal.aborted) return;
      const faces = new Map(pages.flatMap(page => {
        const face = readTryItFeaturePageFace(page, project);
        return face ? [[page.name, face] as const] : [];
      }));
      setRead({ lifetime, project, attempt, result: { faces, issue } });
    }, () => {
      if (!controller.signal.aborted) setRead({ lifetime, project, attempt, result: { faces: NO_FACES, issue: {} } });
    });
    return () => { controller.abort(); retirement.dispose(); };
  }, [attempt, lifetime, project]);
  const result = read?.lifetime === lifetime && read.project === project ? read.result : undefined;
  const retrying = read !== undefined && read.attempt !== attempt;
  return React.useMemo(() => result && { ...result, retry, retrying }, [result, retry, retrying]);
}
