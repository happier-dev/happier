import * as React from 'react';
import { isLaunchProfileV2, type AiLaunchProfile } from '@happier-dev/protocol/profiles/read';
import type { RoleEngineV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import { buildCrewRosterMarkV1, type CrewRowV1 } from '@happier-dev/protocol/sessions';

import { useRoleEnginePresentation } from '@/components/roles/catalog/useRoleEnginePresentation';
import type { RoleCatalogEntry } from '@/sync/domains/roles/roleCatalog';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useHomeAiLaunchProfileCatalog } from '@/sync/store/useAiLaunchProfiles';
import { t } from '@/text';

import { useCrewMarkIds } from './crewMarks';
import { findCrewRowPreset, readCrewRowStartEngine } from './crewRowPresentation';

const NO_PRESETS: readonly AiLaunchProfile[] = [];

/**
 * What each row of a Crew runs on: its Agent's mark, and its model and effort in words. A row whose preset or
 * crew is not open here has no words. In a list without a lead, a row that names no Agent runs on the one of the
 * Session that uses the list (`startedBySession`).
 */
export function useCrewRowEngines({ scope, roleEntries, unsavedPresets = NO_PRESETS }: Readonly<{
    scope: ServerAccountScope | null;
    roleEntries: readonly RoleCatalogEntry[];
    /** The presets a copied crew brings, until they are saved with it. */
    unsavedPresets?: readonly AiLaunchProfile[];
}>) {
    const { profiles, hasCompleteData } = useHomeAiLaunchProfileCatalog(scope);
    const presentEngine = useRoleEnginePresentation(scope?.serverId);
    const presets = React.useMemo(() => [...profiles, ...unsavedPresets], [profiles, unsavedPresets]);
    const presetTargets = React.useMemo(() => new Map(presets.flatMap(preset => isLaunchProfileV2(preset) && preset.preferredAgentTargetKey
        ? [[preset.id, preset.preferredAgentTargetKey] as const] : [])), [presets]);
    const roles = React.useMemo(() => new Map(roleEntries.map(entry => [entry.roleId, entry.role])), [roleEntries]);
    const markId = useCrewMarkIds(roleEntries, presetTargets);
    // What the row starts on: its own engine, or only the Agent of whoever starts it. `null` while a document that
    // decides it is not open here; `undefined` is the agent a new session would start with.
    const startEngineForRow = React.useCallback((row: CrewRowV1, starters: readonly CrewRowV1[] = []): RoleEngineV1 | undefined | null => {
        for (const candidate of [row, ...starters]) {
            const role = candidate.roleId ? roles.get(candidate.roleId) : undefined;
            const preset = findCrewRowPreset(candidate, presets);
            const engine = readCrewRowStartEngine(candidate, role?.engine, preset);
            if (engine) return candidate === row ? engine : { agentTargetKey: engine.agentTargetKey };
            const unopened = candidate.setup?.kind === 'crew' || (candidate.setup?.kind === 'preset' && !preset);
            if (unopened || (candidate.roleId && !role)) return null;
        }
        return undefined;
    }, [presets, roles]);
    return {
        agentIdForRow: React.useCallback((row: CrewRowV1, starters: readonly CrewRowV1[] = [], startedBySession = false) =>
            markId(buildCrewRosterMarkV1(row), starters.map(buildCrewRosterMarkV1), startedBySession), [markId]),
        startEngineForRow,
        /** The row names a preset this person can't open, so it can't start. Said only once their presets are read. */
        setupProblemForRow: React.useCallback((row: CrewRowV1): string | null => hasCompleteData && row.setup?.kind === 'preset'
            && !findCrewRowPreset(row, presets) ? row.setup.presetName : null, [hasCompleteData, presets]),
        engineLabelForRow: React.useCallback((row: CrewRowV1, starters: readonly CrewRowV1[] = [], startedBySession = false) => {
            const engine = startEngineForRow(row, starters);
            if (engine === undefined && startedBySession) return t('agentInput.agent.sameAsSession');
            if (engine === null) return null;
            const presented = presentEngine(engine);
            // A preset or Role stands beside its engine; a Custom agent has only its Agent's own name.
            return row.setup?.kind === 'custom' ? presented.label : presented.choiceLabel;
        }, [presentEngine, startEngineForRow]),
    };
}
