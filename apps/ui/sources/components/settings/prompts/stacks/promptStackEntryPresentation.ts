import type { PromptStackEntryV1 } from '@happier-dev/protocol/prompts/library/promptStacksV1';
import * as React from 'react';

import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { areServerProfileIdentifiersEquivalent, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { useActiveServerAccountScope, useActiveServerAccountScopeLifetime, useArtifactRows } from '@/sync/domains/state/storage';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { presentLockedArtifact, type LockedArtifactPresentation } from '@/components/artifacts/presentLockedArtifact';
import { memoryDocumentHref } from '@/components/memory/memoryDocumentRoutes';
import { promptCollectionItemHref } from '@/components/settings/prompts/collection/promptCollectionRoutes';
import { t } from '@/text';
import { HappyError } from '@/utils/errors/errors';
import { useServerCredentialAccountScopeStates } from '@/sync/domains/scope/useServerCredentialAccountScopes';

import { promptStackArtifactPresentation, UNKNOWN_PROMPT_STACK_PRESENTATION as UNKNOWN, type PromptStackEntryPresentation } from './promptStackDocumentChoices';
export { promptStackArtifactPresentation, type PromptStackEntryPresentation } from './promptStackDocumentChoices';
export type PromptStackEntryPresentationStatus = 'loading' | 'ready' | 'missing' | 'unavailable';

export function isPromptStackEntryUnavailable(status: PromptStackEntryPresentationStatus): boolean {
    return status === 'missing' || status === 'unavailable';
}
export type PromptStackEntryPresentations = ((entry: PromptStackEntryV1) => PromptStackEntryPresentation) & Readonly<{
    status: (entry: PromptStackEntryV1) => PromptStackEntryPresentationStatus;
    retryHeaders: () => void;
    /** An entry whose key is still on its way: its kind as the Home serves it, and the words for it. */
    locked: (entry: PromptStackEntryV1) => PromptStackLockedEntry | null;
}>;
export type PromptStackLockedEntry = LockedArtifactPresentation & Readonly<{ kind: PromptStackEntryPresentation['kind'] }>;

function lockedEntry(artifact: Extract<DecryptedArtifact, { isDecrypted: false }>): PromptStackLockedEntry {
    return { ...presentLockedArtifact(artifact), kind: artifact.kindHint === 'prompt_bundle.v2' ? 'skill'
        : promptStackArtifactPresentation({ kind: artifact.kindHint }, artifact.access).kind };
}

function presentationIsAvailable(entry: PromptStackEntryV1, value: PromptStackEntryPresentation): boolean {
    return value.kind !== 'unknown' && (entry.ref.kind === 'bundle') === (value.kind === 'skill');
}

/** Display facts belong to the admitted Home/Account lifetime, never to a bare Artifact id. */
export function usePromptStackEntryPresentations(entries: readonly PromptStackEntryV1[], serverId: string): PromptStackEntryPresentations {
    const activeScope = useActiveServerAccountScope(serverId);
    const [refresh, reload] = React.useReducer((value: number) => value + 1, 0);
    const lifetime = useActiveServerAccountScopeLifetime();
    const home = (entry: PromptStackEntryV1) => {
        const target = resolveServerProfileScopeIdForIdentifier(entry.ref.serverId?.trim() || serverId);
        return activeScope && areServerProfileIdentifiersEquivalent(target, activeScope.serverId) ? activeScope.serverId : target;
    };
    const artifacts = useArtifactRows(entries.filter(entry => home(entry) === activeScope?.serverId).map(entry => entry.ref.artifactId));
    const activeHeaders = React.useMemo(() => new Map(artifacts.flatMap(artifact => !artifact || artifact.draft ? [] : [[artifact.id,
        artifact.isDecrypted === false ? UNKNOWN : promptStackArtifactPresentation(artifact.header, artifact.access)] as const])), [artifacts]);
    const activeLocked = React.useMemo(() => new Map(artifacts.flatMap(artifact => artifact && !artifact.draft && artifact.isDecrypted === false
        ? [[artifact.id, lockedEntry(artifact)] as const] : [])), [artifacts]);
    const requested = new Map<string, PromptStackEntryV1['ref']>();
    for (const entry of entries) {
        const target = home(entry);
        if (target === activeScope?.serverId && activeHeaders.has(entry.ref.artifactId)) continue;
        requested.set(JSON.stringify([target, entry.ref.artifactId]), { ...entry.ref, serverId: target });
    }
    const requestKey = JSON.stringify([...requested.values()]);
    const refs = React.useMemo(() => [...requested.values()], [requestKey]);
    const scopeStates = useServerCredentialAccountScopeStates(refs.map(ref => ref.serverId));
    const scopeKey = JSON.stringify([activeScope?.serverId, activeScope?.accountId, serverId]);
    type Fact = Readonly<{
        value: PromptStackEntryPresentation;
        status: Exclude<PromptStackEntryPresentationStatus, 'loading'>;
        retainExisting: boolean;
        locked: PromptStackLockedEntry | null;
        isCurrent: () => boolean;
    }>;
    const hasConfirmedFact = (fact: Fact | undefined) => fact !== undefined
        && (fact.status === 'missing' || fact.value.kind !== 'unknown');
    type Read = Readonly<{ key: string; facts: ReadonlyMap<string, Fact> }>;
    const [read, setRead] = React.useState<Read | null>(null);
    React.useEffect(() => {
        const controller = new AbortController();
        const accounts: LazyActionAccountContext[] = [];
        const retirements: Readonly<{ dispose(): void }>[] = [];
        const refreshers = new Map<string, () => void>();
        const requests = new Set<AbortController>();
        const byHome = new Map<string, PromptStackEntryV1['ref'][]>();
        for (const ref of refs) {
            const target = ref.serverId ?? serverId;
            byHome.set(target, [...(byHome.get(target) ?? []), ref]);
        }
        setRead(previous => {
            if (!previous || previous.key !== scopeKey) return null;
            const facts = new Map([...previous.facts].filter(([key]) => requested.has(key)));
            return facts.size === previous.facts.size ? previous : { key: scopeKey, facts };
        });
        const unsubscribeChanges = subscribeHomeAccountChange(event => {
            // Consume the producer's exact decision; coarse/unknown wakes still refresh access facts.
            if (event.profileCatalogAffects === false) return;
            // A precise Artifact wake can exclude unrelated ids even when its
            // broader Profile/catalog decision is true. Coarse recovery wakes
            // still refresh the requested headers through the same reader.
            if (event.changeKinds?.every(kind => kind === 'artifact')) {
                if (event.entityIds && !refs.some(ref => areServerProfileIdentifiersEquivalent(event.serverId, ref.serverId ?? serverId)
                    && event.entityIds!.includes(ref.artifactId))) return;
            }
            for (const [target, refresh] of refreshers)
                if (areServerProfileIdentifiersEquivalent(event.serverId, target)) refresh();
        }, { serverIds: [...byHome.keys()], includeCatchUpPending: 'recovery', reconnect: 'refresh' });
        if (lifetime) retirements.push(lifetime.onRetire(reload));
        void Promise.all([...byHome].map(async ([target, group]) => {
            try {
                const binding = scopeStates.get(target)?.binding;
                if (!binding?.isCurrent()) return;
                const [{ captureLazyActionAccountContext, readLockedArtifact }, { withUiPromptLibraryArtifactReader }] = await Promise.all([
                    import('@/sync/ops/actions/actionAccountContext'), import('@/sync/ops/promptLibrary/promptLibraryArtifactStore'),
                ]);
                const account = await captureLazyActionAccountContext(target, controller.signal);
                if (controller.signal.aborted) { account.dispose(); return; }
                accounts.push(account);
                if (!binding.isCurrent() || binding.accountId !== account.accountId) return;
                retirements.push(account.accountLifetime.onRetire(reload));
                let pending: AbortController | null = null;
                const refreshHeaders = async () => {
                    pending?.abort();
                    const request = new AbortController();
                    pending = request;
                    requests.add(request);
                    try {
                        const headers = await withUiPromptLibraryArtifactReader(reader => reader.readArtifactHeaders(group),
                            { serverId: target, signal: request.signal, accountContext: account });
                        const facts = group.map((ref, index) => {
                            let value = UNKNOWN;
                            let status: Fact['status'] = 'ready';
                            let retainExisting = false;
                            let locked: Fact['locked'] = null;
                            try {
                                const header = headers[index];
                                if (header.status === 'rejected') throw header.reason;
                                const artifact = header.value;
                                if (artifact === null) status = 'missing';
                                else value = promptStackArtifactPresentation(artifact.header, artifact.access);
                            } catch (error) {
                                // A retryable transport failure establishes no
                                // revocation. Keep an admitted retained fact, but
                                // publish the failed coverage when no fact exists.
                                status = 'unavailable';
                                retainExisting = error instanceof HappyError && error.canTryAgain;
                                const artifact = readLockedArtifact(error);
                                if (artifact) locked = lockedEntry(artifact);
                            }
                            if (status === 'ready' && value.kind === 'unknown') status = 'unavailable';
                            return [JSON.stringify([target, ref.artifactId]), { value, status, retainExisting, locked,
                                isCurrent: binding.isCurrent }] as const;
                        });
                        account.assertCurrent();
                        if (!request.signal.aborted && !controller.signal.aborted && binding.isCurrent() && (!lifetime || lifetime.isCurrent()))
                            setRead(previous => {
                                const baseline = previous?.key === scopeKey ? previous.facts : new Map<string, Fact>();
                                let next: Map<string, Fact> | undefined;
                                for (const fact of facts) {
                                    if (!fact) continue;
                                    const [key, incoming] = fact;
                                    const old = baseline.get(key);
                                    if (incoming.retainExisting && hasConfirmedFact(old)) continue;
                                    if (old?.isCurrent === incoming.isCurrent && old.value.kind === incoming.value.kind
                                        && old.value.title === incoming.value.title && old.value.headerKind === incoming.value.headerKind
                                        && old.value.access === incoming.value.access && old.status === incoming.status
                                        && old.locked?.title === incoming.locked?.title && old.locked?.kind === incoming.locked?.kind) continue;
                                    if (!next) next = new Map(baseline);
                                    next.set(key, incoming);
                                }
                                return !next && previous?.key === scopeKey ? previous : { key: scopeKey, facts: next ?? baseline };
                            });
                    } catch {
                        // A batch-level transport failure settles coverage for
                        // new refs, but cannot replace an admitted retained fact.
                        if (!request.signal.aborted && !controller.signal.aborted && binding.isCurrent()
                            && (!lifetime || lifetime.isCurrent()))
                            setRead(previous => {
                                const baseline = previous?.key === scopeKey ? previous.facts : new Map<string, Fact>();
                                let next: Map<string, Fact> | undefined;
                                for (const ref of group) {
                                    const key = JSON.stringify([target, ref.artifactId]);
                                    const old = baseline.get(key);
                                    if (hasConfirmedFact(old)) continue;
                                    if (old?.status === 'unavailable' && old.isCurrent === binding.isCurrent) continue;
                                    if (!next) next = new Map(baseline);
                                    next.set(key, { value: UNKNOWN, status: 'unavailable', retainExisting: true, locked: null,
                                        isCurrent: binding.isCurrent });
                                }
                                return !next && previous?.key === scopeKey ? previous : { key: scopeKey, facts: next ?? baseline };
                            });
                    }
                    finally { requests.delete(request); }
                };
                refreshers.set(target, () => { void refreshHeaders(); });
                await refreshHeaders();
            } catch { /* Missing, locked, unavailable or retired headers remain explicitly unknown. */ }
        }));
        return () => {
            unsubscribeChanges(); for (const retirement of retirements) retirement.dispose();
            controller.abort(); for (const request of requests) request.abort();
            for (const account of accounts) account.dispose();
        };
    }, [refs, scopeStates, scopeKey, serverId, lifetime, refresh]);
    const presentation = React.useCallback((entry: PromptStackEntryV1) => {
        if (lifetime && !lifetime.isCurrent()) return UNKNOWN;
        const target = home(entry);
        const active = activeScope && areServerProfileIdentifiersEquivalent(target, activeScope.serverId);
        const local = active && lifetime?.isCurrent() ? activeHeaders.get(entry.ref.artifactId) : undefined;
        const key = JSON.stringify([active ? activeScope.serverId : target, entry.ref.artifactId]);
        const remote = requested.has(key) && read?.key === scopeKey ? read.facts.get(key) : undefined;
        const value = local ?? (remote?.isCurrent() ? remote.value : UNKNOWN);
        return (entry.ref.kind === 'bundle') === (value.kind === 'skill') ? value : UNKNOWN;
    }, [activeHeaders, activeScope, lifetime, read, scopeKey, serverId, requestKey]);
    const status = React.useCallback((entry: PromptStackEntryV1): PromptStackEntryPresentationStatus => {
        if (lifetime && !lifetime.isCurrent()) return 'unavailable';
        const target = home(entry);
        const active = activeScope && areServerProfileIdentifiersEquivalent(target, activeScope.serverId);
        const local = active && lifetime?.isCurrent() ? activeHeaders.get(entry.ref.artifactId) : undefined;
        if (local) return presentationIsAvailable(entry, local) ? 'ready' : 'unavailable';
        const key = JSON.stringify([active ? activeScope.serverId : target, entry.ref.artifactId]);
        if (!requested.has(key)) return 'ready';
        const remote = read?.key === scopeKey ? read.facts.get(key) : undefined;
        if (!remote?.isCurrent()) {
            const resolution = scopeStates.get(target)?.resolution.kind;
            return !resolution || resolution === 'resolving' || resolution === 'bound' ? 'loading' : 'unavailable';
        }
        if (remote.status === 'missing') return 'missing';
        return remote.status === 'ready' && presentationIsAvailable(entry, remote.value) ? 'ready' : 'unavailable';
    }, [activeHeaders, activeScope, lifetime, read, scopeKey, scopeStates, serverId, requestKey]);
    const locked = React.useCallback((entry: PromptStackEntryV1): PromptStackLockedEntry | null => {
        if (status(entry) !== 'unavailable') return null;
        const target = home(entry);
        const active = activeScope && areServerProfileIdentifiersEquivalent(target, activeScope.serverId);
        const local = active && lifetime?.isCurrent() ? activeLocked.get(entry.ref.artifactId) : undefined;
        const remote = read?.key === scopeKey ? read.facts.get(JSON.stringify([active ? activeScope.serverId : target, entry.ref.artifactId])) : undefined;
        return local ?? (remote?.isCurrent() ? remote.locked : null);
    }, [activeLocked, activeScope, lifetime, read, scopeKey, serverId, status]);
    return React.useMemo(() => Object.assign(presentation, { status, locked, retryHeaders: reload }), [presentation, status, locked, reload]);
}

/** Where an entry's text goes, in the words every Context list uses. */
export function promptStackPlacementLabel(placement: PromptStackEntryV1['placement']): string {
    return placement === 'skill_instructions' ? t('promptLibrary.stackPlacementSkill')
        : placement === 'composer_insert' ? t('promptLibrary.stackPlacementComposer') : t('promptLibrary.stackPlacementSystem');
}

export function promptStackEntryTitle(entry: PromptStackEntryV1, presentations: PromptStackEntryPresentations): string {
    return presentations(entry).title || t('promptLibrary.untitledPrompt');
}

/** A context entry is memory when its document is a `memory_doc.v1` Artifact (never by entry id). */
export function isMemoryStackEntry(entry: PromptStackEntryV1, presentations: PromptStackEntryPresentations): boolean {
    return presentations(entry).kind === 'memory';
}

/** The library editor of an entry's document. */
export function promptStackEntryHref(entry: PromptStackEntryV1, kind: PromptStackEntryPresentation['kind'], serverId: string): string | null {
    if (kind === 'unknown') return null;
    const target = entry.ref.serverId?.trim() || serverId;
    return kind === 'memory' ? memoryDocumentHref(entry.ref, { serverId: target })
        : promptCollectionItemHref(kind === 'skill' ? 'bundle' : 'doc', entry.ref.artifactId, { serverId: target });
}

/**
 * "How much to load" is offered in words and stored as the entry's `maxChars`. Six characters a word
 * (five letters and the space after them, the usual English average); nothing else in the product
 * converts words to characters, so this is the one place the ratio lives.
 */
export { CONTEXT_LOAD_CHARS_PER_WORD, CONTEXT_LOAD_WORD_OPTIONS } from './promptStackBudgetChoices';
