import type { RoleArtifactV1, RoleEngineV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import type { AiLaunchProfile } from '@happier-dev/protocol/profiles/read';
import type { LaunchProfileV2 } from '@happier-dev/protocol/profiles/v2/schema';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { isCrewRowPresetEligibleV1, mergeSessionStartAutomationsV1, type CrewArtifactV1, type CrewRowV1, type CrewUpdateChangeV1 } from '@happier-dev/protocol/sessions';
import type { SessionSetupBodyV1 } from '@happier-dev/protocol/sessions/creation/sessionSetupBodyV1';

import { readSetupEngine } from '@/components/sessions/authoring/customAgent/setupAuthoringSelection';
import { findRoleDisplayName, resolveRoleDisplayName, type RoleCatalogEntry } from '@/sync/domains/roles/roleCatalog';
import { t } from '@/text';

import type { CrewSummary } from './crewEditorActions';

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

/** What a new row brings, or what a changed one replaces, one fact each ("Fast preset, was Release preset"). */
export function crewRowChangeFacts(
    change: CrewUpdateChangeV1,
    titleOf: (row: CrewRowV1) => string,
    crews: Readonly<{ previous: CrewArtifactV1 | null; next: CrewArtifactV1 }>,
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
    const placement = (parentRowId: string | undefined, crew: CrewArtifactV1 | null) => {
        const parent = parentRowId === undefined ? crew?.lead : crew?.members.find(member => member.rowId === parentRowId);
        if (parent) return t('crews.underRow', { name: titleOf(parent) });
        return parentRowId ?? t('common.none');
    };
    return [
        ...was(titleOf(row), titleOf(previous)), ...was(kind(row), kind(previous)), ...setups,
        ...(setups.length === 0 && !sameStrictJsonValue(row.setup ?? null, previous.setup ?? null) ? [rowSetupName(row)] : []),
        ...was(row.job, previous.job), ...was(row.instructions, previous.instructions),
        ...(row.parentRowId !== previous.parentRowId ? [t('crews.changeWas', {
            now: placement(row.parentRowId, crews.next), was: placement(previous.parentRowId, crews.previous),
        })] : []),
    ];
}
