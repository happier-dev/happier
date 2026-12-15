import * as React from 'react';
import type { ReviewCreationAudienceV1 } from '@happier-dev/protocol/reviews/reviewCreationAudienceV1';
import { resolveSessionProjectContextSourceV1, type ProjectContextSourceResolutionV1 } from '@happier-dev/protocol/projects/projectListProjectionV1';
import { resolveSessionProjectKeyV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';

import { readReviewCreationAudience, type ReviewCreationAudienceRefusal } from '@/sync/api/reviews/creationAudience';
import {
  areServerAccountScopesEqual,
  type ServerAccountScope,
} from '@/sync/domains/scope/serverAccountScope';
import { readSessionAcceptedWorkspaceContext } from '@/sync/domains/session/sessionAcceptedWorkspace';
import {
  readProjectAccountWorkspaceRefs,
  useProjectAccountRows,
  type ProjectAccountRowsSnapshot,
} from '@/sync/domains/workspaces/projectAccountRows';
import { workspaceRefResolutionContextV1 } from '@/sync/domains/workspaces/workspaceRefs';

/**
 * What Start hands the Review writer to find its Project: the Session itself, or a detached start's Machine and folder.
 * `session: null` is a Session this device has not opened yet.
 */
export type ReviewStartProjectSubject =
  | Readonly<{ kind: 'session'; session: Parameters<typeof readSessionAcceptedWorkspaceContext>[0] | null }>
  | Readonly<{ kind: 'detached'; machineId: string; directory: string }>;

/**
 * `none`: a personal or no-Project start, or a draft that asks for no preview; nothing is read.
 * `project_association_unavailable` is the writer's own refusal: Start fails on it.
 */
export type ReviewStartAudience =
  | Readonly<{ kind: 'none' }>
  | Readonly<{ kind: 'resolving' }>
  | Readonly<{ kind: 'unavailable' }>
  | Readonly<{ kind: 'refused'; code: ReviewCreationAudienceRefusal | 'project_association_unavailable' }>
  | Readonly<{ kind: 'teams'; teams: ReviewCreationAudienceV1['teams'] }>;

const NONE: ReviewStartAudience = Object.freeze({ kind: 'none' });
const RESOLVING: ReviewStartAudience = Object.freeze({ kind: 'resolving' });
const UNAVAILABLE: ReviewStartAudience = Object.freeze({ kind: 'unavailable' });
const ASSOCIATION_UNAVAILABLE: ReviewStartAudience = Object.freeze({ kind: 'refused', code: 'project_association_unavailable' });

/**
 * The Team audience a new Review would get, previewed once per selected Project Source. The Project Source follows the
 * Review writer (`resolveReviewProjectSourceV1`): a Session start reads the Session's accepted association through the
 * owner `session.status.get` uses, never its path; a detached start resolves the Machine and folder Start sends. The
 * writer admits the audience again at Start, so this preview is advisory.
 */
export function useReviewCreationAudience(
  params: Readonly<{
    scope: ServerAccountScope | null;
    subject: ReviewStartProjectSubject | null;
    enabled: boolean;
  }>,
): ReviewStartAudience {
  const { scope, subject } = params;
  const demanded = params.enabled && scope !== null && subject !== null;
  // A primitive: an unrelated Project push re-runs the selector but never re-renders the sheet.
  const source = useProjectAccountRows(
    (rows) => (demanded ? readProjectSource(rows, scope, subject) : null),
    demanded,
  );
  const [settled, setSettled] = React.useState<Readonly<{
    key: string;
    audience: ReviewStartAudience;
  }> | null>(null);
  const sourceId = source?.startsWith('source:') ? source.slice('source:'.length) : null;
  const key =
    scope && sourceId !== null
      ? JSON.stringify([scope.serverId, scope.accountId, sourceId])
      : null;
  React.useEffect(() => {
    if (!scope || sourceId === null || key === null) return;
    const controller = new AbortController();
    void readReviewCreationAudience(scope, sourceId, controller.signal)
      .then(
        (result): ReviewStartAudience =>
          result.kind === 'completed'
            ? { kind: 'teams', teams: result.value.teams }
            : result.kind === 'refused' ? { kind: 'refused', code: result.code } : { kind: 'unavailable' },
        (): ReviewStartAudience => ({ kind: 'unavailable' }),
      )
      .then((audience) => {
        if (!controller.signal.aborted) setSettled({ key, audience });
      });
    return () => controller.abort();
    // `key` names the Account and Project Source; the scope object itself may be rebuilt equal.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  if (!demanded || source === 'personal') return NONE;
  if (source === null) return RESOLVING;
  if (source === 'unreadable') return UNAVAILABLE;
  if (source === 'unavailable') return ASSOCIATION_UNAVAILABLE;
  return settled?.key === key ? settled.audience : RESOLVING;
}

/** `unreadable`: the opened census belongs to another Account, so this start's Project can't be previewed. */
type ReviewStartProjectSource = `source:${string}` | 'personal' | 'unavailable' | 'unreadable';

/** The writer's Project resolution over the opened census: `null` while the census is still being read. */
function readProjectSource(
  rows: ProjectAccountRowsSnapshot | null,
  scope: ServerAccountScope | null,
  subject: ReviewStartProjectSubject | null,
): ReviewStartProjectSource | null {
  if (!rows || !scope || !subject) return null;
  if (!areServerAccountScopesEqual(rows.scope, scope)) return 'unreadable';
  const workspaceRefs = readProjectAccountWorkspaceRefs({ projectAccountRows: rows });
  if (!workspaceRefs && (rows.status === 'idle' || rows.status === 'loading' || rows.status === 'ready')) return null;
  if (subject.kind === 'session') {
    return subject.session
      ? projectSourceFact(readSessionAcceptedWorkspaceContext(subject.session, scope, rows).projectContextSource)
      : null;
  }
  const placement = { machineId: subject.machineId, path: subject.directory };
  return projectSourceFact(resolveSessionProjectContextSourceV1({
    resolution: rows.sessionProjectKeyResolver?.(placement, scope.serverId)
      ?? resolveSessionProjectKeyV1(placement, scope.serverId, workspaceRefs, workspaceRefResolutionContextV1()),
    workspaceRefs: workspaceRefs ?? [],
  }));
}

/** One comparable fact, so the selector's result stays equal across unrelated Project pushes. */
function projectSourceFact(source: ProjectContextSourceResolutionV1): ReviewStartProjectSource {
  return source.kind === 'source' ? `source:${source.sourceId}` : source.kind;
}
