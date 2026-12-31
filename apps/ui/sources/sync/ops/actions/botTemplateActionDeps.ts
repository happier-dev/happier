import { createBotTemplateActionExecuteV1, readBotTemplateAuthorDraftV1, listSharedBotTemplateSummariesV1, type BotTemplateOperationPortV1 } from '@happier-dev/protocol/bots/templates/botTemplateOperations';
import { ARTIFACT_LIST_PAGE_MAX_ITEMS_V1 } from '@happier-dev/protocol/artifacts/artifactListSelectionV1';
import { BotTemplateArtifactHeaderV1StoredSchema, readBotTemplateArtifactV1, type BotTemplateDraftV1, type BotTemplateContentV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { buildAccountPetCreateRequestV1 } from '@happier-dev/protocol/pets/importActionV1';
import { listAccountPets, readAccountPetSpritesheet } from '@/sync/api/pets/apiAccountPets';
import type { BotTemplateOpenInputV1, BotTemplateDraftResultV1, BotTemplateInstance } from '@happier-dev/protocol/bots/templates/botTemplateActionsV1';
import type { HomeHubArtifactV1 } from '@happier-dev/protocol/home/homeHubArtifactV1';
import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { executeItemShareActionV1 } from '@happier-dev/protocol/actions/executor/itemShares';
import { ArtifactAccessActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { openItemShareRecord } from '@/sync/ops/teams/shareRecordTransport';
import { captureLazyActionAccountContext, type LazyActionAccountContext } from './actionAccountContext';
import { readUiPreparedBirthTarget } from './preparedSessionBirth';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { resolveAgentExecutionTargetFromSessionMetadata } from '@happier-dev/agents';
import { resolveSessionModelSelectionFromMetadata } from '@happier-dev/agents/session/state/metadataReaders';
import { readOwnSessionCaptureRequestsForAuthority } from '@/sync/api/session/sessionTranscriptActions';
import { readSessionSnapshotForAuthority, SessionSnapshotReadError } from '@/sync/runtime/orchestration/serverScopedRpc/readSessionSnapshotForAuthority';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { admitProjectWorkspaceCensusForSubject } from '@/sync/domains/workspaces/projectWorkspaceCensusAdmission';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { writeUiSessionStateField } from '@/sync/state/engine';
import { sync } from '@/sync/sync';
import { randomUUID } from '@/platform/randomUUID';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import type { PromptLibraryStackActionPortV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { createArtifactAccessApi } from '@/sync/api/artifacts/apiArtifacts';
import { readSessionStateFieldFromMetadata, resolveAgentIdFromSessionMetadata } from '@happier-dev/agents';

const unavailable = (code: string): never => {
    throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code });
};

/** An author's Account id becomes a registry identity or a package inside the template's existing envelope. */
export async function readUiBotTemplatePet(serverId: string, accountPetId: string): Promise<
    | Readonly<{ ok: true; pet: NonNullable<BotTemplateContentV1['pet']> }>
    | Readonly<{ ok: false; errorCode: string; error: string }>
> {
    const account = await captureLazyActionAccountContext(serverId);
    try {
        const home = { request: account.request, serverId: account.serverId, serverUrl: account.endpointUrl };
        const library = await listAccountPets(account.credentials, home);
        if (!library.ok) return library;
        const pet = library.pets.find(entry => entry.accountPetId === accountPetId);
        if (!pet) return { ok: false, errorCode: 'pet_not_found', error: 'pet_not_found' };
        if (pet.origin.kind === 'registry') return { ok: true, pet: { name: pet.manifest.displayName, source: {
            kind: 'registry', sourceId: pet.origin.sourceId, itemId: pet.origin.itemId,
        } } };
        const asset = await readAccountPetSpritesheet(account.credentials, accountPetId, { ...home,
            expected: { mediaType: pet.spritesheetAssetRef.mediaType, digest: pet.spritesheetAssetRef.digest } });
        if (!asset.ok) return asset;
        return { ok: true, pet: { name: pet.manifest.displayName, source: { kind: 'package', package: buildAccountPetCreateRequestV1({
            manifest: pet.manifest, mediaType: asset.mediaType, spritesheetBytes: asset.bytes, origin: pet.origin,
        }) } } };
    } finally { account.dispose(); }
}

/** Template controls need only the addressed header, through the existing Account codec. */
export async function readUiBotTemplateHeader(input: Readonly<{
    serverId: string; artifactId: string; expectedAccountId: string; fresh?: boolean;
}>, signal?: AbortSignal) {
    const account = await captureLazyActionAccountContext(input.serverId, signal);
    try {
        if (account.accountId !== input.expectedAccountId) return unavailable('action_account_scope_changed');
        const row = await account.readArtifactHeader(input.artifactId, { signal, fresh: input.fresh });
        if (row === null) return null;
        const header = BotTemplateArtifactHeaderV1StoredSchema.safeParse(row.rawHeader ?? row.header);
        return header.success ? { header: header.data, author: row.ownerDisplayName ?? null } : undefined;
    } finally { account.dispose(); }
}

/** Store discovery borrows BT2's header owner and the captured Account's finite list transport. */
export async function readUiSharedBotTemplateSummaries(input: Readonly<{
    serverId: string; expectedAccountId: string; query: string; cursor?: string;
}>, signal?: AbortSignal) {
    const account = await captureLazyActionAccountContext(input.serverId, signal);
    try {
        if (account.accountId !== input.expectedAccountId) return unavailable('action_account_scope_changed');
        return await listSharedBotTemplateSummariesV1({ serverId: account.serverId, query: input.query, limit: ARTIFACT_LIST_PAGE_MAX_ITEMS_V1,
            ...(input.cursor === undefined ? {} : { cursor: input.cursor }), ...(signal ? { signal } : {}), list: account.listArtifacts });
    } finally { account.dispose(); }
}

export type BotTemplateDraftTeamPresentation = Readonly<{
    name: HomeHubArtifactV1['ownerDisplayName'];
    canEdit: boolean;
    canDelete: boolean;
}>;

/** Draft review uses the existing Account Artifact read and its admitted Home grants. */
export async function readUiBotTemplateAuthorDraft(input: Readonly<{
    serverId: string; artifactId: string; expectedAccountId: string; allowTeamView?: boolean;
}>, signal?: AbortSignal): Promise<Readonly<{ draft: BotTemplateDraftV1; revision: BotTemplateDraftResultV1['revision'];
    team?: BotTemplateDraftTeamPresentation }>> {
    const account = await captureLazyActionAccountContext(input.serverId, signal);
    // The Bot lives in the Home its draft was read from; the stored id can be another computer's name for it.
    const inHome = (draft: BotTemplateDraftV1): BotTemplateDraftV1 => ({ ...draft,
        sourceSessionRef: { ...draft.sourceSessionRef, serverId: input.serverId } });
    try {
        if (account.accountId !== input.expectedAccountId) return unavailable('action_account_scope_changed');
        const resource: HomeHubArtifactV1 | null = await account.homeHubArtifactTransport.read(input.artifactId, { signal });
        account.assertCurrent(); signal?.throwIfAborted();
        if (input.allowTeamView && resource?.owner?.kind === 'team') {
            const stored = readBotTemplateArtifactV1(resource);
            if (stored?.state !== 'draft') return unavailable('invalid_request');
            const draft = inHome(stored);
            let canEdit = false;
            if (resource.canManageGrants === true) {
                try {
                    await readUiOwnedSessionForAction(account, draft.sourceSessionRef, signal ? { signal } : {});
                    canEdit = true;
                } catch (error) {
                    const sourceMissing = error instanceof SessionSnapshotReadError && error.errorCode === 'not_found';
                    const sourceUnavailable = error instanceof Error && Reflect.get(error, 'code') === 'session_target_unavailable';
                    if (!sourceMissing && !sourceUnavailable) throw error;
                }
            }
            return { draft, revision: resource.revision, team: { name: resource.ownerDisplayName,
                canEdit, canDelete: canEdit && resource.canDelete === true } };
        }
        const draft = inHome(readBotTemplateAuthorDraftV1(resource));
        return { draft, revision: resource!.revision };
    } finally { account.dispose(); }
}

/** Owner-only Session snapshot, shared by content Actions that consume private work metadata. */
export async function readUiOwnedSessionForAction(account: LazyActionAccountContext, ref: BotTemplateDraftV1['sourceSessionRef'],
    context: Pick<ActionExecutorContext, 'signal'>, messageIds?: readonly string[]) {
    const assertCurrent = () => { account.assertCurrent(); context.signal?.throwIfAborted(); };
    assertCurrent();
    return runWithServerRequestAuthorityForServerAccountScope({
        scope: account.accountLifetime.scope, activeRequest: account.request,
        ...(account.prepareRequest ? { prepareRequest: account.prepareRequest } : {}),
    }, async authority => {
        const { session } = await readSessionSnapshotForAuthority({ authority, sessionId: ref.sessionId,
            includeTurns: false, isCurrent: account.accountLifetime.isCurrent });
        assertCurrent();
        if (!session || !admitProjectWorkspaceCensusForSubject({
            subject: { kind: 'session', ownerAccountId: session.ownerAccountId, access: session.access, accessLevel: session.accessLevel },
            rowServerId: ref.serverId, censusServerId: account.serverId, viewerAccountId: account.accountId,
        }).admitted) return unavailable('session_target_unavailable');
        const metadata = readSessionOwnerMetadataView(session);
        if (!metadata) return unavailable('session_target_unavailable');
        const agentId = resolveAgentIdFromSessionMetadata(metadata);
        const base = { metadata, revision: session.metadataVersion,
            ...(typeof metadata.machineId === 'string' && agentId ? { executionTarget: { machineId: metadata.machineId, agentId } } : {}) };
        if (!messageIds) return base;
        const selected = await readOwnSessionCaptureRequestsForAuthority({
            authority, session, requesterAccountId: account.accountId, assertCurrent, messageIds, signal: context.signal,
        });
        if (selected.ok === false) throw createActionExecuteFailureError(selected);
        const agentTarget = resolveAgentExecutionTargetFromSessionMetadata(metadata);
        const modelSelection = agentTarget ? resolveSessionModelSelectionFromMetadata(metadata, buildBackendTargetKeyV2(agentTarget)) : null;
        return { ...base, agentTarget, modelSelection, requests: selected.items };
    });
}

/** The one writer of the Bot's address of its private draft; `expected` keeps another client's newer address. */
async function writeSessionTemplateDraftRef(account: LazyActionAccountContext, source: BotTemplateDraftV1['sourceSessionRef'],
    ref: Readonly<{ serverId: string; artifactId: string }> | null, expected: Readonly<{ serverId: string; artifactId: string }> | null,
    metadataReason: string, signal?: AbortSignal) {
    const result = await writeUiSessionStateField({
        sessionId: source.sessionId, fieldId: 'intent.templateDraftRef', value: ref,
        expectedValue: expected,
        metadataReason,
        updateSessionMetadataWithRetry: async (sessionId, updater) => {
            let version: number | undefined;
            await sync.patchSessionMetadataWithRetry(sessionId, (metadata, revision) => {
                signal?.throwIfAborted(); return updater(metadata, revision);
            }, { serverId: source.serverId, accountLifetime: account.accountLifetime,
                ...(account.prepareRequest ? { prepareRequest: account.prepareRequest } : {}),
                onMetadataCommitted: revision => { version = revision; } });
            if (version === undefined) return unavailable('session_metadata_unavailable');
            return { version };
        },
    });
    if (!result.ok) unavailable(result.reason);
}

/** A deleted draft leaves its Bot without an address; a Bot that already names another draft keeps it. */
export async function clearUiSessionTemplateDraftRef(input: Readonly<{
    serverId: string; sessionId: string; artifactId: string; expectedAccountId: string;
}>) {
    const account = await captureLazyActionAccountContext(input.serverId);
    try {
        if (account.accountId !== input.expectedAccountId) return unavailable('action_account_scope_changed');
        const { metadata } = await readUiOwnedSessionForAction(account, input, {});
        const stored = readSessionStateFieldFromMetadata(metadata, 'intent.templateDraftRef');
        if (stored?.artifactId === input.artifactId) await writeSessionTemplateDraftRef(account, input, null, stored, 'template.delete');
    } finally { account.dispose(); }
}

export function createUiBotTemplateAction(account: LazyActionAccountContext, open: (input: BotTemplateOpenInputV1) => void | Promise<void>,
    registryPort?: PromptLibraryStackActionPortV1,
    getContent?: () => Pick<ActionExecutorDeps, 'skillActionExecute' | 'skillsRead'>,
    delivery?: Readonly<{ onPublicLinkIssued?: (link: import('@happier-dev/protocol/actions/executor/artifactPublicLinkActions').ArtifactPublicLinkIssuedV1) => void | Promise<void> }>) {
    const writeInstance = async (ref: Readonly<{ serverId: string; sessionId: string }>, instance: BotTemplateInstance,
        expectedInstance: BotTemplateInstance | null, context: ActionExecutorContext,
        settings?: import('@happier-dev/protocol/teams/leveledSettingChoicesV1').LeveledSettingChoicesV1) => {
        const { seedSessionBotSettingsV1 } = await import('@happier-dev/protocol/sessions/identity/sessionBotV1');
        const result = await writeUiSessionStateField({ sessionId: ref.sessionId,
            fieldId: 'intent.templateInstance', value: instance, expectedValue: expectedInstance,
            metadataReason: expectedInstance ? 'template.updates.apply' : 'template.instantiate',
            updateSessionMetadataWithRetry: async (sessionId, updater) => {
                let version: number | undefined;
                await sync.patchSessionMetadataWithRetry(sessionId, (metadata, revision) => {
                    context.signal?.throwIfAborted();
                    return seedSessionBotSettingsV1(updater(metadata, revision), settings);
                }, { serverId: ref.serverId, accountLifetime: account.accountLifetime,
                    ...(account.prepareRequest ? { prepareRequest: account.prepareRequest } : {}),
                    onMetadataCommitted: revision => { version = revision; } });
                if (version === undefined) return unavailable('session_metadata_unavailable');
                return { version };
            },
        });
        if (!result.ok) unavailable(result.reason);
    };
    return createBotTemplateActionExecuteV1({
        artifacts: account.homeHubArtifactTransport,
        randomId: randomUUID,
        isSameServerId: areServerProfileIdentifiersEquivalent,
        resolvePluginRelease: async (source, context, signal, purpose) => {
            const { isBundledBotTemplateSource, readBundledBotTemplate } = await import('@happier-dev/plugins-bot-templates/catalog');
            if (isBundledBotTemplateSource(source)) return readBundledBotTemplate(source, purpose) ?? unavailable('source_unavailable');
            if (!registryPort) return unavailable('unsupported_action');
            const { createUiRegistryHostV1 } = await import('@/registries/registryHostDeps');
            const registry = await createUiRegistryHostV1(account, registryPort, { ...context, signal: signal ?? context.signal });
            return purpose === 'update' ? registry.readBotTemplateUpdate(source.registryItem, source.contributionId)
                : registry.readBotTemplate(source.registryItem, source.contributionId);
        },
        resolveRegistryRelease: async (source, context, signal, purpose) => {
            if (!registryPort) return unavailable('unsupported_action');
            const { createUiRegistryHostV1 } = await import('@/registries/registryHostDeps');
            const registry = await createUiRegistryHostV1(account, registryPort, { ...context, signal: signal ?? context.signal });
            return purpose === 'update' ? registry.readStoreBotTemplateUpdate(source.registryItem)
                : registry.readStoreBotTemplate(source.registryItem);
        },
        recipient: {
            allocateLibraryArtifactId: (context, source) => account.allocateLibraryArtifactId(source, context.signal),
            content: {
                get skillActionExecute() { return getContent?.().skillActionExecute; },
                get skillsRead() { return getContent?.().skillsRead; },
            },
            reportAcceptedVersion: (input, context) => createArtifactAccessApi(account.credentials, {
                request: account.request, serverId: account.serverId,
            }).reportAcceptedVersion(input, context.signal),
            readSession: (ref, context) => readUiOwnedSessionForAction(account, ref, context),
            requireStartTarget: async ({ machineId }, context) => {
                if (!await readUiPreparedBirthTarget(account, machineId, context.signal)) unavailable('target_unavailable');
            },
            writeInstance: (ref, instance, context, settings) => writeInstance(ref, instance, null, context, settings),
            updateInstance: writeInstance,
        },
        open,
        readDraftSource: async (ref, context, messageIds) => {
            const source = await readUiOwnedSessionForAction(account, ref, context, messageIds);
            return { ...source, draftRef: readSessionStateFieldFromMetadata(source.metadata, 'intent.templateDraftRef') ?? null };
        },
        writeSourceDraftRef: (source, ref, context) => writeSessionTemplateDraftRef(account, source, ref, null, 'template.draft', context.signal),
        // Release already admitted this owner-held Artifact and these exact named operands.
        // The incumbent transport owns Account-mode admission and recipient-key preparation.
        grant: async (input, context) => {
            const shared = await executeItemShareActionV1({ actionId: 'artifact.access.grants.set', input,
                openRecord: itemKind => openItemShareRecord(account, itemKind, context.signal),
                callHome: shares => account.artifactAccessGrants.set(input, context.signal, shares) });
            const failure = readActionFailureEnvelope(shared);
            if (failure) throw createActionExecuteFailureError(failure);
            const result = ArtifactAccessActionOutputSchemasV1['artifact.access.grants.set'].parse(shared);
            if (result.preparation?.status === 'pending') unavailable('artifact_encryption_material_unavailable');
        },
        ...(delivery?.onPublicLinkIssued ? { signedInLink: async (input: Parameters<NonNullable<BotTemplateOperationPortV1['signedInLink']>>[0], context: ActionExecutorContext) => {
            if (!context.hostReviewedChild) return unavailable('unsupported_action');
            const result = await context.hostReviewedChild.invoke({ action: 'artifact.public_link.create', role: 'signed_in_link',
                input });
            if (!result.ok) unavailable(result.errorCode ?? 'action_failed');
        } } : {}),
    });
}
