import tweetnacl from 'tweetnacl';
import { sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createDiscussionParticipantLaunchSaltV1, discussionParticipantLaunchTagV1, isDiscussionCrewParticipantLaunch,
    projectDiscussionModelParticipantDisplayV1, type DiscussionReservedParticipantLaunchV1,
    type DiscussionSealedParticipantLaunchV1 } from '@happier-dev/protocol/discussions/modelParticipantLaunch';

export function sealFixtureDiscussionParticipantLaunch(input: {
    discussionId: string;
    participantSlotId: string;
    launch: DiscussionReservedParticipantLaunchV1;
    material: Parameters<typeof sealAccountScopedBlobCiphertext>[0]['material'];
    writePolicy: Parameters<typeof sealAccountScopedBlobCiphertext>[0]['writePolicy'];
    name?: DiscussionSealedParticipantLaunchV1['name'];
    salt?: string;
}): DiscussionSealedParticipantLaunchV1 {
    const { discussionId, participantSlotId, launch, material, writePolicy, name } = input;
    const salt = input.salt ?? createDiscussionParticipantLaunchSaltV1();
    const { agentIdentity, modelId } = projectDiscussionModelParticipantDisplayV1(launch);
    return {
        kind: 'sealed',
        agentIdentity,
        ...(modelId === undefined ? {} : { modelId }),
        ...(isDiscussionCrewParticipantLaunch(launch) ? { crewInvitation: true } : {}),
        ...(name ? { name } : {}),
        tag: discussionParticipantLaunchTagV1(launch, salt),
        launch: sealAccountScopedBlobCiphertext({ kind: 'discussion_participant_launch', writePolicy, material,
            randomBytes: tweetnacl.randomBytes, payload: { discussionId, participantSlotId, salt, launch } }),
    };
}
