import { isPluginError, PluginError } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { ArtifactDesignBuildDecisionWriteV1Schema, ArtifactDesignBuildListV1AnswerSchema, ArtifactDesignBuildNumberResultV1Schema,
    ArtifactDesignBuildStoredV1AnswerSchema, ArtifactDesignBuildSummariesV1Schema, openArtifactDesignBuildDecisionData } from '@happier-dev/protocol/artifacts/artifactDesignBuildV1';
import { ArtifactDesignBuildAdmissionResultV1AnswerSchema, ArtifactDesignBuildAudienceWidenedV1Schema,
    ArtifactDesignBuildUploadV1Schema, type ReviewedArtifactDesignBuildAudienceV1Schema } from '@happier-dev/protocol/artifacts/artifactDesignBuildUploadV1';
import { daemonProjectionPluginSectionId } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { isMachineRequestReachabilityFailureV1 } from '@happier-dev/protocol/machines/machineReachabilityV1';
import { MACHINE_RPC_UNREACHABLE_ERROR_CODE, RPC_ERROR_CODES } from '@happier-dev/protocol/rpc/errors';
import { PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE } from '@happier-dev/protocol/plugins/actions/invocation';
import { RESTRICTED_MACHINE_REASON } from '@happier-dev/protocol/sessions/creation/requesterCustodyAccessV1';
import { resolveWorkspacePathBasenameV1, resolveWorkspaceSubpathV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { buildSessionMediaCategoryDirectory, buildSessionMediaSessionDirectory } from '@happier-dev/protocol/sessions/messages/sessionMediaV1';
import { ARTIFACT_UPLOAD_CONTENT_TYPE_V1, iterateBinaryUploadFrameV1, type BinaryUploadSegmentV1 } from '@happier-dev/transfers';
import { DESIGN_PLUGIN_ID } from '@happier-dev/plugins-design/action-ids';

import { readObservedDaemonMergedProjectionCacheEntry } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import { presentDesignBuildReview } from '@/components/approvals/designBuildReview';
import { runDesignPreviewAction } from '@/components/sharing/documents/runDesignPreviewAction';
import { Modal } from '@/modal';
import { t } from '@/text';
import { randomUUID } from '@/platform/randomUUID';
import { hashBinaryContent } from '@/sync/encryption/binaryContent';
import { createBinaryUploadBody } from '@/sync/runtime/files/binaryUploadBody';
import { readPluginAccountAvailability } from '@/sync/domains/plugins/availability/projection';
import { settlePluginAccountExecution } from '@/sync/domains/plugins/availability/reader';
import { captureLazyActionAccountContext, withActionAccountRequestSignal, type LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import type { AccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { createUiProjectAccountRowsClient } from '@/sync/api/projects/projectAccountRowsClient';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { resolveWorkspaceRefById } from '@/sync/domains/workspaces/workspaceRefs';
import { getMachineDisplayName } from '@/utils/sessions/machineDisplayNames';
import { getStorage } from '@/sync/domains/state/storageStore';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { readSessionTargetOwnerMetadataFromState } from '@/sync/domains/session/resolveMachineTargetForSessionFromState';
import { resolveWorkspaceTargetForSessionFromState } from '@/sync/domains/session/resolveWorkspaceTargetForSessionFromState';
import { resolveStoredImageReadScope } from '@/sync/domains/session/media/resolveStoredImageReadScope';
import { createSessionFilePreviewSource } from '@/sync/domains/sessionFilePreviews/createSessionFilePreviewSource';

import { renderLocallyMountedDesign } from './mountedRenderReceiver';

import { isDesignRepositoryMachineAccessRefusal, readContributedActionMachineAccess } from '@/sync/domains/machines/readContributedActionMachineAccess';
import { DESIGN_SCREENSHOT_ACTION_REF_V1 } from '@happier-dev/protocol/artifacts/artifactDesignBuildActionIdsV1';

type AudienceApproval = ReturnType<typeof ReviewedArtifactDesignBuildAudienceV1Schema.parse>;
type DesignBuilds = NonNullable<PluginAccountActionContext['services']['designBuilds']>;
type DesignAddress = Parameters<DesignBuilds['read']>[0];
type DesignBuildSave = NonNullable<DesignBuilds['save']>;

const unavailable = () => new PluginError({ code: 'artifact_content_unavailable' });

function referenceUnavailable(error: unknown) {
    const code = 'artifact_design_build_reference_unavailable';
    const refusal = isPluginError(error) ? error : undefined;
    if (refusal && isDesignRepositoryMachineAccessRefusal(refusal.data.failureCause)) return refusal;
    return new PluginError({ code, details: { reason: refusal?.code ?? code },
        effectAttempted: false, failureCause: refusal?.data.failureCause });
}

function referenceComputerOffline(reason: unknown) {
    return isMachineRequestReachabilityFailureV1({ code: reason }) || reason === MACHINE_RPC_UNREACHABLE_ERROR_CODE;
}

export function designBuildReferenceFailureCopy(reason: unknown) {
    if (referenceComputerOffline(reason)) return t('artifacts.browser.designBuild.designComputerOffline');
    if (reason === 'access-denied') return t('projects.deployments.overviewStatus.computerNotShared', { machine: null });
    if (reason === 'source_unavailable' || reason === 'access_denied') return t('artifacts.browser.designBuild.designRepositoryUnavailable');
    return t('artifacts.browser.designBuild.designNotDrawn');
}

// These failures end the whole Save, including pictures that were already drawn.
function stopsBuildSave(error: PluginError) {
    const cause = error.data.failureCause;
    if (cause?.httpStatus === 401 || cause?.httpStatus === 403
        || (cause && 'nativeErrorReason' in cause && cause.nativeErrorReason === RESTRICTED_MACHINE_REASON)) return true;
    switch (error.code) {
        case 'access-denied':
        case 'access_denied':
        case 'source_access_denied':
        case RPC_ERROR_CODES.FORBIDDEN:
        case 'credential_scope_denied':
        case 'action_forbidden':
        case 'invalid_token':
        case 'cancelled':
        case 'aborted':
        case 'action_account_scope_changed':
        case PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE:
            return true;
        default:
            return false;
    }
}

async function readBuildResponse(response: Response): Promise<unknown> {
    const data: unknown = await response.json().catch(() => undefined);
    if (response.ok) return data;
    const widened = ArtifactDesignBuildAudienceWidenedV1Schema.safeParse(data);
    if (widened.success) throw new PluginError({ code: widened.data.error, details: widened.data });
    throw new PluginError({ code: data && typeof data === 'object' && 'error' in data
        && typeof data.error === 'string' ? data.error : 'artifact_content_unavailable' });
}

const designBuildsPath = (artifactId: string) => `/v1/artifacts/${encodeURIComponent(artifactId)}/design-builds`;

type SaveIdentity = Readonly<{ sessionId: string; requestId: string }>;

async function readAdmission(account: LazyActionAccountContext, artifactId: string, input: SaveIdentity, signal: AbortSignal) {
    const response = await account.request(`${designBuildsPath(artifactId)}/admission`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input), signal,
    }, { includeAuth: true });
    if (response.status === 409) {
        const widened = ArtifactDesignBuildAudienceWidenedV1Schema.safeParse(await response.clone().json().catch(() => undefined));
        if (widened.success) return widened.data;
    }
    return ArtifactDesignBuildAdmissionResultV1AnswerSchema.parse(await readBuildResponse(response));
}

export async function readDesignBuildSaveAdmission(
    scope: AccountSettingsScope, artifactId: string, input: SaveIdentity, signal: AbortSignal,
    options?: Readonly<{ waitForAccountReadiness?: true }>,
) {
    const account = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
    try {
        return await withActionAccountRequestSignal(account, signal, async requestSignal => {
            const readSignal = requestSignal ?? signal;
            if (options?.waitForAccountReadiness) {
                const readiness = await settlePluginAccountExecution(readPluginAccountAvailability(scope), DESIGN_PLUGIN_ID, readSignal);
                if (!readiness) throw unavailable();
            }
            readSignal.throwIfAborted();
            return await readAdmission(account, artifactId, input, readSignal);
        });
    } finally { account.dispose(); }
}

type SourceImage = Parameters<NonNullable<DesignBuilds['save']>>[0]['images'][number];

async function readBuildImage(
    image: SourceImage, sessionId: string, scope: AccountSettingsScope, signal: AbortSignal,
) {
    const state = getStorage().getState();
    const sessionScope = resolveWorkspaceTargetForSessionFromState(state, { ...scope, sessionId });
    const machineId = sessionScope?.machineId ?? null;
    const machine = machineId ? resolveServerScopedMachine(state, scope.serverId, machineId) : null;
    const file = image.file;
    const path = file.path.replace(/\\/g, '/');
    const bucket = buildSessionMediaSessionDirectory(buildSessionMediaCategoryDirectory('artifacts'), sessionId);
    if (file.sessionId !== sessionId || !path.startsWith(`${bucket}/`)
        || path.split('/').some(part => !part || part === '.' || part === '..' || /[:\0]/.test(part))) {
        throw new PluginError({ code: 'session_media_unavailable' });
    }
    const workspace = resolveStoredImageReadScope({
        storage: file.storage, sessionScope,
        daemon: { serverId: scope.serverId, machineId, happyHomeDir: machine?.metadata?.happyHomeDir ?? null },
    });
    if (!workspace) throw new PluginError({ code: 'session_media_unavailable' });
    const preview = await createSessionFilePreviewSource({
        scope: workspace, accountScope: scope, filePath: path, mimeType: file.mimeType,
        expectedSizeBytes: image.sizeBytes, maxBytes: image.sizeBytes, signal, retainBytes: true,
    });
    if (!preview.ok) throw new PluginError({ code: preview.errorCode ?? 'session_media_unavailable' });
    const source = preview.source;
    try {
        const bytes = source.bytes;
        if (!bytes || bytes.length !== image.sizeBytes || hashBinaryContent(bytes) !== file.sha256.toLowerCase()) {
            throw new PluginError({ code: 'session_media_unavailable' });
        }
        return { width: image.width, height: image.height, mime: file.mimeType, bytes };
    } finally {
        if (source.kind === 'object-url') source.revoke();
        else await source.delete().catch(() => undefined);
    }
}

export async function readPluginSurfaceDesignBuildSummaries(
    account: LazyActionAccountContext, artifactId: string, signal?: AbortSignal, projection?: 'newest',
) {
    const response = await account.request(
        `${designBuildsPath(artifactId)}/summaries${projection ? `?projection=${projection}` : ''}`, { signal }, { includeAuth: true });
    return ArtifactDesignBuildSummariesV1Schema.parse(await readBuildResponse(response));
}

export function createPluginSurfaceDesignBuildsService(
    scope: AccountSettingsScope,
    signal: AbortSignal,
    presentDesignPicturePress?: true,
    admittedSaveSessionId?: string,
): DesignBuilds {
    const withAccount = async <T>(design: DesignAddress, run: (account: LazyActionAccountContext) => Promise<T>) => {
        if (!areServerProfileIdentifiersEquivalent(scope.serverId, design.serverId)) throw unavailable();
        const account = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
        try { return await run(account); }
        finally { account.dispose(); }
    };
    const path = (design: DesignAddress, number?: number) =>
        `${designBuildsPath(design.artifactId)}${number === undefined ? '' : `/${number}`}`;
    const readData = async (account: LazyActionAccountContext, design: DesignAddress, number?: number, readOptions?: Readonly<{ includeDecisions?: boolean; includeLaterBuilds?: boolean }>) => {
        const resource = path(design, number);
        return readBuildResponse(await account.request(readOptions?.includeDecisions ? `${resource}?includeDecisions=${readOptions.includeLaterBuilds ? 'withLaterBuilds' : 'true'}` : resource,
            { signal }, { includeAuth: true }));
    };
    const openParent = async (account: LazyActionAccountContext, design: DesignAddress) => {
        const parent = await account.readArtifactContent(design.artifactId, { includeAssociatedContentOpener: true });
        if (!parent?.openAssociatedContent) throw unavailable();
        return { artifact: parent.artifact, open: parent.openAssociatedContent };
    };
    const readUploadParent = (account: LazyActionAccountContext, artifactId: string) =>
        account.readArtifactContent(artifactId, { includeAssociatedContentOpener: true });
    type BuildUpload = Parameters<NonNullable<DesignBuilds['savePicked']>>[0] & { sessionId?: string; audienceApproval?: AudienceApproval };
    const uploadBuild = async (account: LazyActionAccountContext, { design, requestId, sessionId, images, manifest, audienceApproval }: BuildUpload,
        parent: Awaited<ReturnType<typeof readUploadParent>>) => {
        if (!parent?.sealAssociatedContent || !parent.sealAssociatedBinary) throw unavailable();
        const seal = parent.sealAssociatedBinary;
        const t = parent.storageMode === 'plain' ? 'plain' : 'encrypted';
        const segments: BinaryUploadSegmentV1[] = [];
        const blobs: Array<{ blobId: string; upload?: { t: typeof t; storedSizeBytes: number } }> = [];
        const pictures = await Promise.all(images.map(async image => {
            if (!('bytes' in image)) return image;
            const { bytes, ...picture } = image;
            return { ...picture, blobId: randomUUID(), sizeBytes: bytes.length, sha256: hashBinaryContent(bytes) };
        }));
        const included = new Set<string>();
        for (const [index, image] of images.entries()) {
            const { blobId } = pictures[index]!;
            if (included.has(blobId)) continue;
            included.add(blobId);
            if (!('bytes' in image)) {
                blobs.push({ blobId });
                continue;
            }
            const bytes = await seal(image.bytes);
            segments.push({ bytes, storedSizeBytes: bytes.length });
            blobs.push({ blobId, upload: { t, storedSizeBytes: bytes.length } });
        }
        const metadata = ArtifactDesignBuildUploadV1Schema.parse({
            requestId, sessionId, blobs, audienceApproval,
            manifest: await parent.sealAssociatedContent(manifest(sessionId
                ? { kind: 'agent', accountId: scope.accountId, sessionId }
                : { kind: 'person', accountId: scope.accountId }, pictures)),
        });
        const upload = await createBinaryUploadBody(iterateBinaryUploadFrameV1(metadata, segments), { signal });
        try {
            const response = await account.request(path(design), {
                method: 'POST', headers: { 'Content-Type': ARTIFACT_UPLOAD_CONTENT_TYPE_V1 }, body: upload.body, signal,
            }, { includeAuth: true });
            return ArtifactDesignBuildNumberResultV1Schema.parse(await readBuildResponse(response));
        } finally { await upload.dispose(); }
    };
    const save: DesignBuildSave = ({
        design, requestId, sessionId, images, manifest, renderReferences = [], hasCompletePair, sizeNames = [],
    }) => withAccount(design, async account => {
        if (sessionId !== admittedSaveSessionId) throw unavailable();
        const admission = await readAdmission(account, design.artifactId, { requestId, sessionId }, signal);
        if ('savedBuildNumber' in admission && admission.savedBuildNumber !== undefined) {
            return { number: admission.savedBuildNumber, alreadySaved: true };
        }
        const parent = await readUploadParent(account, design.artifactId);
        const render = renderReferences.length ? await import('@happier-dev/plugins-design/render-actions') : undefined;
        const screenshots = renderReferences.map(reference => {
            try {
                const input = reference.screenshotInput();
                const target = render?.DesignRepoRenderTargetSchema.safeParse(input);
                return { reference, input, repo: target?.success ? target.data.ref : undefined };
            } catch (error) {
                return { reference, error };
            }
        });
        const repo = screenshots.find(screenshot => screenshot.repo)?.repo;
        const state = getStorage().getState();
        const sessionMachine = repo && readSessionTargetOwnerMetadataFromState(state, { ...scope, sessionId })?.machineId;
        let repositoryMessage: string | undefined;
        const repositoryFiles = new Set<string>();
        if (repo) {
            const access = readContributedActionMachineAccess(DESIGN_SCREENSHOT_ACTION_REF_V1,
                resolveServerScopedMachine(state, scope.serverId, repo.machineId), scope.accountId);
            if (typeof access === 'object') throw new PluginError(access);
            const elsewhere = () => new PluginError({ code: 'artifact_design_build_reference_elsewhere', effectAttempted: false });
            if (!sessionMachine) throw elsewhere();
            // Home provides the checkout path for review. Screenshot owns checkout admission and revision matching.
            const findCheckout = (workspaceRefs: Parameters<typeof resolveWorkspaceRefById>[0]) => {
                const workspace = resolveWorkspaceRefById(workspaceRefs, repo.workspaceId, scope.serverId);
                return workspace.kind === 'resolved' && workspace.ref.machineId === repo.machineId ? workspace.ref : undefined;
            };
            const rows = await createUiProjectAccountRowsClient(account).read(signal, snapshot => !!findCheckout(snapshot.workspaceRefs));
            signal.throwIfAborted();
            if (!areServerAccountScopesEqual(rows.scope, scope)) throw unavailable();
            const checkout = findCheckout(rows.workspaceRefs);
            if (!checkout) throw elsewhere();
            // The Build selection shares one checkout across all its views.
            for (const { repo: source } of screenshots) {
                if (!source) continue;
                const file = resolveWorkspaceSubpathV1(checkout.rootPath, source.path);
                if (!file.ok) throw referenceUnavailable(new PluginError({ code: 'source_unavailable' }));
                repositoryFiles.add(file.path);
            }
            const repository = resolveWorkspacePathBasenameV1(checkout.rootPath) ?? checkout.rootPath;
            const computer = getMachineDisplayName(resolveServerScopedMachine(getStorage().getState(), scope.serverId, repo.machineId)
                ?? { absence: 'unlisted' });
            repositoryMessage = t('artifacts.browser.designBuild.drawFromRepository', { repository, computer });
        }
        let review: ReturnType<typeof presentDesignBuildReview> | undefined;
        let audienceApproval: AudienceApproval | undefined;
        if ('error' in admission) {
            const title = parent?.artifact.header?.title;
            review = presentDesignBuildReview({
                designTitle: typeof title === 'string' ? title : null, buildNumber: admission.buildNumber,
                pictureCount: images.length + renderReferences.length, sizeNames: [...sizeNames],
                readers: admission.readers.map(({ display }) => display), readerCount: admission.readers.length,
            });
            audienceApproval = {
                requesterAccountId: scope.accountId, designArtifactId: design.artifactId, sessionId,
                principals: admission.readers.map(({ principal }) => principal),
            };
        }
        if (review || repositoryMessage) {
            const facts = review?.fields.rows.flatMap(row => row.kind === 'value' && typeof row.value === 'string' && row.title
                ? [{ label: row.title, value: row.value }] : []) ?? [];
            for (const file of repositoryFiles) facts.push({ label: t('artifacts.browser.designBuild.drawFromFile'), value: file });
            const message = review?.fields.rows.flatMap(row => row.kind === 'value' && typeof row.value === 'string' && !row.title ? [row.value] : []) ?? [];
            if (repositoryMessage) message.push(repositoryMessage);
            const approved = await Modal.confirm(review?.title ?? t('artifacts.browser.designBuild.drawFromRepositoryTitle'), message.join('\n'), {
                facts, signal, confirmText: repositoryMessage ? t('common.save') : t('approvals.approve'), cancelText: t('common.cancel'),
            });
            if (!approved) throw new PluginError({ code: PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE, effectAttempted: false });
        }
        signal.throwIfAborted();
        const originals: BuildUpload['images'][number][] = await Promise.all(images.map(image => readBuildImage(image, sessionId, scope, signal)));
        const referenceFailures: NonNullable<Awaited<ReturnType<DesignBuildSave>>['referenceFailures']>[number][] = [];
        let firstFailure: PluginError | undefined;
        for (const screenshot of screenshots) {
            const { reference } = screenshot;
            signal.throwIfAborted();
            try {
                if ('error' in screenshot) throw screenshot.error;
                const { input } = screenshot;
                const local = await render?.captureMountedDesignScreenshot(input, {
                    requesterAccountId: scope.accountId, signal, reverse: request => renderLocallyMountedDesign(request, signal),
                });
                const outcome = local === undefined
                    ? await runDesignPreviewAction(scope, 'screenshot', input, () => !signal.aborted && account.accountLifetime.isCurrent(), signal,
                        repo ? { machineId: repo.machineId } : undefined)
                    : { ok: true as const, result: local };
                if (!outcome.ok) {
                    const { code, failureCause } = outcome;
                    if (isDesignRepositoryMachineAccessRefusal(failureCause)) {
                        throw new PluginError({ code, message: outcome.message, failureCause, effectAttempted: false, retryable: false });
                    }
                    if (code === 'access_denied' && failureCause?.phase === 'rpc.admission.machine') {
                        throw new PluginError({ code: 'access-denied', failureCause });
                    }
                    // Only the unresolved repository screenshot needs the addressed Describe refusal.
                    if (repo && code === 'unavailable' && outcome.actionHandlerInvocation === 'notStarted'
                        && outcome.reason === 'plugin_surface_action_projection_unavailable') {
                        const projection = readObservedDaemonMergedProjectionCacheEntry({
                            machineId: repo.machineId, serverId: scope.serverId, accountLifetime: account.accountLifetime,
                            sections: [daemonProjectionPluginSectionId('actionsById', DESIGN_PLUGIN_ID)],
                        });
                        if (projection?.kind === 'error' && projection.reason === 'access-denied') {
                            throw new PluginError({ code: 'access-denied' });
                        }
                    }
                    const reason = code === 'unavailable' ? outcome.reason : code;
                    throw new PluginError({ code: reason, failureCause });
                }
                originals.splice(reference.index - referenceFailures.length, 0, reference.openScreenshot(outcome.result));
            } catch (error) {
                signal.throwIfAborted();
                const failure = referenceUnavailable(error);
                if (!isPluginError(error) || !account.accountLifetime.isCurrent() || stopsBuildSave(error)) throw failure;
                firstFailure ??= failure;
                referenceFailures.push({ index: reference.index, title: t('artifacts.browser.designBuild.notLookedAt'),
                    reason: designBuildReferenceFailureCopy(error.code) });
            }
        }
        signal.throwIfAborted();
        if (firstFailure && referenceFailures.length === screenshots.length && !hasCompletePair) throw firstFailure;
        const saved = await uploadBuild(account, { design, requestId, sessionId, images: originals, audienceApproval,
            manifest: (author, pictures) => manifest(author, pictures, referenceFailures),
        }, parent);
        return referenceFailures.length ? { ...saved, referenceFailures } : saved;
    });
    return {
        ...(admittedSaveSessionId ? {
            save,
            renderMissingReferences: (repoMachineId?: string) =>
                repoMachineId === undefined || readSessionTargetOwnerMetadataFromState(
                    getStorage().getState(), { ...scope, sessionId: admittedSaveSessionId },
                )?.machineId !== undefined,
        } : {}),
        ...(presentDesignPicturePress ? { savePicked: (input: BuildUpload) => withAccount(input.design, async account =>
            uploadBuild(account, input, await readUploadParent(account, input.design.artifactId))) } : {}),
        newestNumber: design => withAccount(design, async account => {
            const { builds, newestBuildNumber } = await readPluginSurfaceDesignBuildSummaries(account, design.artifactId, signal, 'newest');
            return newestBuildNumber ?? builds[0]?.number;
        }),
        list: design => withAccount(design, async account => {
            const { builds } = ArtifactDesignBuildListV1AnswerSchema.parse(await readData(account, design));
            if (!builds.length) return [];
            const { open } = await openParent(account, design);
            return Promise.all(builds.map(async build => ({ ...build, manifest: await open(build.manifest) })));
        }),
        read: (design, number, selectPicture, options) => withAccount(design, async account => {
            const parent = openParent(account, design);
            // Both are asked for together. The Build's own refusal is told first.
            parent.catch(() => undefined);
            const stored = ArtifactDesignBuildStoredV1AnswerSchema.parse(
                await readData(account, design, number, options));
            const { artifact, open } = await parent;
            const manifest = await open(stored.manifest);
            const build = { number: stored.number, createdAt: stored.createdAt, bytes: stored.bytes, manifest };
            if (!selectPicture) return { ...build, ...await openArtifactDesignBuildDecisionData(stored, async content => {
                try { return await open(content); }
                catch (error) {
                    if (error instanceof Error && 'code' in error && error.code === 'content_unavailable') return undefined;
                    throw error;
                }
            }) };
            const picture = await account.readArtifactBinary(design.artifactId, selectPicture(manifest), signal, artifact);
            return { ...build, picture };
        }),
        putDecisions: ({ design, number, expectedVersion, decisions }) => withAccount(design, async account => {
            const parent = await account.readArtifactContent(design.artifactId, { includeAssociatedContentOpener: true });
            if (!parent?.sealAssociatedContent) throw unavailable();
            const body = ArtifactDesignBuildDecisionWriteV1Schema.parse({
                expectedVersion, decisions: await parent.sealAssociatedContent(decisions),
            });
            const response = await account.request(`${path(design, number)}/decisions`, {
                method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
            }, { includeAuth: true });
            await readBuildResponse(response);
        }),
        delete: (design, number) => withAccount(design, async account => {
            const response = await account.request(path(design, number), { method: 'DELETE', signal }, { includeAuth: true });
            return ArtifactDesignBuildNumberResultV1Schema.parse(await readBuildResponse(response));
        }),
    };
}
