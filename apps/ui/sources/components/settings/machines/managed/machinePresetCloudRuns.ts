import type { HostedWorkerSecretPinV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';

import { readHostedWorkerSecretChoices } from '@/sync/api/account/apiSavedSecretCatalog';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { createMachinePresetCollectionClient, isOpenedManagedMachinePresetV1 } from '@/sync/ops/machines/machinePresetCollectionClient';

export const CLOUD_RUNS_CONSENT = { service: 'always_on', purpose: 'cloud_machine_wake' } as const;

/** The Home uses the key a preset names as it is saved now, also under a new name or value; only one its own list no longer has is lost. */
export function isCloudRunsKeyListed(pin: HostedWorkerSecretPinV1, choices: readonly Readonly<{ resourceId: string }>[]): boolean {
    return choices.some(choice => choice.resourceId === pin.resourceId);
}

export type CloudRunsPreset = Readonly<{ id: string; name: string }>;

/** The presets "Allow cloud runs" is on for now, with a key this person let their Home use; none when they can't be read. */
export async function readPresetsAllowingCloudRuns(scope: ServerAccountScope, signal?: AbortSignal): Promise<readonly CloudRunsPreset[]> {
    const homeId = getServerProfileById(scope.serverId)?.serverIdentityId;
    if (!homeId) return [];
    const keys = await readHostedWorkerSecretChoices(scope, CLOUD_RUNS_CONSENT, signal);
    if (!keys.ok || keys.choices.length === 0) return [];
    const presets = await createMachinePresetCollectionClient(scope, homeId).list({ signal });
    return presets.kind !== 'succeeded' ? [] : presets.value.flatMap(preset => isOpenedManagedMachinePresetV1(preset)
        && preset.archivedAt === undefined && preset.hostedProviderSecretRef && isCloudRunsKeyListed(preset.hostedProviderSecretRef, keys.choices)
        ? [{ id: preset.id, name: preset.name }] : []);
}
