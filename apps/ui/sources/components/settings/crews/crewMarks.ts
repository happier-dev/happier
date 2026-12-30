import * as React from 'react';
import { isLaunchProfileV2, type AiLaunchProfile } from '@happier-dev/protocol/profiles/read';
import { resolveRoleEngineTargetKey, useDefaultRoleEngineEntry, useRoleEngineCatalog } from '@/components/roles/catalog/useRoleEnginePresentation';
import type { RoleCatalogEntry } from '@/sync/domains/roles/roleCatalog';
import type { CrewSummary } from './crewEditorActions';

type Mark = CrewSummary['marks'][number];

const NO_PRESETS: readonly AiLaunchProfile[] = [];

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
    /** The presets that are open here. */
    presets: readonly AiLaunchProfile[] = NO_PRESETS,
    { loadInventory = true }: Readonly<{ loadInventory?: boolean }> = {},
) {
    const catalog = useRoleEngineCatalog();
    const { entries } = catalog;
    const defaultAgentId = useDefaultRoleEngineEntry({ ...catalog, loadInventory })?.agentCatalogEntry.agentId ?? null;
    return React.useMemo(() => {
        const ids = new Map(entries.map(entry => [entry.backendTargetKey, entry.agentCatalogEntry.agentId]));
        const engines = new Map(roles.filter(entry => entry.role.enabled)
            .map(entry => [entry.roleId, entry.role.engine?.agentTargetKey]));
        const presetTargets = new Map(presets.filter(isLaunchProfileV2).map(preset => [preset.id, preset.preferredAgentTargetKey]));
        // The Agent a row names itself: its Setup's, else its Role's. `null` while the document that decides it is not
        // open here; `undefined` when none of them names one.
        const ownTarget = ({ setup, roleId }: Mark): string | null | undefined => {
            if (setup?.kind === 'custom') return setup.agentTargetKey;
            if (setup?.kind === 'crew' || setup?.kind === 'preset' && !presetTargets.has(setup.presetId)) return null;
            const presetTarget = setup && presetTargets.get(setup.presetId);
            if (presetTarget || roleId === undefined) return presetTarget;
            return engines.has(roleId) ? engines.get(roleId) : null;
        };
        // `starters` are the rows this one hangs from, nearest first. A row that names no Agent runs on the one of
        // whoever starts it, and the lead on the agent a new session would start with. A Session that isn't known
        // here (`startedBySession`) has no mark to show.
        return (mark: Mark, starters: readonly Mark[] = [], startedBySession = false): string | null => {
            for (const row of [mark, ...starters]) {
                const target = ownTarget(row);
                if (target !== undefined) return target === null ? null : ids.get(resolveRoleEngineTargetKey(target)) ?? null;
            }
            return startedBySession ? null : defaultAgentId;
        };
    }, [entries, roles, presets, defaultAgentId]);
}
