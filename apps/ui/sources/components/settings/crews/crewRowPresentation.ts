import { parsePermissionIntentAlias } from '@happier-dev/agents';
import type { RoleArtifactV1, RoleEngineV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import type { AiLaunchProfile } from '@happier-dev/protocol/profiles/read';
import type { LaunchProfileV2 } from '@happier-dev/protocol/profiles/v2/schema';
import { PROVIDER_REASONING_EFFORT_OPTION_ID } from '@happier-dev/protocol/providers/catalog/reasoningEffort';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { isCrewRowPresetEligibleV1, mergeSessionStartAutomationsV1, type CrewArtifactV1, type CrewRowV1, type CrewUpdateChangeV1 } from '@happier-dev/protocol/sessions';
import type { SessionSetupBodyV1 } from '@happier-dev/protocol/sessions/creation/sessionSetupBodyV1';

import type { useRoleEnginePresentation } from '@/components/roles/catalog/useRoleEnginePresentation';
import { resolveSessionAuthoringFieldTitle } from '@/components/sessions/authoring/controls/sessionAuthoringFieldControls';
import { readSetupAuthoringSelection, readSetupEngine } from '@/components/sessions/authoring/customAgent/setupAuthoringSelection';
import { getPermissionModeLabel } from '@/sync/domains/permissions/permissionModeOptions';
import { findRoleDisplayName, resolveRoleDisplayName, roleDisplayName, type RoleCatalogEntry } from '@/sync/domains/roles/roleCatalog';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';

import type { CrewSummary } from './crewEditorActions';
import type { RoleCatalogState } from '@/components/roles/catalog/useRoleCatalog';

export function describeCrewUsage(crews: readonly CrewSummary[], uses: (mark: CrewSummary['marks'][number]) => boolean): string | null {
    const names = crews.filter(crew => crew.marks.some(uses)).map(crew => crew.name);
    return names.length > 0 ? t('roles.settings.usedByCrews', { count: names.length, names: joinList(names) }) : null;
}

/** A Role the catalog does not list is only called unavailable once that catalog has answered. */
export function crewRowTitle(row: Pick<CrewRowV1, 'label' | 'roleId'>, role: RoleCatalogEntry | undefined,
    rolesStatus: 'loading' | 'ready' | 'failed' = 'ready'): string {
    return row.label ?? (row.roleId ? resolveRoleDisplayName(row.roleId, undefined, { entry: role ?? null, status: rolesStatus })
        : t('crews.rowName'));
}

/** What a row starts with when it names no Setup: its Role's own. */
export function crewRowOwnSetupLabel(row: Pick<CrewRowV1, 'roleId'>, role: RoleCatalogEntry | undefined): string {
    const name = row.roleId ? findRoleDisplayName(row.roleId, undefined, role) : null;
    return name ? t('crews.roleOwn', { name }) : t('common.default');
}

/** A row's Setup in words: the preset or crew it names, a Custom agent, or `ownLabel` when its Role decides. */
export function crewRowSetupLabel(setup: CrewRowV1['setup'], ownLabel: string): string {
    if (!setup) return ownLabel;
    if (setup.kind === 'preset') return setup.presetName;
    return setup.kind === 'crew' ? t('crews.leadsCrew', { name: setup.crewName }) : t('crews.customAgent');
}

const ROSTER_NAMES_SHOWN = 3;

/** Who the lead works with, as a card or a phone row says it; a Crew with only a lead names that. */
export function crewRosterNames(titles: readonly string[], hasLead: boolean): string {
    const names = hasLead && titles.length > 1 ? titles.slice(1) : titles;
    const more = names.length - ROSTER_NAMES_SHOWN;
    return `${names.slice(0, ROSTER_NAMES_SHOWN).join(', ')}${more > 0 ? ` +${more}` : ''}`;
}

/** Describe the Setup only from documents the current Home has already opened. */
export function readCrewRowSetupEngine(
    row: Pick<CrewRowV1, 'setup'>,
    roleEngine: RoleEngineV1 | undefined,
    openedPreset?: Pick<SessionSetupBodyV1, 'preferredAgentTargetKey' | 'preferredModelSelection' | 'configuration'>,
): RoleEngineV1 | undefined {
    switch (row.setup?.kind) {
        case 'custom': return readSetupEngine(row.setup.setup);
        case 'preset': return openedPreset ? readSetupEngine(openedPreset) : undefined;
        case 'crew': return undefined;
        default: return roleEngine;
    }
}

/** The preset a row names, when it is among these and the row may use it. */
export function findCrewRowPreset(row: Pick<CrewRowV1, 'roleId'> & Readonly<{ setup?: CrewRowV1['setup'] | CrewSummary['marks'][number]['setup'] }>, presets: readonly AiLaunchProfile[]): LaunchProfileV2 | undefined {
    const presetId = row.setup?.kind === 'preset' ? row.setup.presetId : null;
    for (const preset of presets) if (preset.id === presetId && isCrewRowPresetEligibleV1(preset, row.roleId)) return preset;
    return undefined;
}

/** The Automations a start of this row brings, from its preset and its Role; none while either is not open here. */
export function readCrewRowStartAutomations(row: Pick<CrewRowV1, 'roleId' | 'setup'>, role: Pick<RoleArtifactV1, 'enabled' | 'automations'> | undefined, presets: readonly AiLaunchProfile[]) {
    if (row.setup?.kind === 'crew' || (row.roleId && !role?.enabled)) return undefined;
    const preset = findCrewRowPreset(row, presets);
    if (row.setup?.kind === 'preset' && !preset) return undefined;
    return mergeSessionStartAutomationsV1(undefined, preset?.automations, role?.automations);
}

/** The engine the row starts on: its Setup's, or its Role's when that Setup names no Agent. */
export function readCrewRowStartEngine(
    row: Pick<CrewRowV1, 'setup'>,
    roleEngine: RoleEngineV1 | undefined,
    openedPreset: LaunchProfileV2 | undefined,
): RoleEngineV1 | undefined {
    const unopened = row.setup?.kind === 'crew' || (row.setup?.kind === 'preset' && !openedPreset);
    return unopened ? undefined : readCrewRowSetupEngine(row, roleEngine, openedPreset) ?? roleEngine;
}

function rowSetupName({ setup }: Pick<CrewRowV1, 'setup'>): string {
    return !setup ? t('crews.roleDefault') : setup.kind === 'preset' ? setup.presetName : setup.kind === 'crew' ? setup.crewName : t('crews.customSetup');
}

/** What happens to a row when these changes are saved, in a word or two. */
export function crewRowChangeLabel(change: CrewUpdateChangeV1): string {
    if (change.kind === 'new') return t(change.row.as === 'subagent' ? 'crews.changeNewSubagent' : 'crews.changeNewSession');
    return t(change.kind === 'changed' ? 'crews.changeChanged' : 'crews.changeRemoved');
}

type PresentEngine = ReturnType<typeof useRoleEnginePresentation>;

/**
 * What differs between two Custom agents. The engine and the permission say what they replace; any other choice has no
 * short value, so it is named, by the title its own field has in the Custom agent editor.
 */
function customSetupChangeFacts(now: SessionSetupBodyV1, before: SessionSetupBodyV1, presentEngine: PresentEngine,
    was: (now: string | undefined, before: string | undefined) => readonly string[]): readonly string[] {
    const read = (setup: SessionSetupBodyV1) => {
        const engine = readSetupEngine(setup);
        const { permissionMode, acpSessionModeId, sessionConfigOptionOverrides } = readSetupAuthoringSelection(setup);
        const permission = parsePermissionIntentAlias(permissionMode);
        // The engine's words already say the effort. When a choice was made is not a difference between two setups.
        const options = Object.entries(sessionConfigOptionOverrides?.overrides ?? {}).flatMap(([id, option]) =>
            id === PROVIDER_REASONING_EFFORT_OPTION_ID ? [] : [[id, option.value] as const]);
        return {
            engine, engineLabel: engine ? presentEngine(engine).label ?? undefined : t('crews.roleDefault'),
            permission: permission ? getPermissionModeLabel(permission) : t('common.default'),
            fields: {
                acpSessionModeId: acpSessionModeId ?? null,
                approvalProfileId: setup.approvalProfileId ?? null,
                capabilitySelection: setup.capabilitySelection ?? null,
                allowedTools: setup.configuration?.allowedTools ?? null,
                unlistedTools: setup.configuration?.unlistedTools ?? null,
                connectedServices: setup.connectedAccounts ?? [],
                sessionConfigOptionOverrides: Object.fromEntries(options),
            },
        };
    };
    const [next, previous] = [read(now), read(before)];
    const engine = was(next.engineLabel, previous.engineLabel);
    const fields = Object.keys(next.fields) as (keyof typeof next.fields)[];
    return [
        ...engine,
        ...(engine.length === 0 && !sameStrictJsonValue(next.engine ?? null, previous.engine ?? null) ? [resolveSessionAuthoringFieldTitle('modelSelection')] : []),
        ...was(next.permission, previous.permission),
        ...fields.filter(field => !sameStrictJsonValue(next.fields[field], previous.fields[field])).map(field => resolveSessionAuthoringFieldTitle(field)),
        ...(sameStrictJsonValue(now.placement ?? null, before.placement ?? null) ? [] : [t('profiles.launchPlacement.title')]),
    ].filter((fact): fact is string => fact !== null);
}

/** What a new row brings, or what a changed one replaces, one fact each ("Fast preset, was Release preset"). */
export function crewRowChangeFacts(
    change: CrewUpdateChangeV1,
    titleOf: (row: CrewRowV1) => string,
    crews: Readonly<{ previous: CrewArtifactV1 | null; next: CrewArtifactV1 }>,
    presentEngine: PresentEngine,
): readonly string[] {
    if (change.kind === 'removed') return change.previous.job ? [change.previous.job] : [];
    const { row } = change;
    if (change.kind === 'new') return [...(row.setup ? [rowSetupName(row)] : []), row.job, row.instructions ?? ''].filter(Boolean);
    const { previous } = change;
    const none = t('common.none');
    const was = (now: string | undefined, before: string | undefined) => (now ?? '') === (before ?? '') ? []
        : [t('crews.changeWas', { now: now || none, was: before || none })];
    const kind = (value: CrewRowV1) => t(value.as === 'subagent' ? 'crews.subagent' : 'crews.session');
    const setups = was(rowSetupName(row), rowSetupName(previous));
    const customs = row.setup?.kind === 'custom' && previous.setup?.kind === 'custom'
        ? customSetupChangeFacts(row.setup.setup, previous.setup.setup, presentEngine, was) : [];
    const placement = (parentRowId: string | undefined, crew: CrewArtifactV1 | null) => {
        const parent = parentRowId === undefined ? crew?.lead : crew?.members.find(member => member.rowId === parentRowId);
        if (parent) return t('crews.underRow', { name: titleOf(parent) });
        return parentRowId ?? t('common.none');
    };
    return [
        ...was(titleOf(row), titleOf(previous)), ...was(kind(row), kind(previous)), ...setups,
        ...(setups.length > 0 || sameStrictJsonValue(row.setup ?? null, previous.setup ?? null) ? []
            : customs.length > 0 ? customs : [rowSetupName(row)]),
        ...was(row.job, previous.job), ...was(row.instructions, previous.instructions),
        ...(row.parentRowId !== previous.parentRowId ? [t('crews.changeWas', {
            now: placement(row.parentRowId, crews.next), was: placement(previous.parentRowId, crews.previous),
        })] : []),
    ];
}

/** Why a row's Role can't run: gone from the catalog, or turned off. The resolver refuses both the same way. */
export function crewRoleProblem(row: Pick<CrewRowV1, 'roleId'>, role: RoleCatalogEntry | undefined, rolesStatus: RoleCatalogState['status']): 'gone' | 'off' | null {
    if (!row.roleId || rolesStatus !== 'ready') return null;
    return role === undefined ? 'gone' : role.role.enabled ? null : 'off';
}
/** That reason in words, on the row it stops; on the lead it stops the whole crew. */
export function crewRoleProblemText(problem: 'gone' | 'off', role: RoleCatalogEntry | undefined, lead: boolean): string {
    return problem === 'off' && role ? t(lead ? 'crews.leadRoleOff' : 'crews.memberRoleOff', { name: roleDisplayName(role.role) })
        : t(lead ? 'crews.leadRoleGone' : 'crews.memberRoleGone');
}
