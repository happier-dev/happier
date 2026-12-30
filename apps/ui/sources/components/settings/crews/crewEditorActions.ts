import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ArtifactOwnerV1 } from '@happier-dev/protocol/artifacts/artifactOwnerV1';
import type { ArtifactRevisionV1 } from '@happier-dev/protocol/artifacts/artifactRevisionV1';
import type { CrewActionRequestV1 } from '@happier-dev/protocol/sessions/crews/crewActionsV1';
import type { CrewArtifactV1 } from '@happier-dev/protocol/sessions';
import {
    CREW_CREATE_ACTION_ID_V1,
    CREW_DELETE_ACTION_ID_V1,
    CREW_GET_ACTION_ID_V1,
    CREW_LIST_ACTION_ID_V1,
    CREW_UPDATE_ACTION_ID_V1,
    CrewActionOutputSchemasV1,
    type CrewActionIdV1,
} from '@happier-dev/protocol/sessions';

type CrewUpdateInput = Extract<CrewActionRequestV1, { actionId: typeof CREW_UPDATE_ACTION_ID_V1 }>['input'];
type CrewExecute = (id: CrewActionIdV1, input: unknown, operation?: Readonly<{ confirmed: true }>) => Promise<ActionExecuteResult>;
export type CrewActionFailure = Extract<ActionExecuteResult, { ok: false }>;

/** The Crew was removed or is no longer shared with this person: reading it again gives the same answer. */
export function isCrewGone({ errorCode }: Pick<CrewActionFailure, 'errorCode'>): boolean {
    return errorCode === 'crew_not_found' || errorCode === 'artifact_not_found' || errorCode === 'artifact_access_forbidden';
}

function read<T>(result: ActionExecuteResult, parse: (value: unknown) => T) {
    return result.ok ? { ok: true as const, value: parse(result.result) } : result;
}

export function readCrewCreation(result: ActionExecuteResult) {
    return read(result, value => CrewActionOutputSchemasV1[CREW_CREATE_ACTION_ID_V1].parse(value));
}

export function createCrewEditorActions(execute: CrewExecute) {
    return {
        create: async (crew: CrewArtifactV1, owner?: ArtifactOwnerV1) =>
            readCrewCreation(await execute(CREW_CREATE_ACTION_ID_V1, { crew, ...(owner ? { owner } : {}) })),
        get: async (crewId: string) => read(await execute(CREW_GET_ACTION_ID_V1, { crewId }), value => CrewActionOutputSchemasV1[CREW_GET_ACTION_ID_V1].parse(value)),
        update: async (crewId: string, expectedRevision: ArtifactRevisionV1, crew: CrewArtifactV1,
            sessionEdit?: Readonly<{ sessionId: string; editedRowIds: readonly string[] } & Pick<CrewUpdateInput, 'reparentedFrom'>>) =>
            read(await execute(CREW_UPDATE_ACTION_ID_V1, { crewId, expectedRevision, crew, ...sessionEdit }),
                value => CrewActionOutputSchemasV1[CREW_UPDATE_ACTION_ID_V1].parse(value)),
        remove: async (crewId: string, expectedRevision: ArtifactRevisionV1) =>
            read(await execute(CREW_DELETE_ACTION_ID_V1, { crewId, expectedRevision }, { confirmed: true }), value => CrewActionOutputSchemasV1[CREW_DELETE_ACTION_ID_V1].parse(value)),
        list: async (request: Readonly<{ cursor?: string; search?: string }> = {}) =>
            read(await execute(CREW_LIST_ACTION_ID_V1, request), value => CrewActionOutputSchemasV1[CREW_LIST_ACTION_ID_V1].parse(value)),
    };
}

export type CrewEditorActions = ReturnType<typeof createCrewEditorActions>;
export type CrewDetail = Extract<Awaited<ReturnType<CrewEditorActions['get']>>, { ok: true }>['value'];
export type CrewSummary = Extract<Awaited<ReturnType<CrewEditorActions['list']>>, { ok: true }>['value']['items'][number];
