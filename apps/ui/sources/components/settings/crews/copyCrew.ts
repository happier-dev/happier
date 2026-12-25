import { collectCrewTeamReferencesV1 } from '@happier-dev/protocol/artifacts/teamArtifactReferenceV1';
import { CrewArtifactV1Schema, type CrewArtifactV1 } from '@happier-dev/protocol/sessions';

import type { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { prepareTeamArtifactDraft } from '@/components/artifacts/owner/prepareTeamArtifactDraft';
import type { ArtifactTeamOwner } from '@/components/artifacts/owner/useArtifactOwnerChoices';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { createCrewEditorActions } from './crewEditorActions';

/** Copies a Crew to yours or to a Team, with what it refers to. `null`: the person stopped, or was told why. */
export async function copyCrew(input: Readonly<{
    crew: CrewArtifactV1;
    scope: ServerAccountScope;
    owner: ArtifactTeamOwner | undefined;
    action: Pick<ReturnType<typeof useMountedActionExecution>, 'execute' | 'isCurrent' | 'getSignal'>;
}>) {
    const { crew, scope, owner, action } = input;
    const body = await prepareTeamArtifactDraft({
        body: { ...crew, name: t('roles.settings.duplicateName', { name: crew.name }) },
        owner, scope, collect: collectCrewTeamReferencesV1, parse: value => CrewArtifactV1Schema.parse(value),
        isCurrent: action.isCurrent, signal: action.getSignal(),
    });
    return body ? await createCrewEditorActions(action.execute).create(body, owner) : null;
}
