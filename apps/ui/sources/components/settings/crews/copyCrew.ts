import { collectCrewTeamReferencesV1 } from '@happier-dev/protocol/artifacts/teamArtifactReferenceV1';
import { CrewArtifactV1Schema, type CrewArtifactV1 } from '@happier-dev/protocol/sessions';

import { showArtifactCopyDestinationSheet } from '@/components/artifacts/owner/ArtifactCopyDestinationSheet';
import { Modal } from '@/modal';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import type { PopoverAnchor } from '@/components/ui/popover/_types';
import type { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { prepareTeamArtifactDraft } from '@/components/artifacts/owner/prepareTeamArtifactDraft';
import type { ArtifactTeamOwner } from '@/components/artifacts/owner/useArtifactOwnerChoices';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { createCrewEditorActions, type CrewActionFailure } from './crewEditorActions';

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

export function showCrewCopyTo(input: Readonly<{
    scope: ServerAccountScope;
    source: CrewArtifactV1 | Readonly<{ crewId: string }>;
    onCopied: (crewId: string) => void;
    anchor?: PopoverAnchor;
}>) {
    const { scope, source, onCopied, anchor } = input;
    const showFailure = (result: CrewActionFailure) => {
        Modal.alert(t('common.error'), presentActionExecutionFailure(result, t('crews.loadFailed')).reason);
        return false;
    };
    return showArtifactCopyDestinationSheet({ scope, copy: async (owner, action) => {
        let crew: CrewArtifactV1;
        if ('crewId' in source) {
            const result = await createCrewEditorActions(action.execute).get(source.crewId);
            if (!action.isCurrent()) return false;
            if (!result.ok) return showFailure(result);
            crew = result.value.crew;
        } else {
            crew = source;
        }
        const copied = await copyCrew({ crew, scope, owner, action });
        if (!copied) return false;
        if (!copied.ok) return showFailure(copied);
        onCopied(copied.value.crewId);
        return true;
    } }, anchor);
}
