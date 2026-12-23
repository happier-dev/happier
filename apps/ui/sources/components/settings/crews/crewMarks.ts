import * as React from 'react';
import { resolveRoleEngineTargetKey, useDefaultRoleEngineEntry, useRoleEngineCatalog } from '@/components/roles/catalog/useRoleEnginePresentation';
import type { RoleCatalogEntry } from '@/sync/domains/roles/roleCatalog';
import type { CrewSummary } from './crewEditorActions';

type Mark = CrewSummary['marks'][number];

/**
 * A Crew's marks in roster order; each member hangs from the lead, which a startable Crew lists first. A list
 * without a lead is started by whichever Session uses it, so its rows name an Agent only when they have their own.
 */
export function crewMarkAgentIds({ marks, startable }: Pick<CrewSummary, 'marks' | 'startable'>,
    markId: ReturnType<typeof useCrewMarkIds>): (string | null)[] {
    const lead = startable ? marks[0] : undefined;
    return marks.map(mark => markId(mark, lead && mark !== lead ? [lead] : [], !startable));
}

export function useCrewMarkIds(
    roles: readonly RoleCatalogEntry[],
    presetTargets?: ReadonlyMap<string, string>,
    referencedLeadTargets?: ReadonlyMap<string, string>,
) {
    const catalog = useRoleEngineCatalog();
    const { entries } = catalog;
    const defaultAgentId = useDefaultRoleEngineEntry(catalog)?.agentCatalogEntry.agentId ?? null;
    return React.useMemo(() => {
        const ids = new Map(entries.map(entry => [entry.backendTargetKey, entry.agentCatalogEntry.agentId]));
        const engines = new Map(roles.filter(entry => entry.role.enabled)
            .map(entry => [entry.roleId, entry.role.engine?.agentTargetKey]));
        const ownAgentId = (mark: Mark): string | null => {
            const target = mark.setup?.kind === 'custom' ? mark.setup.agentTargetKey
                : mark.setup?.kind === 'preset' ? presetTargets?.get(mark.setup.presetId)
                : mark.setup?.kind === 'crew' ? referencedLeadTargets?.get(mark.setup.crewId)
                : mark.roleId ? engines.get(mark.roleId) : undefined;
            return target ? ids.get(resolveRoleEngineTargetKey(target)) ?? null : null;
        };
        // `starters` are the rows this one hangs from, nearest first. A row that names no Agent runs on the one of
        // whoever starts it, and the lead on the agent a new session would start with. A Session that isn't known
        // here (`startedBySession`) has no mark to show.
        return (mark: Mark, starters: readonly Mark[] = [], startedBySession = false): string | null => {
            const owner = [mark, ...starters].find(row => row.setup !== undefined
                || row.roleId !== undefined && (!engines.has(row.roleId) || engines.get(row.roleId) !== undefined));
            return owner ? ownAgentId(owner) : startedBySession ? null : defaultAgentId;
        };
    }, [entries, roles, presetTargets, referencedLeadTargets, defaultAgentId]);
}
