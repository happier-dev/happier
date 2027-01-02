import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, onTestFailed, vi } from 'vitest';
import { createActionExecutor} from '@happier-dev/protocol/actions/actionExecutor';
import { SESSION_INPUT_HANDOFF_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import type { ApprovalRequestV2 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { PluginProjectedActionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { PluginJsonValueV2Schema } from '@happier-dev/protocol/plugins/contributions/jsonSchema';
import { createActionOperationRunner } from '../../../../../cli/src/daemon/actionOperations/actionOperationRunner';
import { createActionOperationStore as createDaemonOperationStore } from '../../../../../cli/src/daemon/actionOperations/actionOperationStore';
import { dispatchPluginSurfaceAction } from './pluginSurfaceActionDispatch';
import { prepareReviewRoundV1 } from '@happier-dev/protocol/reviews/prepareReviewRoundV1';
import { ReviewStartInputSchema } from '@happier-dev/protocol/reviews/reviewStart';
import type { ScmComparison } from '@happier-dev/protocol/scm/comparison';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { ScmDiffSummaryResultListInputSchema } from '@happier-dev/protocol/scm';
import { type UsageAnalyticsQueryResponse } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { UsageExportInputSchema, UsageFileResultSchema } from '@happier-dev/protocol/usage/usageExport';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { PluginUiActionOperationHostReadResultV1Schema, PluginUiHostApiWireEnvelopeV1Schema, PluginUiJsonValueV1Schema, PluginUiResourceSubscriptionEventV1Schema, type PluginUiHostApiRequestEnvelopeV1, type PluginUiJsonObjectV1 } from '@happier-dev/protocol/plugins/ui';
import { useHappierReviewPublicationEvidence, useLivePluginResource, usePluginResource, type PluginUiResourceSnapshot } from '@happier-dev/plugin-ui/hostApi';
import { decodePluginUiManagedMachineInventory } from '@happier-dev/plugin-sdk/ui';
import type { PluginUiResourceEntry } from '@happier-dev/plugin-ui/advanced';
import { PluginHostApiProviderInternal } from '../../../../../../packages/plugin-ui/src/hostApi/context';
import { PluginUiProviderInternal } from '../../../../../../packages/plugin-ui/src/components/PluginUiProvider';
import { HappierReviewSummaryHost } from '../../../../../../packages/plugin-ui/src/components/ReviewSummaryHost';
import { Tabs } from '../../../../../../packages/plugin-ui/src/components/Tabs';
import * as machineRpcModule from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';
import { createServerScopedMachineRpcBoundaryMock } from '@/dev/testkit/mocks/serverScopedRpc';
import { createInMemoryReviewRecordPortV1 } from '../../../../../../packages/protocol/src/reviews/reviewArtifactV1.testkit';
import { createDeferred, createMachineFixture, flushHookEffects, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storageStore';
import { saveAccountSettings } from '@/sync/domains/state/accountSettingsPersistence';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { connectHostedWebActionClient } from '@/dev/testkit/connectHostedWebActionClient';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { createPluginSurfaceContextFixture } from '@/dev/testkit/fixtures/pluginSurfaceContextFixture';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createArtifactReadBatchHttpResponse, createPlainArtifactHttpFixture, projectArtifactBoundaryReadRow } from '@/dev/testkit/harness/artifactStoreBoundary';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { captureActiveServerAccountScopeLifetime, retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { decodeUsageQueryResource, getUsageQueryResourceStore, invalidateUsageQueryResources, readUiUsageQueryBatch } from '@/sync/api/account/usageQueryResource';
import { createCanonicalPluginReactNativeHostApiAdapter } from '@/components/plugins/reactNative/hostApi';
import { createPluginHostedWebHostApiBridgeHandler } from '@/components/plugins/hostApi/hostedWebAdapter';
import { createBoundPluginSurfaceController } from './boundPluginSurfaceController';
import { UsageAnalyticsQueryRequestSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import type { PluginUiHostReadReferenceV1 } from '@happier-dev/protocol/plugins/ui/client';
import { createDiscussionActionAdapter, createDiscussionClient } from '@/sync/api/discussions/discussionActions';
import { clearDiscussionRepositoryRegistryForTests, getDiscussionRepository } from '@/sync/ops/discussions/discussionRepositoryRegistry';
import { DiscussionDetailsResultV1Schema } from '@happier-dev/protocol/discussions/actions';
import { DiscussionDetailsResponseV1Schema } from '@happier-dev/protocol/discussions/api';
import { publishMountedDiscussionChanges } from '@/sync/domains/discussions/discussionChangeWatch';
import { ActionOperationSnapshotV1Schema } from '@happier-dev/protocol/actions/operations/v1';
import { actionOperationStore } from '@/sync/domains/actionOperations/actionOperationStore';
import { buildQualifiedPluginContributionKey, isPluginError } from '@happier-dev/plugin-sdk';
import { ManagedMachineV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { useManagedMachineInventory } from '@/components/settings/machines/managed/useManagedMachineInventory';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { sync } from '@/sync/sync';
import { buildReviewCommentFixture, storePlainReviewCommentFixture } from '@/dev/testkit/fixtures/reviewComments';
import { resetReviewRunCommentsForTests } from '@/sync/domains/reviews/comments/reviewRunComments';
import { readReviewDetail } from '@/sync/api/reviews/detail';

const reference = { hostRead: 'usage.query' as const, input: { queries: [{}] } };
const quotaReference = { hostRead: 'connectedServices.quota.get' as const, input: { source: { bindingKind: 'account' as const,
    ref: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'work' } } } };
const accounting = (input: number): UsageAnalyticsQueryResponse => ({ v: 1, totals: { eventCount: 1,
    tokens: { input, output: 5, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: input + 5 },
    cost: { reportedUsd: 1, estimatedUsd: 0, currency: 'USD' } } });
let home: Awaited<ReturnType<typeof serveAccountHomes>> | undefined;
const controllers: ReturnType<typeof createBoundPluginSurfaceController>[] = [];
afterEach(async () => {
    standardCleanup();
    for (const controller of controllers.splice(0)) controller.dispose();
    clearDiscussionRepositoryRegistryForTests();
    retireActiveServerAccountScopeLifetime(); await home?.dispose(); home = undefined;
    actionOperationStore.reset();
    resetReviewRunCommentsForTests();
});

async function mount(route: Parameters<typeof serveAccountHomes>[0]['route'], enabled: boolean | (() => boolean) = true,
    resource: PluginUiHostReadReferenceV1 = reference, serverIdentityId?: string, pluginId = 'acme.usage') {
    home = await serveAccountHomes({ homes: [{ key: 'a', serverUrl: 'https://mounted-usage.test', accountId: 'account-a',
        ...(serverIdentityId ? { serverIdentityId } : {}) }], route: async request => await route(request)
            ?? createEmptyAccountBootstrapHttpResponse(request.url.pathname + request.url.search, { method: request.method }) ?? undefined });
    publishAppliedActiveServerSnapshot({ serverId: home.homes.a!.id, serverUrl: home.homes.a!.serverUrl, generation: 0 });
    // Bootstrap's Session corpus starts after foreground Settings/route acquisition
    // (syncEngine.ts:8373–8385). Settle that real HTTP owner before counting unrelated IO.
    await sync.awaitBootstrapForegroundAcquisition();
    await sync.refreshSessions();
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Missing captured test Account');
    const ownedMachine = createMachineFixture({
        id: 'machine-1',
        isShared: false,
        access: { role: 'manage', accessState: 'ready', resourceMode: 'plain', custodian: { accountId: 'account-a', displayName: 'Owner' } },
    });
    storage.setState({
        machines: { [ownedMachine.id]: ownedMachine },
        machineListByServerId: { [lifetime.scope.serverId]: [ownedMachine] },
        machineRecordsByServerId: { [lifetime.scope.serverId]: { [ownedMachine.id]: ownedMachine } },
        machineListStatusByServerId: { [lifetime.scope.serverId]: 'idle' },
    });
    if (resource.hostRead === 'deployments.environments.list') {
        resource = { ...resource, input: { ...resource.input, serverId: lifetime.scope.serverId } };
    }
    const executor = createActionExecutor(createActionExecutorBoundaryFixture({ isActionEnabled: () => typeof enabled === 'function' ? enabled() : enabled,
        discussionAction: async args => {
            const account = await captureLazyActionAccountContext(lifetime.scope.serverId);
            try {
                return await createDiscussionActionAdapter({ accountE2eeCustody: 'absent', scope: lifetime.scope, request: account.request,
                    accountMode: 'plain', encryption: null, availability: 'available', assertCurrent: account.assertCurrent })(args);
            } finally { account.dispose(); }
        },
        usageActions: { query: async (input, options) => {
            const context = await captureLazyActionAccountContext(lifetime.scope.serverId);
            try { return await readUiUsageQueryBatch(context, input, options.signal); }
            finally { context.dispose(); }
        } },
    }));
    const mountController = () => createBoundPluginSurfaceController({ facts: {
        pluginId, contributionId: 'summary', surfaceId: 'usage-mount', placement: 'browserSurface', platform: 'web', rendererKind: 'reactNative',
        machineId: 'machine-1', occurrenceId: 'bundled-summary-current', serverId: lifetime.scope.serverId,
        accountLifetime: lifetime, interactionEnabled: true, daemonInteractionEnabled: false,
    }, binding: { executeHostAction: Object.assign(executor.execute, { prepare: executor.prepare }) } });
    const controller = mountController();
    controllers.push(controller);
    const context = await captureLazyActionAccountContext(lifetime.scope.serverId);
    const hostEntry = resource.hostRead === 'discussion.get' || resource.hostRead === 'machines.managed.list'
        || resource.hostRead === 'deployments.environments.list' || resource.hostRead === 'review.get'
        ? controller.resourceStore!.getEntry(resource) : getUsageQueryResourceStore(context).getEntry(resource);
    context.dispose();
    const native = createCanonicalPluginReactNativeHostApiAdapter({ surface: createPluginSurfaceContextFixture({
        mount: { kind: 'destination', destination: { pluginId, localId: 'summary' }, container: 'appPage' }, target: { kind: 'app' },
    }), requestSurface: controller.surfaceContext, handleRequest: controller.hostApi.handleRequest,
        installedMethods: controller.installedMethods });
    const unwatchNative = controller.subscribeResourceInvalidations(event => native.publishResourceSubscriptionEvent(event));
    return { controller, native: { ...native, dispose() { unwatchNative(); native.dispose(); } }, hostEntry, lifetime, resource,
        mountAnotherController() { const next = mountController(); controllers.push(next); return next; }, executor };
}

function hosted(controller: ReturnType<typeof createBoundPluginSurfaceController>,
    observeRequest?: (request: PluginUiHostApiRequestEnvelopeV1) => void) {
    const identity = { instanceId: 'usage-frame', mountNonce: 'usage-frame-nonce' };
    const pushes: unknown[] = [];
    const bridge = createPluginHostedWebHostApiBridgeHandler({ surface: controller.surfaceContext, identity,
        requestIdPrefix: 'usage-hosted', handleRequest(request, options) {
            observeRequest?.(request);
            return controller.hostApi.handleRequest(request, options);
        }, isCurrent: controller.isCurrent,
        canonicalHostApi: { identity, surface: {}, methods: controller.installedMethods }, postToFrame: event => { pushes.push(event); } });
    const unwatch = controller.subscribeResourceInvalidations(event => bridge.publishResourceSubscriptionEvent(event));
    let sequence = 0;
    let ready = false;
    const dispatch = async (message: PluginUiJsonObjectV1) => {
        if (!ready) {
            await bridge({ version: 1, identity, sequence: ++sequence, kind: 'ready', payload: {} });
            ready = true;
        }
        const payload = PluginUiHostApiWireEnvelopeV1Schema.parse({ ...message, wireVersion: 1, identity });
        return await bridge({ version: 1, identity, sequence: ++sequence, kind: 'hostApi',
            payload: PluginUiJsonValueV1Schema.parse(payload) });
    };
    const send = async (message: PluginUiJsonObjectV1) => {
        let result: Awaited<ReturnType<typeof dispatch>> | undefined;
        await act(async () => { result = await dispatch(message); });
        if (!result) throw new Error('Hosted request did not settle');
        return result;
    };
    // A held watch must allow other messages to cross the bridge before its
    // acknowledgement settles. It cannot own a concurrent React act scope.
    return { pushes, send, dispatch, dispose() { unwatch(); bridge.dispose(); } };
}

async function settleUsageDetail(entry: PluginUiResourceEntry) {
    await expect.poll(() => {
        const snapshot = entry.getSnapshot();
        if (!snapshot.value || snapshot.pending !== 'idle') return 'pending';
        return decodeUsageQueryResource(snapshot.value).results[0]?.sources.find(source => source.source === 'work')?.status ?? 'pending';
    }).not.toBe('pending');
}

describe('mounted native and hosted host reads', () => {
    it('preserves a typed Home refusal when opening the Review finding window', async () => {
        const reviewId = 'refused-findings';
        const resource = { hostRead: 'reviews.comments.list', input: { reviewId } } satisfies PluginUiHostReadReferenceV1;
        const artifact = createPlainArtifactHttpFixture({ id: reviewId, title: 'Review', isDecrypted: true,
            rawHeader: { kind: 'review.v1', v: 1, reviewId, title: 'Review' },
            body: JSON.stringify({ v: 1, rounds: [] }), headerVersion: 1, bodyVersion: 1, seq: 1,
            createdAt: 1, updatedAt: 1 }, 'account-a');
        const { native } = await mount(request => {
            if (request.url.pathname === '/v1/artifacts/read') return createArtifactReadBatchHttpResponse(request.body,
                id => ({ ok: true, artifactId: id, artifact, recipientCensus: null }));
            if (request.url.pathname === '/v1/reviews/comments') return Response.json({
                error: 'review_comment_invalid_filter', message: 'Review comment request is invalid',
            }, { status: 400 });
            return undefined;
        });
        try {
            const result = await native.api.readResource(resource).catch((error: unknown) => error);
            expect(home!.requests.filter(request => request.path.split('?')[0] === '/v1/reviews/comments')).toHaveLength(1);
            expect(result).toMatchObject({ code: 'review_comment_invalid_filter' });
        } finally { native.dispose(); }
    });

    it('pushes the retained Review findings while the next page is still pending', async () => {
        const reviewId = 'paged-findings';
        const resource = { hostRead: 'reviews.comments.list', input: { reviewId } } satisfies PluginUiHostReadReferenceV1;
        const finding = (id: string, fingerprint: string) => storePlainReviewCommentFixture(buildReviewCommentFixture({
            id, reviewId, findingIdentity: fingerprint.repeat(64), reviewTriageStatus: 'accept',
            finding: { id, title: id, severity: 'high', category: 'correctness', summary: 'A persisted finding.' },
        }));
        const artifact = createPlainArtifactHttpFixture({ id: reviewId, title: 'Review', isDecrypted: true,
            rawHeader: { kind: 'review.v1', v: 1, reviewId, title: 'Review' },
            body: JSON.stringify({ v: 1, rounds: [] }), headerVersion: 1, bodyVersion: 1, seq: 1,
            createdAt: 1, updatedAt: 1 }, 'account-a');
        const releasePage = createDeferred<void>();
        const pageRequested = createDeferred<void>();
        let commentReads = 0;
        const { controller, native } = await mount(async request => {
            if (request.url.pathname === '/v1/artifacts/read') return createArtifactReadBatchHttpResponse(request.body,
                id => ({ ok: true, artifactId: id, artifact, recipientCensus: null }));
            if (request.url.pathname !== '/v1/reviews/comments') return undefined;
            commentReads += 1;
            if (commentReads === 1) return Response.json({ items: [finding('first-finding', 'a')], cursor: 'next-page' });
            pageRequested.resolve();
            await releasePage.promise;
            return Response.json({ items: [finding('second-finding', 'b')], cursor: null });
        });
        const entry = controller.resourceStore!.getEntry(resource);
        const snapshot = () => {
            const value = entry.getSnapshot().value;
            return value === undefined ? undefined : JSON.parse(new TextDecoder().decode(value.bytes));
        };
        const release = entry.subscribe(() => {}, true);
        let continuation: ReturnType<typeof entry.refresh> | undefined;
        try {
            await expect.poll(snapshot).toMatchObject({
                loadingMore: false, rows: [{ rowId: 'first-finding' }],
            });
            continuation = entry.refresh({ continuation: true });
            await pageRequested.promise;
            await expect.poll(snapshot).toMatchObject({
                loadingMore: true, rows: [{ rowId: 'first-finding' }],
            });
            expect(commentReads).toBe(2);

            releasePage.resolve();
            await continuation;
            await expect.poll(snapshot).toMatchObject({
                loadingMore: false, rows: [{ rowId: 'first-finding' }, { rowId: 'second-finding' }],
            });
            expect(commentReads).toBe(2);
        } finally {
            releasePage.resolve();
            await continuation?.catch(() => {});
            release();
            native.dispose();
        }
    });

    it.each([
        { reason: 'transient Home failure', status: 503, errorCode: 'database_transaction_timeout', visible: true, withdrawnAtHeader: false },
        { reason: 'withdrawn comment visibility', status: 404, errorCode: 'review_comment_not_found', visible: false, withdrawnAtHeader: false },
        { reason: 'withdrawn Artifact visibility', status: 404, errorCode: 'artifact_not_found', visible: false, withdrawnAtHeader: true },
    ])('settles a mounted Review finding refresh after $reason and recovers with new rows', async ({
        status, errorCode, visible, withdrawnAtHeader,
    }) => {
        const reviewId = 'refresh-findings';
        const resource = { hostRead: 'reviews.comments.list', input: { reviewId } } satisfies PluginUiHostReadReferenceV1;
        const finding = (id: string, fingerprint: string) => buildReviewCommentFixture({ id, reviewId,
            findingIdentity: fingerprint.repeat(64), reviewTriageStatus: 'accept',
            finding: { id, title: id, severity: 'high', category: 'correctness', summary: 'A persisted finding.' } });
        const artifact = createPlainArtifactHttpFixture({ id: reviewId, title: 'Review', isDecrypted: true,
            rawHeader: { kind: 'review.v1', v: 1, reviewId, title: 'Review' },
            body: JSON.stringify({ v: 1, rounds: [] }), headerVersion: 1, bodyVersion: 1, seq: 1,
            createdAt: 1, updatedAt: 1 }, 'account-a');
        let current = finding('first-finding', 'a');
        let refused = false;
        const { controller, native, lifetime } = await mount(request => {
            if (request.url.pathname === '/v1/artifacts/read') return createArtifactReadBatchHttpResponse(request.body,
                id => refused && withdrawnAtHeader
                    ? { ok: false, artifactId: id, error: 'artifact_not_found', status: 404, retryable: false }
                    : { ok: true, artifactId: id, artifact, recipientCensus: null });
            if (request.url.pathname === '/v1/reviews/get' && refused && !visible) {
                // readRoutes returns the same 404 for an absent Review and a withdrawn grant.
                return Response.json({ error: 'review_not_found' }, { status: 404 });
            }
            if (request.url.pathname === '/v1/reviews/comments') {
                if (refused && withdrawnAtHeader) throw new Error('Comments read followed a refused Artifact header');
                return refused ? Response.json({ error: errorCode, message: errorCode }, { status })
                    : Response.json({ items: [storePlainReviewCommentFixture(current)], cursor: 'next-page' });
            }
            return undefined;
        });
        const refresh = () => controller.resourceStore!.getEntry(resource).refresh();
        const read = async () => JSON.parse(new TextDecoder().decode((await native.api.readResource(resource)).bytes));
        let release: Awaited<ReturnType<typeof native.api.watchResource>> | undefined;
        try {
            release = await native.api.watchResource(resource, () => {});
            const opened = await read();
            expect(opened).toMatchObject({ status: 'loaded', rows: [{ rowId: 'first-finding' }], cursor: expect.any(String) });
            refused = true;
            // Refresh first settles the actual read. The mounted Resource then projects its owner.
            const refusal = await refresh().catch(error => error);
            await expect.poll(read).toMatchObject({
                status: 'failed',
                failure: { ok: false, errorCode },
                rows: visible ? [{ rowId: 'first-finding' }] : [],
                cursor: visible ? opened.cursor : null,
            });
            expect(refusal).toMatchObject({ errorCode });
            if (!visible) {
                expect(await read()).toMatchObject({ comments: [], pending: {}, unavailableFindings: [] });
                const detail = await readReviewDetail(lifetime.scope, reviewId, new AbortController().signal);
                expect(detail).toMatchObject({ kind: 'failed',
                    failure: { kind: 'forbidden', code: 'review_not_found', httpStatus: 404 } });
            }

            current = finding('recovered-finding', 'b');
            refused = false;
            await refresh();
            await expect.poll(read).toMatchObject({ status: 'loaded', rows: [{ rowId: 'recovered-finding' }] });
            expect(await read()).not.toHaveProperty('failure');
        } finally { release?.dispose(); native.dispose(); }
    });

    // REAUDIT-1215 gap 2 consumer: a targeted read the Home's change feed asks for is the native observer's only failure
    // path (reloads settle in the window owner). With no earlier failure, its typed cause reaches the window only
    // through the host read's forwarding observer callback.
    it('carries the typed cause of a refused targeted finding read from a manual refresh into the mounted window', async () => {
        const { ChangesResponseSchema, CurrentCursorResponseSchema, CHANGES_AFTER_CURSOR_HTTP_HEADER } = await import('@happier-dev/protocol/changes');
        const { deriveArtifactStoredKindV1, REVIEW_ARTIFACT_KIND_V1 } = await import('@happier-dev/protocol/artifacts/artifactKindV1');
        const reviewId = 'feed-refused-finding';
        const resource = { hostRead: 'reviews.comments.list', input: { reviewId } } satisfies PluginUiHostReadReferenceV1;
        const finding = buildReviewCommentFixture({ id: 'feed-finding', reviewId, findingIdentity: 'c'.repeat(64),
            finding: { id: 'feed-finding', title: 'Keep the socket', severity: 'high', category: 'correctness', summary: 'A persisted finding.' } });
        const artifact = createPlainArtifactHttpFixture({ id: reviewId, title: 'Review', isDecrypted: true,
            rawHeader: { kind: 'review.v1', v: 1, reviewId, title: 'Review' },
            body: JSON.stringify({ v: 1, rounds: [] }), headerVersion: 1, bodyVersion: 1, seq: 1,
            createdAt: 1, updatedAt: 1 }, 'account-a');
        let changed = false;
        const { native } = await mount(request => {
            const path = request.url.pathname;
            if (path === '/v1/artifacts/read') return createArtifactReadBatchHttpResponse(request.body,
                id => ({ ok: true, artifactId: id, artifact, recipientCensus: null }));
            if (path === '/v1/reviews/comments') return Response.json({ items: [storePlainReviewCommentFixture(finding)], cursor: null });
            if (path === `/v1/reviews/comments/${finding.id}`) {
                return Response.json({ error: 'database_transaction_timeout', statusCode: 503 }, { status: 503 });
            }
            if (changed && path === '/v2/cursor') return Response.json(CurrentCursorResponseSchema.parse({ cursor: 1, changesFloor: 0 }));
            if (changed && path === '/v2/changes') {
                // The Home's published change for one finding, in the hint shape `markAccountChanged` writes.
                const echo = request.headers.get(CHANGES_AFTER_CURSOR_HTTP_HEADER);
                const after = Number(request.url.searchParams.get('after') ?? echo ?? 0);
                return Response.json(ChangesResponseSchema.parse({ nextCursor: 1, changes: after >= 1 ? [] : [{
                    cursor: 1, kind: 'artifact', entityId: reviewId, changedAt: 2,
                    hint: { artifactKinds: [deriveArtifactStoredKindV1({ kind: REVIEW_ARTIFACT_KIND_V1 })],
                        reviewComments: { v: 1, changes: [{ commentId: finding.id, serverRevision: finding.serverRevision + 1, state: finding.state }] } },
                }] }), echo === null ? {} : { headers: { [CHANGES_AFTER_CURSOR_HTTP_HEADER]: echo } });
            }
            return undefined;
        });
        const read = async () => JSON.parse(new TextDecoder().decode((await native.api.readResource(resource)).bytes));
        let release: Awaited<ReturnType<typeof native.api.watchResource>> | undefined;
        try {
            release = await native.api.watchResource(resource, () => {});
            expect(await read()).toMatchObject({ status: 'loaded', rows: [{ rowId: finding.id }] });
            expect(await read()).not.toHaveProperty('failure');
            changed = true;
            await sync.resumeSync('manual');
            // Control: the feed reached the observer, which asked the Home for the changed finding.
            await expect.poll(() => home!.requests.some(request => request.path.split('?')[0] === `/v1/reviews/comments/${finding.id}`)).toBe(true);
            await expect.poll(read).toMatchObject({ status: 'failed', rows: [{ rowId: finding.id }],
                failure: { ok: false, errorCode: 'database_transaction_timeout', error: 'database_transaction_timeout',
                    details: { httpStatus: 503 } } });
        } finally { release?.dispose(); native.dispose(); }
    });

    it('opens the admitted Review finding window and pushes the same persisted decision and history without draining pages', async () => {
        const resource = { hostRead: 'reviews.comments.list', input: { reviewId: 'embedded-review' } } satisfies PluginUiHostReadReferenceV1;
        let enabled = false;
        let current = buildReviewCommentFixture({ id: 'finding', reviewId: 'embedded-review',
            findingIdentity: 'a'.repeat(64), reviewTriageStatus: 'accept',
            finding: { id: 'engine-finding', title: 'Preserve the decision', severity: 'high', category: 'correctness', summary: 'Keep the canonical comment.' } });
        const artifact = createPlainArtifactHttpFixture({ id: 'embedded-review', title: 'Review', isDecrypted: true,
            rawHeader: { kind: 'review.v1', v: 1, reviewId: 'embedded-review', title: 'Review' },
            body: JSON.stringify({ v: 1, rounds: [] }), headerVersion: 1, bodyVersion: 1, seq: 1,
            createdAt: 1, updatedAt: 1 }, 'account-a');
        const { native, lifetime } = await mount(request => {
            if (request.url.pathname === '/v1/artifacts/read') return createArtifactReadBatchHttpResponse(request.body,
                id => id === 'embedded-review' ? { ok: true, artifactId: id, artifact } : { ok: false, artifactId: id, error: 'not_found' });
            if (request.url.pathname === '/v1/artifacts/embedded-review') return Response.json(projectArtifactBoundaryReadRow(artifact));
            if (request.url.pathname === '/v1/reviews/comments') return Response.json({ items: [storePlainReviewCommentFixture(current)], cursor: 'next-page' });
            if (request.url.pathname === '/v1/reviews/comments/finding') return Response.json({ comment: storePlainReviewCommentFixture(current) });
            return undefined;
        }, () => enabled);
        const read = async () => JSON.parse(new TextDecoder().decode((await native.api.readResource(resource)).bytes)) as {
            rows: readonly { rowId: string; comment: { serverRevision: number; reviewTriageStatus: string; transitions: readonly unknown[] } }[];
            cursor: string | null;
        };
        let release: Awaited<ReturnType<typeof native.api.watchResource>> | undefined;
        try {
            await expect(native.api.readResource(resource)).rejects.toMatchObject({ code: 'action_disabled' });
            expect(home!.requests.filter(request => request.path.split('?')[0] === '/v1/reviews/comments')).toHaveLength(0);
            enabled = true;
            const snapshot = await read();
            expect(snapshot).toMatchObject({ rows: [{ rowId: 'finding', comment: { reviewTriageStatus: 'accept' } }], cursor: expect.any(String) });
            expect(home!.requests.filter(request => request.path.split('?')[0] === '/v1/reviews/comments')).toHaveLength(1);
            let changed = false;
            release = await native.api.watchResource(resource, () => { changed = true; });
            current = { ...current, serverRevision: 2, state: 'dismissed', reviewTriageStatus: 'reject', transitions: [...current.transitions,
                { transitionId: 'decision-2', toState: 'dismissed', transitionedAt: 2, transitionedBy: { kind: 'user', userId: 'account-a' }, serverRevision: 2 }] };
            publishHomeAccountChange(lifetime.scope.serverId, ['embedded-review'], { changeKinds: ['artifact'],
                reviewCommentChanges: [{ reviewId: 'embedded-review', commentId: current.id, serverRevision: 2,
                    state: current.state, reviewTriageStatus: 'reject' }] });
            await expect.poll(() => changed).toBe(true);
            await expect.poll(read).toMatchObject({ rows: [{ comment: { serverRevision: 2, reviewTriageStatus: 'reject', transitions: current.transitions } }] });
            expect(home!.requests.filter(request => request.path.split('?')[0] === '/v1/reviews/comments')).toHaveLength(1);
        } finally { release?.dispose(); native.dispose(); }
    });
    it.each(['current', 'moved', 'cold summary', 'retained summary'] as const)('projects protected round evidence and decides %s from the bound PR Review', async scenario => {
        const status = scenario === 'moved' ? scenario : 'current';
        const reviewId = 'scored-pr-review';
        const observedHead = 'b'.repeat(40);
        const source = { kind: 'revisionRange', baseOid: 'd'.repeat(40), headOid: status === 'current' ? observedHead : 'c'.repeat(40) } as const;
        const comparisonId = 'a'.repeat(64);
        const machineId = scenario === 'cold summary' ? 'machine-1' : 'machine-for-reviewed-code';
        const cwd = '/repo';
        const reviewerQuality = [
            { reviewerId: 'reviewer-one', displayName: 'Claude', score: 2, rationale: 'Private reason one' },
            { reviewerId: 'reviewer-two', score: 5, rationale: 'Private reason two' },
        ];
        const records = createInMemoryReviewRecordPortV1();
        const originalSource = { kind: 'pullRequest', locator: {
            providerId: 'github', repository: 'owner/repo', number: 17, headOid: 'd'.repeat(40),
        } } as const;
        const target = { kind: 'machine', machineId } as const;
        const originalComparisonId = 'd'.repeat(64);
        const comparison: ScmComparison = { id: comparisonId, source, repository: { rootPath: cwd },
            endpoints: { before: source.baseOid, after: source.headOid },
            inventory: { state: 'complete', files: [{ path: 'scheduler.ts', changeKind: 'modified',
                binary: false, generated: false, lockfile: false, occurrences: [],
                evidence: { state: 'unavailable', reason: 'Diff not needed for round evidence' } }], reasons: [] } };
        const reviewInput = ReviewStartInputSchema.parse({ instructions: 'Review the comparison.', reviewers: [
            { kind: 'engine', engineId: 'codex' },
            { kind: 'engine', engineId: 'codex' },
        ] });
        const { reviewRound: first } = await prepareReviewRoundV1({ reviewInput,
            comparison: { ...comparison, id: originalComparisonId, source: originalSource, endpoints: { after: originalSource.locator.headOid } },
            reviewStart: { reviewId, subjectKind: 'comparison', sourceKind: 'direct', reviewerIds: [], comparisonId: originalComparisonId,
                comparisonCapture: { input: { cwd, source: originalSource, comparisonId: originalComparisonId }, target } },
        }, { reviewRecords: records, startedAt: 1, captureComparison: async () => comparison });
        const subjectKind = records.readMetadata(reviewId)!.subjectKind;
        await records.settle({ ...first, outcome: 'completed', finishedAt: 2, runs: [] });
        const { reviewRound: second } = await prepareReviewRoundV1({ reviewInput, reviewRound: first,
            comparisonCapture: { cwd, source: originalSource }, previousRoundContext: { scope: 'new_commits' },
        }, { reviewRecords: records, startedAt: 3, comparisonTarget: target,
            captureComparison: async request => {
                expect(request.source).toEqual(source);
                return comparison;
            },
            readPullRequestHead: async request => {
                expect(request.source).toEqual({ kind: 'pullRequest', locator: { providerId: 'github', repository: 'owner/repo', number: 17 } });
                return source.headOid;
            },
            readHistory: async request => {
                expect(request.revisionRange).toEqual(source);
                return { success: true, revisionRange: { ...source, historyComplete: true, graphRelation: 'forward' } };
            } });
        const resource = { hostRead: 'review.get', input: { reviewId, roundOrdinal: second.roundOrdinal } } satisfies PluginUiHostReadReferenceV1;
        const admittedRound = (await records.read(reviewId))!.rounds[1]!;
        await records.settle({ ...second, outcome: 'completed', finishedAt: 4, runs: [],
            reviewerOutcomes: admittedRound.reviewerIds.map((key, index) => ({ key, outcome: 'completed',
                reviewOutcome: 'complete', materialization: { kind: 'complete' }, quality: reviewerQuality[index]! })) });
        const { rounds, ...header } = (await records.read(reviewId))!;
        const artifact = createPlainArtifactHttpFixture({
            id: reviewId, title: 'PR Review', isDecrypted: true, headerVersion: 1, bodyVersion: 1, seq: 1,
            createdAt: 1, updatedAt: 2, sessions: [],
            rawHeader: header,
            body: JSON.stringify({ v: 1, rounds }),
        }, 'account-a');
        const makeFinding = (id: string, fingerprint: string, title: string) => storePlainReviewCommentFixture(
            buildReviewCommentFixture({ id, reviewId, findingIdentity: fingerprint.repeat(64),
                finding: { id, title, severity: 'high', category: 'correctness', summary: 'A persisted finding.' } }),
        );
        const firstFinding = makeFinding('first-finding', 'a', 'Check the old comparison');
        const changedFindings = [makeFinding('changed-finding', 'b', 'Keep the refreshed socket'),
            makeFinding('other-finding', 'c', 'Retain the new cursor')];
        const releaseDetail = createDeferred<void>();
        const releaseFindings = createDeferred<void>();
        let changed = false;
        const { controller, native, lifetime } = await mount(async request => {
            const findingCount = scenario === 'retained summary' ? (changed ? changedFindings.length : 1) : 0;
            if (request.url.pathname === '/v1/reviews/get') {
                if (changed) await releaseDetail.promise;
                return Response.json({
                    review: { reviewId, projectSourceId: null, workflowId: null, subjectKind,
                        sourceKind: 'direct', state: 'completed', currentRoundOrdinal: 2, startedAt: 3, finishedAt: 4,
                        createdAt: 1, updatedAt: 4 + findingCount, counts: { total: findingCount, needsDecision: findingCount } },
                    human: { reviewId, roundOrdinal: 2, requests: [], verdicts: [],
                        needsYou: { reviewId, roundOrdinal: 2, reason: 'review_needs_you', needsYou: false,
                            requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false } },
                });
            }
            if (request.url.pathname === '/v1/artifacts/read') return createArtifactReadBatchHttpResponse(request.body,
                id => id === reviewId ? { ok: true, artifactId: id, artifact } : { ok: false, artifactId: id, error: 'not_found' });
            if (request.url.pathname === '/v1/reviews/comments') {
                if (changed) await releaseFindings.promise;
                return Response.json({ items: scenario === 'retained summary' ? (changed ? changedFindings : [firstFinding]) : [], cursor: null });
            }
            if (request.url.pathname === `/v1/artifacts/${reviewId}`) return Response.json(projectArtifactBoundaryReadRow(artifact));
            return undefined;
        }, true, resource, undefined, 'happier.scm.forge.github');
        if (scenario === 'retained summary') {
            const context = createPluginSurfaceContextFixture({ mount: { kind: 'destination',
                destination: { pluginId: 'happier.scm.forge.github', localId: 'summary' }, container: 'appPage' }, target: { kind: 'app' } });
            const panel = (selected: 'overview' | 'files') => (
                <PluginUiProviderInternal hostApi={native.api} resourceStore={controller.resourceStore}
                    accountLifetime={lifetime} mountedPluginId="happier.scm.forge.github" context={context}>
                    <Tabs value={selected} onValueChange={() => {}} ariaLabel="Pull request" tabList="host">
                        <Tabs.Item value="overview" title="Overview" retention="retain">
                            <HappierReviewSummaryHost reviewId={reviewId} pullRequest={{ roundOrdinal: second.roundOrdinal, observedHead }} />
                        </Tabs.Item>
                        <Tabs.Item value="files" title="Files" />
                    </Tabs>
                </PluginUiProviderInternal>
            );
            const requests = home!.requests;
            const count = (path: string) => requests.filter(request => request.url.pathname === path).length;
            const reads = () => [count('/v1/reviews/get'), count('/v1/reviews/comments')];
            let phase = 'mount';
            onTestFailed(() => { console.info('[retained-pr-review]', { phase, reads: reads() }); });
            let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
            try {
                screen = await renderScreen(panel('overview'));
                const mounted = screen;
                phase = 'initial detail and finding';
                await vi.waitFor(() => {
                    expect(mounted.getTextContent()).toContain('1 finding to decide');
                    expect(mounted.getTextContent()).toContain('Check the old comparison');
                });
                await flushHookEffects();
                expect(reads()).toEqual([1, 1]);
                phase = 'hide after the cold read';
                await mounted.update(panel('files'));
                expect(reads()).toEqual([1, 1]);
                phase = 'render unchanged reveal';
                await mounted.update(panel('overview'));
                phase = 'settle unchanged reveal';
                // Both native owners release their snapshots with the last listener. A sole reader must readmit them.
                await expect.poll(() => mounted.getTextContent()).toContain('Check the old comparison');
                await expect.poll(reads).toEqual([2, 2]);
                await flushHookEffects();
                await mounted.update(panel('files'));
                phase = 'notify while hidden';
                changed = true;
                publishHomeAccountChange(lifetime.scope.serverId, [reviewId], { changeKinds: ['artifact'] });
                await flushHookEffects();
                expect(reads()).toEqual([2, 2]);
                phase = 'first visible render with both responses held';
                await mounted.update(panel('overview'));
                expect(mounted.getTextContent(), 'first visible Review shows neither old verdict nor old finding')
                    .not.toMatch(/1 finding to decide|Check the old comparison/);
                await expect.poll(reads).toEqual([3, 3]);
                phase = 'fresh detail with findings still held';
                releaseDetail.resolve();
                await vi.waitFor(() => expect(mounted.getTextContent()).toContain('2 findings to decide'));
                expect(mounted.getTextContent()).not.toContain('Check the old comparison');
                phase = 'fresh detail and findings';
                releaseFindings.resolve();
                await vi.waitFor(() => expect(mounted.getTextContent()).toContain('Keep the refreshed socket'));
                expect(reads()).toEqual([3, 3]);
            } finally {
                releaseDetail.resolve();
                releaseFindings.resolve();
                await screen?.unmount();
                native.dispose();
            }
            return;
        }
        const { loadSavedScmDiffSummaryResult, retireScmDiffSummaryScope } = await import('@/sync/ops/scmDiffSummary/generate');
        if (scenario === 'cold summary') {
            // Hold the real saved-results network request. Round evidence and Findings are both ready on Home.
            const releaseList = createDeferred<void>();
            const inventoryRequests: Parameters<typeof ScmDiffSummaryResultListInputSchema.parse>[0][] = [];
            const rpc = vi.spyOn(machineRpcModule, 'machineRpcWithServerScope').mockImplementation(
                createServerScopedMachineRpcBoundaryMock(async request => {
                    if (request.method !== RPC_METHODS.SCM_DIFF_SUMMARY_RESULT_LIST) return undefined;
                    expect(request.machineId).toBe(machineId);
                    inventoryRequests.push(ScmDiffSummaryResultListInputSchema.parse(request.payload));
                    await releaseList.promise;
                    return { success: true, results: [], count: 0, bytes: 0,
                        sevenDayCost: { status: 'unavailable', pricedRunCount: 0, unpricedRunCount: 0, sinceMs: 0, untilMs: 1 } };
                }).machineRpcWithServerScope);
            const visible = new Set<number>();
            const screen = await renderScreen(<PluginUiProviderInternal hostApi={native.api} resourceStore={controller.resourceStore}
                accountLifetime={lifetime} mountedPluginId="happier.scm.forge.github"
                context={createPluginSurfaceContextFixture({ mount: { kind: 'destination',
                    destination: { pluginId: 'happier.scm.forge.github', localId: 'summary' }, container: 'appPage' }, target: { kind: 'app' } })}
                presentationHost={{ renderMarkdown: () => null, renderCodeBlock: () => null,
                    renderPopover: () => null, renderIcon: () => null, renderReviewRoundFindings: ({ roundOrdinal }) => {
                        if (roundOrdinal !== undefined) visible.add(roundOrdinal);
                        return null;
                    } }}>
                <HappierReviewSummaryHost reviewId={reviewId} pullRequest={{ roundOrdinal: first.roundOrdinal, observedHead }} />
            </PluginUiProviderInternal>);
            try {
                await vi.waitFor(() => expect(inventoryRequests.length > 0 || screen.getTextContent().includes('Nothing to fix')).toBe(true));
                await flushHookEffects();
                const summaryVisible = screen.getTextContent().includes('Nothing to fix');
                const reviewReads = home!.requests.filter(request => request.path.split('?')[0] === '/v1/reviews/get').length;
                console.info('[review-pr-summary-cold-cost]', JSON.stringify({ inventoryReads: inventoryRequests.length, reviewReads, summaryVisible,
                    observedRound: visible.has(second.roundOrdinal) ? second.roundOrdinal : null }));
                expect(reviewReads).toBeGreaterThan(0);
                expect(inventoryRequests).toEqual([]);
                expect(summaryVisible).toBe(true);
                expect(visible.has(second.roundOrdinal)).toBe(true);
            } finally {
                releaseList.resolve();
                await screen.unmount();
                rpc.mockRestore();
                retireScmDiffSummaryScope(lifetime.scope);
                native.dispose();
            }
            return;
        }
        const stop = { id: 'retry', title: 'Retry ownership', explanationMarkdown: 'The new scheduler owns retries.', changeRefs: [] };
        loadSavedScmDiffSummaryResult({ cwd, machineId, scope: lifetime.scope, result: {
            resultId: 'walkthrough-retained', revision: 1, canUndo: false, output: {
                success: true, sourceKey: comparisonId, metadata: { source, sourceKey: comparisonId },
                comparison: { id: comparisonId, source, repository: { rootPath: cwd },
                    endpoints: { before: source.baseOid, after: source.headOid },
                    inventory: { state: 'complete', files: [], reasons: [] } },
                requestedOutputs: ['walkthrough'], outputs: { walkthrough: { state: 'complete',
                    value: { title: 'The captured Walkthrough', intro: '', stops: [stop], otherChangeRefs: [] } } },
                analysis: { suppliedChangeRefs: [], analysedChangeRefs: [], remainingChangeRefs: [] },
            },
        } });
        let evidence: ReturnType<typeof useHappierReviewPublicationEvidence> | undefined;
        let withoutHead: ReturnType<typeof useHappierReviewPublicationEvidence> | undefined;
        function Probe() {
            evidence = useHappierReviewPublicationEvidence(reviewId, first.roundOrdinal, observedHead);
            withoutHead = useHappierReviewPublicationEvidence(reviewId, first.roundOrdinal, undefined);
            return null;
        }
        const screen = await renderScreen(<PluginHostApiProviderInternal hostApi={native.api} resourceStore={controller.resourceStore}
            accountLifetime={lifetime} mountedPluginId="happier.scm.forge.github"><Probe /></PluginHostApiProviderInternal>);
        try {
            if (scenario === 'current') {
                const prior = storage.getState();
                const settingsScope = { serverId: 'foreground-home', accountId: 'foreground-account' };
                try {
                    const readQuality = async () => {
                        const content = await native.api.readResource(resource);
                        return JSON.parse(new TextDecoder().decode(content.bytes)).roundQuality;
                    };
                    await act(async () => {
                        storage.setState({ settingsScope, settings: { ...settingsDefaults, reviewQualityAggregation: 'lowest' } });
                        saveAccountSettings(lifetime.scope, { ...settingsDefaults, reviewQualityAggregation: 'median' }, 1);
                    });
                    expect(await readQuality()).toMatchObject({ aggregation: 'median', score: 3.5 });
                    await expect.poll(() => evidence?.quality).toMatchObject({ aggregation: 'median', score: 3.5 });
                    await act(async () => { saveAccountSettings(lifetime.scope, settingsDefaults, 2); });
                    await expect.poll(() => evidence?.quality).toMatchObject({ aggregation: 'lowest', score: 2 });
                } finally {
                    await act(async () => { storage.setState({ settingsScope: prior.settingsScope, settings: prior.settings }); });
                }
            }
            if (status === 'current') {
                await expect.poll(() => evidence).toMatchObject({ status, roundOrdinal: second.roundOrdinal,
                    reviewedHead: observedHead, quality: { roundOrdinal: second.roundOrdinal, score: 2 },
                    range: { baseOid: source.baseOid, headOid: source.headOid },
                    walkthrough: [{ title: stop.title }] });
            } else {
                await expect.poll(() => evidence).toMatchObject({ status, roundOrdinal: second.roundOrdinal,
                    reviewedHead: source.headOid, blockedReason: 'reviewMoved' });
                expect(evidence?.quality).toBeUndefined();
                expect(evidence?.walkthrough).toBeUndefined();
            }
            expect(withoutHead).toMatchObject({ status: 'unknown', roundOrdinal: first.roundOrdinal });
            expect(withoutHead?.blockedReason).toBeUndefined();
            const content = await native.api.readResource(resource);
            const body = new TextDecoder().decode(content.bytes);
            expect(JSON.parse(body)).toMatchObject({
                roundRevision: { roundOrdinal: 2, reviewedHead: source.headOid },
                roundQuality: { roundOrdinal: 2, aggregation: 'lowest', score: 2, reviewers: [{ score: 2 }, { score: 5 }] },
                roundWalkthrough: { roundOrdinal: 2, stops: [{ title: stop.title, explanationMarkdown: stop.explanationMarkdown }] },
            });
            expect(body).not.toContain('Private reason');
            expect(body).not.toContain('reviewer-one');
            const earlier = await native.api.readResource({ ...resource, input: { reviewId, roundOrdinal: first.roundOrdinal } });
            const earlierBody = JSON.parse(new TextDecoder().decode(earlier.bytes));
            expect(earlierBody).toMatchObject({ roundRevision: { roundOrdinal: 1, reviewedHead: originalSource.locator.headOid } });
            expect(earlierBody).not.toHaveProperty('roundQuality');
            expect(earlierBody).not.toHaveProperty('roundWalkthrough');
            expect(home!.requests.filter(request => request.path === '/v1/reviews/get')).toHaveLength(1);
        } finally { await screen.unmount(); retireScmDiffSummaryScope(lifetime.scope); native.dispose(); }
    });

    it('admits Review detail through its original Action and propagates the canonical Account refusal', async () => {
        let enabled = false;
        const resource = { hostRead: 'review.get', input: { reviewId: 'selected-review', roundOrdinal: 1 } } satisfies PluginUiHostReadReferenceV1;
        const { native } = await mount(request => request.url.pathname === '/v1/reviews/get'
            ? Response.json({ error: 'review_not_found' }, { status: 404 }) : undefined, () => enabled, resource);
        const reads = () => home!.requests.filter(request => request.path.split('?')[0] === '/v1/reviews/get');
        try {
            await expect(native.api.readResource(resource)).rejects.toMatchObject({ code: 'action_disabled' });
            expect(reads()).toHaveLength(0);
            enabled = true;
            const result = await native.api.readResource(resource).catch((error: unknown) => error);
            expect(reads()).toHaveLength(1);
            expect(result).toMatchObject({ code: 'permission_denied' });
        } finally { native.dispose(); }
    });
    it('admits preview collection reads through the original deployment Action before opening its shared owner', async () => {
        let enabled = false;
        const resource = { hostRead: 'deployments.environments.list', input: {
            serverId: 'mounted-home',
            previewRepository: { kind: 'github', deployment: 'https://github.com', repository: 'owner/repo' },
            previewPullRequestIds: ['17'],
        } } satisfies PluginUiHostReadReferenceV1;
        const { native, resource: mountedResource } = await mount(request => request.url.pathname === '/v1/deployments/environments'
            ? Response.json({ ok: true, items: [], artifacts: [], nextCursor: null }) : undefined, () => enabled, resource, undefined, 'happier.scm.forge.github');
        const lists = () => home!.requests.filter(request => request.path.split('?')[0] === '/v1/deployments/environments');
        try {
            await expect(native.api.readResource(mountedResource)).rejects.toMatchObject({ code: 'action_disabled' });
            expect(lists()).toHaveLength(0);
            enabled = true;
            const content = await native.api.readResource(mountedResource);
            expect(JSON.parse(new TextDecoder().decode(content.bytes))).toMatchObject({ items: [] });
            expect(lists()).toHaveLength(1);
            await expect(native.api.readResource({ ...resource, input: {
                ...resource.input, serverId: 'foreign-home',
            } })).rejects.toMatchObject({ code: 'server_scope_mismatch' });
            expect(lists()).toHaveLength(1);
        } finally { native.dispose(); }
    });
    it('shares one held Environment read across independent Telemetry mounts and refuses a foreign Home', async () => {
        const requested = { hostRead: 'deployments.environments.list', input: {
            serverId: 'mounted-test-home', environmentIds: ['env-production'],
        } } satisfies PluginUiHostReadReferenceV1;
        const { controller, mountAnotherController, native, lifetime, resource } = await mount(request =>
            request.url.pathname === '/v1/deployments/environments'
                ? Response.json({ ok: true, items: [], artifacts: [], nextCursor: null }) : undefined,
            true, requested, undefined, 'happier.telemetry');
        const mounts = [controller, mountAnotherController(), mountAnotherController()];
        const resolutions = new Map<number, PluginUiResourceSnapshot>();
        const foreign = { ...requested, input: { ...requested.input, serverId: 'foreign-home' } };
        function Probe({ index, read }: { index: number; read: PluginUiHostReadReferenceV1 }) {
            resolutions.set(index, usePluginResource(read).resource);
            return null;
        }
        const screen = await renderScreen(<>
            {mounts.map((mounted, index) => <PluginHostApiProviderInternal key={index} hostApi={native.api}
                resourceStore={mounted.resourceStore} accountLifetime={lifetime} mountedPluginId="happier.telemetry">
                <Probe index={index} read={resource} />
                {index === 0 ? <Probe index={mounts.length} read={foreign} /> : null}
            </PluginHostApiProviderInternal>)}
        </>);
        try {
            await expect.poll(() => mounts.every((_, index) => resolutions.get(index)?.value !== undefined)).toBe(true);
            await expect.poll(() => resolutions.get(mounts.length)?.error?.code).toBe('server_scope_mismatch');
            expect(home!.requests.filter(request => request.path.split('?')[0] === '/v1/deployments/environments')).toHaveLength(1);
        } finally { await screen.unmount(); native.dispose(); }
    });

    it('does not admit or read the disabled managed inventory binding of an older Machine target', async () => {
        const { controller, native, lifetime } = await mount(() => undefined);
        const resource = { hostRead: 'machines.managed.list', input: { homeId: '' } } as const;
        function Probe() { useLivePluginResource(resource, { enabled: false }); return null; }
        const screen = await renderScreen(<PluginHostApiProviderInternal hostApi={native.api} resourceStore={controller.resourceStore}
            accountLifetime={lifetime} mountedPluginId="acme.usage"><Probe /></PluginHostApiProviderInternal>);
        try {
            await flushHookEffects({ cycles: 30 });
            expect(home!.requests.filter(request => request.path === '/v1/machines/managed/actions/list')).toHaveLength(0);
        } finally { await act(async () => screen.tree.unmount()); native.dispose(); }
    });

    it('observes cross-entry managed inventory changes through one shared reader without equal or idle work', async () => {
        const homeId = 'srv_managed_observation';
        const resource = { hostRead: 'machines.managed.list', input: { homeId } } as const;
        let enabled = true;
        let failList = false;
        let machines = Array.from({ length: 128 }, (_, index) => ManagedMachineV1Schema.parse({
            id: `sandbox-${index}`, homeId, custodianAccountId: 'account-a',
            launch: { provider: { pluginId: 'happier.machine.docker-sandboxes', localId: 'docker-sandboxes' },
                schemaVersion: 1, name: `Sandbox ${index}`, choices: { name: `sandbox-${index}` } },
            controller: { machineId: 'machine-1', installationId: 'installation-1' },
            allocation: 'bound', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 1,
            resource: { contributionRef: { pluginId: 'happier.machine.docker-sandboxes', localId: 'docker-sandboxes' },
                schemaVersion: 1, value: { sandboxName: `sandbox-${index}` } },
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            observation: { observedAt: 1, availability: 'present', power: 'running' },
        }));
        const { controller, native, hostEntry, lifetime } = await mount(request =>
            request.path === '/v1/machines/managed/actions/list' ? failList
                ? Response.json({ code: 'provider_unavailable' }, { status: 503 }) : Response.json({ machines }) : undefined,
            () => enabled, resource, homeId);
        const host = await renderHook(() => useManagedMachineInventory([lifetime.scope.serverId]), { flushOptions: { cycles: 30 } });
        await expect.poll(() => host.getCurrent().entries[lifetime.scope.serverId]?.status).toBe('ready');
        await flushHookEffects({ cycles: 30 });
        const lists = () => home!.requests.filter(request => request.path === '/v1/machines/managed/actions/list');
        const warmReads = lists().length;
        // The inventory owner revalidates real Home wakes (useManagedMachineInventory.ts:179–183).
        // Initial sync can publish snapshot recovery (syncEngine.ts:8463) before this new plugin demand.
        // The shared-reader contract is zero additional IO when the plugin joins the warm exact input.
        const snapshots: PluginUiResourceSnapshot[] = [];
        function Probe() { snapshots.push(useLivePluginResource(resource).resource); return null; }
        const screen = await renderScreen(<PluginHostApiProviderInternal hostApi={native.api} resourceStore={controller.resourceStore}
            accountLifetime={lifetime} mountedPluginId="acme.usage"><Probe /></PluginHostApiProviderInternal>);
        const readRows = () => {
            const value = snapshots.at(-1)?.value;
            return value ? decodePluginUiManagedMachineInventory(value.bytes) : null;
        };
        try {
            await expect.poll(() => host.getCurrent().entries[lifetime.scope.serverId]?.status).toBe('ready');
            await expect.poll(() => hostEntry.getSnapshot().value).toBeDefined();
            await flushHookEffects({ cycles: 30 });
            expect(readRows()?.machines).toHaveLength(128);
            expect(lists()).toHaveLength(warmReads);
            snapshots.length = 0;
            await act(async () => publishHomeAccountChange(lifetime.scope.serverId));
            await expect.poll(() => lists().length).toBe(warmReads + 1);
            await flushHookEffects({ cycles: 30 });
            expect(snapshots).toHaveLength(0);
            for (let index = 0; index < 128; index += 1) publishHomeAccountChange('another-home');
            publishHomeAccountChange(lifetime.scope.serverId, ['unrelated-artifact'], { changeKinds: ['artifact'] });
            await flushHookEffects({ cycles: 30 });
            expect(lists()).toHaveLength(warmReads + 1);
            vi.useFakeTimers();
            try { await act(async () => { await vi.advanceTimersByTimeAsync(60_000); }); }
            finally { vi.useRealTimers(); }
            expect(lists()).toHaveLength(warmReads + 1);

            // Another entry changes one admitted row; the already-mounted plugin and host must both see it.
            machines = machines.map((machine, index): typeof machine => index === 64 ? { ...machine,
                observation: { observedAt: 2, availability: 'present', power: 'stopped' } } : machine);
            await act(async () => publishHomeAccountChange(lifetime.scope.serverId));
            await expect.poll(() => host.getCurrent().machinesByServerId[lifetime.scope.serverId]?.[64]?.observation?.power).toBe('stopped');
            await expect.poll(() => readRows()?.machines[64]?.observation?.power).toBe('stopped');
            expect(lists()).toHaveLength(warmReads + 2);

            failList = true;
            await act(async () => { await hostEntry.refresh(); });
            await flushHookEffects({ cycles: 30 });
            expect(hostEntry.getSnapshot()).toMatchObject({ freshness: 'stale', error: expect.anything(), value: expect.anything() });
            expect(readRows()?.machines[64]?.observation?.power).toBe('stopped');
            expect(lists()).toHaveLength(warmReads + 3);
            failList = false;
            await act(async () => { await hostEntry.refresh(); });
            await flushHookEffects({ cycles: 30 });
            expect(hostEntry.getSnapshot()).toMatchObject({ freshness: 'fresh', pending: 'idle' });
            expect(hostEntry.getSnapshot().error).toBeUndefined();
            expect(lists()).toHaveLength(warmReads + 4);

            // A warm host receipt is not authority after the plugin's Action admission changes.
            enabled = false;
            await expect(native.api.readResource(resource)).rejects.toMatchObject({ code: 'action_disabled' });
            expect(lists()).toHaveLength(warmReads + 4);
            enabled = true;
            await expect(native.api.readResource(resource)).resolves.toMatchObject({ contentType: 'application/json' });
            expect(lists()).toHaveLength(warmReads + 4);
            retireActiveServerAccountScopeLifetime();
            expect(hostEntry.getSnapshot().value).toBeUndefined();
            await expect(native.api.readResource(resource)).rejects.toMatchObject({ code: 'stale_surface' });
        } finally {
            vi.useRealTimers();
            await act(async () => screen.tree.unmount());
            await host.unmount();
            native.dispose();
        }
        const settledReads = lists().length;
        publishHomeAccountChange(lifetime.scope.serverId);
        await flushHookEffects({ cycles: 30 });
        expect(lists()).toHaveLength(settledReads);
    });

    it('shares the qualified operation owner with native and hosted readers without unrelated invalidations or stale disclosure', async () => {
        let phase = 'mount';
        onTestFailed(() => { console.error('Qualified operation host-read failed during:', phase); });
        let enabled = true;
        const { controller, native, lifetime } = await mount(() => undefined, () => enabled);
        const frame = hosted(controller);
        const address = { serverId: lifetime.scope.serverId, machineId: 'machine-1', operationId: 'command-a' };
        const resource = { hostRead: 'action.operations.get', input: address } as const;
        const accepted = ActionOperationSnapshotV1Schema.parse({ version: 1, operationId: address.operationId,
            revision: 1, actionId: 'projects.compute.exec', state: 'accepted',
            scope: { accountId: lifetime.scope.accountId, machineId: address.machineId },
            title: 'Local command', createdAt: 1, cancellation: 'supported' });
        const publish = (snapshot: typeof accepted) => actionOperationStore.mergeSnapshots({ serverId: address.serverId, snapshots: [snapshot] });
        const decode = (content: Awaited<ReturnType<typeof native.api.readResource>>) =>
            PluginUiActionOperationHostReadResultV1Schema.parse(JSON.parse(new TextDecoder().decode(content.bytes)));
        const events: unknown[] = [];
        let watch: Awaited<ReturnType<typeof native.api.watchResource>> | undefined;
        const invalidations = () => frame.pushes.filter(value => value && typeof value === 'object'
            && 'payload' in value && JSON.stringify(value).includes('"kind":"invalidated"'));
        try {
            publish(accepted);
            phase = 'raw admission read';
            expect(await controller.hostApi.handleRequest({ version: 1, requestId: 'operation-admission',
                surface: controller.surfaceContext, method: 'readResource', payload: { resource } }))
                .toMatchObject({ contentType: 'application/json' });
            phase = 'native initial read';
            expect(decode(await native.api.readResource(resource))).toEqual({ operation: accepted, observation: 'available' });
            phase = 'native watch acknowledgment';
            watch = await native.api.watchResource(resource, event => events.push(event));
            phase = 'hosted negotiate';
            await frame.send({ kind: 'negotiate', apiRange: '*' });
            phase = 'hosted watch acknowledgment';
            expect((await frame.send({ kind: 'subscribe', method: 'watchResource', requestId: 'operation-watch',
                subscriptionId: 'operation-watch', payload: { resource } })).payload).toMatchObject({ kind: 'result' });
            const readsBefore = home!.requests.length;
            const unrelated = Array.from({ length: 1000 }, (_, index) => ({ ...accepted, operationId: `unrelated-${index}` }));
            actionOperationStore.mergeSnapshots({ serverId: address.serverId, snapshots: unrelated });
            actionOperationStore.mergeSnapshots({ serverId: 'other-home', snapshots: [accepted] });
            actionOperationStore.setMachineObservation({ serverId: address.serverId, machineId: 'other-machine' }, 'reconnecting');
            phase = 'unrelated changes';
            await flushHookEffects();
            expect(events).toHaveLength(0);
            expect(invalidations()).toHaveLength(0);
            expect(home!.requests).toHaveLength(readsBefore);
            const running = ActionOperationSnapshotV1Schema.parse({ ...accepted, revision: 2, state: 'running', startedAt: 2 });
            publish(running);
            phase = 'running invalidation';
            await expect.poll(() => events.length).toBe(1);
            await expect.poll(() => invalidations().length).toBe(1);
            expect(decode(await native.api.readResource(resource))).toEqual({ operation: running, observation: 'available' });
            phase = 'hosted current read';
            const hostedRead = await frame.send({ kind: 'request', method: 'readResource', requestId: 'operation-read', payload: { resource } });
            expect(hostedRead.payload).toMatchObject({ kind: 'result' });
            const hostedPayload = hostedRead.payload as { result: { bytesBase64: string } };
            expect(PluginUiActionOperationHostReadResultV1Schema.parse(JSON.parse(new TextDecoder().decode(decodeBase64(hostedPayload.result.bytesBase64)))))
                .toEqual({ operation: running, observation: 'available' });
            actionOperationStore.setMachineObservation(address, 'reconnecting');
            phase = 'reconnecting invalidation';
            await expect.poll(() => events.length).toBe(2);
            expect(decode(await native.api.readResource(resource))).toEqual({ operation: running, observation: 'reconnecting' });
            actionOperationStore.setMachineObservation(address, 'unavailable');
            phase = 'unavailable invalidation';
            await expect.poll(() => events.length).toBe(3);
            expect(decode(await native.api.readResource(resource))).toEqual({ operation: running, observation: 'unavailable' });
            const stopped = ActionOperationSnapshotV1Schema.parse({ ...running, revision: 3,
                observation: { kind: 'stop_unconfirmed', code: 'machine_rpc_failed' } });
            publish(stopped);
            phase = 'unconfirmed-stop invalidation';
            await expect.poll(() => events.length).toBe(4);
            expect(decode(await native.api.readResource(resource))).toEqual({ operation: stopped, observation: 'unavailable' });
            const failed = ActionOperationSnapshotV1Schema.parse({ ...running, revision: 4, state: 'failed', settledAt: 4,
                error: { errorCode: 'command_failed', error: 'Exited with an error' } });
            publish(failed);
            phase = 'settled invalidation';
            await expect.poll(() => events.length).toBe(5);
            expect(decode(await native.api.readResource(resource))).toEqual({ operation: failed, observation: 'available' });
            const wrongMachine = { ...resource, input: { ...address, machineId: 'other-machine' } };
            phase = 'qualified authority denials';
            expect(decode(await native.api.readResource(wrongMachine))).toEqual({ operation: null, observation: 'unavailable' });
            const otherAccount = ActionOperationSnapshotV1Schema.parse({ ...accepted, operationId: 'other-account',
                scope: { ...accepted.scope, accountId: 'other-account' } });
            publish(otherAccount);
            expect(decode(await native.api.readResource({ ...resource, input: { ...address, operationId: otherAccount.operationId } })))
                .toEqual({ operation: null, observation: 'unavailable' });
            await expect(native.api.readResource({ ...resource, input: { ...address, serverId: 'other-home' } }))
                .rejects.toMatchObject({ code: 'server_scope_mismatch' });
            enabled = false;
            phase = 'revoked admission';
            await expect(native.api.readResource(resource)).rejects.toMatchObject({ code: 'action_disabled' });
            controller.dispose();
            phase = 'retired surface';
            await expect(native.api.readResource(resource)).rejects.toMatchObject({ code: 'stale_surface' });
        } finally { phase = `cleanup after ${phase}`; await watch?.dispose(); frame.dispose(); native.dispose(); }
    });

    it('waits for the admitted B operation while its mount A is offline, then keeps progress and terminal pushes', async () => {
        let enabled = true;
        const { controller, lifetime, native } = await mount(() => undefined, () => enabled);
        // This fixture's ordinary mounted daemon interaction is disabled. Its Account host reads remain available.
        const identity = { pluginId: 'acme.usage', localId: 'run' };
        const actionId = buildQualifiedPluginContributionKey(identity);
        const requestId = 'selected-b-cutout';
        const resource = { hostRead: 'action.operations.get', input: { requestIdentity: { actionId, requestId } } } as const;
        const operation = { version: 1, visibility: 'activity', progress: 'reported', cancellation: 'supported',
            presentation: { onStart: 'current' } } as const;
        const projected = PluginProjectedActionV2Schema.parse({ id: identity.localId, pluginId: identity.pluginId,
            occurrenceId: 'selected-b-source', title: 'Run', scopes: ['global'], surfaces: ['ui', 'plugin'],
            execution: { target: 'daemon' }, dangerLevel: 'safe', available: true, operation });
        // The daemon store produces snapshots from the actual dispatcher-selected transport target.
        // Its snapshot push delivery is the process/network boundary; both stores and runner stay real.
        const daemonStore = createDaemonOperationStore({ onSnapshot: snapshot => actionOperationStore.mergeSnapshots({
            serverId: lifetime.scope.serverId, snapshots: [snapshot] }) });
        const runner = createActionOperationRunner({ store: daemonStore,
            resolveAction: id => ({ actionId: id, title: 'Run', operation }) });
        const releaseWork = createDeferred<void>();
        let update: ((label: string) => void) | undefined;
        let operationSignal: AbortSignal | undefined;
        const events: unknown[] = [];
        const read = async () => PluginUiActionOperationHostReadResultV1Schema.parse(JSON.parse(
            new TextDecoder().decode((await native.api.readResource(resource)).bytes)));
        let watchingSettled = false;
        const watching = native.api.watchResource(resource, event => events.push(event)).then(value => {
            watchingSettled = true; return value;
        }, error => { watchingSettled = true; throw error; });
        // Observe an early wrong-target refusal without an unhandled-rejection RED.
        void watching.catch(() => undefined);
        let dispatched: ReturnType<typeof dispatchPluginSurfaceAction> | undefined;
        let watch: Awaited<typeof watching> | undefined;
        try {
        await flushHookEffects();
        expect(watchingSettled).toBe(false);
        // A remains machine-1 with disabled daemon interaction. B comes from the admitted binding,
        // never from a manufactured operation snapshot or an authored watch Machine.
        dispatched = dispatchPluginSurfaceAction({ action: identity, actionRequestId: requestId,
            resolveContributedAction: () => projected,
            contributedAction: { machineId: 'selected-machine-b', serverId: lifetime.scope.serverId, accountLifetime: lifetime,
                execute: async (machineId, request) => {
                    const result = await runner.observe({ actionId: request.qualifiedActionId, requestId: request.requestId,
                        input: request.input, scope: { accountId: lifetime.scope.accountId, machineId },
                        cancellation: request.operation?.cancellation ?? 'unsupported', execute: async context => {
                            operationSignal = context.signal;
                            update = label => context.updateProgress({ label });
                            update('Running selected B');
                            await releaseWork.promise;
                            return context.signal.aborted
                                ? { ok: false, errorCode: 'cancelled', error: 'Stopped' }
                                : { ok: true, result: { completed: true } };
                        } });
                    return { supported: true, result: result.ok
                        ? { ok: true, result: PluginJsonValueV2Schema.parse(result.result) }
                        : { ok: false, code: result.errorCode } };
                } },
        });
            watch = await watching;
            const first = await read();
            expect(first).toMatchObject({ observation: 'available', operation: { actionId, requestId,
                scope: { accountId: lifetime.scope.accountId, machineId: 'selected-machine-b' },
                state: 'running', progress: { label: 'Running selected B' } } });
            expect(first.operation?.scope.machineId).not.toBe('machine-1');
            // The one admitted finite observation follows its owner after admission; progress is not a new Action.
            enabled = false;
            update?.('Saving selected B');
            await expect.poll(async () => (await read()).operation?.progress?.label).toBe('Saving selected B');
            expect(events.some(event => typeof event === 'object' && event !== null && 'kind' in event
                && event.kind === 'error')).toBe(false);
            expect(operationSignal?.aborted).toBe(false);
            releaseWork.resolve();
            expect(await dispatched).toMatchObject({ ok: true, result: { completed: true } });
            await expect.poll(async () => (await read()).operation?.state).toBe('succeeded');
            expect(events.some(event => typeof event === 'object' && event !== null && 'kind' in event
                && event.kind === 'invalidated')).toBe(true);
            await expect(native.api.readResource({ ...resource, input: { requestIdentity: { actionId:
                buildQualifiedPluginContributionKey({ pluginId: 'other.plugin', localId: identity.localId }), requestId } } }))
                .rejects.toMatchObject({ code: 'plugin_action_caller_forbidden' });
        } finally {
            releaseWork.resolve(); await dispatched; controller.dispose();
            watch ??= await watching.catch(() => undefined);
            await watch?.dispose(); native.dispose();
        }
    });

    it('releases the last exact-request observer before first publication', async () => {
        let canRead = true;
        let detachedAdmissions = 0;
        const { controller, lifetime, native } = await mount(() => undefined, () => {
            if (!canRead) detachedAdmissions += 1;
            return canRead;
        });
        const actionId = buildQualifiedPluginContributionKey({ pluginId: 'acme.usage', localId: 'run' });
        const requestId = 'abandoned-before-publication';
        const resource = { hostRead: 'action.operations.get', input: { requestIdentity: { actionId, requestId } } } as const;
        const entry = controller.resourceStore!.getEntry(resource);
        const first = new AbortController();
        const last = new AbortController();
        const firstRead = native.api.readResource(resource, { signal: first.signal }).catch((error: unknown) => error);
        const lastRead = native.api.readResource(resource, { signal: last.signal }).catch((error: unknown) => error);
        const operation = { version: 1, visibility: 'activity', progress: 'indeterminate', presentation: { onStart: 'current' } } as const;
        const daemonStore = createDaemonOperationStore({ onSnapshot: snapshot => actionOperationStore.mergeSnapshots({
            serverId: lifetime.scope.serverId, snapshots: [snapshot] }) });
        const runner = createActionOperationRunner({ store: daemonStore,
            resolveAction: id => ({ actionId: id, title: 'Run', operation }) });
        try {
            await flushHookEffects();
            expect(entry.getSnapshot().pending).toBe('initial');
            first.abort();
            expect(await firstRead).toMatchObject({ code: 'unavailable' });
            expect(entry.getSnapshot().pending).toBe('initial');
            last.abort();
            expect(await lastRead).toMatchObject({ code: 'unavailable' });
            expect(entry.getSnapshot().pending).toBe('idle');

            // A late daemon result must not admit a detached read. The next reader
            // still uses the normal Account owner and obtains the terminal operation.
            canRead = false;
            await runner.observe({ actionId, requestId, scope: { accountId: lifetime.scope.accountId, machineId: 'selected-machine-b' },
                input: {}, execute: async () => ({ ok: true, result: { completed: true } }) });
            await flushHookEffects();
            expect(detachedAdmissions).toBe(0);
            expect(entry.getSnapshot()).toMatchObject({ pending: 'idle' });
            expect(entry.getSnapshot().error).toBeUndefined();
            canRead = true;
            const result = await native.api.readResource(resource);
            expect(PluginUiActionOperationHostReadResultV1Schema.parse(JSON.parse(new TextDecoder().decode(result.bytes))))
                .toMatchObject({ observation: 'available', operation: { requestId, state: 'succeeded' } });
        } finally { first.abort(); last.abort(); native.dispose(); }
    });

    it('cancels a hosted exact-request watch before publication while the page stays current', async () => {
        const { controller, lifetime, native } = await mount(() => undefined);
        let mountedRequestId: string | undefined;
        const frame = hosted(controller, request => {
            if (request.method === 'watchResource') mountedRequestId ??= request.requestId;
        });
        const actionId = buildQualifiedPluginContributionKey({ pluginId: 'acme.usage', localId: 'run' });
        const requestId = 'opening-hosted-watch';
        const subscriptionId = 'hosted-operation-watch';
        const resource = { hostRead: 'action.operations.get', input: { requestIdentity: { actionId, requestId } } } as const;
        const open = (id: string) => frame.dispatch({ kind: 'subscribe', method: 'watchResource',
            requestId: id, subscriptionId, payload: { resource } });
        const close = () => frame.send({ kind: 'disposeHostResource', requestId: 'dispose-hosted-watch', subscriptionId });
        let settled = false;
        await frame.send({ kind: 'negotiate', apiRange: '*' });
        const abandoned = open(requestId).finally(() => { settled = true; });
        try {
            await flushHookEffects();
            expect(settled).toBe(false);
            expect(mountedRequestId).toBeTypeOf('string');
            // This is the SDK's pre-acknowledgement withdrawal sequence.
            await frame.send({ kind: 'cancel', requestId });
            await close();
            await flushHookEffects();
            expect(settled).toBe(true);
            expect(controller.isCurrent()).toBe(true);

            // A real daemon publication still reaches the page. A new watch
            // can reuse the retired wire subscription id and see the result.
            const operation = { version: 1, visibility: 'activity', progress: 'indeterminate', presentation: { onStart: 'current' } } as const;
            const daemonStore = createDaemonOperationStore({ onSnapshot: snapshot => actionOperationStore.mergeSnapshots({
                serverId: lifetime.scope.serverId, snapshots: [snapshot] }) });
            const runner = createActionOperationRunner({ store: daemonStore,
                resolveAction: id => ({ actionId: id, title: 'Run', operation }) });
            await runner.observe({ actionId, requestId: mountedRequestId!,
                scope: { accountId: lifetime.scope.accountId, machineId: 'selected-machine-b' },
                input: {}, execute: async () => ({ ok: true, result: { completed: true } }) });
            await expect(open('watch-the-existing-operation')).resolves.toMatchObject({ kind: 'result',
                payload: { result: { subscriptionId } } });
            await close();
        } finally { controller.dispose(); await abandoned; frame.dispose(); native.dispose(); }
    });

    it('never discloses another Account operation under an exact-request watch and retires its pending observer', async () => {
        const { lifetime, native } = await mount(() => undefined);
        const identity = { pluginId: 'acme.usage', localId: 'run' };
        const actionId = buildQualifiedPluginContributionKey(identity);
        const requestId = 'other-person-request';
        const resource = { hostRead: 'action.operations.get', input: { requestIdentity: { actionId, requestId } } } as const;
        const operation = { version: 1, visibility: 'activity', progress: 'indeterminate', presentation: { onStart: 'current' } } as const;
        const daemonStore = createDaemonOperationStore({ onSnapshot: snapshot => actionOperationStore.mergeSnapshots({
            serverId: lifetime.scope.serverId, snapshots: [snapshot] }) });
        const runner = createActionOperationRunner({ store: daemonStore,
            resolveAction: id => ({ actionId: id, title: 'Other person', operation }) });
        await runner.observe({ actionId, requestId, scope: { accountId: 'different-person', machineId: 'selected-machine-b' },
            input: {}, execute: async () => ({ ok: true, result: { privateValue: 'must-not-disclose' } }) });
        const observer = new AbortController();
        let disclosed = false;
        const pending = native.api.readResource(resource, { signal: observer.signal }).then(value => {
            disclosed = true; return value;
        }).catch((error: unknown) => error);
        try {
            await flushHookEffects();
            expect(disclosed).toBe(false);
            observer.abort();
            expect(await pending).toMatchObject({ code: 'unavailable' });
            expect(disclosed).toBe(false);
        } finally { observer.abort(); native.dispose(); }
    });

    it('follows a mounted Action request to the distinct daemon operation and streams only its progress', async () => {
        const { controller, lifetime, native } = await mount(() => undefined);
        let mountedRequestId: string | undefined;
        const frame = hosted(controller, request => {
            if (request.method === 'watchResource') mountedRequestId = request.requestId;
        });
        const requestIdentity = {
            actionId: buildQualifiedPluginContributionKey({ pluginId: 'acme.usage', localId: 'run' }),
            requestId: 'cutout-request',
        };
        const resource = { hostRead: 'action.operations.get', input: { requestIdentity } } as const;
        const publish = (snapshot: ReturnType<typeof ActionOperationSnapshotV1Schema.parse>) =>
            actionOperationStore.mergeSnapshots({ serverId: lifetime.scope.serverId, snapshots: [snapshot] });
        const progress = { kind: 'determinate', label: 'Installing local runtime', current: 64, total: 128 } as const;
        // Bootstrap can finish its independent Session discovery while the operation watch settles.
        const reads = () => home!.requests
            .map(request => request.url.pathname)
            .filter(path => path !== '/v2/sessions/metadata-upgrades');
        const updates = () => frame.pushes.filter(value => value && typeof value === 'object'
            && 'payload' in value && JSON.stringify(value).includes('"kind":"invalidated"'));
        try {
            await frame.send({ kind: 'negotiate', apiRange: '*' });
            const pendingAck = frame.dispatch({ kind: 'subscribe', method: 'watchResource', requestId: requestIdentity.requestId,
                subscriptionId: 'cutout-watch', payload: { resource } });
            await Promise.resolve();
            // Hosted Action dispatch stamps its envelope request ID into the daemon operation.
            // The watch uses that same transport namespace even though the guest only knows its local ID.
            expect(mountedRequestId).toBeTypeOf('string');
            expect(mountedRequestId).not.toBe(requestIdentity.requestId);
            const expected = ActionOperationSnapshotV1Schema.parse({
                version: 1, operationId: 'separate-daemon-operation', revision: 1, actionId: requestIdentity.actionId,
                requestId: mountedRequestId, state: 'running', scope: { accountId: lifetime.scope.accountId, machineId: 'selected-machine-b' },
                title: 'Run local action', createdAt: 1, startedAt: 2, cancellation: 'supported', progress,
            });
            const baselineReads = reads();
            publish({ ...expected, operationId: 'someone-elses-operation', scope: { ...expected.scope, accountId: 'other-account' } });
            publish({ ...expected, operationId: 'different-machine-operation', requestId: 'other-machine-request',
                scope: { ...expected.scope, machineId: 'other-machine' } });
            publish({ ...expected, operationId: 'other-request', requestId: 'other-cutout-request' });
            await Promise.resolve();
            expect(updates()).toHaveLength(0);

            publish(expected);
            const ack = await pendingAck;
            expect(ack.payload, JSON.stringify(ack.payload)).toMatchObject({ kind: 'result' });
            publish({ ...expected, revision: 2, progress: { ...progress, current: 96 } });
            await expect.poll(() => updates().length).toBe(1);
            const read = await frame.send({ kind: 'request', method: 'readResource', requestId: 'cutout-read', payload: { resource } });
            expect(read.payload).toMatchObject({ kind: 'result' });
            const payload = read.payload as { result: { bytesBase64: string } };
            const snapshot = PluginUiActionOperationHostReadResultV1Schema.parse(JSON.parse(
                new TextDecoder().decode(decodeBase64(payload.result.bytesBase64))));
            expect(snapshot).toMatchObject({ operation: { operationId: expected.operationId, requestId: expected.requestId, progress: { ...progress, current: 96 } } });
            const otherOwnMachine = await native.api.readResource({ ...resource, input: {
                requestIdentity: { ...requestIdentity, requestId: 'other-machine-request' },
            } });
            expect(PluginUiActionOperationHostReadResultV1Schema.parse(JSON.parse(
                new TextDecoder().decode(otherOwnMachine.bytes)))).toMatchObject({ operation: { operationId: 'different-machine-operation', scope: { machineId: 'other-machine' } }, observation: 'available' });
            expect(reads()).toEqual(baselineReads);

            await expect(native.api.readResource({ ...resource, input: { requestIdentity: { ...requestIdentity,
                actionId: buildQualifiedPluginContributionKey({ pluginId: 'other.plugin', localId: 'run' }) } } }))
                .rejects.toMatchObject({ code: 'plugin_action_caller_forbidden' });
        } finally { frame.dispose(); native.dispose(); }
    });

    it.each(['declined', 'gone'] as const)('reopens an interrupted mounted approval read and receives the exact pushed %s outcome', async outcome => {
        const artifactId = 'draw-ask';
        const actionId = SESSION_INPUT_HANDOFF_ACTION_ID_V1;
        const resource = { hostRead: 'approval.result', input: { artifactId, actionId } } as const;
        const firstRead = createDeferred<void>();
        const reopenedRead = createDeferred<void>();
        let reads = 0;
        let deleted = false;
        let request: ApprovalRequestV2;
        const { controller, lifetime, native, mountAnotherController } = await mount(http => {
            if (http.url.pathname !== `/v1/artifacts/${artifactId}`) return undefined;
            if (deleted) return Response.json({ error: 'Artifact not found' }, { status: 404 });
            const version = request.status === 'open' ? 1 : 2;
            const artifact = createPlainArtifactHttpFixture({ id: artifactId, title: 'Send design markup', isDecrypted: true,
                headerVersion: version, bodyVersion: version, seq: version, createdAt: 1, updatedAt: version,
                rawHeader: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) }, 'account-a');
            if (++reads === 1) firstRead.resolve();
            if (reads === 2) reopenedRead.resolve();
            return Response.json(artifact);
        }, true, reference, undefined, 'happier.design');
        request = { v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1, createdBy: { surface: 'system' },
            requestedSurface: 'plugin', actionId, actionArgs: {}, summary: 'Send design markup', executionOriginV1: {
                v: 1, authority: 'present_user', surface: 'plugin', caller: { kind: 'plugin', pluginId: 'happier.design',
                    contributionLocalId: 'summary', sourceCustody: { kind: 'development', registeredRootId: 'development-root' } },
                serverId: lifetime.scope.serverId, accountId: lifetime.scope.accountId, actionId, requestId: 'original-draw',
            } };
        const interrupt = new AbortController();
        try {
            const first = native.api.readResource(resource, { signal: interrupt.signal }).then(
                () => 'settled', (error: unknown) => error);
            expect(await Promise.race([firstRead.promise.then(() => 'reading'), first])).toBe('reading');
            interrupt.abort();
            expect(await first).toMatchObject({ code: 'unavailable', diagnostics: [{ code: 'aborted', severity: 'error' }] });
            controller.dispose();
            const frame = hosted(mountAnotherController());
            try {
                await frame.send({ kind: 'negotiate', apiRange: '*' });
                const read = frame.dispatch({ kind: 'request', method: 'readResource', requestId: 'reopened-draw', payload: { resource } });
                expect(await Promise.race([reopenedRead.promise.then(() => 'reading'), read])).toBe('reading');
                request = { ...request, status: 'rejected', updatedAtMs: 2, decision: { kind: 'reject', decidedAtMs: 2 } };
                deleted = outcome === 'gone';
                publishHomeAccountChange(lifetime.scope.serverId, [artifactId], { changeKinds: ['artifact'] });
                const response = await read;
                expect(response.payload).toMatchObject({ kind: 'result', result: { bytesBase64: expect.any(String) } });
                const content = response.payload as { result: { bytesBase64: string } };
                const code = outcome === 'gone' ? 'approval_not_found' : 'approval_rejected';
                expect(JSON.parse(new TextDecoder().decode(decodeBase64(content.result.bytesBase64)))).toEqual({
                    settled: true, result: { ok: false, errorCode: code, error: code },
                });
            } finally { frame.dispose(); }
        } finally { interrupt.abort(); native.dispose(); }
    });

    it('pushes a saved Build summary while the Design revision stays the same', async () => {
        const artifactId = 'build-history';
        const path = `/v1/artifacts/${artifactId}/design-builds/summaries`;
        const earlier = { number: 1, createdAt: 1, bytes: 100 };
        const savedElsewhere = { number: 2, createdAt: 2, bytes: 110 };
        let builds = [earlier];
        const { controller, lifetime, native } = await mount(request => {
            if (request.url.pathname === path) return Response.json({ builds });
            if (request.url.pathname !== '/v1/artifacts/read') return undefined;
            const artifact = createPlainArtifactHttpFixture({ id: artifactId, title: 'Design', isDecrypted: true,
                headerVersion: 1, bodyVersion: 2, seq: 2, createdAt: 1, updatedAt: 2,
                rawHeader: { kind: 'design_work.v1', title: 'Design' }, body: 'Private Design body' }, 'account-a');
            return createArtifactReadBatchHttpResponse(request.body, id => id === artifactId
                ? { ok: true, artifactId: id, artifact }
                : { ok: false, artifactId: id, error: 'artifact_not_found', status: 404, retryable: false });
        });
        const frame = hosted(controller);
        const resource = { hostRead: 'artifact.get', input: { artifactId, includeDesignBuilds: true } };
        const requests = () => home!.requests.filter(request => request.url.pathname === path).length;
        const events = () => frame.pushes.flatMap(value => {
            if (!value || typeof value !== 'object' || !('payload' in value)) return [];
            const wire = PluginUiHostApiWireEnvelopeV1Schema.safeParse(value.payload);
            return wire.success && wire.data.kind === 'subscription' && wire.data.subscriptionId === 'builds-watch'
                ? [wire.data.event] : [];
        });
        try {
            await frame.send({ kind: 'negotiate', apiRange: '*' });
            expect((await frame.send({ kind: 'subscribe', method: 'watchResource', requestId: 'builds-watch',
                subscriptionId: 'builds-watch', payload: { resource } })).payload).toMatchObject({ kind: 'result' });
            const read = async () => {
                const { payload } = await frame.send({ kind: 'request', method: 'readResource', requestId: 'builds-read', payload: { resource } });
                expect(payload).toMatchObject({ kind: 'result' });
                return JSON.parse(new TextDecoder().decode(decodeBase64((payload as { result: { bytesBase64: string } }).result.bytesBase64)));
            };
            expect(await read()).toEqual({ builds: [earlier] });
            expect(requests()).toBe(1);
            publishHomeAccountChange(lifetime.scope.serverId, ['unrelated'], { changeKinds: ['artifact'] });
            await flushHookEffects();
            expect(events()).toEqual([]);
            expect(requests()).toBe(1);
            builds = [savedElsewhere, earlier];
            publishHomeAccountChange(lifetime.scope.serverId, [artifactId], { changeKinds: ['artifact'] });
            await expect.poll(events).toMatchObject([{ kind: 'invalidated' }]);
            expect(await read()).toEqual({ builds: [savedElsewhere, earlier] });
            await flushHookEffects();
            expect(events()).toHaveLength(1);
            expect(requests()).toBe(2);
        } finally { frame.dispose(); native.dispose(); }
    });

    it('observes authoritative Artifact revisions without disclosing inaccessible Artifacts', async () => {
        const artifactId = 'shared-design-system';
        let bodyVersion = 2;
        let admitted = true;
        const { controller, lifetime, native } = await mount(request => {
            if (request.url.pathname !== '/v1/artifacts/read') return undefined;
            const artifact = createPlainArtifactHttpFixture({ id: artifactId, title: 'Private Design System',
                isDecrypted: true, headerVersion: 1, bodyVersion, seq: bodyVersion,
                createdAt: 1, updatedAt: bodyVersion, rawHeader: { kind: 'design_system.v1', title: 'Private Design System' },
                body: 'Private system body' }, 'account-a');
            return createArtifactReadBatchHttpResponse(request.body, id => id === artifactId && admitted
                ? { ok: true, artifactId: id, artifact }
                : { ok: false, artifactId: id, error: 'artifact_not_found', status: 404, retryable: false });
        });
        const frame = hosted(controller);
        const resource = { hostRead: 'artifact.get', input: { artifactId } };
        const publish = (id: string) => publishHomeAccountChange(lifetime.scope.serverId, [id], { changeKinds: ['artifact'] });
        const events = () => frame.pushes.flatMap(value => {
            if (!value || typeof value !== 'object' || !('payload' in value)) return [];
            const wire = PluginUiHostApiWireEnvelopeV1Schema.safeParse(value.payload);
            if (!wire.success || wire.data.kind !== 'subscription' || wire.data.subscriptionId !== 'artifact-watch') return [];
            return [PluginUiResourceSubscriptionEventV1Schema.parse(wire.data.event)];
        });
        try {
            await frame.send({ kind: 'negotiate', apiRange: '*' });
            const read = await frame.send({ kind: 'request', method: 'readResource', requestId: 'artifact-revision', payload: { resource } });
            expect(read.payload, JSON.stringify(read.payload)).toMatchObject({ kind: 'result' });
            const content = read.payload as { result: { bytesBase64: string } };
            expect(JSON.parse(new TextDecoder().decode(decodeBase64(content.result.bytesBase64)))).toEqual({ headerVersion: 1, bodyVersion: 2 });
            expect((await frame.send({ kind: 'subscribe', method: 'watchResource', requestId: 'artifact-watch',
                subscriptionId: 'artifact-watch', payload: { resource } })).payload).toMatchObject({ kind: 'result' });
            const reads = () => home!.requests.filter(request => request.url.pathname === '/v1/artifacts/read').length;
            const baselineReads = reads();
            publish('another-artifact');
            await flushHookEffects();
            expect(reads()).toBe(baselineReads);
            expect(events()).toEqual([]);
            bodyVersion = 3;
            publish(artifactId);
            await expect.poll(events).toMatchObject([{ kind: 'invalidated' }]);
            expect((await frame.send({ kind: 'subscribe', method: 'watchResource', requestId: 'denied',
                subscriptionId: 'denied', payload: { resource: { hostRead: 'artifact.get', input: { artifactId: 'private-artifact' } } } })).payload)
                .toMatchObject({ kind: 'error', error: { code: 'plugin_resource_not_found' } });
            admitted = false;
            publish(artifactId);
            await expect.poll(events).toMatchObject([
                { kind: 'invalidated' },
                { kind: 'error', code: 'denied', diagnostics: ['plugin_resource_not_found'] },
            ]);
        } finally { frame.dispose(); native.dispose(); }
    });

    it('pushes an admitted Artifact’s key availability change at the same revision', async () => {
        const artifactId = 'shared-design-system';
        const bodyVersion = 2;
        let waiting = true;
        const { controller, lifetime, native } = await mount(request => {
            if (request.url.pathname !== '/v1/artifacts/read') return undefined;
            const artifact = waiting ? {
                id: artifactId, owner: { kind: 'team', teamId: 'design-team' }, access: 'view', publicAudience: 'none',
                encryptionMode: 'e2ee', kindHint: 'design_system.v1',
                availability: { kind: 'locked', reason: 'encryption_material_unavailable' },
                headerVersion: 1, bodyVersion, seq: 2, createdAt: 1, updatedAt: 2,
            } : createPlainArtifactHttpFixture({ id: artifactId, title: 'Private Design System',
                isDecrypted: true, headerVersion: 1, bodyVersion, seq: bodyVersion,
                createdAt: 1, updatedAt: bodyVersion, rawHeader: { kind: 'design_system.v1', title: 'Private Design System' },
                body: 'Private system body' }, 'account-a');
            return createArtifactReadBatchHttpResponse(request.body, id => id === artifactId
                ? { ok: true, artifactId: id, artifact }
                : { ok: false, artifactId: id, error: 'artifact_not_found', status: 404, retryable: false });
        });
        const frame = hosted(controller);
        const resource = { hostRead: 'artifact.get', input: { artifactId, includeContentAvailability: true } };
        const publish = (id: string) => publishHomeAccountChange(lifetime.scope.serverId, [id], { changeKinds: ['artifact'] });
        const events = () => frame.pushes.flatMap(value => {
            if (!value || typeof value !== 'object' || !('payload' in value)) return [];
            const wire = PluginUiHostApiWireEnvelopeV1Schema.safeParse(value.payload);
            if (!wire.success || wire.data.kind !== 'subscription' || wire.data.subscriptionId !== 'artifact-watch') return [];
            return [PluginUiResourceSubscriptionEventV1Schema.parse(wire.data.event)];
        });
        try {
            await frame.send({ kind: 'negotiate', apiRange: '*' });
            const reply = await frame.send({ kind: 'subscribe', method: 'watchResource', requestId: 'artifact-watch',
                subscriptionId: 'artifact-watch', payload: { resource } });
            expect(reply.payload, JSON.stringify(reply.payload)).toMatchObject({ kind: 'result' });
            const reads = () => home!.requests.filter(request => request.url.pathname === '/v1/artifacts/read').length;
            const baselineReads = reads();
            publish('another-artifact');
            await flushHookEffects();
            expect(reads()).toBe(baselineReads);
            expect(events()).toEqual([]);
            waiting = false;
            publish(artifactId);
            await expect.poll(events).toMatchObject([{ kind: 'invalidated' }]);
            expect(reads()).toBe(baselineReads + 1);
        } finally { frame.dispose(); native.dispose(); }
    });

    it('tells a mounted plugin that this Account’s Discussions changed, without content and not for a read mark', async () => {
        const resource = { hostRead: 'discussion.list', input: { anchorCanvasArtifactId: 'design-work' } } as const;
        const { native, lifetime } = await mount(() => undefined, true, resource);
        const events: unknown[] = [];
        const publish = (cursor: number, accountId = 'account-a', hint?: unknown) =>
            publishMountedDiscussionChanges({ serverId: lifetime.scope.serverId, accountId,
                changes: [{ cursor, kind: 'discussion', entityId: 'new-discussion', changedAt: cursor, ...(hint ? { hint } : {}) }] });
        const watch = await native.api.watchResource(resource, event => { events.push(event); });
        try {
            publish(1, 'other-account');
            publish(2, 'account-a', { v: 1, discussions: true, changes: { readState: true } });
            await flushHookEffects();
            expect(events).toHaveLength(0);
            publish(3);
            await expect.poll(() => events).toMatchObject([{ kind: 'invalidated' }]);
            await watch.dispose();
            publish(4);
            await flushHookEffects();
            expect(events).toHaveLength(1);
        } finally { native.dispose(); }
    });

    it('publishes one content-free Discussion invalidation to both SDK transports, with no unrelated work and no out-of-scope read', async () => {
        const resource = { hostRead: 'discussion.get', input: { discussionId: 'discussion-a' } } as const;
        let readable = true;
        const { controller, native, lifetime, mountAnotherController, executor } = await mount(request => {
            if (!request.path.startsWith('/v1/discussions/')) return undefined;
            if (!readable || request.path !== '/v1/discussions/discussion-a') {
                return Response.json({ error: 'discussion_not_found' }, { status: 404 });
            }
            return Response.json(DiscussionDetailsResponseV1Schema.parse({ discussion: {
                id: 'discussion-a', ownerAccountId: 'account-a', encryptionMode: 'plain', anchor: null,
                access: 'owner', keyReadiness: true, dataEncryptionKey: null, creationLocalId: null,
                titleContent: { t: 'plain', v: { v: 1, title: 'Private title' } },
                latestMessage: { id: 'message-a', localId: null, seq: 1, authorAccountId: 'account-a',
                    accountActor: { v: 1, accountId: 'account-a', profile: null }, producerV1: null, createdAt: 1 },
                messageSeq: 1, lastReadSeq: null, unreadCount: 1, unreadMentionCount: 0,
                recentAuthorAccountIds: ['account-a'], archivedAt: null,
                capabilities: { postMessages: true, rename: true, archive: true, restore: false,
                    askAgent: true, sendToSession: true, manageAccess: true, leave: false },
            } }));
        }, true, resource);
        // The real Action/HTTP adapter is the system boundary for the core reader;
        // every plugin mount must borrow this Account/Home repository's reads.
        const repository = getDiscussionRepository({ scope: lifetime.scope, address: lifetime.scope,
            client: { ...createDiscussionClient({ scope: lifetime.scope, availability: 'available' }),
                async get(discussionId, signal) {
                    const result = await executor.execute('discussion.get', { discussionId }, { surface: 'ui', serverId: lifetime.scope.serverId, signal });
                    return result.ok ? { kind: 'succeeded', value: DiscussionDetailsResultV1Schema.parse(result.result) }
                        : { kind: 'failed', errorCode: result.errorCode };
                } } });
        await repository.refreshSummary('discussion-a');
        const leaveCore = repository.mount({ discussionId: 'discussion-a', projection: 'summary' });
        const siblingWatches: (() => void)[] = [];
        for (let index = 0; index < 3; index++) siblingWatches.push(mountAnotherController().resourceStore!.getEntry(resource).subscribe(() => {}, true));
        const frame = hosted(controller);
        const events: unknown[] = [];
        let watch: Awaited<ReturnType<typeof native.api.watchResource>> | undefined;
        const publish = (cursor: number, entityId = 'discussion-a', accountId = 'account-a', kind: 'discussion' | 'session' = 'discussion') =>
            publishMountedDiscussionChanges({ serverId: lifetime.scope.serverId, accountId,
                changes: [{ cursor, kind, entityId, changedAt: cursor }] });
        const invalidations = () => frame.pushes.flatMap(value => {
            if (!value || typeof value !== 'object' || !('payload' in value)) return [];
            const wire = PluginUiHostApiWireEnvelopeV1Schema.safeParse(value.payload);
            if (!wire.success || wire.data.kind !== 'subscription' || wire.data.subscriptionId !== 'discussion-watch') return [];
            const event = PluginUiResourceSubscriptionEventV1Schema.parse(wire.data.event);
            return event.kind === 'invalidated' ? [event] : [];
        });
        try {
            const initial = await native.api.readResource(resource).catch((error: unknown) => {
                if (isPluginError(error)) throw new Error(JSON.stringify(error.data), { cause: error });
                throw error;
            });
            expect(JSON.parse(new TextDecoder().decode(initial.bytes))).toEqual({ discussionId: 'discussion-a', revision: 0 });
            watch = await native.api.watchResource(resource, event => { events.push(event); });
            await frame.send({ kind: 'negotiate', apiRange: '*' });
            expect((await frame.send({ kind: 'subscribe', method: 'watchResource', requestId: 'discussion-watch',
                subscriptionId: 'discussion-watch', payload: { resource } })).payload).toMatchObject({ kind: 'result' });
            const readsBefore = home!.requests.filter(request => request.path.startsWith('/v1/discussions/')).length;
            for (let index = 1; index <= 1000; index++) publish(index, 'other-discussion');
            publish(1001, 'discussion-a', 'other-account');
            publish(1002, 'discussion-a', 'account-a', 'session');
            await flushHookEffects();
            expect(events).toHaveLength(0);
            expect(invalidations()).toHaveLength(0);
            expect(home!.requests.filter(request => request.path.startsWith('/v1/discussions/'))).toHaveLength(readsBefore);
            publish(1003);
            await expect.poll(() => events.length).toBe(1);
            await expect.poll(() => invalidations().length).toBe(1);
            expect(events[0]).toMatchObject({ kind: 'invalidated' });
            const updated = await native.api.readResource(resource);
            expect(JSON.parse(new TextDecoder().decode(updated.bytes))).toEqual({ discussionId: 'discussion-a', revision: 1003 });
            expect(updated.digest).not.toBe(initial.digest);
            expect(JSON.stringify(frame.pushes)).not.toContain('Private title');
            expect(home!.requests.filter(request => request.path === '/v1/discussions/discussion-a')).toHaveLength(readsBefore + 1);
            publishMountedDiscussionChanges({ serverId: lifetime.scope.serverId, accountId: 'account-a', afterCursor: 1003,
                changes: [{ cursor: 1004, kind: 'discussion', entityId: 'discussion-a', changedAt: 1004, hint: {
                    v: 1, discussions: true, changes: { resource: true },
                    messageChanges: { latestSeq: 1, previousResourceCursor: 1003, previous: [] },
                } }] });
            await expect.poll(() => events.length).toBe(2);
            await expect.poll(() => invalidations().length).toBe(2);
            expect(events[1]).toMatchObject({ kind: 'invalidated', messageSeqs: [1] });
            expect(invalidations()[1]).toMatchObject({ messageSeqs: [1] });
            expect(home!.requests.filter(request => request.path.startsWith('/v1/discussions/'))).toHaveLength(readsBefore + 1);
            await expect(native.api.watchResource({ hostRead: 'discussion.get', input: { discussionId: 'outsider' } }, () => {})).rejects.toMatchObject({ code: 'plugin_resource_not_found' });
            expect((await frame.send({ kind: 'subscribe', method: 'watchResource', requestId: 'outside',
                subscriptionId: 'outside', payload: { resource: { hostRead: 'discussion.get', input: { discussionId: 'outsider' } } } })).payload)
                .toMatchObject({ kind: 'error', error: { code: 'plugin_resource_not_found' } });
            readable = false;
            publish(1005);
            await expect.poll(() => events.length).toBe(3);
            expect(events[2]).toMatchObject({ kind: 'error' });
            expect(invalidations()).toHaveLength(2);
            controller.dispose();
            publish(1006);
            await expect(native.api.readResource(resource)).rejects.toMatchObject({ code: 'stale_surface' });
        } finally { leaveCore(); siblingWatches.forEach(release => release()); await watch?.dispose(); frame.dispose(); native.dispose(); }
    });
    it('exports only selected fields through native and hosted executeAction, and refuses denied or retired mounts', async () => {
        let enabled = true;
        const { controller, native } = await mount(request => request.path === '/v2/usage/query'
            ? Response.json(accounting(10)) : undefined, () => enabled);
        const frame = hosted(controller);
        const input = UsageExportInputSchema.parse({ query: {}, format: 'json', fields: ['totals'] });
        const wireInput = projectNativeJsonValueForTransport(input);
        const bytes = (value: unknown) => JSON.parse(new TextDecoder().decode(decodeBase64(UsageFileResultSchema.parse(value).base64)));
        try {
            const exported = await native.api.executeAction('usage.export', input);
            expect(bytes(exported)).toMatchObject({ accounting: { totals: accounting(10).totals } });
            expect(Object.keys(bytes(exported).accounting)).toEqual(['totals']);
            await frame.send({ kind: 'negotiate', apiRange: '*' });
            const hostedExport = await frame.send({ kind: 'request', method: 'executeAction', requestId: 'export',
                payload: { action: 'usage.export', input: wireInput } });
            expect(hostedExport.payload).toMatchObject({ kind: 'result' });
            const payload = hostedExport.payload as { result: unknown };
            expect(bytes(payload.result)).toEqual(bytes(exported));
            enabled = false;
            await expect(native.api.executeAction('usage.export', input)).rejects.toMatchObject({ code: 'action_disabled' });
            expect((await frame.send({ kind: 'request', method: 'executeAction', requestId: 'denied-export',
                payload: { action: 'usage.export', input: wireInput } })).payload).toMatchObject({ kind: 'error', error: { code: 'action_disabled' } });
            controller.dispose();
            await expect(native.api.executeAction('usage.export', input)).rejects.toMatchObject({ code: 'stale_surface' });
            expect(await frame.send({ kind: 'request', method: 'executeAction', requestId: 'retired-export',
                payload: { action: 'usage.export', input: wireInput } })).toMatchObject({ kind: 'error', payload: { code: 'stale_surface' } });
        } finally { frame.dispose(); native.dispose(); }
    });
    it('delivers ready accounting to native and hosted readers while its comparison is still pending', async () => {
        const current = createDeferred<Response>();
        const comparison = createDeferred<Response>();
        const resource = { hostRead: 'usage.query' as const, input: { queries: [{ period: { startMs: 1000, endMs: 2000 } }] } };
        const { controller, native, hostEntry, lifetime } = await mount(request => {
            if (request.path !== '/v2/usage/query') return undefined;
            return UsageAnalyticsQueryRequestSchema.parse(request.body).dateRange?.startMs === 1000
                ? current.promise : comparison.promise;
        }, true, resource);
        const unwatchHost = hostEntry.subscribe(() => {}, true);
        const frame = hosted(controller);
        try {
            let answered = false;
            const readCurrent = native.api.readResource(resource).then(value => { answered = true; return value; });
            await expect.poll(() => hostEntry.getSnapshot().value !== undefined).toBe(true);
            expect(decodeUsageQueryResource(hostEntry.getSnapshot().value!).results[0]?.accounting).toBeUndefined();
            expect(answered).toBe(false);
            current.resolve(Response.json(accounting(10)));
            const nativeRead = await readCurrent;
            expect(decodeUsageQueryResource(hostEntry.getSnapshot().value!).results[0]?.accounting?.totals).toEqual(accounting(10).totals);
            expect(hostEntry.getSnapshot().pending).toBe('initial');
            expect(nativeRead.bytes).toEqual(hostEntry.getSnapshot().value!.bytes);
            const snapshots: PluginUiResourceSnapshot[] = [];
            function Probe() { snapshots.push(useLivePluginResource(resource).resource); return null; }
            const screen = await renderScreen(<PluginHostApiProviderInternal hostApi={native.api} resourceStore={controller.resourceStore}
                accountLifetime={lifetime} mountedPluginId="acme.usage"><Probe /></PluginHostApiProviderInternal>);
            try {
                await frame.send({ kind: 'negotiate', apiRange: '*' });
                const watch = await frame.send({ kind: 'subscribe', method: 'watchResource', requestId: 'held-watch',
                    subscriptionId: 'held-watch', payload: { resource } });
                expect(watch.payload).toMatchObject({ kind: 'result', result: { digest: nativeRead.digest } });
                comparison.resolve(Response.json(accounting(20)));
                await act(async () => { await expect.poll(() => hostEntry.getSnapshot().pending).toBe('idle'); });
                await flushHookEffects();
                expect(snapshots.at(-1)).toBe(hostEntry.getSnapshot());
                const digest = hostEntry.getSnapshot().value!.digest;
                expect(digest).not.toBe(nativeRead.digest);
                expect(frame.pushes).toContainEqual(expect.objectContaining({ payload: expect.objectContaining({ kind: 'subscription',
                    event: expect.objectContaining({ kind: 'invalidated', digest }) }) }));
                const read = await frame.send({ kind: 'request', method: 'readResource', requestId: 'held-read', payload: { resource } });
                expect(read.payload).toMatchObject({ kind: 'result', result: { digest } });
            } finally { await act(async () => screen.tree.unmount()); }
        } finally { current.resolve(Response.json(accounting(10))); comparison.resolve(Response.json(accounting(20))); frame.dispose(); native.dispose(); unwatchHost(); }
    });

    it('borrows the host widget entry for a native live hook and delivers the same progressive hosted read', async () => {
        let tokens = 10;
        const { controller, native, hostEntry, lifetime } = await mount(request => request.path === '/v2/usage/query'
            ? Response.json(accounting(tokens)) : undefined);
        // Keep the real host-widget demand active while native and hosted consumers join.
        const unwatchHost = hostEntry.subscribe(() => {}, true);
        await settleUsageDetail(hostEntry);
        const nativeRead = await native.api.readResource(reference);
        const queriesBefore = home!.requests.filter(request => request.path === '/v2/usage/query').length;
        const snapshots: PluginUiResourceSnapshot[] = [];
        function Probe() { snapshots.push(useLivePluginResource(reference).resource); return null; }
        const screen = await renderScreen(<PluginHostApiProviderInternal hostApi={native.api} resourceStore={controller.resourceStore}
            accountLifetime={lifetime} mountedPluginId="acme.usage"><Probe /></PluginHostApiProviderInternal>);
        await flushHookEffects({ cycles: 20 });
        expect(snapshots.at(-1)?.value).toBeDefined();
        expect(snapshots.at(-1)).toBe(hostEntry.getSnapshot());
        const frame = hosted(controller);
        try {
            await frame.send({ kind: 'negotiate', apiRange: '*' });
            const watch = await frame.send({ kind: 'subscribe', method: 'watchResource', requestId: 'watch', subscriptionId: 'usage-watch', payload: { resource: reference } });
            expect(watch.payload).toMatchObject({ kind: 'result', result: { digest: nativeRead.digest } });
            const read = await frame.send({ kind: 'request', method: 'readResource', requestId: 'read', payload: { resource: reference } });
            expect(read.payload).toMatchObject({ kind: 'result', result: { digest: nativeRead.digest } });
            expect(home!.requests.filter(request => request.path === '/v2/usage/query')).toHaveLength(queriesBefore);
            await act(async () => { tokens = 20; invalidateUsageQueryResources(lifetime);
                await expect.poll(() => decodeUsageQueryResource(hostEntry.getSnapshot().value!).results[0]?.accounting?.totals.tokens.input)
                    .toBe(20); });
            await flushHookEffects({ cycles: 20 });
            expect(snapshots.at(-1)).toBe(hostEntry.getSnapshot());
            expect(home!.requests.filter(request => request.path === '/v2/usage/query')).toHaveLength(queriesBefore + 1);
            const digest = hostEntry.getSnapshot().value!.digest;
            expect(digest).not.toBe(nativeRead.digest);
            expect(frame.pushes).toContainEqual(expect.objectContaining({ payload: expect.objectContaining({ kind: 'subscription',
                event: expect.objectContaining({ kind: 'invalidated', digest }) }) }));
            const progressive = await frame.send({ kind: 'request', method: 'readResource', requestId: 'progressive-read', payload: { resource: reference } });
            expect(progressive.payload).toMatchObject({ kind: 'result', result: { digest } });
            expect(home!.requests.filter(request => request.path === '/v2/usage/query')).toHaveLength(queriesBefore + 1);
            await act(async () => { controller.dispose(); });
            await flushHookEffects();
            expect(snapshots.at(-1)?.value).toBeUndefined();
            expect(hostEntry.getSnapshot().value).toBeDefined();
            await expect(native.api.readResource(reference)).rejects.toMatchObject({ code: 'stale_surface' });
            await expect(native.api.watchResource(reference, () => {})).rejects.toMatchObject({ code: 'stale_surface' });
            const retiredMessages: readonly PluginUiJsonObjectV1[] = [
                { kind: 'request', method: 'readResource', requestId: 'retired-read', payload: { resource: reference } },
                { kind: 'subscribe', method: 'watchResource', requestId: 'retired-watch', subscriptionId: 'retired-watch', payload: { resource: reference } },
            ];
            for (const message of retiredMessages) {
                expect(await frame.send(message)).toMatchObject({ kind: 'error', payload: { code: 'stale_surface' } });
            }
        } finally { frame.dispose(); await act(async () => { screen.tree.unmount(); }); native.dispose(); unwatchHost(); }
    });

    it('refuses native and hosted reads and watches when canonical Action settings deny admission', async () => {
        const { controller, native } = await mount(() => undefined, false);
        for (const resource of [reference, quotaReference]) {
            await expect(native.api.readResource(resource)).rejects.toMatchObject({ code: 'action_disabled' });
            await expect(native.api.watchResource(resource, () => {})).rejects.toMatchObject({ code: 'action_disabled' });
            const snapshot = await controller.resourceStore!.getEntry(resource).refresh();
            expect(snapshot).toMatchObject({ error: { code: 'action_disabled' } });
            expect(snapshot.value).toBeUndefined();
        }
        const frame = hosted(controller);
        try {
            await frame.send({ kind: 'negotiate', apiRange: '*' });
            for (const [index, resource] of [reference, quotaReference].entries()) {
                const deniedMessages: readonly PluginUiJsonObjectV1[] = [
                    { kind: 'request', method: 'readResource', requestId: `denied-read-${index}`, payload: { resource } },
                    { kind: 'subscribe', method: 'watchResource', requestId: `denied-watch-${index}`, subscriptionId: `denied-watch-${index}`, payload: { resource } },
                ];
                for (const message of deniedMessages) {
                    const result = await frame.send(message);
                    expect(result.payload).toMatchObject({ kind: 'error', error: { code: 'action_disabled' } });
                }
            }
            expect(home!.requests.filter(request => request.path === '/v2/usage/query' || request.path.includes('/provider-account-usage/'))).toEqual([]);
        } finally { frame.dispose(); native.dispose(); }
    });

    it('carries the public Team quota refusal through native and the hosted SDK without reading personal quota', async () => {
        const resource = {
            hostRead: 'connectedServices.quota.get', input: { teamCredential: { resourceId: 'team-share-42' } },
        } satisfies PluginUiHostReadReferenceV1;
        const { controller, native } = await mount(() => undefined);
        const code = 'plugin_quota_personal_scope_required';
        try {
            await expect(native.api.readResource(resource)).rejects.toMatchObject({ code });
            await expect(native.api.watchResource(resource, () => {})).rejects.toMatchObject({ code });
            const { client, handler } = await connectHostedWebActionClient({
                requestSurface: controller.surfaceContext,
                surface: createPluginSurfaceContextFixture({
                    mount: { kind: 'destination', destination: { pluginId: 'acme.usage', localId: 'summary' }, container: 'appPage' },
                    target: { kind: 'app' },
                }),
                identity: { instanceId: 'usage-frame', mountNonce: 'usage-frame-nonce' },
                methods: controller.installedMethods,
                handleRequest: controller.hostApi.handleRequest,
                withPushChannel: true,
            });
            try {
                await expect(client.readResource(resource)).rejects.toMatchObject({ code });
                await expect(client.watchResource(resource, () => {})).rejects.toMatchObject({ code });
            } finally { handler.dispose(); }
            expect(home!.requests.filter(request => request.path.includes('/provider-account-usage/'))).toEqual([]);
        } finally { native.dispose(); }
    });

    it('borrows the canonical quota entry for native hooks and hosted reads and watches', async () => {
        const { controller, native, lifetime } = await mount(request => {
            if (request.path === '/v4/connect/qualified/provider-account-usage/sources/resolve') return Response.json({ error: 'not_found' }, { status: 404 });
            if (request.path === '/v2/pending/reset-starts/read') return Response.json({ entries: [] });
            return undefined;
        });
        const account = await captureLazyActionAccountContext(lifetime.scope.serverId);
        const hostEntry = getUsageQueryResourceStore(account).getEntry(quotaReference);
        account.dispose();
        const read = await native.api.readResource(quotaReference);
        expect(JSON.parse(new TextDecoder().decode(read.bytes))).toMatchObject({ source: quotaReference.input.source, current: null });
        const snapshots: PluginUiResourceSnapshot[] = [];
        function Probe() { snapshots.push(useLivePluginResource(quotaReference).resource); return null; }
        const screen = await renderScreen(<PluginHostApiProviderInternal hostApi={native.api} resourceStore={controller.resourceStore}
            accountLifetime={lifetime} mountedPluginId="acme.usage"><Probe /></PluginHostApiProviderInternal>);
        await flushHookEffects({ cycles: 20 });
        expect(snapshots.at(-1)).toBe(hostEntry.getSnapshot());
        const frame = hosted(controller);
        try {
            await frame.send({ kind: 'negotiate', apiRange: '*' });
            const watch = await frame.send({ kind: 'subscribe', method: 'watchResource', requestId: 'quota-watch', subscriptionId: 'quota-watch', payload: { resource: quotaReference } });
            expect(watch.payload).toMatchObject({ kind: 'result', result: { digest: read.digest } });
            const result = await frame.send({ kind: 'request', method: 'readResource', requestId: 'quota-read', payload: { resource: quotaReference } });
            expect(result.payload).toMatchObject({ kind: 'result', result: { digest: read.digest } });
            expect(home!.requests.filter(request => request.path.includes('/provider-account-usage/'))
                .every(request => request.method === 'GET')).toBe(true);
        } finally { frame.dispose(); await act(async () => { screen.tree.unmount(); }); native.dispose(); }
    });

    it('withdraws native and hosted visibility when Action admission is revoked before a progressive update', async () => {
        let enabled = true;
        let tokens = 10;
        const { controller, native, hostEntry, lifetime } = await mount(request => request.path === '/v2/usage/query'
            ? Response.json(accounting(tokens)) : undefined, () => enabled);
        await native.api.readResource(reference);
        const snapshots: PluginUiResourceSnapshot[] = [];
        function Probe() { snapshots.push(useLivePluginResource(reference).resource); return null; }
        const screen = await renderScreen(<PluginHostApiProviderInternal hostApi={native.api} resourceStore={controller.resourceStore}
            accountLifetime={lifetime} mountedPluginId="acme.usage"><Probe /></PluginHostApiProviderInternal>);
        await flushHookEffects({ cycles: 20 });
        expect(snapshots.at(-1)?.value).toBeDefined();
        const frame = hosted(controller);
        try {
            await frame.send({ kind: 'negotiate', apiRange: '*' });
            await frame.send({ kind: 'subscribe', method: 'watchResource', requestId: 'watch', subscriptionId: 'revoked-watch', payload: { resource: reference } });
            await act(async () => { enabled = false; tokens = 99; invalidateUsageQueryResources(lifetime); });
            await expect.poll(() => controller.resourceStore!.getEntry(reference).getSnapshot().error?.code).toBe('action_disabled');
            await flushHookEffects({ cycles: 20 });
            expect(snapshots.at(-1)?.value).toBeUndefined();
            expect(snapshots.at(-1)?.error?.code).toBe('action_disabled');
            expect(frame.pushes).toContainEqual(expect.objectContaining({ payload: expect.objectContaining({ kind: 'subscription',
                event: expect.objectContaining({ kind: 'error', code: 'denied' }) }) }));
            expect(frame.pushes).not.toContainEqual(expect.objectContaining({ payload: expect.objectContaining({ kind: 'subscription',
                event: expect.objectContaining({ kind: 'invalidated', digest: hostEntry.getSnapshot().digest }) }) }));
        } finally { frame.dispose(); await act(async () => { screen.tree.unmount(); }); native.dispose(); }
    });

    it('does not reuse an earlier admission for a subsequent cached native or hosted read', async () => {
        let enabled = true;
        const { controller, native, hostEntry } = await mount(request => request.path === '/v2/usage/query'
            ? Response.json(accounting(10)) : undefined, () => enabled);
        const unwatchHost = hostEntry.subscribe(() => {}, true);
        await settleUsageDetail(hostEntry);
        await native.api.readResource(reference);
        const queriesBefore = home!.requests.filter(request => request.path === '/v2/usage/query').length;
        enabled = false;
        await expect(native.api.readResource(reference)).rejects.toMatchObject({ code: 'action_disabled' });
        const frame = hosted(controller);
        try {
            await frame.send({ kind: 'negotiate', apiRange: '*' });
            const result = await frame.send({ kind: 'request', method: 'readResource', requestId: 'cached-read', payload: { resource: reference } });
            expect(result.payload).toMatchObject({ kind: 'error', error: { code: 'action_disabled' } });
            expect(home!.requests.filter(request => request.path === '/v2/usage/query')).toHaveLength(queriesBefore);
        } finally { frame.dispose(); native.dispose(); unwatchHost(); }
    });

    it('cancels a native read before snapshot admission and withholds later results after mount retirement', async () => {
        const delayed = createDeferred<Response>();
        const { controller, native } = await mount(request => request.path === '/v2/usage/query' ? delayed.promise : undefined);
        const abort = new AbortController();
        const pending = native.api.readResource(reference, { signal: abort.signal });
        const rejected = expect(pending).rejects.toMatchObject({ code: 'unavailable' });
        // Usage publishes source-only progress before accounting settles. Cancel
        // before the first snapshot; a completed progress read cannot be retracted.
        abort.abort(); controller.dispose(); delayed.resolve(Response.json(accounting(99)));
        await rejected;
        await flushHookEffects({ cycles: 20 });
        expect(controller.resourceStore!.getEntry(reference).getSnapshot().value).toBeUndefined();
        native.dispose();
    });
});
