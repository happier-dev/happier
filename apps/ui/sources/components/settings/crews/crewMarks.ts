import * as React from 'react';
import { resolveRoleEngineTargetKey, useRoleEngineCatalog } from '@/components/roles/catalog/useRoleEnginePresentation';
import type { RoleCatalogEntry } from '@/sync/domains/roles/roleCatalog';
import type { CrewSummary } from './crewEditorActions';

type Mark = CrewSummary['marks'][number];

export function useCrewMarkIds(
    roles: readonly RoleCatalogEntry[],
    presetTargets?: ReadonlyMap<string, string>,
    referencedLeadTargets?: ReadonlyMap<string, string>,
) {
    const { entries } = useRoleEngineCatalog();
    return React.useMemo(() => {
        const ids = new Map(entries.map(entry => [entry.backendTargetKey, entry.agentCatalogEntry.agentId]));
        const engines = new Map(roles.filter(entry => entry.role.enabled)
            .map(entry => [entry.roleId, entry.role.engine?.agentTargetKey]));
        return (mark: Mark): string | null => {
            const target = mark.setup?.kind === 'custom' ? mark.setup.agentTargetKey
                : mark.setup?.kind === 'preset' ? presetTargets?.get(mark.setup.presetId)
                : mark.setup?.kind === 'crew' ? referencedLeadTargets?.get(mark.setup.crewId)
                : mark.roleId ? engines.get(mark.roleId) : undefined;
            return target ? ids.get(resolveRoleEngineTargetKey(target)) ?? null : null;
        };
    }, [entries, roles, presetTargets, referencedLeadTargets]);
}
