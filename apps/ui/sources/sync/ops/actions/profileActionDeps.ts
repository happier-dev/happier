import { createProfileActionExecuteV1 } from '@happier-dev/protocol/profiles/profileActionsV1';
import { createTeamLaunchProfileV1 } from '@happier-dev/protocol/launchProfiles/publishLaunchProfile';
import { setProfileFavoritePreferenceV1, type ProfileOperations } from '@happier-dev/protocol/profiles/profileOperations';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { router } from 'expo-router';
import { discardMountedProfileDraft } from '@/components/settings/profiles/profileEditorActionRuntime';
import { profileRoute } from '@/components/settings/profiles/profileCollectionRoutes';
import { getProfileDisplayName } from '@/components/profiles/profileDisplay';
import { randomUUID } from '@/platform/randomUUID';
import { confirmLegacyProfileMigration, confirmLegacyProfileMigrationConflict, previewLegacyProfileMigration,
    providerErrorFromRpcFailure } from '@/providers/rpc/client';
import { createAuthoringMemorySyncInContext } from '@/sync/api/account/apiAuthoringMemory';
import { DEFAULT_PROFILES } from '@/sync/domains/profiles/profileCatalog';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { getStorage } from '@/sync/domains/state/storageStore';
import { readAddressedActiveProfileInContext } from '@/sync/api/account/apiProfileCatalog';
import { createUiProfileOperationsInContext, saveUiProfileInContext } from '@/sync/ops/profiles/createUiProfileOperations';
import type { LazyActionAccountContext } from './actionAccountContext';

/** Each invocation keeps the one Home/Account context already admitted by the Action host. */
export function createUiProfileActionExecuteV1(account: LazyActionAccountContext,
    options?: Readonly<{ onRpcDispatched?: () => void }>,
): NonNullable<ActionExecutorDeps['profileActionExecute']> {
    return async (request, context) => {
        const assertCurrent = () => { context.signal?.throwIfAborted(); account.assertCurrent(); };
        const onDispatched = () => { assertCurrent(); options?.onRpcDispatched?.(); };
        const isCurrent = () => {
            try { assertCurrent(); return true; } catch { return false; }
        };
        assertCurrent();
        let operations: Promise<ProfileOperations> | undefined;
        let selectionMemory: Readonly<{ lastUsedProfile: string | null }> | undefined;
        let memoryOwner: ReturnType<typeof createAuthoringMemorySyncInContext> | undefined;
        const resolveMemory = () => memoryOwner ??= createAuthoringMemorySyncInContext(account, {
            request: (path, init, options) => account.request(path, { ...init, signal: context.signal }, { ...options, retry: 'none' }),
            isCurrent,
            apply: delta => {
                if (delta.lastUsedProfile !== undefined) selectionMemory = { lastUsedProfile: delta.lastUsedProfile };
                // A background Home's acknowledgement never updates the focused Home's projection.
                if (areServerAccountScopesEqual(getActiveServerAccountScope(), account.accountLifetime.scope)) {
                    getStorage().getState().applyAuthoringMemory(delta);
                }
            },
        });
        const resolveOperations = async () => {
            if (request.actionId === 'launch_profiles.search'
                || (request.actionId === 'launch_profiles.select' && request.input.id !== null)) {
                await (await resolveMemory()).bootstrap();
            }
            return operations ??= createUiProfileOperationsInContext({
                scope: account.accountLifetime.scope, context: account, signal: context.signal,
                builtinNames: DEFAULT_PROFILES.map(getProfileDisplayName), isCurrent,
                ...(selectionMemory ? { selectionMemory } : {}),
                ...((request.actionId === 'launch_profiles.read' || request.actionId === 'launch_profiles.edit') ? {
                    addressedProfileId: request.input.id,
                    readSelectionMemory: async () => {
                        await (await resolveMemory()).bootstrap();
                        if (!selectionMemory) throw new Error('profile_selection_evidence_unavailable');
                        return selectionMemory;
                    },
                } : {}),
                clearRememberedProfile: async ({ id }) => {
                    assertCurrent();
                    const memory = await resolveMemory();
                    // The row owner invokes this only after its durable deletion ACK.
                    await memory.applyDelta({ lastUsedProfileReplacement: { base: id, proposed: null } });
                },
            });
        };
        const read = async ({ id }: Readonly<{ id: string }>) =>
            await readAddressedActiveProfileInContext(account, id, context.signal) ?? (await resolveOperations()).read({ id });
        const execute = createProfileActionExecuteV1({
            operations: resolveOperations,
            readSourceSettings: () => account.readRawSettings(),
            read,
            save: input => saveUiProfileInContext({ scope: account.accountLifetime.scope, context: account,
                signal: context.signal, isCurrent }, input, resolveOperations),
            createTeam: (input, actionContext) => createTeamLaunchProfileV1(input, { context: actionContext, create: async artifact => {
                assertCurrent();
                return account.createArtifactDocument(artifact);
            } }),
            select: async ({ id }) => {
                const memory = await resolveMemory();
                if (id !== null) {
                    const admitted = (await resolveOperations()).validateSelection({ id });
                    if (admitted.status !== 'selected') return admitted;
                }
                await memory.applyDelta({ lastUsedProfile: id });
                return { status: 'selected', id };
            },
            favorite: async ({ id, favorite }) => {
                assertCurrent();
                await account.mutateRawSettings(raw => setProfileFavoritePreferenceV1(raw, id, favorite));
                return { status: 'updated', id, favorite };
            },
            edit: async ({ id, expectedRevision, expectedArtifactRevision }) => {
                const addressed = await read({ id });
                if (addressed.status !== 'present') return addressed;
                if ('revision' in addressed) {
                    if (addressed.revision !== expectedRevision) return { status: 'conflict', id, revision: addressed.revision };
                } else if (expectedRevision !== 'absent') {
                    return { status: 'unavailable', reason: 'profile_editor_revision_unavailable' };
                }
                if (addressed.location.kind === 'artifact') {
                    if (addressed.location.access === 'view' || 'viewOnly' in addressed.profile && addressed.profile.viewOnly) {
                        return { status: 'invalid', reason: 'read-only', id };
                    }
                    if (!expectedArtifactRevision) return { status: 'unavailable', reason: 'profile_artifact_revision_unavailable' };
                    if (addressed.location.headerVersion !== expectedArtifactRevision.headerVersion
                        || addressed.location.bodyVersion !== expectedArtifactRevision.bodyVersion) {
                        return 'revision' in addressed ? { status: 'conflict', id, revision: addressed.revision }
                            : { status: 'unavailable', reason: 'profile_artifact_revision_changed' };
                    }
                }
                assertCurrent();
                if (!areServerAccountScopesEqual(getActiveServerAccountScope(), account.accountLifetime.scope)) {
                    return { status: 'unavailable', reason: 'profile_editor_account_not_focused' };
                }
                const draftId = randomUUID();
                router.push(`${profileRoute(id)}?draftId=${encodeURIComponent(draftId)}` as never);
                return { status: 'opened', id, draftId };
            },
            discardDraft: async ({ draftId }) => {
                assertCurrent();
                return discardMountedProfileDraft(account.accountLifetime.scope, draftId);
            },
            selectSecret: async input => (await resolveOperations()).selectSecret(input),
            legacyPreview: async input => {
                assertCurrent();
                try {
                    const result = await previewLegacyProfileMigration({ serverId: account.serverId, accountId: account.accountId,
                        request: input, signal: context.signal, onDispatched });
                    assertCurrent();
                    return result;
                } catch (error) { return { status: 'error', error: providerErrorFromRpcFailure(error, { machineId: input.machineId, sourceProfileId: input.sourceProfileId }) }; }
            },
            legacyConvert: async input => {
                assertCurrent();
                try {
                    return await confirmLegacyProfileMigration({ serverId: account.serverId, accountId: account.accountId,
                        request: input, signal: context.signal, onDispatched });
                } catch (error) { return { status: 'error', error: providerErrorFromRpcFailure(error, { machineId: input.machineId, sourceProfileId: input.sourceProfileId }) }; }
            },
            legacyResolveConflict: async input => {
                assertCurrent();
                try {
                    return await confirmLegacyProfileMigrationConflict({ serverId: account.serverId, accountId: account.accountId,
                        request: input, signal: context.signal, onDispatched });
                } catch (error) { return { status: 'error', error: providerErrorFromRpcFailure(error, { machineId: input.machineId, sourceProfileId: input.sourceProfileId }) }; }
            },
        });
        return execute(request, context);
    };
}
