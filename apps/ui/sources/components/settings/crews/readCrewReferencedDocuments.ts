import {
    CREW_ARTIFACT_KIND_V1, LAUNCH_PROFILE_ARTIFACT_KIND_V1, ROLE_ARTIFACT_KIND_V1,
} from '@happier-dev/protocol/artifacts/artifactKindV1';
import { PROFILE_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/profiles/profileActionsV1';
import { RoleActionOutputSchemasV1 } from '@happier-dev/protocol/prompts/roles/roleActionsV1';
import type { CrewArtifactV1 } from '@happier-dev/protocol/sessions';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { requireActionSuccess } from '@/sync/ops/actions/actionResult';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';

export type CrewReferencedDocument = Readonly<{ title: string }> & (
    | Readonly<{ kind: typeof ROLE_ARTIFACT_KIND_V1 | typeof CREW_ARTIFACT_KIND_V1 | typeof LAUNCH_PROFILE_ARTIFACT_KIND_V1; artifactId: string }>
    | Readonly<{ kind: typeof LAUNCH_PROFILE_ARTIFACT_KIND_V1; presetId: string }>
);

/** Resolves direct Crew references for review by the existing document grant owner. */
export async function readCrewReferencedDocuments(
    scope: ServerAccountScope, crew: CrewArtifactV1, signal?: AbortSignal,
): Promise<readonly CrewReferencedDocument[]> {
    const rows = crew.lead ? [crew.lead, ...crew.members] : crew.members;
    const roleIds = new Set<string>();
    const presetIds = new Set<string>();
    const branches = new Map<string, string>();
    for (const { roleId, setup } of rows) {
        if (roleId) roleIds.add(roleId);
        if (setup?.kind === 'preset') presetIds.add(setup.presetId);
        if (setup?.kind === 'crew') branches.set(setup.crewId, setup.crewName);
    }
    const execute = scopedHomeActionExecutor(scope);
    const context = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, signal } as const;

    async function readRole(roleId: string): Promise<CrewReferencedDocument | null> {
        const id = 'roles.get';
        const result = await execute(id, { roleId }, context);
        if (!result.ok && result.errorCode === 'role_target_unavailable') return null;
        requireActionSuccess(result, id);
        const entry = RoleActionOutputSchemasV1[id].parse(result.result);
        return entry.revision ? { artifactId: roleId, kind: ROLE_ARTIFACT_KIND_V1, title: entry.role.name } : null;
    }
    async function readPreset(presetId: string): Promise<CrewReferencedDocument | null> {
        const id = 'launch_profiles.read';
        const result = await execute(id, { id: presetId }, context);
        requireActionSuccess(result, id);
        const entry = PROFILE_ACTION_OUTPUT_SCHEMAS_V1[id].parse(result.result);
        if (entry.status !== 'present' || entry.location.kind === 'builtin') return null;
        const { location, profile } = entry;
        return { kind: LAUNCH_PROFILE_ARTIFACT_KIND_V1, title: profile.name,
            ...(location.kind === 'artifact' ? { artifactId: location.artifactId } : { presetId }) };
    }

    const read = await Promise.all([...Array.from(roleIds, readRole), ...Array.from(presetIds, readPreset)]);
    const documents = read.filter(document => document !== null);
    for (const [artifactId, title] of branches) documents.push({ artifactId, title, kind: CREW_ARTIFACT_KIND_V1 });
    return documents;
}
