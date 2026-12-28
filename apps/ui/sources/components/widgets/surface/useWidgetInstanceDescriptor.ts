import * as React from 'react';
import { isSameWidgetDefinitionV1, widgetCandidateDefinitionV1, widgetDefinitionIdentityKeyV1, readWidgetDefinitionArtifactSummaryV1, type WidgetDefinitionRefV1, type WidgetInstanceV1 } from '@happier-dev/protocol/widgets';
import { useShallow } from 'zustand/react/shallow';
import { describeAuthoredWidgetDefinitionV1, describeBuiltinWidgetInstance, describeWidgetDefinitionSummaryV1, type WidgetCandidate } from '@/components/widgets/widgetCatalog';
import { useStorage, useActiveServerAccountScope, useArtifact } from '@/sync/domains/state/storage';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { createScopedSnapshotLoader } from '@/sync/engine/scope/scopedSnapshotLoader';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import type { AddressedWidgetDefinition } from '@/sync/domains/widgets/useWidgetDefinition';

type AccountScope = Readonly<{ serverId: string; accountId: string }> | null;

function resolveWidgetInstanceDescriptor(scope: AccountScope, viewer: AccountScope, instance: WidgetInstanceV1 | null,
    candidate: WidgetCandidate | null | undefined, artifact: DecryptedArtifact | null | undefined): WidgetCandidate | null {
    if (!instance) return null;
    if (instance.definition.kind === 'inline') return describeAuthoredWidgetDefinitionV1(instance.definition.definition, instance.definition, candidate);
    if (instance.definition.kind !== 'artifact') return candidate ? describeBuiltinWidgetInstance(candidate, instance) : null;
    if (!scope || !areServerAccountScopesEqual(viewer, scope)) return null;
    if (!artifact?.isDecrypted || artifact.ownerAccountId !== scope.accountId || !artifact.rawHeader) return null;
    const summary = readWidgetDefinitionArtifactSummaryV1(instance.definition.artifactId, artifact.rawHeader);
    return summary ? describeWidgetDefinitionSummaryV1(summary, candidate) : null;
}

export type WidgetCandidateLookup = Readonly<{
    byKey: ReadonlyMap<string, WidgetCandidate>;
    inline: readonly WidgetCandidate[];
}>;

export function buildWidgetCandidateLookup(candidates: readonly WidgetCandidate[]): WidgetCandidateLookup {
    const byKey = new Map<string, WidgetCandidate>();
    const inline: WidgetCandidate[] = [];
    for (const candidate of candidates) {
        const key = widgetDefinitionIdentityKeyV1(widgetCandidateDefinitionV1(candidate));
        if (key === null) {
            inline.push(candidate);
        } else if (!byKey.has(key)) {
            byKey.set(key, candidate);
        }
    }
    return { byKey, inline };
}

export function findWidgetCandidateForDefinition(
    lookup: WidgetCandidateLookup,
    definition: WidgetDefinitionRefV1,
): WidgetCandidate | undefined {
    const key = widgetDefinitionIdentityKeyV1(definition);
    if (key !== null) return lookup.byKey.get(key);
    return lookup.inline.find(candidate => isSameWidgetDefinitionV1(widgetCandidateDefinitionV1(candidate), definition));
}

const EMPTY_WIDGET_ARTIFACTS: readonly (DecryptedArtifact | null)[] = Object.freeze([]);
const EMPTY_WIDGET_ARTIFACTS_SCOPE = Object.freeze({ artifacts: Object.freeze([]) });

function useAddressedWidgetHeaders(lifetime: ServerAccountScopeLifetime | undefined, idsKey: string) {
    const presented = useLayoutPresentationActive();
    const [snapshot, setSnapshot] = React.useState<{
        target: object;
        rows: ReadonlyMap<string, DecryptedArtifact>;
    }>();
    const lifecycle = React.useMemo(() => {
        if (!lifetime || !idsKey || !presented) return null;
        const scope = lifetime.scope;
        const ids = idsKey.split('\u0000');
        const target = { key: idsKey, serverId: scope.serverId };
        const loader = createScopedSnapshotLoader({
            load: async (_target, { signal, isCurrent }) => {
                if (!lifetime.isCurrent()) return;
                const rows = new Map<string, DecryptedArtifact>();
                try {
                    const account = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
                    try {
                        for (const result of await account.readArtifactHeaders(ids, { signal })) {
                            if (result.status === 'fulfilled' && result.value) rows.set(result.value.id, result.value);
                        }
                    } finally { account.dispose(); }
                } finally {
                    if (isCurrent() && lifetime.isCurrent()) setSnapshot({ target, rows });
                }
            },
            shouldLoadOnObserve: () => true,
            invalidateTarget: () => {},
            invalidateServer: () => {},
            matchesWake: event => !event.changeKinds || (event.changeKinds.includes('artifact')
                && (!event.entityIds || event.entityIds.some(id => ids.includes(id)))),
            prepareWake: () => true,
        });
        return { loader, target };
    }, [lifetime, idsKey, presented]);
    React.useEffect(() => lifecycle?.loader.observe(lifecycle.target), [lifecycle]);
    return lifetime?.isCurrent() && snapshot?.target === lifecycle?.target ? snapshot?.rows : undefined;
}

/** Referenced header metadata only, before a direct-child grid chooses each cell's footprint. */
export function useWidgetInstanceDescriptors(scope: AccountScope, instances: readonly WidgetInstanceV1[],
    candidates: readonly WidgetCandidate[], accountLifetime?: ServerAccountScopeLifetime): readonly (WidgetCandidate | null)[] {
    const activeViewer = useActiveServerAccountScope();
    const viewer = accountLifetime?.scope ?? activeViewer;
    const addressed = accountLifetime && !areServerAccountScopesEqual(accountLifetime.scope, activeViewer) ? accountLifetime : undefined;
    const artifactIdsKey = React.useMemo(() => {
        const ids = new Set<string>();
        for (const instance of instances) {
            if (instance.definition.kind === 'artifact') ids.add(instance.definition.artifactId);
        }
        return [...ids].join('\u0000');
    }, [instances]);
    const addressedArtifacts = useAddressedWidgetHeaders(addressed, areServerAccountScopesEqual(viewer, scope) ? artifactIdsKey : '');
    const activeIdsKey = addressed ? '' : artifactIdsKey;
    const artifactsScope = React.useMemo(
        () => (activeIdsKey ? { artifacts: activeIdsKey.split('\u0000') } : EMPTY_WIDGET_ARTIFACTS_SCOPE),
        [activeIdsKey],
    );
    const artifacts = useStorage(useShallow(state => {
        if (!activeIdsKey) return EMPTY_WIDGET_ARTIFACTS;
        return instances.map(instance => instance.definition.kind === 'artifact'
            ? state.artifacts[instance.definition.artifactId] ?? null : null);
    }), artifactsScope);
    const candidateLookup = React.useMemo(() => buildWidgetCandidateLookup(candidates), [candidates]);
    return React.useMemo(() => instances.map((instance, index) => resolveWidgetInstanceDescriptor(scope, viewer, instance,
        findWidgetCandidateForDefinition(candidateLookup, instance.definition),
        addressed && instance.definition.kind === 'artifact' ? addressedArtifacts?.get(instance.definition.artifactId) : artifacts[index])),
        [scope?.serverId, scope?.accountId, viewer, instances, candidateLookup, addressed, addressedArtifacts, artifacts]);
}

/** Shared frame/setup metadata; executable body reads stay with WidgetSurface. */
export function useWidgetInstanceDescriptor(
    scope: Readonly<{ serverId: string; accountId: string }> | null,
    instance: WidgetInstanceV1 | null,
    candidate: WidgetCandidate | null | undefined,
    addressed?: AddressedWidgetDefinition,
    accountLifetime?: ServerAccountScopeLifetime,
): WidgetCandidate | null {
    const artifactId = instance?.definition.kind === 'artifact' ? instance.definition.artifactId : null;
    const activeViewer = useActiveServerAccountScope(undefined, artifactId !== null && !accountLifetime);
    const viewer = accountLifetime?.scope ?? activeViewer;
    const stored = useArtifact(addressed ? null : artifactId);
    const artifact = addressed ? addressed.artifact : stored;
    return React.useMemo(() => resolveWidgetInstanceDescriptor(scope, viewer, instance, candidate, artifact),
        [viewer, scope?.serverId, scope?.accountId, artifact, instance?.definition, candidate]);
}
