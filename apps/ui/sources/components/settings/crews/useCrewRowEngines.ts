import * as React from 'react';
import { isLaunchProfileV2, type AiLaunchProfile } from '@happier-dev/protocol/profiles/read';
import { buildCrewRosterMarkV1, type CrewRowV1 } from '@happier-dev/protocol/sessions';

import { useRoleEnginePresentation } from '@/components/roles/catalog/useRoleEnginePresentation';
import type { RoleCatalogEntry } from '@/sync/domains/roles/roleCatalog';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useHomeAiLaunchProfileCatalog } from '@/sync/store/useAiLaunchProfiles';

import { useCrewMarkIds } from './crewMarks';
import { findCrewRowPreset, readCrewRowStartEngine } from './crewRowPresentation';

const NO_PRESETS: readonly AiLaunchProfile[] = [];

/**
 * What each row of a Crew runs on: its Agent's mark, and its model and effort in words. A row whose preset or
 * crew is not open here, or that names no Agent at all, has no words.
 */
export function useCrewRowEngines({ scope, roleEntries, unsavedPresets = NO_PRESETS }: Readonly<{
    scope: ServerAccountScope | null;
    roleEntries: readonly RoleCatalogEntry[];
    /** The presets a copied crew brings, until they are saved with it. */
    unsavedPresets?: readonly AiLaunchProfile[];
}>) {
    const { profiles } = useHomeAiLaunchProfileCatalog(scope);
    const presentEngine = useRoleEnginePresentation(scope?.serverId);
    const presets = React.useMemo(() => [...profiles, ...unsavedPresets], [profiles, unsavedPresets]);
    const presetTargets = React.useMemo(() => new Map(presets.flatMap(preset => isLaunchProfileV2(preset) && preset.preferredAgentTargetKey
        ? [[preset.id, preset.preferredAgentTargetKey] as const] : [])), [presets]);
    const roles = React.useMemo(() => new Map(roleEntries.map(entry => [entry.roleId, entry.role])), [roleEntries]);
    const markId = useCrewMarkIds(roleEntries, presetTargets);
    return {
        agentIdForRow: React.useCallback((row: CrewRowV1) => markId(buildCrewRosterMarkV1(row)), [markId]),
        engineLabelForRow: React.useCallback((row: CrewRowV1) => {
            const engine = readCrewRowStartEngine(row, row.roleId ? roles.get(row.roleId)?.engine : undefined, findCrewRowPreset(row, presets));
            return engine ? presentEngine(engine).choiceLabel : null;
        }, [presentEngine, presets, roles]),
    };
}
