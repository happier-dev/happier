import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { materializePortableCrewV1, type PortableCrewV1 } from '@happier-dev/protocol/artifacts/portableCrewV1';
import { numberSessionPresetName, type LaunchProfileV2 } from '@happier-dev/protocol/profiles/v2/schema';
import { PROFILE_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/profiles/profileActionsV1';
import type { RoleArtifactV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import { RoleActionOutputSchemasV1 } from '@happier-dev/protocol/prompts/roles/roleActionsV1';
import { CREW_CREATE_ACTION_ID_V1, type CrewArtifactV1 } from '@happier-dev/protocol/sessions';
import type { CrewRowV1, CrewStoreCopyV1 } from '@happier-dev/protocol/sessions/crews/crewArtifactV1';

import type { ArtifactTeamOwner } from '@/components/artifacts/owner/useArtifactOwnerChoices';
import { addCreatedRoles } from '@/components/roles/catalog/useRoleCatalog';
import { randomUUID } from '@/platform/randomUUID';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readCurrentServerCredentialAccountScopeLifetime } from '@/sync/domains/scope/serverCredentialAccountScope';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';

type CrewDraftSave = (crew: CrewArtifactV1, owner?: ArtifactTeamOwner) => Promise<ActionExecuteResult>;
export type PreparedPortableCrewDraft = Readonly<{
    crew: CrewArtifactV1;
    crewId: string;
    roles: readonly Readonly<{ roleId: string; role: RoleArtifactV1 }>[];
    presets: readonly LaunchProfileV2[];
    storeCopy?: CrewStoreCopyV1;
    save: CrewDraftSave;
    readSavedDestination: () => Readonly<{ owner?: ArtifactTeamOwner }> | null;
}>;

/** The copied Roles and Presets still used by the edited Crew. */
export function crewCopiesInUse(crew: CrewArtifactV1, presets: Iterable<LaunchProfileV2>) {
    const rows = crew.lead ? [crew.lead, ...crew.members] : crew.members;
    const roleIds = new Set(rows.flatMap(row => row.roleId ? [row.roleId] : []));
    const presetIds = new Set(rows.flatMap(row => row.setup?.kind === 'preset' ? [row.setup.presetId] : []));
    for (const { id, startsAs } of presets) {
        if (presetIds.has(id) && startsAs?.kind === 'role') roleIds.add(startsAs.roleId);
    }
    return { roleIds, presetIds };
}

/** This Account's own lifetime while it is signed in on that Home, whichever page asks. */
export function readCrewDraftAccount(scope: ServerAccountScope): ServerAccountScopeLifetime | null {
    const lifetime = readCurrentServerCredentialAccountScopeLifetime(scope.serverId) ?? captureActiveServerAccountScopeLifetime();
    return lifetime?.isCurrent() && areServerAccountScopesEqual(lifetime.scope, scope) ? lifetime : null;
}

export async function preparePortableCrewDraft(
    copy: PortableCrewV1,
    scope: ServerAccountScope,
    prepared?: Readonly<{ artifactId: string; storeCopy: CrewStoreCopyV1 }>,
): Promise<PreparedPortableCrewDraft> {
    const account = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, scope);
    const count = copy.roles.length + copy.presets.length + (prepared ? 0 : 1);
    const ids = await Promise.all(Array.from({ length: count }, () => account.allocateLibraryArtifactId()))
        .finally(() => account.dispose());
    let index = 0;
    const takeId = () => ids[index++]!;
    const crewId = prepared?.artifactId ?? takeId();
    const { crew, roles, presets } = materializePortableCrewV1(copy, takeId, Date.now());
    const rolesToSave = new Map(roles.map(entry => [entry.roleId, entry]));
    const presetsById = new Map(presets.map(profile => [profile.id, profile]));
    const savedPresetIds = new Set<string>();
    const execute = scopedHomeActionExecutor(scope);
    const context = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } as const;

    let savedDestination: ReturnType<PreparedPortableCrewDraft['readSavedDestination']> = null;
    const teamIds = new Map<string, Map<string, string>>();

    async function save(editedCrew: CrewArtifactV1, selectedOwner?: ArtifactTeamOwner): Promise<ActionExecuteResult> {
        const owner = savedDestination ? savedDestination.owner : selectedOwner;
        // What the crew points at belongs to the same Team, or its members could not open it.
        const ownedBy = owner ? { owner } : {};
        // The page the draft was opened from is usually closed by now; only the Account has to be the same.
        if (!readCrewDraftAccount(scope)) return failure('account_scope_changed');
        const { roleIds, presetIds } = crewCopiesInUse(editedCrew, presetsById.values());
        // A Team owns its copies. Keep their IDs stable on retry without giving them a personal tag.
        let destinationIds = owner ? teamIds.get(owner.teamId) : undefined;
        if (owner && !destinationIds) {
            destinationIds = new Map([crewId, ...roles.map(entry => entry.roleId), ...presets.map(preset => preset.id)]
                .map(id => [id, randomUUID()]));
            teamIds.set(owner.teamId, destinationIds);
        }
        const copiedId = (id: string) => destinationIds?.get(id) ?? id;

        const roleResults = await Promise.all([...rolesToSave.values()].filter(({ roleId }) => roleIds.has(roleId)).map(async entry => {
            const roleId = copiedId(entry.roleId);
            const result = await execute.confirmed('roles.create', { ...entry, roleId, ...ownedBy }, context);
            if (!result.ok) return result;
            if (RoleActionOutputSchemasV1['roles.create'].parse(result.result).roleId !== roleId) return failure('invalid_action_output');
            savedDestination ??= { owner };
            rolesToSave.delete(entry.roleId);
            return null;
        }));
        const refused = roleResults.find(result => result !== null);
        if (refused) return refused;
        const created = roles.filter(({ roleId }) => roleIds.has(roleId)).map(entry => ({ ...entry, roleId: copiedId(entry.roleId) }));
        if (created.length) addCreatedRoles(scope, created);
        async function savePresetCopy(id: string) {
            const profile = presetsById.get(id);
            if (!profile || savedPresetIds.has(id)) return null;
            const result = await savePreset({ ...profile, id: copiedId(id),
                ...(profile.startsAs?.kind === 'role' ? { startsAs: { ...profile.startsAs, roleId: copiedId(profile.startsAs.roleId) } } : {}),
            }, owner);
            if (!result.ok) return result;
            presetsById.set(id, { ...profile, name: result.profile.name });
            savedDestination ??= { owner };
            savedPresetIds.add(id);
            return null;
        }
        // Team copies create independent Artifacts. Personal copies share the catalog that assigns duplicate names.
        if (owner) {
            const presetResults = await Promise.all([...presetIds].map(savePresetCopy));
            const refusedPreset = presetResults.find(result => result !== null);
            if (refusedPreset) return refusedPreset;
        } else {
            for (const id of presetIds) {
                const refusedPreset = await savePresetCopy(id);
                if (refusedPreset) return refusedPreset;
            }
        }
        const materializeRow = (row: CrewRowV1): CrewRowV1 => ({
            ...row,
            ...(row.roleId ? { roleId: copiedId(row.roleId) } : {}),
            ...(row.setup?.kind !== 'preset' ? {} : { setup: { ...row.setup, presetId: copiedId(row.setup.presetId),
                presetName: presetsById.get(row.setup.presetId)?.name ?? row.setup.presetName } }),
        });
        const crew = {
            ...editedCrew, members: editedCrew.members.map(materializeRow),
            ...(editedCrew.lead ? { lead: materializeRow(editedCrew.lead) } : {}),
        };
        return execute(CREW_CREATE_ACTION_ID_V1, { crewId: copiedId(crewId), crew, ...ownedBy,
            ...(prepared ? { storeCopy: prepared.storeCopy } : {}) }, context);
    }

    async function savePreset(source: LaunchProfileV2, owner?: ArtifactTeamOwner) {
        let profile = source;
        for (let copy = 2; ; copy += 1) {
            const result = await execute.confirmed('launch_profiles.create', { expectedRevision: 'absent', profile, ...(owner ? { owner } : {}) }, context);
            if (!result.ok) return result;
            const saved = PROFILE_ACTION_OUTPUT_SCHEMAS_V1['launch_profiles.create'].parse(result.result);
            if (saved.status === 'invalid' && saved.reason === 'duplicate-name') {
                profile = { ...source, name: numberSessionPresetName(source.name, copy) };
                continue;
            }
            if (saved.status !== 'updated') return failure(saved.status === 'conflict' ? 'currentness_conflict' : saved.reason);
            if (saved.id !== source.id) return failure('invalid_action_output');
            return { ok: true as const, profile };
        }
    }
    return { crew, crewId, roles, presets, ...(prepared ? { storeCopy: prepared.storeCopy } : {}), save,
        readSavedDestination: () => savedDestination };
}

function failure(code: string): Extract<ActionExecuteResult, { ok: false }> {
    return { ok: false, error: code, errorCode: code };
}
