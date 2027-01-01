import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { DeploymentNativeCleanupWarningV1 } from '@happier-dev/protocol/deployments/deploymentReceiptResultV1';
import { lstat, readdir, realpath, rmdir } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { mapWithConcurrency } from '@/utils/async/mapWithConcurrency';
import { isDeploymentSettledV1, getDeploymentTargetLinkLineageV1, type DeploymentEnvironmentDetailV1, type DeploymentReceiptDetailV1, type DeploymentReceiptHeaderV1, type DeploymentImageV1, type DeploymentTargetLinkHeaderV1, type OwnServerDeploymentImageArchiveV1, type OwnServerDeploymentSourceV1 } from '@happier-dev/deployments/contracts/v1';
import { deriveDeploymentMemberVersionsV1, selectDeploymentRetainedPreviousV1 } from '@happier-dev/deployments';
import { authorizePluginExecLaunchForHost } from '@/plugins/runtime/invocation/services/exec';
import { createNativeComposeIncumbentBindReader } from '@/daemon/local/services/launch/nativeComposeSharedData';
import { readNativeComposeEngine } from '@/daemon/local/services/launch/nativeComposeEngine';
import { machineNativeEffectAdmission } from '@/daemon/local/services/launch/machineNativeEffectAdmission';
import { readNativeComposeDeploymentImageReferences, removeNativeComposeDeploymentImageReferences,
    resolveNativeComposeDeploymentImageReferences } from '@/daemon/local/services/launch/nativeComposeImageIdentity';
import { removeNativeComposeStoppedDeploymentContainers,
    resolveNativeComposeCandidateProjectName } from '@/daemon/local/services/launch/nativeComposeLifecycle';
import { removeUnusedNativeComposeNetworks } from '@/daemon/local/services/launch/nativeComposeNetworks';
import { computeWorkspaceSyncRootFingerprint, readWorkspaceSyncRootObjectIdentity, workspaceSyncRootObjectIdentitiesEqual } from '@/workspaces/sync/workspaceSyncRootIdentity';
import { removeStoragePath, readStoragePathIdentity } from '@/storage/trash/removeStoragePath';
import { filesystemPathComparisonKey, isFilesystemPathAbsolute } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { captureOwnServerImageArchiveDisposal, readOwnServerImageArchiveOriginHint, retireOwnServerImageArchiveForHost } from './releaseProvenance';
import { isDeploymentFolderSnapshotHolder } from './folderSnapshot';
import { findOwnServerRetainedFolderSource } from './ownServerTargetAdmission';
import { settleDeploymentCleanup } from '@/deployments/settleDeploymentCleanup';
import { resolveContainedWorkspaceMaterializationPath } from '@/scm/workspace/workspaceMaterializationSafety';
import { createDeploymentManifestInputReader, resolveDeploymentSourcePathForHost } from './exactCommitRelease';
import { resolveRetainedDeploymentStageLogRootForHost, type OwnServerStageLogProvenance } from './stageLog';
import { logger } from '@/ui/logger';
import { z } from 'zod';
import { readProtectedLocalStateFile, writeProtectedLocalStateFileAtomic } from '@/utils/fs/protectedLocalState';
import { readDeploymentUniformTargetLinkRevisionV1 } from '@/deployments/deploymentUniformProof';
import type { OwnServerDeploymentTargetHostInput, OwnServerDeploymentRetentionRequest } from './ownServerDeploymentTarget';
import { resolveOwnServerDeploymentEnvironmentInstanceIdForHost, resolveOwnServerDeploymentIdentityForHost } from './paths';
import { requireOpenedDeploymentEnvironmentForHost } from '../../readEnvironmentForHost';
import { configuration } from '@/configuration';
import { createDeploymentLiveReferencesForHost, type DeploymentLiveReferencesForHost } from '../../readReceiptForHost';

function refuse(code: string): never { throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code }); }
const absent = (error: unknown) => error !== null && typeof error === 'object' && 'code' in error && error.code === 'ENOENT';
const retentionProgressPath = (environmentPath: string) => join(environmentPath, '.release-retention', 'progress.json');
const within = (root: string, path: string) => {
    const suffix = relative(resolve(root), resolve(path));
    return suffix === '' || !isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith(`..${sep}`);
};

/** Native prune must not interpret unreadable or not-yet-built custody as an
 * empty protection set. Image identity verification remains at its native owner. */
export type OwnServerDeploymentImageProtection = Readonly<{
    status: 'complete';
    images: readonly Readonly<{ deploymentId: string; image: DeploymentImageV1; ownedTag: string; activationRef: string }>[];
}> | Readonly<{ status: 'unavailable'; deploymentIds: readonly string[] }>;
export type OwnServerDeploymentImageReference = Extract<OwnServerDeploymentImageProtection, { status: 'complete' }>['images'][number];

/** Unsettled native work retains its own generation and every named recovery reference. */
export function projectOwnServerUnsettledDeploymentIds(receipts: readonly DeploymentReceiptDetailV1[]): ReadonlySet<string> {
    const ids = new Set<string>();
    for (const receipt of receipts) {
        if (isDeploymentSettledV1(receipt.deployment.state)) continue;
        for (const id of [receipt.deployment.id, receipt.deployment.predecessorDeploymentId, receipt.deployment.rollbackOfDeploymentId,
            ...receipt.content.machineResults.flatMap(row => [row.currentDeploymentId, row.previousDeploymentId])]) {
            if (id) ids.add(id);
        }
    }
    return ids;
}

/** Existing receipt references, including the uniform baseline and unsettled
 * predecessors, are the sole source-retention authority. */
export function projectOwnServerDeploymentRetention(input: Readonly<{
    serverId: string;
    environment: DeploymentEnvironmentDetailV1; link: DeploymentTargetLinkHeaderV1;
    receipts: readonly DeploymentReceiptDetailV1[];
    /** Home's live references; without a complete set no archive is retired. */
    liveReferences?: DeploymentLiveReferencesForHost;
}>) {
    const environmentInstanceId = resolveOwnServerDeploymentEnvironmentInstanceIdForHost(input.serverId, input.environment.environment.id);
    const protectedIds = new Set<string>();
    const unsettledIds = projectOwnServerUnsettledDeploymentIds(input.receipts);
    if (input.link.activeDeploymentId) protectedIds.add(input.link.activeDeploymentId);
    const versions = deriveDeploymentMemberVersionsV1(input.link, input.receipts, input.environment.targetLinks.map(value => value.targetLink));
    for (const version of Object.values(versions)) if (version.deploymentId) protectedIds.add(version.deploymentId);
    for (const id of unsettledIds) protectedIds.add(id);
    const openedEnvironment = requireOpenedDeploymentEnvironmentForHost(input.environment);
    const previous = selectDeploymentRetainedPreviousV1(input.receipts.map(receipt => receipt.deployment),
        input.link.activeDeploymentId, openedEnvironment.content.retainPreviousDeployments);
    for (const receipt of previous) protectedIds.add(receipt.id);
    // The newest operation and the newest failed one remain the investigation even when their
    // releases are retired: a rollback or retry right after a failure must not take its log away.
    const newest = (receipts: readonly DeploymentReceiptDetailV1[]) => {
        let latest: DeploymentReceiptDetailV1 | undefined;
        for (const receipt of receipts) {
            if (!latest || receipt.deployment.requestedAtMs > latest.deployment.requestedAtMs
                || receipt.deployment.requestedAtMs === latest.deployment.requestedAtMs
                    && receipt.deployment.id.localeCompare(latest.deployment.id) > 0) latest = receipt;
        }
        return latest?.deployment.id;
    };
    const investigatedIds = new Set([newest(input.receipts), newest(input.receipts.filter(receipt => receipt.deployment.state === 'failed'))]
        .filter(id => id !== undefined));
    const receiptsById = new Map(input.receipts.map(receipt => [receipt.deployment.id, receipt]));
    const servingRequestedAtMs = input.link.activeDeploymentId === undefined ? undefined
        : receiptsById.get(input.link.activeDeploymentId)?.deployment.requestedAtMs;
    const missingImageCustody = [...protectedIds].filter(id => {
        const receipt = receiptsById.get(id);
        // Deploys of one Environment run one after another. Once a later one serves, a deploy whose
        // outcome stayed unknown builds nothing any more; what it left stays, but it must not stop
        // image cleanup for good.
        if (receipt?.deployment.state === 'outcome_unknown' && servingRequestedAtMs !== undefined
            && receipt.deployment.requestedAtMs < servingRequestedAtMs) return false;
        // A running/unknown build can still hold its initial reviewed images;
        // only settlement makes the operation's published image vector final.
        return !receipt || !isDeploymentSettledV1(receipt.deployment.state) || !receipt.content.images.length;
    });
    const imageProtection: OwnServerDeploymentImageProtection = missingImageCustody.length
        ? { status: 'unavailable', deploymentIds: missingImageCustody }
        : { status: 'complete', images: input.receipts.filter(receipt => protectedIds.has(receipt.deployment.id))
            .flatMap(receipt => receipt.content.images.map(image => ({ deploymentId: receipt.deployment.id, image,
                ...resolveNativeComposeDeploymentImageReferences({ environmentInstanceId,
                    deploymentId: receipt.deployment.id, image }),
            }))) };
    const expired = input.receipts.filter(receipt => !protectedIds.has(receipt.deployment.id)
        && isDeploymentSettledV1(receipt.deployment.state));
    const expiredImages: readonly OwnServerDeploymentImageReference[] = expired
        .flatMap(receipt => receipt.content.images.map(image => ({ deploymentId: receipt.deployment.id, image,
            ...resolveNativeComposeDeploymentImageReferences({ environmentInstanceId,
                deploymentId: receipt.deployment.id, image }),
        })));
    const archiveKey = ({ holder }: OwnServerDeploymentImageArchiveV1) =>
        JSON.stringify([holder.serverId, holder.machineId, holder.installationId, filesystemPathComparisonKey(holder.path,
            isFilesystemPathAbsolute(holder.path, 'win32') && !isFilesystemPathAbsolute(holder.path, 'linux') ? 'win32' : 'linux')]);
    const protectedArchives = new Set(input.receipts.filter(receipt => protectedIds.has(receipt.deployment.id))
        .flatMap(receipt => (receipt.content.ownServer?.imageArchives ?? []).map(archiveKey)));
    // Exact archive custody is independent of shared Docker image aliases. An archive that a
    // deployment in another live Environment still descends from stays its restore original.
    const live = input.liveReferences?.complete ? input.liveReferences.ids : null;
    const expiredArchives = live && [...protectedIds].every(id => receiptsById.has(id))
        ? expired.filter(receipt => !live.has(receipt.deployment.id)
                && (input.liveReferences?.coveredIds?.has(receipt.deployment.id) ?? true))
            .flatMap(receipt => receipt.content.ownServer?.imageArchives ?? [])
            .filter(archive => {
                if (protectedArchives.has(archiveKey(archive))) return false;
                try {
                    const origin = readOwnServerImageArchiveOriginHint(archive).deploymentId;
                    return !protectedIds.has(origin) && !live.has(origin)
                        && (input.liveReferences?.coveredIds?.has(origin) ?? true);
                }
                catch { return true; } // Let the native retirement owner report malformed custody.
            })
        : [];
    return { imageProtection, expiredImages, expiredArchives, expiredDeploymentIds: expired.map(receipt => receipt.deployment.id),
        protectedIds, investigatedIds,
        retainedPreviousDeploymentIds: previous.map(receipt => receipt.id),
        expiredSources: input.receipts.flatMap(receipt => receipt.content.ownServer?.sources ?? [])
        .filter(source => source.role === 'build' ? !unsettledIds.has(source.deploymentId) : !protectedIds.has(source.deploymentId)),
        expiredLogs: input.receipts.filter(receipt => !protectedIds.has(receipt.deployment.id) && !investigatedIds.has(receipt.deployment.id))
            .flatMap(receipt => (receipt.content.ownServer?.stageLogs ?? []).map(log => ({ deploymentId: receipt.deployment.id, log }))) };
}

/** Environment Delete, after its containers are proved gone: nothing of the removed Environment serves
 * or stays retained, so every ended origin's holder archives expire, a deploy with an unknown outcome
 * included, except work still under way with the references its header names and origins a live
 * Environment still references (the same Home fact retention reads).
 * Without a complete live-reference set nothing is retired. Header facts only. */
export function projectOwnServerEnvironmentRemovalArchiveOrigins(input: Readonly<{
    headers: readonly DeploymentReceiptHeaderV1[]; teardownDeploymentId: string;
    liveReferences: DeploymentLiveReferencesForHost;
}>): readonly string[] {
    if (!input.liveReferences.complete) return [];
    const protectedIds = new Set(input.liveReferences.ids);
    const hasEnded = ({ state }: DeploymentReceiptHeaderV1) => isDeploymentSettledV1(state) || state === 'outcome_unknown';
    for (const header of input.headers) {
        if (header.id === input.teardownDeploymentId || hasEnded(header)) continue;
        for (const id of [header.id, header.predecessorDeploymentId, header.rollbackOfDeploymentId, header.promotedFromDeploymentId]) {
            if (id) protectedIds.add(id);
        }
    }
    return input.headers.filter(header => header.operation !== 'teardown' && hasEnded(header)
        && !protectedIds.has(header.id)).map(header => header.id);
}

async function pruneEmptySourceDirectory(path: string, nativeBindSources: readonly string[], assertRoot: () => Promise<void>) {
    if (nativeBindSources.some(mount => within(mount, path) || within(path, mount))) return;
    try {
        await assertRoot();
        if (await realpath(path) === path && (await lstat(path)).isDirectory()) await rmdir(path);
    } catch (error) {
        if (absent(error) || error !== null && typeof error === 'object' && 'code' in error
            && (error.code === 'ENOTEMPTY' || error.code === 'EEXIST')) return;
        throw error;
    }
}

/** Delete uses the same non-recursive directory removal as release retention.
 * Files, symlinks and runtime data carved out by bind mounts keep their tree. */
export async function retireEmptyOwnServerDeploymentEnvironment(input: Readonly<{
    deploymentRoot: string; environmentInstanceId: string; assertCurrent(): Promise<void>;
    readBindSources(): Promise<readonly string[]>;
}>): Promise<void> {
    try {
        const path = join(await realpath(input.deploymentRoot), input.environmentInstanceId);
        if (!(await lstat(path)).isDirectory()) return;
        const nativeBindSources = await input.readBindSources();
        const progressPath = retentionProgressPath(path);
        if (!nativeBindSources.some(mount => within(mount, progressPath) || within(progressPath, mount))) {
            try {
                const expectedIdentity = await readStoragePathIdentity(progressPath);
                if (expectedIdentity.kind === 'file' && await readRetentionProgress(progressPath)) {
                    await removeStoragePath(progressPath, { allowedRoot: path, expectedIdentity, beforeEffect: input.assertCurrent });
                }
            } catch (error) { if (!absent(error)) throw error; }
        }
        const prune = async (directory: string): Promise<void> => {
            if (nativeBindSources.some(mount => within(mount, directory))) return;
            if (await realpath(directory) !== directory) return;
            for (const entry of await readdir(directory, { withFileTypes: true })) {
                if (entry.isDirectory()) await prune(join(directory, entry.name));
            }
            await pruneEmptySourceDirectory(directory, nativeBindSources, input.assertCurrent);
        };
        await prune(path);
    } catch (error) {
        if (!absent(error)) throw error;
    }
}

async function pruneOperationLog(input: Readonly<{ physicalRoot: string; log: OwnServerStageLogProvenance;
    nativeBindSources: readonly string[]; assertRoot(): Promise<void> }>): Promise<'removed' | 'kept' | 'absent'> {
    const selected = join(input.physicalRoot, input.log.relativePath);
    if (input.nativeBindSources.some(mount => within(mount, selected) || within(selected, mount))) return 'kept';
    try {
        const owned = async () => await realpath(dirname(selected)) === dirname(selected)
            && (await lstat(selected)).isFile();
        if (!await owned()) return 'kept';
        const identity = await readStoragePathIdentity(selected);
        await removeStoragePath(selected, { allowedRoot: input.physicalRoot, expectedIdentity: identity, async beforeEffect() {
            await input.assertRoot();
            if (!await owned()) refuse('changed_since_review');
        } });
        await pruneEmptySourceDirectory(dirname(selected), input.nativeBindSources, input.assertRoot);
        return 'removed';
    } catch (error) {
        if (absent(error)) return 'absent';
        if (error !== null && typeof error === 'object' && 'code' in error && error.code === 'changed_since_review') return 'kept';
        throw error;
    }
}

/** Retire unchanged manifest leaves and empty manifest directories without
 * removing mount subtrees, shared data or manifest-external files. */
export async function pruneOwnServerDeploymentSource(input: Readonly<{
    deploymentRoot: string; environmentInstanceId: string; source: OwnServerDeploymentSourceV1;
    nativeBindSources: readonly string[]; assertCurrent(): Promise<void>;
    operationLog?: OwnServerStageLogProvenance; signal?: AbortSignal;
}>): Promise<Readonly<{ removed: readonly string[]; kept: readonly string[] }>> {
    const { source } = input;
    const placement = { deploymentRoot: input.deploymentRoot, environmentInstanceId: input.environmentInstanceId,
        deploymentId: source.deploymentId, ...(source.role === 'build' ? { materializationRole: 'build' as const } : {}),
        ...(source.restorationForDeploymentId ? { restorationForDeploymentId: source.restorationForDeploymentId } : {}) };
    const path = resolveDeploymentSourcePathForHost(placement);
    try { await lstat(path); } catch (error) { if (absent(error)) return { removed: [], kept: [] }; throw error; }
    const physical = resolveDeploymentSourcePathForHost({ ...placement, deploymentRoot: await realpath(input.deploymentRoot) });
    input.signal?.throwIfAborted();
    await input.assertCurrent();
    const admittedRoot = await readWorkspaceSyncRootObjectIdentity(physical);
    if (await realpath(path) !== physical || await computeWorkspaceSyncRootFingerprint(physical) !== source.rootFingerprint)
        refuse('deployment_source_unavailable');
    const assertLocalRoot = async () => {
        input.signal?.throwIfAborted();
        if (await realpath(path) !== physical
            || !workspaceSyncRootObjectIdentitiesEqual(admittedRoot, await readWorkspaceSyncRootObjectIdentity(physical)))
            refuse('deployment_source_unavailable');
    };
    const unchanged = await createDeploymentManifestInputReader({ rootPath: physical, manifest: source.manifestEntries, followSourceSymlinks: false });
    const removed: string[] = [], kept: string[] = [], directories: string[] = [];
    const leaves: Array<{ relativePath: string; selected: string }> = [];
    for (const entry of source.manifestEntries) {
        input.signal?.throwIfAborted();
        const selected = resolveContainedWorkspaceMaterializationPath({ workspaceRoot: physical, candidatePath: entry.relativePath,
            errorMessage: 'Deployment source entry escaped its owner' });
        if (entry.kind === 'directory') {
            directories.push(selected);
            continue;
        }
        leaves.push({ relativePath: entry.relativePath, selected });
    }
    const leafOutcomes = await mapWithConcurrency(leaves, 16, async ({ relativePath, selected }) => {
        input.signal?.throwIfAborted();
        if (input.nativeBindSources.some(mount => within(mount, selected) || within(selected, mount))) {
            return { outcome: 'kept' as const, relativePath };
        }
        try {
            // Changed ancestors cannot redirect an admitted entry, even to a
            // different unchanged file within the same source root.
            const unchangedLeaf = async () => await realpath(dirname(selected)) === dirname(selected) && await unchanged(selected);
            if (await realpath(dirname(selected)) !== dirname(selected)) return { outcome: 'kept' as const, relativePath };
            const identity = await readStoragePathIdentity(selected);
            if (identity.kind !== 'file' && identity.kind !== 'symlink') return { outcome: 'kept' as const, relativePath };
            await removeStoragePath(selected, { allowedRoot: physical, expectedIdentity: identity, async beforeEffect() {
                await assertLocalRoot();
                // In-place edits retain the inode. Verify the manifest bytes
                // once, at the effect boundary after selecting that inode.
                if (!await unchangedLeaf()) refuse('changed_since_review');
                input.signal?.throwIfAborted();
            } });
            return { outcome: 'removed' as const, relativePath };
        } catch (error) {
            if (absent(error)) return { outcome: 'absent' as const, relativePath };
            if (error !== null && typeof error === 'object' && 'code' in error && error.code === 'changed_since_review') {
                return { outcome: 'kept' as const, relativePath };
            }
            throw error;
        }
    }, { signal: input.signal });
    for (const entry of leafOutcomes) {
        if (entry.outcome === 'removed') removed.push(entry.relativePath);
        else if (entry.outcome === 'kept') kept.push(entry.relativePath);
    }
    const log = input.operationLog;
    if (log && source.role === 'runtime' && !source.restorationForDeploymentId
        && log.machineId === source.machineId && log.installationId === source.installationId) {
        const result = await pruneOperationLog({ physicalRoot: physical, log, nativeBindSources: input.nativeBindSources, assertRoot: assertLocalRoot });
        if (result === 'removed') removed.push(log.relativePath);
        if (result === 'kept') kept.push(log.relativePath);
    }
    for (const directory of directories.sort((a, b) => b.length - a.length)) {
        await pruneEmptySourceDirectory(directory, input.nativeBindSources, assertLocalRoot);
    }
    await pruneEmptySourceDirectory(physical, input.nativeBindSources, assertLocalRoot);
    return { removed, kept };
}

const retentionProgressSchema = z.strictObject({
    v: z.literal(1),
    installationId: z.string(),
    lineage: z.array(z.string()),
    retainPrevious: z.number().int().nonnegative(),
    throughRequestedAtMs: z.number().int().nonnegative(),
    outstanding: z.array(z.strictObject({ id: z.string(), requestedAtMs: z.number().int().nonnegative() })),
});
type RetentionProgress = z.infer<typeof retentionProgressSchema>;

async function readRetentionProgress(path: string): Promise<RetentionProgress | undefined> {
    try {
        return retentionProgressSchema.safeParse(JSON.parse(await readProtectedLocalStateFile(path))).data;
    } catch (error) {
        if (absent(error) || error instanceof SyntaxError) return undefined;
        throw error;
    }
}

/** Terminal cleanup is a finite continuation of the original accepted deploy,
 * with no source materialization, secret delivery or stage publication. */
export function createOwnServerSourceRetention(host: OwnServerDeploymentTargetHostInput) {
    const read = async (input: OwnServerDeploymentRetentionRequest) => {
        const { request } = input;
        const [environment, receipt] = input.settled
            ? [input.settled.environment, input.settled.receipt]
            : await Promise.all([
                host.readEnvironment({ environmentId: request.input.environmentId, context: request.context }),
                host.readReceipt({ environmentId: request.input.environmentId, deploymentId: request.receipt.deploymentId, context: request.context }),
            ]);
        const link = environment.targetLinks.find(value => value.targetLink.id === request.input.targetLinkId)?.targetLink;
        if (!link || link.activeDeploymentId !== input.activeDeploymentId) refuse('deployment_conflict');
        return { environment, receipt, link };
    };
    return { async retain(input: OwnServerDeploymentRetentionRequest) {
        if (input.machineId !== host.machineId || !host.runtime.acquireRetention || !host.readBuildHistory || !host.readRetentionHeaders) return refuse('unsupported_action');
        const snapshot = await read(input);
        const { deploymentRoot, environmentInstanceId, homeServerIdentityId, projectName } = await resolveOwnServerDeploymentIdentityForHost({
            happierHomeDir: configuration.happyHomeDir, serverId: host.serverId, environmentId: snapshot.environment.environment.id });
        const recheck = async () => {
            const current = await host.readRetentionHeaders!({ environmentId: input.request.input.environmentId,
                deploymentId: input.request.receipt.deploymentId, targetLinkId: input.request.input.targetLinkId, context: input.request.context });
            if (current.link.activeDeploymentId !== input.activeDeploymentId) refuse('deployment_conflict');
        };
        const environmentId = snapshot.environment.environment.id;
        const lineage = getDeploymentTargetLinkLineageV1(snapshot.link, snapshot.environment.targetLinks.map(value => value.targetLink));
        const retainPrevious = requireOpenedDeploymentEnvironmentForHost(snapshot.environment).content.retainPreviousDeployments;
        const historyRequest = { environmentId, targetLinkId: snapshot.link.id, environment: snapshot.environment, context: input.request.context };
        const installedLineage = [...lineage].sort();
        const progressPath = retentionProgressPath(join(deploymentRoot, environmentInstanceId));
        const requestedAtMs = snapshot.receipt.deployment.requestedAtMs;
        const uniform = readDeploymentUniformTargetLinkRevisionV1({ deploymentId: input.activeDeploymentId,
            targetLink: snapshot.link, content: snapshot.receipt.content });
        const previous = uniform ? await readRetentionProgress(progressPath) : undefined;
        const progress = previous?.installationId === input.installationId && previous.retainPrevious === retainPrevious
            && previous.lineage.length === installedLineage.length && previous.lineage.every((id, index) => id === installedLineage[index])
            && previous.throughRequestedAtMs <= requestedAtMs ? previous : undefined;
        const historyById = new Map<string, DeploymentReceiptDetailV1>([[snapshot.receipt.deployment.id, snapshot.receipt]]);
        const liveReferences = createDeploymentLiveReferencesForHost();
        const collectRange = async (
            requestedAt?: Parameters<NonNullable<typeof host.readBuildHistory>>[0]['requestedAt'],
            requestedIds?: ReadonlySet<string>,
            skipIds?: ReadonlySet<string>,
        ) => {
            const live = createDeploymentLiveReferencesForHost();
            const seen = new Set<string>();
            const receipts: DeploymentReceiptDetailV1[] = [];
            for await (const receipt of host.readBuildHistory!({ ...historyRequest, requestedAt, liveReferences: live,
                skip: header => header.environmentId !== environmentId || !lineage.has(header.targetLinkId)
                    || header.operation === 'teardown' || historyById.has(header.id) || skipIds?.has(header.id) === true || seen.has(header.id)
                    || (requestedIds !== undefined && !requestedIds.has(header.id)) })) {
                if (receipt.deployment.environmentId === environmentId && lineage.has(receipt.deployment.targetLinkId)) {
                    seen.add(receipt.deployment.id);
                    receipts.push(receipt);
                }
            }
            return { receipts, live };
        };
        const applyRange = ({ receipts, live }: Awaited<ReturnType<typeof collectRange>>) => {
            for (const receipt of receipts) historyById.set(receipt.deployment.id, receipt);
            for (const id of live.ids) liveReferences.ids.add(id);
            for (const id of live.coveredIds ?? []) liveReferences.coveredIds?.add(id);
            return live.complete;
        };
        // The local record names cleanup obligations. Protection and deletion still require current Home evidence.
        liveReferences.complete = applyRange(await collectRange(progress && { requestedAtFromMs: progress.throughRequestedAtMs }));
        if (progress) {
            const pendingByTime = new Map<number, Set<string>>();
            for (const item of progress.outstanding) {
                if (item.requestedAtMs >= progress.throughRequestedAtMs) continue;
                const ids = pendingByTime.get(item.requestedAtMs) ?? new Set<string>();
                ids.add(item.id);
                pendingByTime.set(item.requestedAtMs, ids);
            }
            const pendingRanges = await mapWithConcurrency(
                [...pendingByTime],
                4,
                ([ms, ids]) => collectRange({ requestedAtFromMs: ms, requestedAtToMs: ms + 1 }, ids),
                { signal: input.request.context.signal },
            );
            for (const range of pendingRanges) {
                if (!applyRange(range)) liveReferences.complete = false;
            }
        }
        const localArchive = (archive: OwnServerDeploymentImageArchiveV1) => {
            if (archive.holder.serverId !== homeServerIdentityId || archive.holder.machineId !== input.machineId
                || archive.holder.installationId !== input.installationId) return false;
            try { return readOwnServerImageArchiveOriginHint(archive).environmentId === environmentId; }
            catch { return true; } // The native retirement owner reports malformed local custody.
        };
        // Restoration can record an archive under an older release's origin. Ask Home about
        // that exact origin before allowing the bounded range to supply negative evidence.
        if (progress && liveReferences.complete) {
            const uncoveredOrigins = new Set<string>();
            for (const { content } of historyById.values()) {
                for (const archive of content.ownServer?.imageArchives ?? []) {
                    if (!localArchive(archive)) continue;
                    try {
                        const { deploymentId } = readOwnServerImageArchiveOriginHint(archive);
                        if (!liveReferences.coveredIds?.has(deploymentId)) uncoveredOrigins.add(deploymentId);
                    } catch { /* malformed custody is handled during retirement */ }
                }
            }
            const originRanges = await mapWithConcurrency(
                [...uncoveredOrigins],
                4,
                async deploymentId => {
                    const origin = await host.readReceipt({ ...historyRequest, deploymentId });
                    const ms = origin.deployment.requestedAtMs;
                    const range = await collectRange(
                        { requestedAtFromMs: ms, requestedAtToMs: ms + 1 },
                        new Set([deploymentId]),
                        new Set([origin.deployment.id]),
                    );
                    return { origin, range };
                },
                { signal: input.request.context.signal },
            );
            for (const { origin, range } of originRanges) {
                historyById.set(origin.deployment.id, origin);
                if (!applyRange(range)) liveReferences.complete = false;
            }
        }
        const history = [...historyById.values()];
        const expired = projectOwnServerDeploymentRetention({ ...snapshot, serverId: homeServerIdentityId, receipts: history, liveReferences });
        const sources = expired.expiredSources
            .filter(source => source.machineId === input.machineId && source.installationId === input.installationId);
        const logs = expired.expiredLogs.filter(({ log }) => log.machineId === input.machineId && log.installationId === input.installationId);
        const archives = expired.expiredArchives.filter(localArchive);
        const retiredProjects = new Map(expired.expiredDeploymentIds.map(id => [resolveNativeComposeCandidateProjectName(projectName, id), id]));
        const retiredImageReferences = new Set(expired.expiredImages.flatMap(({ ownedTag, activationRef }) => [ownedTag, activationRef]));
        if (expired.imageProtection.status === 'complete') {
            for (const { ownedTag, activationRef } of expired.imageProtection.images) {
                retiredImageReferences.delete(ownedTag);
                retiredImageReferences.delete(activationRef);
            }
        } else retiredImageReferences.clear();
        const warnings = new Set<DeploymentNativeCleanupWarningV1['code']>();
        const expiredIds = new Set(expired.expiredDeploymentIds);
        const unsettledArtifacts = new Set(history.filter(({ deployment }) => !isDeploymentSettledV1(deployment.state))
            .map(({ deployment }) => deployment.contentArtifactId));
        const localInstallation = { serverId: homeServerIdentityId, machineId: input.machineId, installationId: input.installationId };
        const folderSnapshots = history.flatMap(({ deployment, content }) => {
            if (content.platform || unsettledArtifacts.has(deployment.contentArtifactId)
                || !(uniform && deployment.id === snapshot.receipt.deployment.id || expiredIds.has(deployment.id))) return [];
            const { folderSnapshot, servingFolderSnapshot } = content;
            const keepHolderArchive = !expiredIds.has(deployment.id) && folderSnapshot
                && isDeploymentFolderSnapshotHolder(folderSnapshot, localInstallation)
                && !findOwnServerRetainedFolderSource(content, localInstallation);
            const digests = new Set([folderSnapshot?.sha256, servingFolderSnapshot?.sha256]
                .filter((digest): digest is string => digest !== undefined && (!keepHolderArchive || digest !== folderSnapshot.sha256)));
            return [...digests].map(sha256 => ({ artifactId: deployment.contentArtifactId, sha256 }));
        });
        if (folderSnapshots.length) {
            await settleDeploymentCleanup('folder_snapshot_retention', async () => {
                await mapWithConcurrency(folderSnapshots, 4, async ({ artifactId, sha256 }) => {
                    try {
                        await runtimeFolderSnapshotDisposal(artifactId, sha256);
                    } catch (error) { if (!absent(error)) throw error; }
                }, { signal: input.request.context.signal });
            }, 'deployment.own_server.runtime.cleanup');
        }
        async function runtimeFolderSnapshotDisposal(artifactId: string, sha256: string) {
            const dispose = await captureOwnServerImageArchiveDisposal({ deploymentRoot, environmentInstanceId,
                deploymentId: artifactId, candidateFolder: true }, sha256, recheck);
            await dispose();
        }
        if (sources.length || logs.length || archives.length || retiredProjects.size || retiredImageReferences.size) {
            const runtime = await host.runtime.acquireRetention(input, recheck);
            try {
                let resolvedDocker: Promise<Awaited<ReturnType<typeof runtime.exec.systemTools.resolve>>> | undefined;
                const resolveDocker = () => (resolvedDocker ??= runtime.exec.systemTools.resolve({
                    toolId: 'docker', purpose: 'deployment-source-retention', cwd: runtime.deploymentRoot,
                }));
                const run = async (args: readonly string[]) => {
                    await runtime.assertCurrent();
                    const tool = await resolveDocker();
                    const launch = await authorizePluginExecLaunchForHost(runtime.exec, { executable: tool.executable, args, cwd: runtime.deploymentRoot }, { agentIsolation: null });
                    try {
                        await launch.recheckInputs?.();
                        return await runtime.nativeIo.run({ command: launch.command, args: launch.args, cwd: runtime.deploymentRoot, env: launch.env,
                            ...(input.request.context.signal ? { signal: input.request.context.signal } : {}) });
                    } finally { await launch.release(); }
                };
                const tool = await resolveDocker();
                const launch = await authorizePluginExecLaunchForHost(runtime.exec, { executable: tool.executable, args: [], cwd: runtime.deploymentRoot }, { agentIsolation: null });
                let engine;
                try {
                    await launch.recheckInputs?.();
                    engine = await readNativeComposeEngine({ io: runtime.nativeIo, command: launch.command, prefix: launch.args,
                        cwd: runtime.deploymentRoot, env: launch.env, ...(input.request.context.signal ? { signal: input.request.context.signal } : {}) });
                } finally { await launch.release(); }
                await machineNativeEffectAdmission.run({ operation: { operationId: snapshot.receipt.deployment.actionOperationId,
                    kind: input.request.actionId, ...(input.request.context.signal ? { signal: input.request.context.signal } : {}) },
                    keys: [{ kind: 'dockerEngine', dockerEndpoint: engine.id }], settleNative: runtime.settleNative }, async () => {
                    let networkWarning: string | null = null;
                    const keptDeploymentIds = new Set<string>();
                    if (retiredProjects.size) {
                        const projects = new Set(retiredProjects.keys());
                        const containerWarning = await removeNativeComposeStoppedDeploymentContainers({ projects, run });
                        if (containerWarning) warnings.add(containerWarning);
                        const removal = await removeUnusedNativeComposeNetworks({ projects: [...projects], run });
                        networkWarning = removal.warning;
                        if (networkWarning) logger.warnLocalFile('[Deployment] Retired release network cleanup incomplete', { reason: networkWarning });
                        for (const [project, deploymentId] of retiredProjects) {
                            if (removal.heldProjects.has(project)) keptDeploymentIds.add(deploymentId);
                        }
                    }
                    if (retiredImageReferences.size) {
                        const present = await readNativeComposeDeploymentImageReferences(environmentInstanceId, run);
                        const imageWarning = present === null ? 'image_observation_unavailable'
                            : await removeNativeComposeDeploymentImageReferences(present.filter(reference => retiredImageReferences.has(reference)), run);
                        if (imageWarning) warnings.add(imageWarning);
                    }
                    await mapWithConcurrency(archives, 4, async archive => {
                        try {
                            await retireOwnServerImageArchiveForHost({ archive, deploymentRoot: runtime.deploymentRoot,
                                environmentInstanceId, environmentId: snapshot.environment.environment.id, assertCurrent: runtime.assertCurrent });
                        } catch (error) {
                            if (!absent(error)) warnings.add('image_archive_removal_failed');
                        }
                    }, { signal: input.request.context.signal });
                    const containers = createNativeComposeIncumbentBindReader({ projectName: '', run });
                    const nativeBindSources = sources.length || logs.length ? await containers.bindSources() : [];
                    // A container still running from an older release needs that release's source to be followed after a restart.
                    // Compose projects started outside this deployment root say nothing about its releases.
                    const releasesRoot = await realpath(runtime.deploymentRoot);
                    const sourcesInUse = sources.length ? [...nativeBindSources, ...(await containers.startDirectories())
                        .filter(directory => directory !== releasesRoot && within(releasesRoot, directory))] : [];
                    const keptSources = new Set<OwnServerDeploymentSourceV1>();
                    const sourceResults = await mapWithConcurrency(sources, 4, async source => {
                        const result = await pruneOwnServerDeploymentSource({ deploymentRoot: runtime.deploymentRoot,
                            environmentInstanceId, source, nativeBindSources: sourcesInUse,
                            assertCurrent: runtime.assertCurrent, signal: input.request.context.signal });
                        return { source, keptCount: result.kept.length };
                    }, { signal: input.request.context.signal });
                    for (const { source, keptCount } of sourceResults) {
                        if (keptCount) {
                            keptSources.add(source);
                            logger.infoFile('[Deployment] Runtime data was kept during source retention', {
                                code: 'deployment_source_data_kept', entries: keptCount, remedy: 'use_named_volume' });
                        }
                    }
                    const logResults = await mapWithConcurrency(logs, 4, async ({ deploymentId, log }) => {
                        const placement = { deploymentRoot: runtime.deploymentRoot, environmentInstanceId, deploymentId };
                        try {
                            const physicalRoot = await resolveRetainedDeploymentStageLogRootForHost(placement);
                            const assertRoot = async () => {
                                input.request.context.signal?.throwIfAborted();
                                await runtime.assertCurrent();
                                if (await resolveRetainedDeploymentStageLogRootForHost(placement) !== physicalRoot) refuse('deployment_source_unavailable');
                            };
                            const result = await pruneOperationLog({ physicalRoot, log, nativeBindSources, assertRoot });
                            if (result === 'removed') await pruneEmptySourceDirectory(physicalRoot, nativeBindSources, runtime.assertCurrent);
                            return result === 'kept' ? deploymentId : null;
                        } catch (error) {
                            if (!absent(error)) throw error;
                            return null;
                        }
                    }, { signal: input.request.context.signal });
                    for (const deploymentId of logResults) {
                        if (deploymentId !== null) keptDeploymentIds.add(deploymentId);
                    }
                    if (uniform && !warnings.size && !networkWarning && liveReferences.complete) {
                        const retiredArchives = new Set(archives);
                        const pending = history.filter(({ deployment, content }) =>
                            expired.protectedIds.has(deployment.id) || expired.investigatedIds.has(deployment.id)
                            || keptDeploymentIds.has(deployment.id)
                            || (expired.imageProtection.status !== 'complete' && content.images.length > 0)
                            || content.ownServer?.imageArchives?.some(archive => localArchive(archive) && !retiredArchives.has(archive))
                            || content.ownServer?.sources?.some(source => keptSources.has(source)
                                || (source.machineId === input.machineId && source.installationId === input.installationId
                                    && source.role === 'runtime' && expired.protectedIds.has(source.deploymentId))));
                        await runtime.assertCurrent();
                        await writeProtectedLocalStateFileAtomic(progressPath, JSON.stringify({
                            v: 1, installationId: input.installationId, lineage: installedLineage, retainPrevious,
                            throughRequestedAtMs: requestedAtMs,
                            outstanding: pending.map(({ deployment: { id, requestedAtMs } }) => ({ id, requestedAtMs })),
                        } satisfies RetentionProgress));
                    }
                });
            } finally { await runtime.release(); }
        }
        return { ok: true as const, environmentId: snapshot.environment.environment.id, revision: snapshot.environment.environment.revision,
            deploymentId: snapshot.receipt.deployment.id, deploymentRevision: snapshot.receipt.deployment.revision, state: snapshot.receipt.deployment.state,
            ...(warnings.size ? { nativeCleanupWarnings: [...warnings].map(code => ({ machineId: input.machineId, code })) } : {}) };
    } };
}
