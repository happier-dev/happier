import * as React from 'react';
import type { AutomationsSectionProps } from '@happier-dev/plugin-ui/components';
import { normalizeScmHostingRepositoryIdentity, sameScmHostingRepositoryIdentity } from '@happier-dev/protocol/scm/hostingRepositoryIdentity';
import type { WorkflowAttachedTriggerV1, WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { arePluginContributionIdentitiesEqual } from '@/sync/domains/automations/pluginEventAutomationCurrentness';
import type { PluginEventAutomationEditSeed } from '@/sync/domains/automations/pluginEventAutomationEditSeed';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';

import type { AttachedTriggerPage, useWorkflowTriggerSets } from './useWorkflowTriggerSets';

type PullRequestScope = NonNullable<AutomationsSectionProps['pullRequestScope']>;
type LifecycleEventRead = Readonly<{
    candidates: readonly WorkflowAttachedTriggerV1[];
    lifetime: ServerAccountScopeLifetime;
    seeds: readonly PluginEventAutomationEditSeed[] | null;
    failure?: unknown;
}>;
const EMPTY_ATTACHMENTS: readonly WorkflowAttachedTriggerV1[] = [];
// GitHub and Bitbucket Cloud setup omit a deployment from their saved repository selectors. The values mirror the
// cloud origins owned by the scm-github and scm-bitbucket adapters (`BITBUCKET_URL_SAFETY.allowedBaseUrls`). The seed
// is the Account's stored trigger content, so legacy rows cannot gain a `baseUrl` without a persisted-format migration.
const CLOUD_EVENT_DEPLOYMENTS = { github: 'https://github.com', bitbucket: 'https://bitbucket.org' } as const;

function matchesLifecycleEvent(seed: PluginEventAutomationEditSeed, scope: PullRequestScope): boolean {
    const kind = scope.repository.kind;
    const config = seed.source.sourceConfig;
    const configured = config && typeof config === 'object' && 'repository' in config ? config.repository : null;
    if (!configured || typeof configured !== 'object' || !('nameWithOwner' in configured)) return false;
    const deployment = kind === 'github' || kind === 'bitbucket' ? CLOUD_EVENT_DEPLOYMENTS[kind]
        : 'baseUrl' in configured ? configured.baseUrl : undefined;
    const repository = normalizeScmHostingRepositoryIdentity({ kind, deployment, repository: configured.nameWithOwner });
    return sameScmHostingRepositoryIdentity(scope.repository, repository) && seed.filter?.all.some(clause =>
        clause.field === '/pullRequest/number' && (clause.op === 'eq' ? clause.value === scope.number
            : clause.op === 'in' && clause.values.length === 1 && clause.values[0] === scope.number)) === true;
}

/** Use the admitted Session attachment page and the existing exact Event editor reads. */
export function useSessionPullRequestTriggerSelection(input: Readonly<{
    scope?: PullRequestScope;
    attachments?: AttachedTriggerPage;
    sessionRead: ReturnType<typeof useWorkflowTriggerSets>;
    lifetime: ServerAccountScopeLifetime | null | undefined;
    demanded: boolean;
}>): Readonly<{
    page: AttachedTriggerPage | undefined;
    status: 'ready' | 'loading' | 'failed';
    failure?: unknown;
    retry(): void;
}> {
    const { scope, attachments, sessionRead, lifetime, demanded } = input;
    const [opened, setOpened] = React.useState<LifecycleEventRead | null>(null);
    const [attempt, setAttempt] = React.useState(0);
    const supportsBuiltInTriggers = scope?.repository.kind === 'github' && scope.repository.deployment === CLOUD_EVENT_DEPLOYMENTS.github;
    const pluginId = scope?.lifecycleEvent?.pluginId;
    const localId = scope?.lifecycleEvent?.localId;
    const candidates = React.useMemo(() => pluginId && localId && attachments ? attachments.attached.filter(attachment =>
        attachment.relation === 'direct' && attachment.summary.kind === 'pluginEvent'
        && arePluginContributionIdentitiesEqual(attachment.summary.eventRef, { pluginId, localId })) : EMPTY_ATTACHMENTS,
    [attachments, pluginId, localId]);

    React.useEffect(() => {
        if (!demanded || !lifetime?.isCurrent() || candidates.length === 0) return;
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        void import('@/sync/sync').then(({ sync }) => sync.getAutomationPluginEventEditSeeds(candidates, controller.signal,
            { accountLifetime: lifetime })).then(seeds => {
            if (!controller.signal.aborted && lifetime.isCurrent()) setOpened({ candidates, lifetime, seeds });
        }).catch(failure => {
            if (!controller.signal.aborted && lifetime.isCurrent()) setOpened({ candidates, lifetime, seeds: null, failure });
        });
        return () => { controller.abort(); retirement.dispose(); };
    }, [demanded, lifetime, candidates, attempt]);

    const current = opened?.candidates === candidates && opened.lifetime === lifetime ? opened : null;
    const page = React.useMemo(() => {
        if (!scope || !attachments) return attachments;
        const matched = new Set<WorkflowAttachedTriggerV1>();
        current?.seeds?.forEach((seed, index) => {
            const attachment = candidates[index];
            if (attachment && seed.expectedTriggerRevision === attachment.revision && matchesLifecycleEvent(seed, scope)) matched.add(attachment);
        });
        const prTriggers = new Map<string, ReadonlyMap<string, WorkflowTriggerSetV1['triggers'][number]>>();
        if (supportsBuiltInTriggers) {
            for (const set of sessionRead.sets) prTriggers.set(set.automationId, new Map(set.triggers.map(trigger => [trigger.id, trigger])));
        }
        return { ...attachments, skippedNotSharedCount: 0, attached: attachments.attached.filter(attachment => {
            if (matched.has(attachment)) return true;
            if (attachment.relation !== 'direct' || (attachment.summary.kind !== 'prComment' && attachment.summary.kind !== 'ciFailed')) return false;
            const trigger = prTriggers.get(attachment.automationId)?.get(attachment.triggerId);
            if (!trigger || !('pullRequest' in trigger) || trigger.revision !== attachment.revision || trigger.pullRequest?.number !== scope.number) return false;
            const repository = normalizeScmHostingRepositoryIdentity({ ...scope.repository, repository: trigger.pullRequest.repository });
            return sameScmHostingRepositoryIdentity(scope.repository, repository);
        }) };
    }, [scope, attachments, candidates, current, sessionRead.sets, supportsBuiltInTriggers]);

    const retry = React.useCallback(() => {
        sessionRead.retry();
        setAttempt(value => value + 1);
    }, [sessionRead.retry]);
    if (!scope) return { page, status: 'ready', retry };
    const needsSessionSets = supportsBuiltInTriggers && attachments?.attached.some(attachment => attachment.relation === 'direct'
            && (attachment.summary.kind === 'prComment' || attachment.summary.kind === 'ciFailed')) === true;
    if (needsSessionSets && sessionRead.status === 'failed') return { page, status: 'failed', failure: sessionRead.failure, retry };
    if (current?.seeds === null) return { page, status: 'failed', retry, failure: current.failure
        ?? new WorkflowActionError({ message: 'source_unavailable', rawCode: 'source_unavailable' }) };
    const waiting = (needsSessionSets && sessionRead.status === 'loading') || (candidates.length > 0 && current === null);
    return { page, status: waiting ? 'loading' : 'ready', retry };
}
