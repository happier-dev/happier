import type { PortableCrewSourceReadsV1 } from '@happier-dev/protocol/artifacts/portableCrewV1';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { PROFILE_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/profiles/profileActionsV1';
import { RoleActionOutputSchemasV1 } from '@happier-dev/protocol/prompts/roles/roleActionsV1';
import { StoredLaunchProfileV2Schema } from '@happier-dev/protocol/profiles/v2/schema';
import { CREW_GET_ACTION_ID_V1, CrewActionOutputSchemasV1 } from '@happier-dev/protocol/sessions';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';
import { requireActionSuccess } from '@/sync/ops/actions/actionResult';

export function readCrewPublicationSources(scope: ServerAccountScope, signal: AbortSignal): PortableCrewSourceReadsV1 {
    const execute = scopedHomeActionExecutor(scope);
    const context = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, signal } as const;
    return {
        async role(roleId) {
            const result = await execute('roles.get', { roleId }, context);
            if (!result.ok && result.errorCode === 'role_target_unavailable') return null;
            requireActionSuccess(result, 'roles.get');
            const entry = RoleActionOutputSchemasV1['roles.get'].parse(result.result);
            return entry.shared || entry.viewOnly ? null : entry.role;
        },
        async preset(id) {
            const result = await execute('launch_profiles.read', { id }, context);
            requireActionSuccess(result, 'launch_profiles.read');
            const opened = PROFILE_ACTION_OUTPUT_SCHEMAS_V1['launch_profiles.read'].parse(result.result);
            if (opened.status !== 'present' || (opened.location.kind === 'artifact' && opened.location.access !== 'owner')) return null;
            // The opened Preset carries its record facts; the portable copy starts from the authored body only.
            const body = createStoredReadSchema(StoredLaunchProfileV2Schema).safeParse(opened.profile);
            if (!body.success) return null;
            return { preset: body.data,
                hasSecretBindings: 'record' in opened && Object.keys(opened.record.secretBindings).length > 0 };
        },
        async crew(crewId) {
            const result = await execute(CREW_GET_ACTION_ID_V1, { crewId }, context);
            if (!result.ok && result.errorCode === 'crew_not_found') return null;
            requireActionSuccess(result, CREW_GET_ACTION_ID_V1);
            const opened = CrewActionOutputSchemasV1[CREW_GET_ACTION_ID_V1].parse(result.result);
            return opened.access === 'owner' ? opened.crew : null;
        },
    };
}
