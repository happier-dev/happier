import * as React from 'react';
import { isSameWidgetDefinitionV1, widgetCandidateDefinitionV1, widgetDefinitionIdentityKeyV1, readWidgetDefinitionArtifactSummaryV1, type WidgetDefinitionRefV1, type WidgetInstanceV1 } from '@happier-dev/protocol/widgets';
import { useShallow } from 'zustand/react/shallow';
import { describeAuthoredWidgetDefinitionV1, describeBuiltinWidgetInstance, describeWidgetDefinitionSummaryV1, type WidgetCandidate } from '@/components/widgets/widgetCatalog';
import { useStorage, useActiveServerAccountScope, useArtifact } from '@/sync/domains/state/storage';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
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

/** Referenced header metadata only, before a direct-child grid chooses each cell's footprint. */
export function useWidgetInstanceDescriptors(scope: AccountScope, instances: readonly WidgetInstanceV1[],
    candidates: readonly WidgetCandidate[]): readonly (WidgetCandidate | null)[] {
    const viewer = useActiveServerAccountScope();
    const artifactIdsKey = React.useMemo(() => {
        const ids = new Set<string>();
        for (const instance of instances) {
            if (instance.definition.kind === 'artifact') ids.add(instance.definition.artifactId);
        }
        return [...ids].join('\u0000');
    }, [instances]);
    const artifactsScope = React.useMemo(
        () => (artifactIdsKey ? { artifacts: artifactIdsKey.split('\u0000') } : EMPTY_WIDGET_ARTIFACTS_SCOPE),
        [artifactIdsKey],
    );
    const artifacts = useStorage(useShallow(state => {
        if (!artifactIdsKey) return EMPTY_WIDGET_ARTIFACTS;
        return instances.map(instance => instance.definition.kind === 'artifact'
            ? state.artifacts[instance.definition.artifactId] ?? null : null);
    }), artifactsScope);
    const candidateLookup = React.useMemo(() => buildWidgetCandidateLookup(candidates), [candidates]);
    return React.useMemo(() => instances.map((instance, index) => resolveWidgetInstanceDescriptor(scope, viewer, instance,
        findWidgetCandidateForDefinition(candidateLookup, instance.definition), artifacts[index])),
        [scope?.serverId, scope?.accountId, viewer, instances, candidateLookup, artifacts]);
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
