import type { Href } from '@/components/appShell/workspace/destinationRoute';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { createWorkflowRunRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { t } from '@/text';

/** The Session or Workflow Run an unsaved Preset or Crew was made from. */
export type DraftSource = Readonly<{ name: string } & ({ sessionId: string } | { runId: string })>;

/** What the editor says about where its draft came from. */
export function draftSourceFact(source: DraftSource): Readonly<{ key: 'fromSession' | 'fromRun'; text: string }> {
    return 'runId' in source ? { key: 'fromRun', text: t('workflows.start.capture.subtitle', { title: source.name }) }
        : { key: 'fromSession', text: t('crews.fromNamedSession', { name: source.name }) };
}

export function draftSourceHref(source: DraftSource, serverId: string | undefined): Href {
    return ('runId' in source ? createWorkflowRunRoute(source.runId, serverId)
        : buildScopedSessionRouteHref({ sessionId: source.sessionId, serverId })) as Href;
}
