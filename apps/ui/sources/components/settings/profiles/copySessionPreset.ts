import { collectPresetTeamReferencesV1 } from '@happier-dev/protocol/artifacts/teamArtifactReferenceV1';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { createProfileDuplicateDraftV1 } from '@happier-dev/protocol/profiles/profileOperations';
import { PROFILE_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/profiles/profileActionsV1';
import { isLaunchProfileV2 } from '@happier-dev/protocol/profiles/read';
import { LaunchProfileV2Schema, type LaunchProfileV2 } from '@happier-dev/protocol/profiles/v2/schema';

import type { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { showArtifactCopyDestinationSheet } from '@/components/artifacts/owner/ArtifactCopyDestinationSheet';
import type { PopoverAnchor } from '@/components/ui/popover/_types';
import { prepareTeamArtifactDraft } from '@/components/artifacts/owner/prepareTeamArtifactDraft';
import type { ArtifactTeamOwner } from '@/components/artifacts/owner/useArtifactOwnerChoices';
import type { LaunchProfileSaveRefusal } from '@/components/profiles/edit/useSaveLaunchProfile';
import { Modal } from '@/modal';
import { randomUUID } from '@/platform/randomUUID';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { getProfileCatalogSnapshot } from '@/sync/store/settings/profileCatalogSnapshot';
import { t } from '@/text';

/** Copies a Session preset to yours or to a Team, with what it refers to. `null`: the person stopped, or was told why. */
export async function copySessionPreset(input: Readonly<{
    profile: LaunchProfileV2;
    scope: ServerAccountScope;
    owner: ArtifactTeamOwner | undefined;
    action: Pick<ReturnType<typeof useMountedActionExecution>, 'execute' | 'isCurrent' | 'getSignal'>;
}>): Promise<Readonly<{ id: string }> | Readonly<{ refusal: LaunchProfileSaveRefusal }> | null> {
    const { profile, scope, owner, action } = input;
    const snapshot = getProfileCatalogSnapshot(scope);
    const draft = createProfileDuplicateDraftV1({ profile, newProfileId: randomUUID(), now: Date.now(),
        name: t('roles.settings.duplicateName', { name: profile.name }),
        sourceRow: snapshot?.data?.find(row => row.record.id === profile.id), artifactsById: snapshot?.artifactsById });
    if (draft.status !== 'draft' || !isLaunchProfileV2(draft.profile)) {
        Modal.alert(t('common.error'), t('profilesPage.readFailedTitle'));
        return null;
    }
    const parse = (value: unknown) => createStoredReadSchema(LaunchProfileV2Schema).parse(value);
    const body = await prepareTeamArtifactDraft({ body: draft.profile, owner, scope, collect: collectPresetTeamReferencesV1,
        parse, isCurrent: action.isCurrent, signal: action.getSignal() });
    if (!body) return null;
    const result = await action.execute('launch_profiles.create', { expectedRevision: 'absent',
        profile: parse(body), ...(owner ? { owner } : {}) });
    if (!result.ok) return { refusal: result };
    const created = PROFILE_ACTION_OUTPUT_SCHEMAS_V1['launch_profiles.create'].safeParse(result.result);
    if (!created.success) return null;
    return created.data.status === 'updated' ? { id: created.data.id } : { refusal: created.data };
}

export function showSessionPresetCopyTo(input: Readonly<{
    profile: LaunchProfileV2;
    scope: ServerAccountScope;
    onCopied: (id: string) => void;
    onRefusal: (refusal: LaunchProfileSaveRefusal) => void;
    anchor?: PopoverAnchor;
}>) {
    return showArtifactCopyDestinationSheet({ scope: input.scope, copy: async (owner, action) => {
        const copied = await copySessionPreset({ profile: input.profile, scope: input.scope, owner, action });
        if (!copied) return false;
        if ('refusal' in copied) {
            input.onRefusal(copied.refusal);
            return false;
        }
        input.onCopied(copied.id);
        return true;
    } }, input.anchor);
}
