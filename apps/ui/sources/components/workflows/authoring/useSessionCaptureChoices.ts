import * as React from 'react';
import type { WorkflowSessionCaptureSourcesV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { workflowStepPromptLabel } from '@happier-dev/protocol/workflows/workflowStepLabel';

import { resolveAgentCatalogTitle } from '@/agents/backendCatalog/agentCatalogProjection';
import type { WorkflowCaptureChoices } from '@/components/discussions/DiscussionPatternCapturePanel';
import { useRoleCatalog } from '@/components/roles/catalog/useRoleCatalog';
import { readExecutionRunAgentActivityStatus, resolveAgentActivityStatusPresentation } from '@/components/sessions/agents/presentation/sessionAgentActivityPresentation';
import { resolveRoleDisplayName } from '@/sync/domains/roles/roleCatalog';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import type { useSessionWorkflowCapture } from './useSessionWorkflowCapture';

export type SessionCaptureItem = WorkflowSessionCaptureSourcesV1['items'][number];
type Sources = Readonly<{ items: readonly SessionCaptureItem[] | null; error: unknown }>;

const NO_ITEMS: readonly SessionCaptureItem[] = [];
const GROUPS = [['plan_item', 'planTitle'], ['helper_run', 'helpersTitle'], ['request', 'requestsTitle']] as const;

/** A piece goes by the name its step gets in the editor: what it asks for. */
export function captureStepName(text: string): string | null {
    return workflowStepPromptLabel({ document: { text, references: [], attachments: [] } });
}

export function sessionCaptureItemTitle(item: SessionCaptureItem): string {
    return captureStepName(item.requestText) ?? item.title;
}

function itemState(item: SessionCaptureItem): string | null {
    if (item.kind === 'helper_run') return resolveAgentActivityStatusPresentation(readExecutionRunAgentActivityStatus(item.outcome), item.outcome === 'running').label;
    if (item.kind === 'plan_item' && item.outcome === 'complete') return t('sessionCompanion.plan.stepDone');
    if (item.kind === 'plan_item' && item.outcome === 'active') return t('sessionCompanion.plan.stepCurrent');
    return null;
}

/** What a Session did, as rows to choose from: its plan, its helpers and what the person asked. Closed, it reads nothing. */
export function useSessionCaptureChoices({ capture, serverId, accountLifetime, open }: Readonly<{
    capture: Pick<ReturnType<typeof useSessionWorkflowCapture>, 'loadSources'>;
    serverId: string;
    accountLifetime: ServerAccountScopeLifetime;
    open: boolean;
}>) {
    const [sources, setSources] = React.useState<Sources>({ items: null, error: null });
    const [attempt, setAttempt] = React.useState(0);
    React.useEffect(() => {
        if (!open) return;
        const controller = new AbortController();
        setSources(current => ({ ...current, error: null }));
        capture.loadSources(controller.signal).then(
            ({ items }) => { if (!controller.signal.aborted) setSources({ items, error: null }); },
            (error: unknown) => { if (!controller.signal.aborted) setSources(current => ({ ...current, error })); },
        );
        return () => controller.abort();
    }, [attempt, capture, open]);

    const items = sources.items ?? NO_ITEMS;
    const roles = useRoleCatalog(serverId, accountLifetime, items.some(item => item.actor?.kind === 'role'));
    const who = (item: SessionCaptureItem | undefined): string | null => {
        const actor = item?.actor;
        if (!actor) return null;
        return actor.kind === 'agent' ? resolveAgentCatalogTitle(actor.agentTarget.identity.localId)
            : resolveRoleDisplayName(actor.roleId, undefined, {
                entry: roles.entries.find(entry => entry.roleId === actor.roleId) ?? null, status: roles.status });
    };
    const state: WorkflowCaptureChoices['state'] = sources.items !== null ? undefined
        : sources.error !== null ? { kind: 'failed', error: sources.error, onRetry: () => setAttempt(value => value + 1) } : { kind: 'loading' };
    return {
        items,
        who,
        state,
        groups: GROUPS.flatMap(([kind, label]) => {
            const group = items.filter(item => item.kind === kind);
            return group.length === 0 ? [] : [{ id: kind, title: t(`workflows.start.capture.session.${label}`), items: group.map(item => {
                const facts = [item.kind === 'helper_run' ? item.title : null, who(item), itemState(item)].filter(Boolean);
                return { id: item.id, title: sessionCaptureItemTitle(item), detail: facts.length ? facts.join(' · ') : undefined };
            }) }];
        }),
    };
}
