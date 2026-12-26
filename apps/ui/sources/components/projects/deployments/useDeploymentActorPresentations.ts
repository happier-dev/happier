import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { ActionActorV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { resolveAgentCatalogTitle } from '@/agents/backendCatalog/agentCatalogProjection';
import { useDiscussionParticipantProfiles } from '@/components/discussions/useDiscussionParticipantProfiles';
import { resolveAccountActorPresentation, resolveUnknownAccountActorName } from '@/sync/domains/account/accountActorPresentation';
import { areServerAccountScopesEqual, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useSessionContentDemand } from '@/sync/domains/session/useSessionContentDemand';
import { getStorage, useStorage } from '@/sync/domains/state/storageStore';
import { refreshWorkflowRunsByIds } from '@/sync/engine/workflows/refreshWorkflowRun';
import { readAutomationDefinitionDisplaysByIds } from '@/sync/engine/automations/syncAutomations';
import { readAccountApiTokenLabel } from '@/sync/ops/account/readAccountApiTokenLabel';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { workflowRunStoreKey } from '@/sync/store/domains/workflowRuns';
import { buildSessionListReachabilityRenderableKey, useSessionListRowRenderablesForItems } from '@/sync/store/hooks';

export type DeploymentActorPresentation = Readonly<{
    actorKind: ActionActorV1['actorKind'] | null;
    displayName: string | null;
    mcpClientName?: string;
    avatar?: ReturnType<typeof resolveAccountActorPresentation>['avatar'];
    onBehalfOf: Readonly<{ serverId: string; accountId: string; displayName: string }> | null;
}>;

/** Display facts for the admitted actors, in the same order as the supplied records. */
export function useDeploymentActorPresentations(input: Readonly<{
    actors: readonly (ActionActorV1 | null | undefined)[];
    scope: ServerAccountScope;
    accountLifetime: ServerAccountScopeLifetime | null;
    active: boolean;
}>): readonly DeploymentActorPresentation[] {
    const { actors, scope, accountLifetime } = input;
    const subscribe = React.useCallback((notify: () => void) => {
        const retirement = accountLifetime?.onRetire(notify);
        return () => retirement?.dispose();
    }, [accountLifetime]);
    const isCurrent = React.useSyncExternalStore(subscribe,
        () => accountLifetime?.isCurrent() === true && areServerAccountScopesEqual(accountLifetime.scope, scope),
        () => false);
    const active = input.active && isCurrent;
    const accountIds = React.useMemo(() => active ? actors.flatMap(actor => actor?.actorKind === 'person' ? [actor.accountId]
        : actor?.onBehalfOf && areServerProfileIdentifiersEquivalent(actor.onBehalfOf.serverId, scope.serverId)
            ? [actor.onBehalfOf.accountId] : []) : [], [active, actors, scope.serverId]);
    const people = useDiscussionParticipantProfiles({ scope, roster: null, accountIds,
        enabled: active && accountIds.length > 0, accountLifetime });

    const mcpCredentialIdsKey = React.useMemo(() => JSON.stringify(active
        ? [...new Set(actors.flatMap(actor => actor?.actorKind === 'person' && actor.accountId === scope.accountId
            && actor.mcpClientCredentialId ? [actor.mcpClientCredentialId] : []))].sort() : []), [active, actors, scope.accountId]);
    const clientNames = useDeploymentMcpClientNames(isCurrent ? accountLifetime : null, mcpCredentialIdsKey);

    const sessionIdsKey = React.useMemo(() => JSON.stringify(active
        ? [...new Set(actors.flatMap(actor => actor?.actorKind === 'agent' ? [actor.sessionId] : []))].sort() : []), [active, actors]);
    const sessionIds = React.useMemo<readonly string[]>(() => JSON.parse(sessionIdsKey), [sessionIdsKey]);
    const addresses = React.useMemo(() => sessionIds.map(sessionId => ({ serverId: scope.serverId, sessionId })), [sessionIds, scope.serverId]);
    useSessionContentDemand(addresses, { tag: 'deployment-actor-presentations', hydrate: 'unsettled',
        contentDemand: 'list-display', active });
    const sessionItems = React.useMemo(() => addresses.map(address => ({ type: 'session' as const, ...address })), [addresses]);
    const rows = useSessionListRowRenderablesForItems(sessionItems);
    const namesBySessionId = React.useMemo(() => new Map(addresses.map(({ serverId, sessionId }) => {
        const key = buildSessionListReachabilityRenderableKey(serverId, sessionId);
        const target = key === null ? null : rows.get(key)?.agentTargetKey;
        return [sessionId, target ? resolveAgentCatalogTitle(target) : null] as const;
    })), [addresses, rows]);

    const runIdsKey = React.useMemo(() => JSON.stringify(active
        ? [...new Set(actors.flatMap(actor => actor?.actorKind === 'workflow' ? [actor.runId] : []))].sort() : []), [active, actors]);
    const runIds = React.useMemo<readonly string[]>(() => JSON.parse(runIdsKey), [runIdsKey]);
    const automationReferencesKey = React.useMemo(() => JSON.stringify(active
        ? actors.flatMap(actor => actor?.actorKind === 'workflow' && actor.automationId
            ? [[actor.runId, actor.automationId]] : []).sort() : []), [active, actors]);
    const automationReferences = React.useMemo<readonly (readonly [string, string])[]>(() => JSON.parse(automationReferencesKey), [automationReferencesKey]);
    const runKeys = React.useMemo(() => runIds.map(runId => workflowRunStoreKey(runId, scope)), [runIds, scope]);
    const runTitles = useStorage(useShallow(state => runKeys.map(key => {
        const metadata = state.workflowRunsById[key]?.metadata;
        return metadata?.kind === 'available' ? metadata.value.title : null;
    })), { workflowRunsById: runKeys });
    const namesByRunId = React.useMemo(() => new Map(runIds.map((runId, index) => [runId, runTitles[index] ?? null] as const)), [runIds, runTitles]);
    const namesByAutomationId = useAutomationActorDisplayNames(isCurrent ? accountLifetime : null, active, runIds, automationReferences, namesByRunId);

    return React.useMemo(() => {
        const personName = (accountId: string): string | null => {
            if (!active) return null;
            const person = people.accounts.get(accountId);
            return person ? resolveAccountActorPresentation(person, scope).name
                : people.status === 'loading' ? null : resolveUnknownAccountActorName('value');
        };
        return actors.map((actor): DeploymentActorPresentation => {
            if (!actor) return { actorKind: null, displayName: null, onBehalfOf: null };
            if (actor.actorKind === 'person') {
                const person = active ? people.accounts.get(actor.accountId) : undefined;
                const view = person ? resolveAccountActorPresentation(person, scope) : null;
                return { actorKind: 'person', displayName: view?.name ?? (active && people.status !== 'loading' ? resolveUnknownAccountActorName('value') : null),
                    ...(view ? { avatar: view.avatar } : {}),
                    ...(actor.accountId === scope.accountId && actor.mcpClientCredentialId
                        ? { mcpClientName: clientNames?.get(actor.mcpClientCredentialId) } : {}), onBehalfOf: null };
            }
            const reference = actor.onBehalfOf;
            const onBehalfOf = reference ? { ...reference, displayName:
                (areServerProfileIdentifiersEquivalent(reference.serverId, scope.serverId) ? personName(reference.accountId) : null)
                    ?? resolveUnknownAccountActorName('value') } : null;
            return { actorKind: actor.actorKind, displayName: actor.actorKind === 'agent'
                ? namesBySessionId.get(actor.sessionId) ?? null : namesByRunId.get(actor.runId)
                    ?? (actor.automationId ? namesByAutomationId.get(actor.automationId) : null) ?? null, onBehalfOf };
        });
    }, [actors, active, scope, people.accounts, people.status, namesBySessionId, namesByRunId, namesByAutomationId, clientNames]);
}


function useDeploymentMcpClientNames(lifetime: ServerAccountScopeLifetime | null, idsKey: string) {
    const [opened, setOpened] = React.useState<Readonly<{
        lifetime: ServerAccountScopeLifetime; idsKey: string; names: ReadonlyMap<string, string>;
    }> | null>(null);
    React.useEffect(() => {
        if (!lifetime || idsKey === '[]') return;
        const ids: string[] = JSON.parse(idsKey);
        const abort = new AbortController();
        const retirement = lifetime.onRetire(() => abort.abort());
        const open = async () => {
            const account = await captureLazyActionAccountContext(lifetime.scope.serverId, abort.signal, undefined, lifetime.scope);
            try {
                const results = await Promise.allSettled(ids.map(async id => {
                    const label = await readAccountApiTokenLabel(id, account, { signal: abort.signal });
                    return label ? [id, label.name] as const : null;
                }));
                if (!abort.signal.aborted) setOpened({ lifetime, idsKey, names: new Map(results.flatMap(result =>
                    result.status === 'fulfilled' && result.value ? [result.value] : [])) });
            } finally {
                account.dispose();
            }
        };
        void open().catch(() => { /* The actor still has an MCP source when its private name is unavailable. */ });
        return () => { abort.abort(); retirement.dispose(); };
    }, [lifetime, idsKey]);
    return opened?.lifetime === lifetime && opened.idsKey === idsKey ? opened.names : null;
}

type AutomationDisplay = { observation: string; name: string | null; status: 'pending' | 'admitted' | 'failed' };
type ActorDisplaySelection = {
    abort: AbortController;
    runReads: Map<string, 'pending' | 'settled'>;
    requestedRuns: ReadonlySet<string>;
    reconcile?: () => void;
    definitions: Map<string, AutomationDisplay>;
    selected: ReadonlySet<string>;
};

const EMPTY_AUTOMATION_NAMES: ReadonlyMap<string, string> = new Map();

function useAutomationActorDisplayNames(
    lifetime: ServerAccountScopeLifetime | null,
    active: boolean,
    runIds: readonly string[],
    automationReferences: readonly (readonly [string, string])[],
    runTitles: ReadonlyMap<string, string | null>,
) {
    const idsKey = React.useMemo(() => JSON.stringify([...new Set(automationReferences.flatMap(([runId, id]) =>
        runTitles.get(runId) ? [] : [id]))].sort()), [automationReferences, runTitles]);
    const ids = React.useMemo<readonly string[]>(() => JSON.parse(idsKey), [idsKey]);
    const scope = lifetime?.scope;
    // Private names come through the scoped opener. Store observations only say which display changed.
    const signals = useStorage(useShallow(state => {
        const inScope = scope && areServerAccountScopesEqual(state.profileScope, scope);
        return ids.flatMap(id => {
            const definition = inScope ? state.automations[id] : null;
            return definition ? [definition.templateVersion, definition.name] : [null, null];
        });
    }), { automations: ids, ...(ids.length > 0 ? { profileScope: true } : {}) });

    const selection = React.useRef<ActorDisplaySelection | null>(null);
    const [published, setPublished] = React.useState<Readonly<{
        lifetime: ServerAccountScopeLifetime; names: ReadonlyMap<string, string>;
    }> | null>(null);
    React.useEffect(() => {
        if (!lifetime) return;
        const abort = new AbortController();
        const retirement = lifetime.onRetire(() => abort.abort());
        selection.current = { abort, runReads: new Map(), requestedRuns: new Set(), definitions: new Map(), selected: new Set() };
        return () => { abort.abort(); retirement.dispose(); selection.current = null; };
    }, [lifetime]);

    React.useEffect(() => {
        const held = selection.current;
        if (!lifetime || !held || !active) return;
        const { runReads, definitions, abort } = held;
        const requestedRuns = new Set(runIds);
        for (const id of held.requestedRuns) if (!requestedRuns.has(id) && runReads.get(id) === 'settled') runReads.delete(id);
        held.requestedRuns = requestedRuns;
        const state = getStorage().getState();
        const missing = runIds.filter(id => !runReads.has(id) && !state.workflowRunsById[workflowRunStoreKey(id, lifetime.scope)]?.summary);
        if (missing.length > 0) {
            // A departing row can rejoin this exact read until it settles. Only the current demand can start a fallback.
            for (const id of missing) runReads.set(id, 'pending');
            void refreshWorkflowRunsByIds(missing, { accountLifetime: lifetime, fence: lifetime, signal: abort.signal }).catch(() => {}).then(() => {
                if (abort.signal.aborted) return;
                let affectsSelection = false;
                for (const id of missing) {
                    if (held.requestedRuns.has(id)) {
                        runReads.set(id, 'settled');
                        affectsSelection = true;
                    } else runReads.delete(id);
                }
                if (affectsSelection) held.reconcile?.();
            });
        }
        const checkedDefinitions = new Set<string>();
        const publish = () => {
            const names = new Map<string, string>();
            for (const [id, entry] of definitions) {
                if (held.selected.has(id)) {
                    if (entry.name !== null) names.set(id, entry.name);
                } else if (entry.status !== 'pending') definitions.delete(id);
            }
            setPublished(previous => previous?.lifetime === lifetime && previous.names.size === names.size
                && [...names].every(([id, name]) => previous.names.get(id) === name) ? previous : { lifetime, names });
        };
        const reconcile = async () => {
            if (abort.signal.aborted) return;
            // A newly admitted Run title wins before any private Automation fallback is read.
            const runs = getStorage().getState().workflowRunsById;
            const selected = new Set<string>();
            const readyDefinitions = new Set<string>();
            for (const [runId, id] of automationReferences) {
                const run = runs[workflowRunStoreKey(runId, lifetime.scope)];
                if (run?.metadata?.kind === 'available' && run.metadata.value.title) continue;
                selected.add(id);
                if (run?.summary || runReads.get(runId) !== 'pending') readyDefinitions.add(id);
            }
            held.selected = selected;
            const pending = new Map<string, AutomationDisplay>();
            for (const [index, id] of ids.entries()) {
                if (!readyDefinitions.has(id) || checkedDefinitions.has(id)) continue;
                // A failed definition is eligible again on the next demand revision.
                checkedDefinitions.add(id);
                const observation = JSON.stringify([signals[index * 2], signals[index * 2 + 1]]);
                const previous = definitions.get(id);
                if (previous?.observation === observation && previous.status !== 'failed') continue;
                const entry: AutomationDisplay = { observation, name: previous?.name ?? null, status: 'pending' };
                definitions.set(id, entry);
                pending.set(id, entry);
            }
            if (definitions.size > 0) publish();
            if (pending.size === 0) return;
            let resolved: Map<string, string> | undefined;
            try {
                const names = await readAutomationDefinitionDisplaysByIds([...pending.keys()], { accountLifetime: lifetime, signal: abort.signal });
                resolved = new Map(names.map(row => [row.automationId, row.displayName]));
            } catch {
                // A failed read leaves the last admitted display available until a replacement is admitted.
            }
            if (abort.signal.aborted) return;
            for (const [id, entry] of pending) {
                if (definitions.get(id) !== entry) continue;
                entry.status = resolved ? 'admitted' : 'failed';
                if (resolved) entry.name = resolved.get(id) ?? null;
            }
            publish();
        };
        held.reconcile = () => { void reconcile(); };
        held.reconcile();
        return () => { held.reconcile = undefined; };
    }, [lifetime, active, runIds, automationReferences, ids, signals]);
    return active && lifetime && published?.lifetime === lifetime ? published.names : EMPTY_AUTOMATION_NAMES;
}
