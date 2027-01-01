import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { ANALYTICS_VIEW_ARTIFACT_KIND_V1, readDesignPreviewFrozenV1, readDesignPreviewPhotoDeliveryV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { createActionExecuteFailureError, projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readAccountResourceSealRecipient } from '@/sync/api/account/readAccountResourceSealRecipient';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { projectConfirmedActionHttpRefusal, readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { ArtifactActionInputSchemasV1, STORAGE_INVENTORY_READ_ACTION_ID_V1, ArtifactDocumentV1Schema, projectArtifactDocumentV1, projectArtifactListItemV1, type ArtifactActionInputV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { ARTIFACT_REVISIONS_ACCEPT_ACTION_ID_V1, isCloudDesignPreviewOwnerActionIdV1, type CloudDesignPreviewOwnerActionIdV1 } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import { ARTIFACT_SOURCE_OUTSIDE_FOLDER_ERROR_V1, artifactSavedByFromActionContextV1, artifactWriteAttributionFromActionContextV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import type { ArtifactReturnedV1 } from '@happier-dev/protocol/artifacts/artifactReturnedV1';
import { isAddressedArtifactReadAllowedV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { createArtifactPublicLinkActionsV1, createArtifactPublicLinkOwnerReviewActionsV1, createArtifactSignedInLinkJoinActionV1, updateArtifactPublicReviewSettingsV1,
    type ArtifactPublicLinkIssuedV1, type ArtifactSignedInLinkOpenedV1 } from '@happier-dev/protocol/actions/executor/artifactPublicLinkActions';
import { admittedAccountActionRequester, type AdmittedAccountActionRequester } from '@/sync/domains/scope/serverAccountScope';
import { readWorkflowPublicShareCopyMutationFromArtifactUpdateV1, type CloudDesignPreviewDestinationV1, type CloudDesignPreviewPublicationV1 } from '@happier-dev/protocol/sharing/storedContentPublicShareV1';
import { artifactActionListSelectionV1, listArtifactHeadersV1 } from '@happier-dev/protocol/artifacts/artifactListSelectionV1';
import { assembleArtifactHtmlBundleV1, isArtifactHtmlBundleEntrypointV1, prepareArtifactWorkspaceFileV1 } from '@happier-dev/protocol/artifacts/artifactWorkspaceFileV1';
import { workspaceListDirectory, type WorkspaceListDirectoryResponse } from '@/sync/ops/workspaceFileSystem/directoryBrowsing';
import { isArtifactHtmlHeaderV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { ArtifactQuotaExceededError } from '@/sync/api/artifacts/apiArtifacts';
import { readServerUnreachableFetchCode } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import { HappyError } from '@/utils/errors/errors';
import { artifactContentUnavailable, readLockedArtifact, type LazyActionAccountContext } from './actionAccountContext';
import { projectArtifactOwnerFacts } from '@/sync/domains/artifacts/artifactOwnerAccess';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { readMachineControlTargetForSession } from '@/sync/ops/sessionMachineTarget';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { resolveMachineAbsolutePath } from '@/sync/domains/fileSystem/resolveMachineAbsolutePath';
import { resolvePathRelativeToRoot } from '@/utils/path/resolvePathRelativeToRoot';
import { isSafeWorkspaceRelativePath } from '@/utils/path/isSafeWorkspaceRelativePath';
import { downloadDaemonWorkspaceFileToDestination } from '@/sync/domains/transfers/runtime/transferRuntime';
import { createBufferedTransferDestination } from '@/sync/domains/transfers/runtime/transferRuntime/carriers/createBufferedTransferDestination';
import { hashArtifactBinaryContent } from '@/sync/domains/artifacts/artifactBinaryContent';
import { mergeAbortSignals, throwIfAborted } from '@/utils/runtime/abortSignals';
import { prepareAccountRoleArtifactDeletionV1 } from '@happier-dev/protocol/prompts/roles/accountRoleActions';
import { DOC_EDIT_PROPOSAL_HTTP_PATHS_V1, DocEditAcceptHostInputV1Schema, DocEditAcceptTransportInputV1Schema,
    DocEditDeclineTransportInputV1Schema, DocEditDecisionResultV1Schema } from '@happier-dev/protocol/artifacts/artifactCollaborationActionsV1';
import { decodePlainArtifactStoredContent, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { ArtifactBodyEnvelopeV1StoredSchema, createArtifactBodyEnvelopeV1, readArtifactBodyEditionFactsV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { openSealedArtifactHeader } from '@/sync/domains/artifacts/artifactSealedHeader';
import { ArtifactEncryption } from '@/sync/encryption/artifactEncryption';
import { readArtifactWorkspaceSourceSessionId } from './artifactWorkspaceSource';
import { readUiActionSessionOrigin } from './prepareActionExecutionOriginContext';
import { storage } from '@/sync/domains/state/storage';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { readMachineInventoryRowReadiness } from '@/sync/domains/machines/resolveServerScopedMachines';
import { documentFileName, saveWorkflowDocument } from '@/sync/domains/workflows/workflowDocumentFile';
import { exportArtifactToClient } from './artifactClientExport';
import { createArtifactPublicLinkRequest } from '@/sync/api/artifacts/artifactPublicLinkRequest';
import { resolvePreferredShareableServerUrl } from '@/sync/domains/server/url/shareableServerUrl';
import type { HostedWebArtifactBinary } from '@/sync/api/plugins/data/hostedWebArtifactBinary';
import { prepareScheduledMediaKeyHandoff } from '@happier-dev/protocol/artifacts/scheduledMediaKeyHandoff';
import { retainSignedInArtifactBinaryRead, type ArtifactBinaryReadContinuation, type ArtifactViewRevision } from '@/sync/engine/artifacts/syncArtifacts';
import { createDiscussionStoredContentCodec, openDiscussionContentInAccountContext } from '@/sync/api/discussions/discussionActions';
import { cloudDesignPreviewFailure } from '@/sync/api/accountDirectory/accountServiceDesignPreviewPublicationClient';
import { openDesignCloudPreviewDestination, publishFrozenDesignToCloud, readFrozenDesignForCloud, updateFrozenDesignOnCloud } from '@/sync/api/accountDirectory/designCloudPreviewPublicLink';
import { isRuntimeFeatureEnabled } from '@/sync/domains/features/featureDecisionInputs';
import { openResourceDataKey } from '@/sync/encryption/resourceDataKey';
import { createReviewLinkMaterialRegistry, resolveReviewLinkMaterialWithFallback, type ReviewLinkMaterialRegistryV1, type ReviewLinkMaterialResolverV1 } from '@happier-dev/protocol/actions/executor/reviewLinkMaterialStore';
import { AccountEncryptionMaterialUnavailableError } from '@/sync/encryption/accountEncryptionMaterialUnavailable';
import { DESIGN_PLUGIN_ID } from '@happier-dev/plugins-design/action-ids';
import { createPluginUiAccountStorageScope } from '@/sync/api/plugins/data/pluginUiDataClient';
import { ensureAddressedPluginAccountAvailability, readPluginAccountAvailability } from '@/sync/domains/plugins/availability/projection';

/** Native view custody stays local to the caller of this exact Artifact Action. */
export type ArtifactViewCapture = Readonly<{
    artifactId: string;
    revision?: Readonly<{ bodyVersion: number; readAcceptance?: true }>;
    capture: (artifact: DecryptedArtifact | null, revision?: ArtifactViewRevision) => void;
}>;

/** The link's own read doesn't say whose it is; the Account that joined may ask for that name. */
export type ArtifactSignedInLinkOpenSink = (opened: ArtifactSignedInLinkOpenedV1,
    readBinary: ArtifactBinaryReadContinuation | undefined, readOwnerDisplayName: () => Promise<string | undefined>) => void | Promise<void>;

async function executeCloudArtifactPublicLink(params: Readonly<{
    account: LazyActionAccountContext;
    context: ActionExecutorContext & AdmittedAccountActionRequester;
    destination: CloudDesignPreviewDestinationV1;
    artifactId: string;
    input: unknown;
    actionId: CloudDesignPreviewOwnerActionIdV1;
    shareId?: string;
    signal?: AbortSignal;
    onIssued?: (link: ArtifactPublicLinkIssuedV1) => void | Promise<void>;
    resolveReviewLinkMaterial?: ReviewLinkMaterialResolverV1;
}>) {
    const { account, context, destination, artifactId, actionId, shareId, signal } = params;
    const requester = context[admittedAccountActionRequester];
    if (!requester) throw cloudDesignPreviewFailure('artifact_access_forbidden');
    if (actionId === 'artifact.public_link.create' && !await isRuntimeFeatureEnabled({
        featureId: 'happierCloud.hostLinks', scope: { scopeKind: 'spawn', serverId: account.serverId }, signal,
    })) throw cloudDesignPreviewFailure('feature_disabled');
    account.assertCurrent();
    const client = await openDesignCloudPreviewDestination(destination, requester, signal);
    account.assertCurrent();
    function checkPublication(publication: CloudDesignPreviewPublicationV1, additionalArtifactIds?: ReadonlySet<string>) {
        account.assertCurrent();
        const { publicShare } = publication;
        if (publicShare.subject.kind !== 'artifact' || (publicShare.subject.id !== artifactId && !additionalArtifactIds?.has(publicShare.subject.id))
            || publicShare.audience !== undefined) throw cloudDesignPreviewFailure('public_share_subject_mismatch');
        return publication;
    }
    const readPublication = async () => {
        const publication = await client.read(artifactId, signal);
        account.assertCurrent();
        return publication && checkPublication(publication);
    };
    if (actionId === 'artifact.public_link.create') {
        const { artifactId, cloudDestination: _destination, audience: _audience, preserveExisting: _preserve, ...options } =
            ArtifactActionInputSchemasV1[actionId].parse(params.input);
        const source = await readFrozenDesignForCloud(account, artifactId, signal);
        return await publishFrozenDesignToCloud({ client, artifactId, source, options, signal, onIssued: params.onIssued });
    }
    if (actionId === 'artifact.public_link.update') {
        const input = ArtifactActionInputSchemasV1[actionId].parse(params.input);
        if ('refreshContent' in input) {
            const source = await readFrozenDesignForCloud(account, input.artifactId, signal);
            const { publicShare, bodyVersion } = await updateFrozenDesignOnCloud({ client, artifactId: input.artifactId,
                shareId: input.shareId, source, signal });
            account.assertCurrent();
            const frozen = readDesignPreviewFrozenV1(source.header);
            return { publicShare, publishedVersion: { kind: 'cloud' as const, bodyVersion }, ...(frozen ? { frozen } : {}) };
        }
        const { artifactId, shareId, cloudDestination: _destination, ...settings } = input;
        const target = { artifactId, shareId };
        const result = await updateArtifactPublicReviewSettingsV1(target, {
            randomBytes: getRandomBytes, resolveOwnerSealRecipient: client.resolveOwnerRecipient,
            resolveReviewLinkMaterial: params.resolveReviewLinkMaterial,
        }, activation => client.update(target, activation ? { ...settings, activation } : settings, signal), signal);
        const { publicShare } = checkPublication(result);
        if (publicShare.id !== shareId) throw cloudDesignPreviewFailure('public_share_subject_mismatch');
        return { publicShare };
    }
    if (actionId === 'artifact.public_link.revoke') {
        const { artifactId, shareId } = ArtifactActionInputSchemasV1[actionId].parse(params.input);
        await client.revoke({ artifactId, shareId }, signal);
        account.assertCurrent();
        return { artifactId, shareId, revoked: true };
    }
    if (actionId === 'artifact.public_link.list') {
        const { additionalPreviewArtifactIds, preferredPreviewArtifactId } = ArtifactActionInputSchemasV1[actionId].parse(params.input);
        let publications: CloudDesignPreviewPublicationV1[];
        if (additionalPreviewArtifactIds) {
            const allowedPreviewIds = new Set(additionalPreviewArtifactIds);
            publications = (await client.readBatch(artifactId, additionalPreviewArtifactIds, signal))
                .map(row => checkPublication(row, allowedPreviewIds));
        } else {
            const single = await readPublication();
            publications = single ? [single] : [];
        }
        account.assertCurrent();
        const publication = publications.find(row => row.publicShare.subject.id === preferredPreviewArtifactId) ?? publications[0];
        if (!publication) return { publicShares: [] };
        const { publicShare, header } = publication;
        const result = { publicShares: publications.map(row => row.publicShare),
            ...(additionalPreviewArtifactIds ? { selectedShareId: publicShare.id } : {}),
            publishedVersion: { kind: 'cloud' as const, bodyVersion: publication.bodyVersion } };
        if (!header) return result;
        const key = await client.openDataKey(publication.dataEncryptionKey, 'artifact', signal);
        if (!key) return result;
        try {
            const opened = await new ArtifactEncryption(key).decryptHeaderRaw(header);
            account.assertCurrent();
            signal?.throwIfAborted();
            const unsplashPhotoDelivery = opened && readDesignPreviewPhotoDeliveryV1(opened);
            // The copy Cloud serves says when it froze; a refused update leaves it behind the Home preview.
            const frozen = opened && readDesignPreviewFrozenV1(opened);
            return { ...result, ...(unsplashPhotoDelivery ? { unsplashPhotoDelivery } : {}), ...(frozen ? { frozen } : {}) };
        } finally {
            key.fill(0);
        }
    }

    let retireDiscussionKey = () => {};
    try {
        const execute = createArtifactPublicLinkOwnerReviewActionsV1({
            read: async (target, signal) => {
                const page = await client.readReview(target, signal);
                if (page.comments.some(row => row.content.t !== 'encrypted' || row.email?.t === 'plain')) {
                    throw cloudDesignPreviewFailure('invalid_action_output');
                }
                return page;
            },
            reply: client.reply,
            moderate: client.moderate,
            openOwnerEmails: client.openOwnerEmails,
            openReviewDiscussion: async (_discussionId, signal) => {
                const publication = await readPublication();
                if (!publication || publication.publicShare.id !== shareId) throw cloudDesignPreviewFailure('discussion_not_found');
                const discussionKey = await openResourceDataKey({ mode: 'e2ee', dataEncryptionKey: publication.discussionDataEncryptionKey,
                    decryptDataEncryptionKey: value => client.openDataKey(value, 'discussion', signal) });
                retireDiscussionKey = () => { discussionKey?.dataKey?.fill(0); };
                return discussionKey ? createDiscussionStoredContentCodec(discussionKey) : null;
            },
        });
        const result = await execute({ actionId, input: params.input, signal });
        if (actionId === 'artifact.public_link.comments.list') account.assertCurrent();
        return result;
    } finally {
        // The Cloud review key belongs to this invocation's codec.
        retireDiscussionKey();
    }
}

type ArtifactCreateInput = ArtifactActionInputV1<'artifact.create'>;

function buildVisualSnapshotReturn(
    snapshot: NonNullable<Extract<ArtifactCreateInput, { body: string }>['visualSnapshot']>,
    personAccountId: string,
) {
    const returned: ArtifactReturnedV1 = {
        v: 1,
        at: snapshot.at,
        by: { kind: 'account', id: personAccountId, sessionId: snapshot.sessionId },
        source: { itemId: snapshot.itemId, revision: snapshot.revision },
    };
    return returned;
}

/** Artifact-backed Actions use the captured Account transport and canonical sync codecs. */
export function createUiArtifactAction(account: LazyActionAccountContext, options?: Readonly<{
    onPublicLinkIssued?: (link: ArtifactPublicLinkIssuedV1) => void | Promise<void>;
    resolveReviewLinkMaterial?: ReviewLinkMaterialResolverV1;
    reviewLinkMaterialRegistry?: ReviewLinkMaterialRegistryV1;
    consumeArtifactSignedInLinkSecret?: (lookupId: string) => Promise<string | null>;
    onArtifactSignedInLinkOpened?: ArtifactSignedInLinkOpenSink;
    artifactView?: ArtifactViewCapture;
    hostedArtifactBinary?: HostedWebArtifactBinary;
    workspaceDownload?: typeof downloadDaemonWorkspaceFileToDestination;
    /** One confined directory listing on the source machine (the daemon's filesystem Action). */
    workspaceList?: (request: Readonly<{ machineId: string; rootPath: string; agentRootPath?: string; path: string;
        signal: AbortSignal; context: ActionExecutorContext }>) => Promise<WorkspaceListDirectoryResponse & Readonly<{ truncated?: boolean }>>;
}>): NonNullable<ActionExecutorDeps['artifactAction']> {
    // Internal consumers retain exact acknowledged content; the public Action keeps its existing receipt shape.
    const createDocument = async (input: Parameters<LazyActionAccountContext['createArtifactDocument']>[0]) => {
        const { artifactId, revision } = await account.createArtifactDocument(input);
        return { artifactId, revision };
    };
    const forbidden = () => Object.assign(new Error('artifact_source_forbidden'), { code: 'artifact_source_forbidden' });
    const listDirectory: NonNullable<NonNullable<typeof options>['workspaceList']> = options?.workspaceList ?? (async request => await workspaceListDirectory({ machineId: request.machineId,
        rootPath: request.rootPath, agentRootPath: request.agentRootPath ?? null, serverId: account.serverId }, request.path,
        { signal: request.signal, callerContext: request.context }));
    /**
     * The confined workspace bytes behind `artifact.publish_from_file`. A file is one confined transfer;
     * an HTML folder (`entrypoint`) is every file under it through that same transfer, assembled by the
     * protocol's one bundle owner. A link, an unlisted entry or a truncated listing is refused, never skipped.
     */
    const readWorkspaceFile = async (context: ActionExecutorContext, path: string, signal?: AbortSignal,
        workspace?: ArtifactActionInputV1<'artifact.publish_from_file'>['workspace'], entrypoint?: string, openedBytes?: Uint8Array) => {
        account.assertCurrent();
        const sessionId = workspace ? null : readArtifactWorkspaceSourceSessionId(context);
        if ((!workspace && !sessionId) || context.runtimeAccountId !== account.accountId
            || !areServerProfileIdentifiersEquivalent(context.serverId, account.serverId))
            throw Object.assign(new Error('artifact_source_unavailable'), { code: 'artifact_source_unavailable' });
        const resolveTarget = () => {
            if (!workspace) return sessionId ? readMachineControlTargetForSession({
                serverId: account.serverId, accountId: account.accountId, sessionId }) : null;
            const machine = resolveServerScopedMachine(storage.getState(), account.serverId, workspace.machineId);
            return machine && !machine.revokedAt && !machine.replacedByMachineId
                && readMachineInventoryRowReadiness(machine) === 'available'
                ? { machineId: machine.id, basePath: workspace.rootPath, agentBasePath: undefined } : null;
        };
        const target = resolveTarget();
        if (!target) throw Object.assign(new Error('artifact_source_unavailable'), { code: 'artifact_source_unavailable' });
        const absolutePath = resolveMachineAbsolutePath({ rootPath: target.basePath, agentRootPath: target.agentBasePath,
            requestPath: path, pathKind: 'workspace_entry' });
        const relativePath = resolvePathRelativeToRoot({ root: target.basePath, path: absolutePath, preservePathSpelling: true });
        if (relativePath === null || !isSafeWorkspaceRelativePath(relativePath))
            throw createActionExecuteFailureError({ ok: false, errorCode: 'artifact_source_forbidden', error: ARTIFACT_SOURCE_OUTSIDE_FOLDER_ERROR_V1 });
        if (entrypoint !== undefined && !isArtifactHtmlBundleEntrypointV1(entrypoint)) throw forbidden();
        const retirement = new AbortController();
        const stop = account.accountLifetime.onRetire(() => retirement.abort());
        const cancellation = mergeAbortSignals([retirement.signal, signal]);
        const download = async (filePath: string) => {
            // The existing producer enforces its download budget before transfer. Do not add a competing inline ceiling.
            const buffered = createBufferedTransferDestination(Number.POSITIVE_INFINITY);
            try {
                const downloaded = await (options?.workspaceDownload ?? downloadDaemonWorkspaceFileToDestination)({
                    serverId: account.serverId, machineId: target.machineId, rootPath: target.basePath,
                    agentRootPath: target.agentBasePath, request: { path: filePath, asZip: false },
                    confinedToWorkingDirectory: true, destination: buffered.destination, signal: cancellation.signal });
                account.assertCurrent();
                cancellation.signal.throwIfAborted();
                if (!downloaded.ok) throw Object.assign(new Error('artifact_source_transfer_failed'), { code: 'artifact_source_transfer_failed' });
                return { name: downloaded.name, bytes: buffered.toBytes() };
            } finally {
                buffered.reset();
            }
        };
        const readFolder = async () => {
            const files: Array<Readonly<{ key: string; bytes: Uint8Array }>> = [];
            const visit = async (directory: string): Promise<void> => {
                const listed = await listDirectory({ machineId: target.machineId, rootPath: target.basePath,
                    ...(target.agentBasePath ? { agentRootPath: target.agentBasePath } : {}), path: directory, signal: cancellation.signal, context });
                account.assertCurrent();
                cancellation.signal.throwIfAborted();
                if (!listed.success) throw Object.assign(new Error('artifact_source_transfer_failed'), { code: 'artifact_source_transfer_failed' });
                if (listed.truncated === true) throw forbidden();
                for (const entry of listed.entries) {
                    const child = `${directory}/${entry.name}`;
                    if (entry.type === 'directory') await visit(child);
                    else if (entry.type === 'file') files.push({ key: child.slice(relativePath.length + 1), bytes: (await download(child)).bytes });
                    else throw forbidden();
                }
            };
            await visit(relativePath);
            const bundle = assembleArtifactHtmlBundleV1({ entrypoint: entrypoint!, files });
            const bytes = new TextEncoder().encode(JSON.stringify(bundle));
            return { name: relativePath.split('/').at(-1) ?? relativePath, bytes, bundle };
        };
        try {
            const folder = entrypoint === undefined ? null : await readFolder();
            cancellation.signal.throwIfAborted();
            const acquired = folder ?? (openedBytes
                ? { bytes: openedBytes, name: relativePath.split('/').at(-1) ?? relativePath }
                : await download(relativePath));
            const current = resolveTarget();
            if (!current || current.machineId !== target.machineId || current.basePath !== target.basePath)
                throw Object.assign(new Error('artifact_source_unavailable'), { code: 'artifact_source_unavailable' });
            const { bytes } = acquired;
            const caller = workspace ? { rootPath: target.basePath, machineId: target.machineId }
                : { sessionId: sessionId!, machineId: target.machineId, ...(context.runtimeRunId ? { runId: context.runtimeRunId } : {}) };
            return { caller,
                file: { bytes, name: acquired.name, path: relativePath, sha: hashArtifactBinaryContent(bytes),
                    ...(folder ? { bundle: folder.bundle } : {}) } };
        } finally {
            cancellation.dispose();
            stop.dispose();
        }
    };
    const readUpload = async (context: ActionExecutorContext, input: Readonly<{ uploadPath: string; mime?: string; header: Readonly<Record<string, unknown>> }>, signal?: AbortSignal) => {
        const { file } = await readWorkspaceFile(context, input.uploadPath, signal);
        return { bytes: file.bytes, mime: input.mime ?? (isArtifactHtmlHeaderV1(input.header)
            ? typeof input.header.mime === 'string' ? input.header.mime : 'text/html' : 'application/octet-stream') };
    };
    const reviewLinkMaterial = options?.reviewLinkMaterialRegistry ?? createReviewLinkMaterialRegistry();
    const resolveReviewLinkMaterial: ReviewLinkMaterialResolverV1 = async (link, signal) => {
        account.assertCurrent();
        const resolved = await resolveReviewLinkMaterialWithFallback(
            options?.resolveReviewLinkMaterial,
            reviewLinkMaterial,
        )(link, signal);
        account.assertCurrent();
        return resolved;
    };
    const publicLinks = createArtifactPublicLinkActionsV1({
        read: (artifactId, signal, projection) => account.readArtifactPublicLinkResource(artifactId, signal, { projection }),
        readHomeDesignPreviewWorkArtifactId: async (artifactId, signal) => {
            const { accountLifetime } = account;
            const readAvailability = () => readPluginAccountAvailability(accountLifetime.scope);
            let intent = readAvailability().readCurrentAccountIntent(DESIGN_PLUGIN_ID);
            if (intent === undefined) {
                await ensureAddressedPluginAccountAvailability(accountLifetime, DESIGN_PLUGIN_ID, { signal });
                intent = readAvailability().readCurrentAccountIntent(DESIGN_PLUGIN_ID);
            }
            if (intent === null || intent?.enabled === false) return undefined;
            const { readHomeDesignPreviewWorkArtifactId } = await import('@happier-dev/plugins-design/preview-sources');
            const accountStorage = createPluginUiAccountStorageScope({
                pluginId: DESIGN_PLUGIN_ID, accountLifetime, signal, readAvailability,
            });
            const workId = await readHomeDesignPreviewWorkArtifactId(accountStorage, artifactId, signal);
            if (workId === undefined) return undefined;
            const work = await account.readArtifactHeader(workId, { fresh: true, signal });
            return work?.ownerAccountId === account.accountId ? work.id : undefined;
        },
        randomBytes: getRandomBytes,
        writePublicCopy: async ({ expectedRevision, idScope, ...copy }) => {
            if (!expectedRevision) {
                await account.createArtifactDocument({ ...copy, idScope });
                return;
            }
            const result = await account.updateArtifactDocument({ ...copy, expectedRevision });
            if (!result.ok) throw createActionExecuteFailureError(result);
        },
        commitPublicCopy: async ({ expectedRevision, idScope: _idScope, ...copy }, publish) => {
            if (!expectedRevision) throw new Error('Public copy update requires an existing revision');
            let acknowledgement: Awaited<ReturnType<typeof publish>> | undefined;
            const updated = await account.updateArtifactDocument({ ...copy, expectedRevision, submitUpdate: async mutation => {
                account.assertCurrent();
                acknowledgement = await publish(readWorkflowPublicShareCopyMutationFromArtifactUpdateV1(mutation));
                return { success: true, ...acknowledgement.revision };
            } });
            if (!updated.ok) throw createActionExecuteFailureError(updated);
            if (!acknowledgement) throw new Error('Public copy update was not sent');
            return acknowledgement.result;
        },
        shareableServerUrl: resolvePreferredShareableServerUrl({ preferredShareableServerUrl: account.shareableServerUrl,
            canonicalServerUrl: account.endpointUrl, activeServerUrl: account.endpointUrl }),
        resolveOwnerSealRecipient: signal => readAccountResourceSealRecipient({ request: account.request,
            homeId: account.serverIdentityId, accountId: account.accountId, signal, assertCurrent: () => account.assertCurrent(),
            readLocalXWingPublicKey: async () => await (await account.resolveAccountEncryption(signal)).encryption?.readOwnAccountXWingPublicKey() }),
        resolveReviewLinkMaterial,
        rememberIssuedPublicLink: reviewLinkMaterial.remember,
        onPublicLinkIssued: async link => { await options?.onPublicLinkIssued?.(link); },
        request: createArtifactPublicLinkRequest(account),
        openReviewDiscussion: (discussionId, signal) => openDiscussionContentInAccountContext(account, discussionId, signal),
        openOwnerEmails: async (emails, signal) => {
            try {
                const { encryption } = await account.resolveAccountEncryption(signal);
                account.assertCurrent();
                const addresses = await encryption?.openPublicShareReviewEmails(emails, signal);
                account.assertCurrent();
                return addresses ?? emails.map(() => null);
            } catch (error) {
                throwIfAborted(signal);
                account.assertCurrent();
                if (!(error instanceof AccountEncryptionMaterialUnavailableError)) throw error;
                return emails.map(() => null);
            }
        },
    });
    const { consumeArtifactSignedInLinkSecret, onArtifactSignedInLinkOpened } = options ?? {};
    const joinSignedInLink = consumeArtifactSignedInLinkSecret && onArtifactSignedInLinkOpened
        ? (args: Readonly<{ input: unknown; signal?: AbortSignal }>) => {
            let readBinary: ArtifactBinaryReadContinuation | undefined;
            const join = createArtifactSignedInLinkJoinActionV1({
                request: createArtifactPublicLinkRequest(account), randomBytes: getRandomBytes,
                consumeSecret: consumeArtifactSignedInLinkSecret, onOpened: opened => onArtifactSignedInLinkOpened(opened, readBinary,
                    async () => (await account.readArtifactHeader(opened.artifact.artifactId, { signal: args.signal }).catch(() => null))?.ownerDisplayName ?? undefined),
                resolveRecipient: async signal => {
                    const { accountMode, encryption } = await account.resolveAccountEncryption(signal);
                    account.assertCurrent(); signal?.throwIfAborted();
                    const xWingPublicKey = accountMode === 'e2ee' ? await encryption?.readOwnAccountXWingPublicKey() : undefined;
                    account.assertCurrent(); signal?.throwIfAborted();
                    return { accountId: account.accountId, mode: accountMode, contentPublicKey: encryption?.contentDataKey ?? null,
                        homeId: account.serverIdentityId, xWingPublicKey };
                },
                openContent: async ({ read, dataKey }) => {
                    if (read.content.kind !== 'artifact') throw Object.assign(new Error('artifact_content_unavailable'), { code: 'artifact_content_unavailable' });
                    const codec = dataKey ? new ArtifactEncryption(dataKey) : null;
                    const header = read.encryptionMode === 'plain' ? decodePlainArtifactStoredContent(read.content.header)
                        : (await openSealedArtifactHeader(codec!, read.artifactId, read.content.header))?.header;
                    const body = ArtifactBodyEnvelopeV1StoredSchema.safeParse(read.encryptionMode === 'plain'
                        ? decodePlainArtifactStoredContent(read.content.body) : await codec!.decryptBody(read.content.body));
                    if (!header || typeof header !== 'object' || Array.isArray(header) || !body.success)
                        throw Object.assign(new Error('artifact_content_unavailable'), { code: 'artifact_content_unavailable' });
                    if (body.data.body && typeof body.data.body !== 'string') {
                        readBinary = retainSignedInArtifactBinaryRead(read.artifactId, body.data.body, read.encryptionMode, dataKey);
                    }
                    return { artifactId: read.artifactId, ownerAccountId: read.authorAccountId,
                        header: ArtifactDocumentV1Schema.shape.header.parse(header),
                        body: body.data.body, revision: { headerVersion: read.content.headerVersion, bodyVersion: read.content.bodyVersion } };
                },
            });
            return join(args);
        } : null;
    const execute = async (
        invocation: Parameters<NonNullable<ActionExecutorDeps['artifactAction']>>[0],
        openedArtifact?: DecryptedArtifact,
    ): Promise<unknown> => {
        const { actionId, input, context, signal } = invocation;
        try {
            account.assertCurrent();
            signal?.throwIfAborted();
            if (isCloudDesignPreviewOwnerActionIdV1(actionId) && input && typeof input === 'object' && 'cloudDestination' in input) {
                const target = ArtifactActionInputSchemasV1[actionId].parse(input);
                if (target.cloudDestination) {
                    if ('audience' in target && target.audience === 'signed_in') throw cloudDesignPreviewFailure('invalid_parameters');
                    const result = await executeCloudArtifactPublicLink({
                        account, context, destination: target.cloudDestination, artifactId: target.artifactId,
                        ...('shareId' in target ? { shareId: target.shareId } : {}), actionId, input: target, signal, resolveReviewLinkMaterial,
                        onIssued: async link => {
                            account.assertCurrent();
                            reviewLinkMaterial.remember(target.artifactId, link);
                            await options?.onPublicLinkIssued?.(link);
                        },
                    });
                    if (actionId === 'artifact.public_link.revoke' && 'shareId' in target) reviewLinkMaterial.forget(target.shareId);
                    return result;
                }
            }
            const attributionContext = { ...context, runtimeAccountId: account.accountId };
            switch (actionId) {
                case 'artifact.export': {
                    const args = ArtifactActionInputSchemasV1[actionId].parse(input);
                    if ('destination' in args) {
                        return await exportArtifactToClient(account, args, signal, openedArtifact);
                    }
                    if (!('portable' in args)) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:artifact.export' };
                    const portable = args.portable;
                    const name = portable.kind === 'role' ? portable.document.name : portable.document.profile.name;
                    const fileName = documentFileName(name, portable.kind);
                    await saveWorkflowDocument({ fileName, json: JSON.stringify(portable.document, null, 2) });
                    return { exported: true, fileName };
                }
                case 'doc.edit.accept':
                case 'doc.edit.decline': {
                    const acceptInput = actionId === 'doc.edit.accept' ? DocEditAcceptHostInputV1Schema.parse(input) : undefined;
                    const args = acceptInput ?? DocEditDeclineTransportInputV1Schema.parse(input);
                    if (!areServerProfileIdentifiersEquivalent(args.proposalRef.discussion.serverId, account.serverId))
                        return { ok: false, errorCode: 'server_target_mismatch', error: 'server_target_mismatch' };
                    let body = args;
                    if (acceptInput?.preparation) {
                        const preparation = acceptInput.preparation;
                        const resource = await account.readArtifactPublicLinkResource(preparation.doc.ref.artifactId, signal, { prepareRecipientKeys: false });
                        account.assertCurrent();
                        signal?.throwIfAborted();
                        if (!resource) return { ok: false, errorCode: 'not_found', error: 'not_found' };
                        if (resource.encryptionMode === 'e2ee' && !resource.dataKey)
                            return { ok: false, errorCode: 'content_unavailable', error: 'content_unavailable' };
                        const envelope = createArtifactBodyEnvelopeV1(preparation.body);
                        const encodedBody = resource.encryptionMode === 'plain' ? encodePlainArtifactStoredContent(envelope)
                            : await new ArtifactEncryption(resource.dataKey!).encryptBody(envelope);
                        body = DocEditAcceptTransportInputV1Schema.parse({ ...acceptInput, preparation: { ...preparation, body: encodedBody } });
                    }
                    account.assertCurrent();
                    signal?.throwIfAborted();
                    let response: Response;
                    try {
                        response = await account.request(actionId === 'doc.edit.accept' ? DOC_EDIT_PROPOSAL_HTTP_PATHS_V1.accept
                            : DOC_EDIT_PROPOSAL_HTTP_PATHS_V1.decline, { method: 'POST', signal,
                            headers: { Authorization: `Bearer ${account.credentials.token}`, 'Content-Type': 'application/json' },
                            body: JSON.stringify(body) }, { includeAuth: false, retry: 'none' });
                    } catch {
                        account.assertCurrent();
                        signal?.throwIfAborted();
                        return { ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown' };
                    }
                    account.assertCurrent();
                    signal?.throwIfAborted();
                    const payload: unknown = await response.json().catch(() => null);
                    account.assertCurrent();
                    signal?.throwIfAborted();
                    if (!response.ok) {
                        const code = payload && typeof payload === 'object' && !Array.isArray(payload) && typeof Reflect.get(payload, 'error') === 'string'
                            ? String(Reflect.get(payload, 'error')) : 'action_failed';
                        return { ok: false, errorCode: code, error: code };
                    }
                    const parsed = DocEditDecisionResultV1Schema.safeParse(payload);
                    return parsed.success ? parsed.data : { ok: false, errorCode: 'invalid_action_output', error: 'invalid_action_output' };
                }
                case 'artifact.create': {
                    const args = ArtifactActionInputSchemasV1[actionId].parse(input);
                    let body: Parameters<LazyActionAccountContext['createArtifactDocument']>[0]['body'];
                    if ('uploadHandle' in args) {
                        const local = context.artifactBinaryTransfer?.consume?.(args);
                        const binary = local ?? options?.hostedArtifactBinary?.consume(args.uploadHandle, args, { ...context, signal });
                        if (!binary) return { ok: false, errorCode: 'artifact_blob_stage_unavailable', error: 'artifact_blob_stage_unavailable', effectAttempted: false };
                        body = { bytes: binary.bytes, mime: binary.mime,
                            ...readArtifactBodyEditionFactsV1(local) };
                    } else {
                        body = 'uploadPath' in args ? await readUpload(context, args, signal) : args.body;
                    }
                    const { savedBy } = artifactWriteAttributionFromActionContextV1(attributionContext, true);
                    let header = args.header;
                    let returned: ArtifactReturnedV1 | undefined;
                    let filing = args.filing;
                    if ('visualSnapshot' in args && args.visualSnapshot) {
                        const requester = (context as ActionExecutorContext & AdmittedAccountActionRequester)[admittedAccountActionRequester];
                        const origin = context.approvedActionReplay?.origin;
                        const sessionId = origin?.sessionId ?? readArtifactWorkspaceSourceSessionId(context);
                        const personAccountId = origin?.accountId ?? requester?.accountId;
                        if (!personAccountId || savedBy?.kind !== 'person' || !sessionId || args.visualSnapshot.sessionId !== sessionId) {
                            throw forbidden();
                        }
                        const { projectKey } = readUiActionSessionOrigin(account.serverId, sessionId);
                        returned = buildVisualSnapshotReturn(args.visualSnapshot, personAccountId);
                        filing = projectKey ? { projectKey } : undefined;
                        header = { ...header, visualSnapshot: { unavailablePlaces: args.visualSnapshot.unavailablePlaces } };
                    }
                    return await createDocument({ artifactId: args.artifactId, owner: args.owner, header, body, checks: args.checks, filing, returned, savedBy, signal });
                }
                case 'artifact.get': {
                    const args = ArtifactActionInputSchemasV1[actionId].parse(input);
                    const joined = options?.hostedArtifactBinary?.readJoinedArtifact(context, args);
                    if (joined) return { artifact: joined };
                    const handoff = context.artifactBinaryTransfer?.scheduledMediaHandoff;
                    if (handoff && (args.artifactId !== handoff.request.artifactId
                        || !args.revision || args.revision.headerVersion !== handoff.request.revision.headerVersion
                        || args.revision.bodyVersion !== handoff.request.revision.bodyVersion)) {
                        throw Object.assign(new Error('artifact_revision_unavailable'), { code: 'artifact_revision_unavailable' });
                    }
                    const readOnly = 'readOnly' in invocation && invocation.readOnly === true;
                    const requestedView = options?.artifactView;
                    // A hosted pinned read can select its own header and use scoped binary custody.
                    const view = requestedView?.artifactId === args.artifactId && args.revision?.headerVersion === undefined
                        && requestedView.revision?.bodyVersion === args.revision?.bodyVersion ? requestedView : undefined;
                    const capture = options?.hostedArtifactBinary?.captureFor({ ...context, signal }, args);
                    const opened = context.artifactBinaryTransfer?.opened;
                    let viewRevision: ArtifactViewRevision | undefined;
                    const artifact = await (args.revision || readOnly || view || capture || opened ? account.readArtifact : account.fetchArtifact)(args.artifactId, { signal,
                        projectSourceId: args.projectSourceId, revision: args.revision,
                        ...(view?.revision ? {
                            readAcceptance: view.revision.readAcceptance,
                            captureRevision: (revision: ArtifactViewRevision) => { viewRevision = revision; },
                        } : {}),
                        ...(readOnly || args.revision ? { prepareRecipientKeys: false } : {}) });
                    view?.capture(artifact, viewRevision);
                    if (!artifact) {
                        capture?.(null);
                        if (args.revision) throw Object.assign(new Error('not_found'), { code: 'not_found' });
                        return { artifact: null };
                    }
                    if (artifact.isDecrypted === false && artifact.bodyVersion !== undefined && artifact.access !== undefined) {
                        invocation.retainLockedArtifact?.(ArtifactDocumentV1Schema.parse({ artifactId: artifact.id, header: artifact.kindHint ? { kind: artifact.kindHint } : {}, body: null,
                            ...projectArtifactOwnerFacts(artifact), access: artifact.access, publicAudience: artifact.publicAudience, seq: artifact.seq,
                            createdAt: artifact.createdAt, updatedAt: artifact.updatedAt,
                            revision: { headerVersion: artifact.headerVersion, bodyVersion: artifact.bodyVersion } }));
                    }
                    if (!artifact.isDecrypted) throw artifactContentUnavailable(artifact);
                    if (!artifact.rawHeader || artifact.bodyVersion === undefined) throw Object.assign(new Error('content_unavailable'), { code: 'content_unavailable' });
                    const document = projectArtifactDocumentV1({ artifactId: artifact.id, header: artifact.rawHeader, body: artifact.body,
                        storageMode: artifact.storageMode,
                        provenance: artifact.provenance, detailsOpened: artifact.detailsOpened,
                        ...projectArtifactOwnerFacts(artifact), access: artifact.access, seq: artifact.seq,
                        ...(artifact.ownerDisplayName === undefined ? {} : { ownerDisplayName: artifact.ownerDisplayName }),
                        publicAudience: artifact.publicAudience,
                        createdAt: artifact.createdAt, updatedAt: artifact.updatedAt,
                        revision: { headerVersion: artifact.headerVersion, bodyVersion: artifact.bodyVersion } });
                    if (handoff) {
                        const resource = await account.readArtifactPublicLinkResource(args.artifactId, signal, { prepareRecipientKeys: false });
                        if (!resource) throw Object.assign(new Error('artifact_content_unavailable'), { code: 'artifact_content_unavailable' });
                        const recipient = resource.encryptionMode === 'e2ee'
                            ? await account.readScheduledMediaRecipient(signal) : undefined;
                        const prepared = await prepareScheduledMediaKeyHandoff({ handoff, accountId: account.accountId,
                            artifact: { ...resource, body: document.body }, recipient, randomBytes: getRandomBytes });
                        signal?.throwIfAborted();
                        handoff.prepared(prepared);
                    }
                    if ((capture || opened) && isAddressedArtifactReadAllowedV1(document)) {
                        const read = account.retainArtifactBinaryRead(artifact);
                        capture?.(artifact, read, artifact.kindHint === DESIGN_WORK_ARTIFACT_KIND_V1 ? account.retainDesignCoverWrite(artifact) : undefined);
                        if (opened && read) opened(document.artifactId, await account.readCapturedArtifactBinary(read, signal),
                            readArtifactBodyEditionFactsV1(artifact.provenance));
                    }
                    const continuation = invocation.artifactContinuation;
                    continuation?.retain(input =>
                        execute({ actionId: continuation.actionId, input, context, signal }, artifact));
                    return { artifact: document };
                }
                case 'artifact.list': {
                    const args = ArtifactActionInputSchemasV1[actionId].parse(input);
                    if (args.artifactIds !== undefined) {
                        const results = await account.readArtifactHeaders(args.artifactIds, { signal });
                        return { items: results.flatMap(result => {
                            if (result.status === 'rejected') throw result.reason;
                            const artifact = result.value;
                            if (!artifact) return [];
                            if (!artifact.isDecrypted || !artifact.rawHeader)
                                throw Object.assign(new Error('content_unavailable'), { code: 'content_unavailable' });
                            return [projectArtifactListItemV1({ ...artifact, artifactId: artifact.id, header: artifact.rawHeader }, { includeBodyVersion: true })];
                        }) };
                    }
                    const selection = artifactActionListSelectionV1({ ...args, signal });
                    // A selection that reads private metadata cannot show locked rows.
                    const showsLockedRows = selection.search === undefined && selection.headerFilter === undefined
                        && selection.detailsFilter === undefined;
                    const page = await listArtifactHeadersV1({ options: selection,
                        readPage: (options) => account.listArtifacts({ ...options, includeStoredSize: true }, { showsLockedRows }), encodeCursor: account.encodeArtifactListCursor });
                    // The Action publishes the inventory header and the return requested by an explicit selector.
                    // A locked row's kind is a fact the Home serves beside it; its name and contents stay hidden.
                    const teamBucket = args.teamResourceKind !== undefined && args.kind === undefined && args.kinds === undefined;
                    const items = page.items.map(item => {
                        const header = projectArtifactListItemV1(item.availability && item.kindHint
                            ? { ...item, header: { kind: item.kindHint } } : item,
                        { includeReturned: args.returned !== undefined, includeBodyVersion: item.kindHint === DESIGN_WORK_ARTIFACT_KIND_V1 ? true : undefined });
                        return teamBucket && item.kindHint !== undefined ? { ...header, kindHint: item.kindHint } : header;
                    });
                    return { items, ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
                        ...(args.sharedFolderId === undefined ? {} : { sharedFolder: { id: args.sharedFolderId, coverage: page.coverage } }) };
                }
                case 'artifact.update': {
                    const crewMutation = 'crewMutation' in invocation ? invocation.crewMutation : undefined;
                    const args = ArtifactActionInputSchemasV1[actionId].parse(input);
                    let body: Parameters<LazyActionAccountContext['updateArtifactDocument']>[0]['body'];
                    let staged: ReturnType<HostedWebArtifactBinary['consume']> | undefined;
                    let onBinaryCommitted: Parameters<LazyActionAccountContext['updateArtifactDocument']>[0]['onBinaryCommitted'];
                    if ('uploadHandle' in args) {
                        const local = context.artifactBinaryTransfer?.consume?.(args);
                        onBinaryCommitted = local?.committed;
                        staged = local ? undefined : options?.hostedArtifactBinary?.consume(args.uploadHandle, args, { ...context, signal });
                        const binary = local ?? staged;
                        if (!binary) return { ok: false, errorCode: 'artifact_blob_stage_unavailable', error: 'artifact_blob_stage_unavailable', effectAttempted: false };
                        body = { bytes: binary.bytes, mime: binary.mime,
                            ...readArtifactBodyEditionFactsV1(local) };
                    } else {
                        body = 'uploadPath' in args ? await readUpload(context, args, signal) : 'body' in args ? args.body : undefined;
                    }
                    const { savedBy, authorityCeiling } = artifactWriteAttributionFromActionContextV1(attributionContext, body !== undefined);
                    const result = await account.updateArtifactDocument({
                        artifactId: args.artifactId, expectedRevision: args.expectedRevision, header: args.header, body, checks: args.checks, filing: args.filing, savedBy, signal,
                        restoredFromBodyVersion: 'restoredFromBodyVersion' in args ? args.restoredFromBodyVersion : undefined,
                        ...(crewMutation ? { crewMutation } : {}),
                        authorityCeiling, onBinaryCommitted,
                    }, openedArtifact);
                    if (result.ok) staged?.committed(result.revision);
                    return result.ok ? { artifactId: args.artifactId, revision: result.revision } : result;
                }
                case 'artifact.delete': {
                    const args = ArtifactActionInputSchemasV1[actionId].parse(input);
                    // null: the executor admitted an untyped document, so there is no kind left to read.
                    const admittedDeleteKind = 'admittedDeleteKind' in invocation ? invocation.admittedDeleteKind : undefined;
                    const admittedArtifactKind = admittedDeleteKind ?? undefined;
                    let targetKind: Promise<string | undefined> | undefined;
                    const readTargetArtifactKind = () => admittedDeleteKind !== undefined ? admittedArtifactKind : (targetKind ??= (async () => {
                        const header = (await account.readArtifactHeader(args.artifactId, { signal }))?.rawHeader;
                        return typeof header?.kind === 'string' ? header.kind : undefined;
                    })());
                    await prepareAccountRoleArtifactDeletionV1({ artifactId: args.artifactId, accountId: account.accountId,
                        admittedArtifactKind, expectedRevision: args.expectedRevision, signal,
                        rawSettings: async () => {
                            const rawSettings = await account.readRawSettings();
                            account.assertCurrent();
                            signal?.throwIfAborted();
                            return rawSettings;
                        },
                        mutateRawAccountSettings: async (mutate, signal) => { await account.mutateRawSettings(mutate, { signal }); },
                        readTargetArtifactRevision: async () => (await account.workflowArtifacts.read(args.artifactId, { signal }))?.revision,
                        readTargetArtifactKind,
                    });
                    if (context.surface === 'ui' && context.authority === 'present_user'
                        && await readTargetArtifactKind() === ANALYTICS_VIEW_ARTIFACT_KIND_V1) {
                        const { disarmHostedDataViewBrokerForArtifact } = await import('@/sync/domains/workflows/hostedDataViewDeliveryBroker');
                        await disarmHostedDataViewBrokerForArtifact(args.artifactId, { accountLifetime: account.accountLifetime, signal });
                    }
                    const result = await account.workflowArtifacts.delete(args.artifactId, { expectedRevision: args.expectedRevision, signal });
                    return result.ok ? { artifactId: args.artifactId, deleted: true } : result;
                }
                case 'artifact.publish_from_file': {
                    const args = ArtifactActionInputSchemasV1[actionId].parse(input);
                    const openedBytes = args.expectedSha256 && args.entrypoint === undefined && context.surface === 'ui'
                        && context.authority === 'present_user' && context.actionCaller?.kind === 'host'
                        ? context.artifactBinaryTransfer?.readOpenedWorkspaceFile?.() : undefined;
                    const source = await readWorkspaceFile(context, args.path, signal, args.workspace, args.entrypoint, openedBytes);
                    const content = prepareArtifactWorkspaceFileV1({ ...source, input: args,
                        openedEdition: context.actionCaller?.kind === 'host' ? args : undefined });
                    return await createDocument({ header: content.header, body: content.binary ?? content.body, source: content.source, checks: args.checks, savedBy: artifactSavedByFromActionContextV1(attributionContext), signal });
                }
                case 'artifact.public_link.comments.list':
                case 'artifact.public_link.comments.set_hidden':
                case 'artifact.public_link.comments.delete':
                case 'artifact.public_link.comments.reply':
                case 'artifact.public_link.list':
                    return await publicLinks({ actionId, input, signal });
                case 'artifact.public_link.create':
                case 'artifact.public_link.update':
                case 'artifact.public_link.revoke':
                case 'artifact.public_link.audit': {
                    const result = await publicLinks({ actionId, input, signal });
                    if (actionId === 'artifact.public_link.revoke' && input && typeof input === 'object' && 'shareId' in input && typeof input.shareId === 'string') {
                        reviewLinkMaterial.forget(input.shareId);
                    }
                    return result;
                }
                case 'artifact.public_link.join': {
                    const join = ArtifactActionInputSchemasV1[actionId].parse(input);
                    return joinSignedInLink && !join.openingSecret ? await joinSignedInLink({ input: join, signal })
                        : { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:artifact.public_link.join' };
                }
                case 'artifact.revisions.list': {
                    const args = ArtifactActionInputSchemasV1[actionId].parse(input);
                    return await account.listArtifactRevisions(args, signal, context.artifactBinaryTransfer?.retained, context.deliverArtifactRevisionHead);
                }
                case 'artifact.revisions.restore':
                    return await account.restoreArtifactRevision(ArtifactActionInputSchemasV1[actionId].parse(input), signal, artifactSavedByFromActionContextV1(attributionContext));
                case ARTIFACT_REVISIONS_ACCEPT_ACTION_ID_V1:
                    return await account.acceptArtifactRevision(ArtifactActionInputSchemasV1[actionId].parse(input), invocation.acceptanceActor, signal);
                case 'artifact.revisions.trim':
                    return await account.trimArtifactRevisions(ArtifactActionInputSchemasV1[actionId].parse(input).artifactId, signal);
                case STORAGE_INVENTORY_READ_ACTION_ID_V1:
                    return await account.readStorageInventory(ArtifactActionInputSchemasV1[actionId].parse(input), signal);
                default:
                    return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
            }
        } catch (error) {
            account.assertCurrent();
            signal?.throwIfAborted();
            if (error instanceof ArtifactQuotaExceededError) {
                return projectConfirmedActionHttpRefusal({
                    ok: false as const, errorCode: 'quota_exceeded', error: 'quota_exceeded', details: error.quota,
                }, 413);
            }
            const code = error instanceof HappyError && error.status === 404 ? 'not_found'
                : error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code
                    // A read sent nothing that could have taken effect: a lost connection is told as such, as admission tells it.
                    : (getActionSpec(actionId).sideEffectClass === 'read' ? readServerUnreachableFetchCode(error) : null) ?? 'action_failed';
            return readActionFailureEnvelope({ ...(error && typeof error === 'object' ? error : {}),
                ok: false, errorCode: code, error: error instanceof Error && !readLockedArtifact(error) ? error.message : code,
                ...(code === 'artifact_content_unavailable' && error instanceof HappyError && error.status !== undefined
                    ? { failureCause: projectActionFailureCauseV1(error, actionId, { allowUnknownErrorCode: true }) } : {}),
                ...(error instanceof Error && 'reason' in error && typeof error.reason === 'string' ? { details: { reason: error.reason } } : {}) })!;
        }
    };
    return execute;
}
