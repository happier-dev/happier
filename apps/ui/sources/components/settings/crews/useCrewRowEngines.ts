import * as React from 'react';
import type { AiLaunchProfile } from '@happier-dev/protocol/profiles/read';
import { supportsAgentWorkspaceWriteDenial } from '@happier-dev/protocol/plugins/contributions/agentSessionCapabilities';
import { parseBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { RoleEngineV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import { buildCrewRosterMarkV1, type CrewRowV1 } from '@happier-dev/protocol/sessions';

import { resolveRoleEngineTargetKey, useDefaultRoleEngineEntry, useRoleEngineCatalog, useRoleEnginePresentation } from '@/components/roles/catalog/useRoleEnginePresentation';
import type { CrewReferences } from '@/hooks/projects/useProjectCrewReferences';
import type { RoleCatalogEntry } from '@/sync/domains/roles/roleCatalog';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useHomeAiLaunchProfileCatalog } from '@/sync/store/useAiLaunchProfiles';
import { t } from '@/text';

import { useCrewMarkIds } from './crewMarks';
import { crewRowSetupLabel, findCrewRowPreset, readCrewRowStartAutomations, readCrewRowStartEngine } from './crewRowPresentation';

/** Why a row can't start with its setup: a preset, crew or own Agent this person doesn't have, or an Agent that can't keep to its read-only Role. */
export type CrewRowSetupProblem = Readonly<{ kind: 'gone'; name: string } | { kind: 'agentChangesFiles' }>;

const NO_PRESETS: readonly AiLaunchProfile[] = [];

/** An Agent somebody set up themselves, which only their own list holds. An installed one is its Machine's to say. */
function readOwnAgentDefinitionId(agentTargetKey: string | undefined): string | undefined {
    if (!agentTargetKey) return undefined;
    try {
        const target = parseBackendTargetKeyV2(resolveRoleEngineTargetKey(agentTargetKey));
        return target.kind === 'agent' ? target.definitionId : undefined;
    } catch {
        return undefined;
    }
}

/**
 * What each row of a Crew runs on: its Agent's mark, and its model and effort in words. A row whose preset or
 * crew is not open here has no words. In a list without a lead, a row that names no Agent runs on the one of the
 * Session that uses the list (`startedBySession`).
 */
export function useCrewRowEngines({ scope, roleEntries, unsavedPresets = NO_PRESETS, enabled = true }: Readonly<{
    scope: ServerAccountScope | null;
    roleEntries: readonly RoleCatalogEntry[];
    /** The presets a copied crew brings, until they are saved with it. */
    unsavedPresets?: readonly AiLaunchProfile[];
    /** Off while the rows are not on screen: reads nothing. A missing `scope` still names the active Home's Agents. */
    enabled?: boolean;
}>) {
    const { profiles, hasCompleteData } = useHomeAiLaunchProfileCatalog(enabled ? scope : null);
    const presentEngine = useRoleEnginePresentation(enabled ? scope?.serverId : null);
    const catalog = useRoleEngineCatalog(enabled ? scope?.serverId : null);
    const { entries } = catalog;
    const ownAgents = catalog.ready && catalog.snapshot?.catalog.status === 'ready' ? catalog.snapshot.catalog.record.definitions : null;
    const defaultEntry = useDefaultRoleEngineEntry({ ...catalog, enabled });
    const presets = React.useMemo(() => [...profiles, ...unsavedPresets], [profiles, unsavedPresets]);
    const roles = React.useMemo(() => new Map(roleEntries.map(entry => [entry.roleId, entry.role])), [roleEntries]);
    const markId = useCrewMarkIds(roleEntries, presets);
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
    const startEntryForRow = React.useCallback((row: CrewRowV1) => {
        const engine = startEngineForRow(row);
        return engine === undefined ? defaultEntry : engine === null ? null
            : entries.find(candidate => candidate.backendTargetKey === resolveRoleEngineTargetKey(engine.agentTargetKey));
    }, [defaultEntry, entries, startEngineForRow]);
    return {
        startEntryForRow,
        agentIdForRow: React.useCallback((row: CrewRowV1, starters: readonly CrewRowV1[] = [], startedBySession = false) =>
            markId(buildCrewRosterMarkV1(row), starters.map(buildCrewRosterMarkV1), startedBySession), [markId]),
        startEngineForRow,
        presetForRow: React.useCallback((row: CrewRowV1) => findCrewRowPreset(row, presets), [presets]),
        startIdentityForRow: React.useCallback((row: CrewRowV1) =>
            startEntryForRow(row)?.agentCatalogEntry.identity ?? null, [startEntryForRow]),
        automationsForRow: React.useCallback((row: CrewRowV1) =>
            readCrewRowStartAutomations(row, row.roleId ? roles.get(row.roleId) : undefined, presets), [presets, roles]),
        /** Reports withdrawn setups once the Home has answered, and Agent limits when the Agent declares them. */
        setupProblemForRow: React.useCallback((
            row: CrewRowV1,
            starters: readonly CrewRowV1[] = [],
            sessionAgentTargetKey?: string | null,
            crewReferences?: CrewReferences,
        ): CrewRowSetupProblem | null => {
            if (row.setup?.kind === 'crew') {
                return crewReferences?.get(row.setup.crewId)?.kind === 'notShared' ? { kind: 'gone', name: row.setup.crewName } : null;
            }
            if (hasCompleteData && row.setup?.kind === 'preset' && !findCrewRowPreset(row, presets)) return { kind: 'gone', name: row.setup.presetName };
            const definitionId = row.setup?.kind === 'custom' ? readOwnAgentDefinitionId(row.setup.setup.preferredAgentTargetKey) : undefined;
            if (ownAgents && definitionId !== undefined && !ownAgents.some(agent => agent.id === definitionId)) {
                return { kind: 'gone', name: crewRowSetupLabel(row.setup, '') };
            }
            if (!row.roleId || roles.get(row.roleId)?.workspaceWrites !== 'deny') return null;
            const engine = startEngineForRow(row, starters);
            const targetKey = engine === undefined ? sessionAgentTargetKey
                : engine === null ? null : resolveRoleEngineTargetKey(engine.agentTargetKey);
            const entry = targetKey === undefined ? defaultEntry : entries.find(entry => entry.backendTargetKey === targetKey);
            const capabilities = entry?.agentCatalogEntry.capabilities;
            return capabilities && !supportsAgentWorkspaceWriteDenial(capabilities.sessions) ? { kind: 'agentChangesFiles' } : null;
        }, [defaultEntry, entries, hasCompleteData, ownAgents, presets, roles, startEngineForRow]),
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
