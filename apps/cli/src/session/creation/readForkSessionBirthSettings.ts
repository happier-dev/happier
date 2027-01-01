import { projectStoredAccountLeveledSettingsV1, SESSION_MESSAGE_COLLECT_SETTING_ID } from '@happier-dev/protocol/teams/leveledSettingsV1';
import { projectSessionMessageCollectBirthV1, resolveSessionBirthSettingsV1 } from '@happier-dev/protocol/teams/managedDefaults';

import type { StoredCredentials } from '@/persistence';
import {
    resolveAvailableAccountSettingsSnapshot,
    type AvailableAccountSettingsSnapshot,
} from '@/settings/accountSettings/resolveAvailableAccountSettings';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import type { SpawnSessionOptions } from '@/session/shared/spawnSessionContract';

export type ForkBirthReadContext = Readonly<{
    requesterSettings?: Pick<SavedSecretOperationContextV1, 'readCapturedRawSettings'>;
}>;

type ForkBirthReadInput = Readonly<{
    credentials: StoredCredentials;
    birthContext?: ForkBirthReadContext;
    signal?: AbortSignal;
}>;

/** A child uses its starting Account's choices. Retained source configuration
 * still skips the optional Project, Team, Group and Home defaults reads. */
export async function readForkSessionBirthSettings(
    params: ForkBirthReadInput,
    readSettings: () => Promise<Pick<AvailableAccountSettingsSnapshot, 'rawSettings'> | null> = () =>
        resolveAvailableAccountSettingsSnapshot({ credentials: params.credentials, publication: 'invocation', signal: params.signal }),
): Promise<Pick<SpawnSessionOptions, 'sessionMessageCollect'>> {
    const requesterSettings = params.birthContext?.requesterSettings;
    const rawSettings = requesterSettings
        ? requesterSettings.readCapturedRawSettings()
        : (await readSettings())?.rawSettings;
    const decision = resolveSessionBirthSettingsV1({
        memberDefaults: { settings: projectStoredAccountLeveledSettingsV1(rawSettings, [SESSION_MESSAGE_COLLECT_SETTING_ID]) },
    }).sessionMessageCollect;
    return { sessionMessageCollect: projectSessionMessageCollectBirthV1(decision) };
}
