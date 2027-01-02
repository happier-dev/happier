import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { refuseDeploymentArtifactRead } from '@/deployments/deploymentFailure';
import type { ActionExecutorContext, DeploymentReceiptGetResultV1Schema } from '@happier-dev/protocol';
import { readDeploymentReceiptArtifactV1 } from '@happier-dev/deployment-protocol';
import { type DeploymentReceiptDetailV1, type DeploymentReceiptHeaderV1, type DeploymentOwnServerContentV1, DeploymentOwnServerContentStoredReadV1Schema, isDeploymentSettledV1, projectDeploymentCancellationConsequenceV1 } from '@happier-dev/deployments/contracts/v1';
import { type DeploymentArtifactDocumentV1 } from '@happier-dev/deployments';
import { decodeDeploymentReceiptHistoryPageV1, hasDeploymentReceiptContentV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import type { OwnServerDeploymentReceipt } from './targets/ownServer/ownServerDeploymentTarget';
import { deploymentArtifactReadFailureV1 } from '@happier-dev/protocol/deployments/deploymentArtifactContentReferenceV1';

/** Home's live-reference fact for archive retirement, collected across every history page.
 * `complete` becomes true only after the last page when every page carried it; a reader that
 * never fills it leaves it false, and then nothing may be retired. */
export type DeploymentLiveReferencesForHost = { readonly ids: Set<string>; complete: boolean; readonly coveredIds?: Set<string> };
export function createDeploymentLiveReferencesForHost(): DeploymentLiveReferencesForHost {
    return { ids: new Set(), complete: false, coveredIds: new Set() };
}

type ReceiptHistoryPages = Readonly<{
    environmentId: string;
    lineage?: ReadonlySet<string>;
    liveReferences?: DeploymentLiveReferencesForHost;
    readPage(cursor?: string): Promise<unknown>;
}>;

async function* readDeploymentReceiptHistoryPagesForHost(input: ReceiptHistoryPages) {
    const { lineage } = input;
    let cursor: string | undefined;
    let liveReferencesOnEveryPage = true;
    for (;;) {
        const page = decodeDeploymentReceiptHistoryPageV1(await input.readPage(cursor), input.environmentId);
        if (!page.ok) throw createActionExecuteFailureError({ ok: false, errorCode: page.error, error: page.error });
        if (input.liveReferences) {
            if (page.liveReferencedDeploymentIds === undefined) liveReferencesOnEveryPage = false;
            else {
                for (const id of page.liveReferencedDeploymentIds) input.liveReferences.ids.add(id);
                for (const deployment of page.items) input.liveReferences.coveredIds?.add(deployment.id);
            }
            if (!page.nextCursor) input.liveReferences.complete = liveReferencesOnEveryPage;
        }
        yield lineage ? page.items.filter(deployment => lineage.has(deployment.targetLinkId)) : page.items;
        if (!page.nextCursor) return;
        cursor = page.nextCursor;
    }
}

export async function* readDeploymentReceiptHistoryHeadersForHost(input: ReceiptHistoryPages) {
    for await (const page of readDeploymentReceiptHistoryPagesForHost(input)) yield* page;
}

export type ReceiptHistoryStopOptions = Readonly<{
    /** Skip headers that the caller does not need opened or yielded. */
    skip?(header: DeploymentReceiptHeaderV1): boolean;
    /** Stop history iteration before opening or yielding this header. */
    stopBefore?(header: DeploymentReceiptHeaderV1): boolean;
    /** Stop history iteration after opening and yielding this header. */
    stopAfter?(header: DeploymentReceiptHeaderV1): boolean;
    /** Bound how many settled receipts on a page are decrypted per batch for early-break callers. */
    settledBatchSize?: number;
}>;

/** Settled headers are immutable; live receipts and conflicted headers reopen
 * through the canonical exact current reader. */
export async function* readOwnServerDeploymentReceiptHistoryForHost(input: ReceiptHistoryPages & ReceiptHistoryStopOptions & Readonly<{
    readCurrent(deploymentId: string): Promise<DeploymentReceiptDetailV1>;
    open(deployment: DeploymentReceiptHeaderV1): Promise<DeploymentReceiptDetailV1>;
    openSettledPage?(deployments: readonly DeploymentReceiptHeaderV1[]): Promise<readonly PromiseSettledResult<DeploymentReceiptDetailV1>[]>;
}>): AsyncGenerator<OwnServerDeploymentReceipt> {
    const batchSize = input.settledBatchSize !== undefined && input.settledBatchSize > 0
        ? Math.floor(input.settledBatchSize) : undefined;
    for await (const page of readDeploymentReceiptHistoryPagesForHost(input)) {
        const selected: DeploymentReceiptHeaderV1[] = [];
        let stopped = false;
        for (const deployment of page) {
            if (input.stopBefore?.(deployment)) { stopped = true; break; }
            if (input.skip?.(deployment)) {
                if (input.stopAfter?.(deployment)) { stopped = true; break; }
                continue;
            }
            if (hasDeploymentReceiptContentV1(deployment)) selected.push(deployment);
            if (input.stopAfter?.(deployment)) { stopped = true; break; }
        }
        const settled = selected.filter(deployment => deployment.operation !== 'teardown' && isDeploymentSettledV1(deployment.state));
        let opened: readonly PromiseSettledResult<DeploymentReceiptDetailV1>[] | undefined;
        let settledBatchStart = 0;
        let settledIndex = 0;
        const readSettled = async (index: number): Promise<PromiseSettledResult<DeploymentReceiptDetailV1> | undefined> => {
            if (!input.openSettledPage) return undefined;
            if (!opened || index >= settledBatchStart + opened.length) {
                settledBatchStart = index;
                const slice = batchSize ? settled.slice(index, index + batchSize) : settled.slice(index);
                opened = slice.length ? await input.openSettledPage(slice) : [];
            }
            return opened[index - settledBatchStart];
        };
        for (const deployment of selected) {
            let receipt: DeploymentReceiptDetailV1;
            if (deployment.operation === 'teardown' || !isDeploymentSettledV1(deployment.state)) {
                receipt = await input.readCurrent(deployment.id);
            } else {
                try {
                    const retained = await readSettled(settledIndex++);
                    if (retained?.status === 'rejected') throw retained.reason;
                    receipt = retained ? retained.value : await input.open(deployment);
                } catch (error) {
                    if (!(error instanceof Error) || !('code' in error) || error.code !== 'deployment_conflict') throw error;
                    receipt = await input.readCurrent(deployment.id);
                }
            }
            const content: DeploymentOwnServerContentV1 = receipt.content.platform === undefined
                ? receipt.content : DeploymentOwnServerContentStoredReadV1Schema.parse(receipt.content);
            yield { ...receipt, content };
        }
        if (stopped) return;
    }
}

/**
 * Unsettled receipts are only `queued`/`running` (at most one per Environment via `inProgressOnly: true`)
 * plus `outcome_unknown` (`state: 'outcome_unknown'`). Querying those two server-filtered slices in parallel
 * avoids paging lifetime settled history.
 */
export async function* readUnsettledOwnServerDeploymentReceiptHistoryForHost(
    input: Omit<Parameters<typeof readOwnServerDeploymentReceiptHistoryForHost>[0], 'readPage'> & Readonly<{
        readInProgressPage(): Promise<unknown>;
        readOutcomeUnknownPage(cursor?: string): Promise<unknown>;
    }>,
): AsyncGenerator<OwnServerDeploymentReceipt> {
    const collect = async (readPage: (cursor?: string) => Promise<unknown>) => {
        const items: OwnServerDeploymentReceipt[] = [];
        for await (const receipt of readOwnServerDeploymentReceiptHistoryForHost({ ...input, readPage })) {
            items.push(receipt);
        }
        return items;
    };
    const [inProgress, outcomeUnknown] = await Promise.all([
        collect(() => input.readInProgressPage()),
        collect(cursor => input.readOutcomeUnknownPage(cursor)),
    ]);
    const seen = new Set<string>();
    for (const receipt of [...inProgress, ...outcomeUnknown]) {
        if (seen.has(receipt.deployment.id)) continue;
        seen.add(receipt.deployment.id);
        yield receipt;
    }
}

/**
 * The deployment that is running now, or null. Undefined while another one is in progress. That is asked first, so one
 * that settles meanwhile is already the active one.
 */
export async function readRunningDeploymentForHost<Receipt>(host: Readonly<{
    readInProgress(): Promise<readonly unknown[]>;
    readActiveDeploymentId(): Promise<string | undefined>;
    readReceipt(deploymentId: string): Promise<Receipt>;
}>): Promise<Receipt | null | undefined> {
    if ((await host.readInProgress()).length > 0) return undefined;
    const deploymentId = await host.readActiveDeploymentId();
    return deploymentId ? host.readReceipt(deploymentId) : null;
}

/** One mode-correct private receipt opener for exact execution/history reads.
 * Storage and Artifact authorization remain with their existing caller. */
export async function openDeploymentReceiptForHost(deployment: DeploymentReceiptHeaderV1,
    context: ActionExecutorContext, host: Readonly<{
        open(artifactId: string, context: ActionExecutorContext): Promise<DeploymentArtifactDocumentV1 | null>;
        assertCurrent(context: ActionExecutorContext): Promise<void>;
    }>): Promise<DeploymentReceiptDetailV1> {
    if (!hasDeploymentReceiptContentV1(deployment)) return refuseDeploymentArtifactRead(deploymentArtifactReadFailureV1('missing'));
    const content = readDeploymentReceiptArtifactV1(deployment, await host.open(deployment.contentArtifactId, context));
    if (!content.ok) return refuseDeploymentArtifactRead(content);
    await host.assertCurrent(context);
    const receipt = { deployment, content: content.content };
    const cancellationConsequence = projectDeploymentCancellationConsequenceV1(receipt);
    return { ...receipt, ...(cancellationConsequence ? { cancellationConsequence } : {}) };
}

export async function openSettledDeploymentReceiptPageForHost(deployments: readonly DeploymentReceiptHeaderV1[],
    context: ActionExecutorContext, host: Readonly<{
        openMany(ids: readonly string[], context: ActionExecutorContext):
            Promise<readonly PromiseSettledResult<DeploymentArtifactDocumentV1 | null>[]>;
        assertCurrent(context: ActionExecutorContext): Promise<void>;
    }>) {
    const ids = [...new Set(deployments.filter(hasDeploymentReceiptContentV1).map(deployment => deployment.contentArtifactId))];
    const documents = await host.openMany(ids, context);
    const byId = new Map(ids.map((id, index) => [id, documents[index]]));
    return Promise.allSettled(deployments.map(deployment => openDeploymentReceiptForHost(deployment, context, {
        assertCurrent: host.assertCurrent,
        async open(id) {
            const result = byId.get(id);
            if (result?.status === 'rejected') throw result.reason;
            return result?.value ?? null;
        },
    })));
}

export async function readDeploymentReceiptForHost(
    request: Readonly<{ environmentId: string; deploymentId: string; context: ActionExecutorContext }>,
    host: Parameters<typeof openDeploymentReceiptForHost>[2] & Readonly<{
        readMetadata(request: Readonly<{ environmentId: string; deploymentId: string; context: ActionExecutorContext }>):
            Promise<Extract<import('zod/mini').infer<typeof DeploymentReceiptGetResultV1Schema>, { ok: true }>>;
    }>,
): Promise<DeploymentReceiptDetailV1> {
    let failedRead: Readonly<{ version: string; error: unknown }> | undefined;
    for (;;) {
        const { deployment } = await host.readMetadata(request);
        if (deployment.id !== request.deploymentId || deployment.environmentId !== request.environmentId) {
            throw createActionExecuteFailureError({ ok: false, errorCode: 'target_mismatch', error: 'target_mismatch' });
        }
        const version = `${deployment.contentArtifactId}/${deployment.contentHeaderVersion}/${deployment.contentBodyVersion}`;
        if (failedRead?.version === version) throw failedRead.error;
        try {
            return await openDeploymentReceiptForHost(deployment, request.context, host);
        } catch (error) {
            // A running deploy saves its steps: content saved between the two reads belongs to the next metadata.
            if (!(error instanceof Error) || !('code' in error) || error.code !== 'deployment_conflict') throw error;
            failedRead = { version, error };
        }
    }
}
