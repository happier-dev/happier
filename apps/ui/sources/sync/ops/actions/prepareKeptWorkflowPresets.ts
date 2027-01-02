import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { MachineAccessClassV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import type { ReadKeptWorkflowSignInsV1 } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import type { RestrictedStartLaunchProfileV1 } from '@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1';
import { createKeptSavedSecretVersionSourceV1, type KeptLaunchPresetVersionV1 } from '@happier-dev/protocol/workflows/armedWorkflowCopyV1';
import { readWorkflowDefinitionLaunchSelectionsV1 } from '@happier-dev/protocol/workflows/workflowRunLaunchProfilesV1';
import type { RunStartEnvironmentV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';

import { readSavedSecretCatalogMetadataInContext } from '@/sync/api/account/apiSavedSecretCatalog';
import { prepareForeignRunLaunch, readForeignWorkflowJobPresetSettings, type readForeignRunLaunchProfile } from '@/sync/api/account/prepareForeignWorkflowLaunch';
import type { LazyActionAccountContext } from './actionAccountContext';

export async function prepareKeptWorkflowPresets(account: LazyActionAccountContext,
    { definition, workflowCopy }: Parameters<ReadKeptWorkflowSignInsV1>[0], renewal: boolean, signal?: AbortSignal, accessClass?: MachineAccessClassV1) {
    const root = workflowCopy.target?.definition ?? definition.inlineDefinition;
    const cache = new Map<string, ReturnType<typeof readForeignRunLaunchProfile>>();
    const profiles = new Map<string, RestrictedStartLaunchProfileV1>();
    const versions = new Map<string, KeptLaunchPresetVersionV1>();
    const startEnvironments: RunStartEnvironmentV1[] = [];
    const unavailable = new Set<string>();
    let secretRevisions: Promise<ReadonlyMap<string, number> | null> | undefined;
    const readSecretRevisions = () => secretRevisions ??= readSavedSecretCatalogMetadataInContext(account, signal)
        .then(read => read.ok ? createKeptSavedSecretVersionSourceV1(read.resources) : null);
    const selections = root ? readWorkflowDefinitionLaunchSelectionsV1({ root, inputs: definition.inputs,
        read: ref => workflowCopy.children[ref]?.definition }) : [];
    for (const selection of selections) {
        const { profileId } = selection;
        const record = (version: string | null, secretVersions?: ReadonlyMap<string, number | null>) => {
            if (!profileId) return;
            const secrets = new Map(versions.get(profileId)?.secrets.map(({ ref, revision }) => [ref, revision]));
            for (const [ref, revision] of secretVersions ?? []) secrets.set(ref, revision);
            versions.set(profileId, { profileId, version, secrets: Array.from(secrets, ([ref, revision]) => ({ ref, revision })) });
        };
        let selectionUnavailable = false;
        const launch = await prepareForeignRunLaunch(account, selection, signal, cache, undefined, renewal && profileId ? {
            readSecretRevisions,
            onUnavailable: (version, secretVersions) => {
                selectionUnavailable = true;
                unavailable.add(profileId);
                record(version, secretVersions);
            },
        } : undefined);
        if (!launch.ok) {
            if (selectionUnavailable) continue;
            throw createActionExecuteFailureError(launch);
        }
        if (launch.launchProfile) profiles.set(launch.launchProfile.id, launch.launchProfile);
        if (Object.keys(launch.values).length) startEnvironments.push({ selection: launch.selection, values: launch.values });
        record(launch.version, launch.secretVersions);
    }
    for (const profileId of unavailable) profiles.delete(profileId);
    const jobPresetId = accessClass === 'restricted' ? root?.defaults.profileId : undefined;
    const jobPreset = jobPresetId && !versions.has(jobPresetId)
        ? await readForeignWorkflowJobPresetSettings(account, jobPresetId, signal) : undefined;
    if (jobPresetId && jobPreset) versions.set(jobPresetId, { profileId: jobPresetId, version: jobPreset.version, secrets: [] });
    return { launchProfiles: [...profiles.values()], launchPresets: [...versions.values()],
        ...(jobPreset?.jobPresetWorkSettings ? { jobPresetWorkSettings: jobPreset.jobPresetWorkSettings } : {}),
        startEnvironments: startEnvironments.filter(({ selection }) => !selection.profileId || !unavailable.has(selection.profileId)) };
}
