import { projectWorkflowJobPresetWorkSettingsV1 } from '@happier-dev/protocol/workflows/workflowRunLaunchProfilesV1';
import type { RunStartChoiceV1 } from '@happier-dev/protocol/execution/runs/runStartChoicesReceiptV1';
import type { AiLaunchProfile } from '@happier-dev/protocol/profiles/read';
import { createWorkflowOwnAgentPresetCheckV1, prepareRestrictedRunStartEnvironmentV1, prepareRestrictedStartLaunchProfileV1, refuseSavedSecret } from '@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1';
import { readKeptSavedSecretRevisionV1 } from '@happier-dev/protocol/workflows/armedWorkflowCopyV1';
import { projectRunStartEnvironmentSelectorV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';

import { createSelectedProfileCatalogReaderInContext, ProfileRowOperationError } from '@/sync/api/account/apiProfileCatalog';
import { readSavedSecretContentsInContext } from '@/sync/api/account/apiSavedSecretCatalog';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { throwIfAborted } from '@/utils/runtime/abortSignals';

export function readWorkflowPresetVersion(profile: AiLaunchProfile | null): string | null {
    return profile ? JSON.stringify([profile.profileRecordRevision ?? profile.updatedAt, profile.revision ?? null]) : null;
}

async function readForeignWorkflowPreset(read: ReturnType<typeof createSelectedProfileCatalogReaderInContext>, profileId: string) {
    let selected: AiLaunchProfile | null = null;
    let reason: string | undefined;
    try {
        selected = await read(profileId, value => { reason = value; });
    } catch (error) {
        if (!(error instanceof ProfileRowOperationError)) throw error;
        reason = error.code;
    }
    return { selected, reason, version: readWorkflowPresetVersion(selected), missing: reason === 'profile-not-found' || reason === 'disabled' };
}

export async function readForeignWorkflowPresetVersions(account: LazyActionAccountContext, profileIds: ReadonlySet<string>) {
    const read = createSelectedProfileCatalogReaderInContext(account);
    const rows = await Promise.all([...profileIds].map(async id => [id, await readForeignWorkflowPreset(read, id)] as const));
    const versions = new Map<string, string | null>();
    for (const [id, { version, missing }] of rows) {
        if (version !== null || missing) versions.set(id, version);
    }
    return versions;
}

export async function readForeignWorkflowJobPresetSettings(account: LazyActionAccountContext, profileId: string, signal?: AbortSignal) {
    const { selected, version } = await readForeignWorkflowPreset(createSelectedProfileCatalogReaderInContext(account, { signal }), profileId).catch(() => {
        throwIfAborted(signal);
        account.assertCurrent();
        return { selected: null, version: null };
    });
    return { jobPresetWorkSettings: projectWorkflowJobPresetWorkSettingsV1(selected), version };
}

export async function readForeignRunLaunchProfile(account: LazyActionAccountContext, profileId: string, signal?: AbortSignal, crew?: Readonly<{ roleId?: string }>) {
    const { selected, reason, version, missing } = await readForeignWorkflowPreset(createSelectedProfileCatalogReaderInContext(account, { signal }), profileId);
    const profile = await prepareRestrictedStartLaunchProfileV1(profileId, async () => selected, crew);
    return { profile: !profile.ok && reason ? { ...profile, details: { profileId, reason } } : profile, version, reason, missing };
}

export function createForeignWorkflowOwnAgentPresetCheck(
    starts: Parameters<typeof createWorkflowOwnAgentPresetCheckV1>[0],
    profiles: ReadonlyMap<string, ReturnType<typeof readForeignRunLaunchProfile>>,
) {
    return createWorkflowOwnAgentPresetCheckV1(starts, async id => {
        const resolved = await profiles.get(id);
        return resolved?.profile.ok ? resolved.profile : undefined;
    });
}

export async function prepareForeignRunLaunch(account: LazyActionAccountContext,
    input: Parameters<typeof projectRunStartEnvironmentSelectorV1>[0] | RunStartChoiceV1['selector'], signal?: AbortSignal,
    cache?: Map<string, ReturnType<typeof readForeignRunLaunchProfile>>, expectedSources?: RunStartChoiceV1['sources'],
    renewal?: {
        readSecretRevisions: () => Promise<ReadonlyMap<string, number> | null>;
        onUnavailable: (version: string | null, secretVersions?: ReadonlyMap<string, number | null>) => void;
    }, crew?: Readonly<{ roleId?: string }>, allowMissingProfile = false) {
    const { profileId } = input;
    const read = profileId ? cache?.get(profileId) ?? readForeignRunLaunchProfile(account, profileId, signal, crew) : undefined;
    if (profileId && read) cache?.set(profileId, read);
    const resolved = await read;
    if (resolved?.profile.ok === false && !(allowMissingProfile && resolved.reason === 'profile-not-found')) {
        if (resolved.missing || resolved.version !== null) renewal?.onUnavailable(resolved.version);
        return resolved.profile;
    }
    const profile = resolved?.profile.ok ? resolved.profile : undefined;
    const secretVersions = new Map<string, number>();
    const prepared = await prepareRestrictedRunStartEnvironmentV1(input, profile, async ({ ref, revision }) => {
        const opened = await readSavedSecretContentsInContext(account, [ref], signal,
            expectedSources || revision === undefined ? undefined : { expectedRevision: revision });
        const row = opened.ok ? opened.contents.get(ref) : undefined;
        if (!row) return { reason: 'unavailable' };
        // A Session's Saved Secret grant is also limited to secrets the requester owns.
        if (row.entry.ownerAccountId !== account.accountId) return { reason: 'belongs_to_somebody_else' };
        if (row.content.v !== 1) return { reason: 'linked_to_vault' };
        secretVersions.set(ref, row.revision);
        return { value: row.content.value };
    }, expectedSources, renewal && (async bindings => {
        const revisions = await renewal.readSecretRevisions();
        for (const [name, { ref }] of bindings) {
            if (!revisions) return refuseSavedSecret(name, 'unavailable');
            if (readKeptSavedSecretRevisionV1(revisions, ref) !== null) continue;
            renewal.onUnavailable(resolved?.version ?? null, new Map([...bindings.values()].map(({ ref }) =>
                [ref, readKeptSavedSecretRevisionV1(revisions, ref)])));
            return refuseSavedSecret(name, 'unavailable');
        }
        return null;
    }));
    if (!prepared.ok) return prepared;
    // Receipt selectors already contain the names the destination matches.
    const selection = 'environmentVariableNames' in input ? input : projectRunStartEnvironmentSelectorV1(input);
    return { ok: true as const, selection, values: prepared.environment,
        sources: prepared.sources, launchProfile: profile?.launchProfile, crewContent: profile?.crewContent, version: resolved?.version ?? null, secretVersions };
}
