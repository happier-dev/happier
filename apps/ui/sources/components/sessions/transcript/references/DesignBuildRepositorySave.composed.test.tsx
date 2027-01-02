import { act } from 'react-test-renderer';
import { expect, it, onTestFinished, vi } from 'vitest';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ActionInvokeInputSchema } from '@happier-dev/protocol/actions/actionInvokeInput';
import { ArtifactDesignBuildDecisionWriteV1Schema } from '@happier-dev/protocol/artifacts/artifactDesignBuildV1';
import { ArtifactDesignBuildUploadV1Schema } from '@happier-dev/protocol/artifacts/artifactDesignBuildUploadV1';
import { refuseAgentActionWithoutRequesterSignInV1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { buildDeferredDaemonProjectionSections, PluginProjectedActionV2Schema, PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createRpcCallError, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { buildSessionMediaCategoryDirectory, buildSessionMediaSessionDirectory } from '@happier-dev/protocol/sessions/messages/sessionMediaV1';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from '@happier-dev/plugins-design/action-ids';
import { decodeBinaryUploadMetadataV1 } from '@happier-dev/transfers';
import { normalizeRawMessage } from '@happier-dev/session-core/raw';
import { createReducer, reducer } from '@happier-dev/session-core/reducer';
import { createDeferred, renderScreen } from '@/dev/testkit';
import { createMachineMetadataFixture, createHydratedPlainMachineFixture, createMachineReadBatchResponseFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { createPlainSessionByIdResponseFixture, createSessionAccessFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { createWorkspaceFileDownloadHarness } from '@/dev/testkit/harness/workspaceFileDownloadHarness';

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({}).module);

const sessionId = 'repository-build-session';
const repoMachineId = 'studio-machine';
const saveButton = 'transcript-design-build-save';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAIAAAUAAen63NgAAAAASUVORK5CYII=', 'base64');
const firstCheckout = { id: 'repository', rootPath: '/work/storefront' };
const literalRootName = ['store', 'front', ''].join(String.fromCharCode(92));
const literalCheckout = { id: 'literal-checkout', rootPath: `/work/${literalRootName}` };
const secondCheckout = { id: 'other-repository', rootPath: String.raw`D:\work\storefront` };
const basis = { manifestHash: 'a'.repeat(64), files: {} };

async function reduceMcpFailure(provider: 'claude' | 'codex', input: unknown, failure: ActionExecuteFailure) {
    const formatterModule = '../../../../../../cli/src/mcp/server/formatHappierMcpToolFailure';
    const { formatHappierMcpToolFailure } = await vi.importActual<{
        formatHappierMcpToolFailure: (failure: ActionExecuteFailure) => { isError: boolean; content: readonly unknown[] };
    }>(formatterModule);
    const tool = reduceMcpResult(provider, input, formatHappierMcpToolFailure(failure));
    expect(tool.state).toBe('error');
    return tool;
}

function reduceMcpResult(provider: 'claude' | 'codex', input: unknown, formatted: { isError: boolean; content: readonly unknown[] }) {
    const name = 'mcp__happier__action_execute';
    const callId = 'repository-build-call';
    const call = provider === 'claude' ? {
        type: 'output', data: { type: 'assistant', uuid: 'call', message: {
            role: 'assistant', content: [{ type: 'tool_use', id: callId, name, input }],
        } },
    } : { type: 'codex', data: { type: 'tool-call', callId, name, input, id: 'call' } };
    const result = provider === 'claude' ? {
        type: 'output', data: { type: 'user', uuid: 'result', message: {
            role: 'user', content: [{ type: 'tool_result', tool_use_id: callId, is_error: formatted.isError, content: formatted.content }],
        } },
    } : { type: 'codex', data: { type: 'tool-result', callId, id: 'result', output: formatted, isError: formatted.isError } };
    const normalized = [call, result].map((content, index) => normalizeRawMessage(
        index === 0 ? 'call' : 'result', null, index + 1, { role: 'agent', content }, { seq: index + 1 },
    ));
    const [calling, answered] = normalized;
    if (!calling || !answered) throw new Error('Expected the provider tool call and result to normalize');
    const message = reducer(createReducer(), [calling, answered]).messages.find(item => item.kind === 'tool-call');
    if (!message) throw new Error('Expected a transcript tool call');
    return message.tool;
}

const failedLook = { title: 'Two sizes did not open', reason: 'The simulator did not start', viewIds: ['tablet', 'watch'] };
const failedViews = [
    { id: 'tablet', frameId: 'checkout', viewportId: 'tablet', modeId: 'light', label: 'Tablet landscape',
        missing: { reference: 'The reference was not captured.', built: 'Simulator unavailable' } },
    { id: 'watch', frameId: 'checkout', viewportId: 'watch', modeId: 'light', label: 'Watch',
        missing: { reference: 'The reference was not captured.', built: 'Simulator unavailable' } },
];


it.each(['save', 'widened', 'other-checkout', 'other-design', 'cancel', 'denied', 'refused', 'offline', 'agent', 'agent-codex', 'restricted-codex', 'unexpected-claude',
    'agent-partial', 'agent-partial-codex', 'agent-none', 'save-partial', 'save-partial-decision-refused', 'save-none', 'save-none-receipt-mismatch', 'save-none-receipt-mismatch-access-error', 'unexpected-codex', 'session-checkout', 'session-checkout-widened', 'posix-backslash', 'withdrawn-warm', 'withdrawn-cold', 'guest-restricted-to-full', 'guest-unknown-restricted', 'guest-unknown-restricted-manage', 'restricted-owner-manager', 'withdrawn-at-mint', 'home-503', 'home-429',
    'reference-second-fails', 'reference-source-changed', 'reference-capture-failed', 'reference-first-fails', 'reference-all-fail',
    'reference-viewport-unavailable', 'reference-mode-unavailable', 'reference-unknown-draw-error', 'reference-unusable-picture',
    'reference-not-shared', 'reference-restricted',
    'reference-resend-combined', 'reference-resend-render-only', 'reference-resend-accepted', 'resend-whole',
    'reference-existing-pair', 'reference-second-denied', 'reference-second-cancelled', 'reference-second-offline', 'reference-retry',
    'reference-http-403', 'reference-http-401'] as const)(
    'handles a repository Build press for %s', async mode => {
    const withdrawal = mode === 'withdrawn-warm' || mode === 'withdrawn-cold';
    let shareWithdrawn = false;
    const restrictedToFull = mode === 'guest-restricted-to-full';
    const unknownRestricted = mode === 'guest-unknown-restricted' || mode === 'guest-unknown-restricted-manage';
    const restrictedOwnerOrManager = mode === 'restricted-owner-manager';
    const withdrawnAtMint = mode === 'withdrawn-at-mint';
    const guest = restrictedToFull || unknownRestricted || withdrawnAtMint;
    const custodian = { accountId: 'studio-owner', displayName: 'Studio owner' };
    const restrictedCopy = 'You have Restricted access to this computer. To work with designs in its folders, ask Studio owner for Full access.';
    const multipleReferences = mode.startsWith('reference-');
    const resend = mode.startsWith('reference-resend-') || mode === 'resend-whole';
    const callerFailure = mode === 'reference-resend-combined' || mode === 'reference-resend-accepted';
    const deniedAfterDraw = mode === 'reference-http-401' || mode === 'reference-http-403';
    const accessRefusal = deniedAfterDraw || mode === 'reference-not-shared' || mode === 'reference-restricted';
    const captureOrder = mode === 'reference-first-fails' ? ['tablet', 'narrow']
        : mode === 'reference-existing-pair' ? ['tablet'] : ['narrow', 'tablet'];
    const personPartial = mode === 'save-partial' || mode === 'save-partial-decision-refused';
    const partial = mode === 'agent-partial' || mode === 'agent-partial-codex' || personPartial;
    const receiptMismatch = mode === 'save-none-receipt-mismatch' || mode === 'save-none-receipt-mismatch-access-error';
    const cannotDrawReference = mode === 'save-none' || receiptMismatch;
    const nothingNew = mode === 'agent-none' || cannotDrawReference;
    const newestBuildNumber = receiptMismatch ? 2 : 1;
    const ownCheckout = mode === 'session-checkout' || mode === 'session-checkout-widened';
    const widened = mode === 'widened' || mode === 'session-checkout-widened';
    const checkout = mode === 'other-checkout' ? secondCheckout : mode === 'posix-backslash' ? literalCheckout : firstCheckout;
    const repo = { kind: 'repo', workspaceId: checkout.id, machineId: repoMachineId,
        path: mode === 'other-design' ? '.happier/designs/other/work.json' : '.happier/designs/checkout/work.json' };
    const displayedPath = mode === 'other-checkout' ? String.raw`D:\work\storefront\.happier\designs\checkout\work.json`
        : mode === 'posix-backslash' ? `${literalCheckout.rootPath}/.happier/designs/checkout/work.json`
            : mode === 'other-design' ? '/work/storefront/.happier/designs/other/work.json'
            : '/work/storefront/.happier/designs/checkout/work.json';
    const transfer = await createWorkspaceFileDownloadHarness({ host: 'desktop', bytes: png, name: 'built.png' });
    onTestFinished(async () => { vi.restoreAllMocks(); await transfer.reset(); });
    const { homes: home, accountScope: { serverId, accountId } } = transfer;
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverProfiles');
    const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
    const active = getActiveServerSnapshot();
    const credentials = await TokenStorage.getCredentialsForServerUrl(active.serverUrl, { serverId: active.serverId });
    if (!credentials) throw new Error('Missing fixture credentials');
    await restoreConnectionToActiveServer(credentials);
    const { settleInitialHomeReadsForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
    await settleInitialHomeReadsForTest();
    const { loadBundledPluginUiArtifacts } = await import('@/sync/domains/plugins/availability/bundledPluginUiArtifactsLoader');
    await loadBundledPluginUiArtifacts();
    const { manifest, activateAccount } = await import('@happier-dev/plugins-design/manifest');
    const { designWorkDocument } = await import('../../../../../../../packages/plugins/design/src/artifacts/designWorkCreation');
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { installPortableAccountPluginReleaseForTest } = await import('@/dev/testkit/harness/portableAccountPlugin');
    const { replacePluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
    const { getStorage } = await import('@/sync/domains/state/storageStore');
    const { t } = await import('@/text');
    const [{ hashBinaryContent }, { sealArtifactBinaryContent }] = await Promise.all([
        import('@/sync/encryption/binaryContent'), import('@/sync/domains/artifacts/artifactBinaryContent'),
    ]);
    const { Modal } = await import('@/modal');
    const { ToolTimelineRow } = await import('@/components/tools/shell/views/ToolTimelineRow');
    const { AppSessionTranscriptSourceProvider } = await import('../source/appSessionTranscriptSource');
    await import('./DesignBuildActionResultReference');
    const account = await captureLazyActionAccountContext(serverId);
    onTestFinished(() => account.dispose());
    replacePluginAccountAvailabilityProjection({
        scope: transfer.accountScope, snapshot: { availabilityCursor: 1, snapshots: [], materializations: [], intentReads: [] },
    });
    const installed = await installPortableAccountPluginReleaseForTest({ manifest, activate: activateAccount, accountLifetime: account.accountLifetime });
    onTestFinished(() => installed.dispose());
    await home.setActionPolicy(serverId, ACTION_INVOKE_ACTION_ID_V1, 'ui', 'allowed');
    const { header, snapshot } = designWorkDocument({ title: 'Checkout' });
    const { artifactId } = await account.createArtifactDocument({ header, body: snapshot });
    const savePath = `/v1/artifacts/${artifactId}/design-builds`;
    const session = createSessionFixture({
        id: sessionId, serverId, ownerAccountId: accountId, access: createSessionAccessFixture('owner'),
        metadata: { path: transfer.scope.rootPath, machineId: ownCheckout ? repoMachineId : cannotDrawReference ? undefined : transfer.scope.machineId, homeDir: '/home/person', host: 'session-computer' },
    });
    const store = getStorage();
    store.setState({ sessions: { ...store.getState().sessions, [sessionId]: session } });
    home.answer(serverId, `GET /v2/sessions/${sessionId}`, { body: createPlainSessionByIdResponseFixture(session) });
    const metadata = createMachineMetadataFixture({ displayName: 'Studio' });
    const repoMachine = createHydratedPlainMachineFixture({ id: repoMachineId, accountId,
        machine: { metadata, active: mode !== 'offline', activeAt: Date.now(),
            ...(guest ? { access: { custodian, role: 'use', resourceMode: 'plain', accessState: 'ready' } } : {}),
            ...(restrictedToFull || restrictedOwnerOrManager ? { accessClass: 'restricted' } : {}),
            ...(withdrawnAtMint ? { accessClass: 'full' } : {}),
        } });
    const sessionMachine = store.getState().machines[transfer.scope.machineId];
    if (!sessionMachine) throw new Error('Missing Session computer');
    const serverIdentityId = account.serverIdentityId;
    if (!serverIdentityId) throw new Error('Missing Home identity');
    const rowsRoute = `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`;
    const rows = { body: createPlainProjectAccountRowListFixture({ workspaceRefs: [firstCheckout, secondCheckout, literalCheckout].map(entry => ({
        ...entry, machineId: repoMachineId, serverId, label: 'Storefront', createdAtMs: 1,
    })) }) };
    const status = mode === 'home-503' ? 503 : mode === 'home-429' ? 429 : undefined;
    home.answer(serverId, rowsRoute, status ? { status, body: { error: 'temporarily_unavailable' } } : rows);
    const reader = { principal: { kind: 'account', accountId: 'new-reader' }, display: { kind: 'person', name: 'New Reader' } };
    home.answer(serverId, `POST ${savePath}/admission`, widened
        ? { status: 409, body: { error: 'artifact_design_build_audience_widened', buildNumber: 1, readers: [reader] } }
        : { select: (_input, { init }) => {
            const { requestId } = JSON.parse(String(init?.body));
            const kept = uploads.findIndex(upload => upload.requestId === requestId) + 1;
            // In the race, the other window's receipt for Build 1 arrives before the card reads it.
            return { body: { readers: [], ...(kept || (receiptMismatch && decided.version > 0) ? { savedBuildNumber: kept || 1 } : {}) } };
        } });
    const uploads: ReturnType<typeof ArtifactDesignBuildUploadV1Schema.parse>[] = [];
    home.answer(serverId, `POST ${savePath}`, { async select(_input, { init }) {
        const body = init?.body;
        const frame = Buffer.from(body && typeof body === 'object' && 'uri' in body && typeof body.uri === 'string'
            ? await new (await import('expo-file-system')).File(body.uri).bytes()
            : new Uint8Array(await new Response(body).arrayBuffer()));
        const headerEnd = frame.indexOf(10);
        const upload = ArtifactDesignBuildUploadV1Schema.parse(decodeBinaryUploadMetadataV1(frame.subarray(0, headerEnd)));
        expect(frame.subarray(headerEnd + 1)).toEqual(Buffer.concat(upload.blobs.map(() => png)));
        uploads.push(upload);
        let offset = headerEnd + 1;
        for (const { blobId, upload: blob } of upload.blobs) {
            if (!blob) throw new Error('Missing uploaded picture');
            const picture = frame.subarray(offset, offset + blob.storedSizeBytes);
            offset += blob.storedSizeBytes;
            home.answer(serverId, `GET /v1/artifacts/${artifactId}/blobs/${blobId}`, {
                body: { blobId, content: await sealArtifactBinaryContent(picture, 'plain', null) },
            });
        }
        return { body: { number: uploads.length } };
    } });
    if (multipleReferences) {
        home.answer(serverId, `GET ${savePath}`, { select: () => ({
            body: { builds: uploads.map(({ manifest }, index) => ({ number: index + 1, createdAt: 1, bytes: png.length, manifest })).reverse() },
        }) });
    }
    if (mode === 'reference-retry') {
        home.answer(serverId, `GET ${savePath}/2`, { select: () => ({
            body: { number: 2, bytes: png.length * 2, createdAt: 1, manifest: uploads[1]?.manifest },
        }) });
    }
    home.answer(serverId, `GET ${savePath}/${newestBuildNumber}`, { select: () => ({
        body: { number: newestBuildNumber, bytes: png.length * 2, createdAt: 1, manifest: nothingNew ? olderManifest : uploads[0]?.manifest },
    }) });
    const olderPicture = { blobId: 'f86876b8-2fa5-44bc-8cb3-c1d938d59f18', sha256: hashBinaryContent(png), mime: 'image/png', sizeBytes: png.length, width: 1, height: 1 };
    const olderManifest = { t: 'plain', v: {
        v: 1, design: { serverId, artifactId }, author: { kind: 'agent', accountId, sessionId }, sessionId,
        selection: { kind: 'revision', revision: { headerVersion: 1, bodyVersion: 1 } },
        views: [{ id: 'phone', frameId: 'checkout', viewportId: 'narrow', modeId: 'light', reference: olderPicture, built: olderPicture }],
    } };
    const accessRead = createDeferred<void>();
    const accessRequested = vi.fn();
    home.answer(serverId, `GET ${savePath}/summaries?projection=newest`, { async select() {
        if (receiptMismatch && decided.version > 0) {
            accessRequested();
            await accessRead.promise;
            if (mode === 'save-none-receipt-mismatch-access-error') return { status: 503, body: { error: 'artifact_content_unavailable' } };
        }
        return { body: { builds: [], newestBuildNumber: multipleReferences ? uploads.length || null
            : nothingNew || uploads.length ? newestBuildNumber : null } };
    } });
    const readWithDecisions = { select: () => ({
        body: { number: newestBuildNumber, bytes: png.length * 2, createdAt: 1, manifest: nothingNew ? olderManifest : uploads[0]?.manifest,
            decisionSnapshot: decided },
    }) };
    home.answer(serverId, `GET ${savePath}/${newestBuildNumber}?includeDecisions=true`, readWithDecisions);
    home.answer(serverId, `GET ${savePath}/${newestBuildNumber}?includeDecisions=withLaterBuilds`, readWithDecisions);
    let decided: { version: number; decisions?: unknown } = { version: 0 };
    home.answer(serverId, `PUT ${savePath}/${newestBuildNumber}/decisions`, { select(_input, { init }) {
        const { expectedVersion, decisions } = ArtifactDesignBuildDecisionWriteV1Schema.parse(JSON.parse(String(init?.body)));
        if (mode === 'save-partial-decision-refused') return { status: 503, body: { error: 'artifact_content_unavailable' } };
        decided = { version: expectedVersion + 1, decisions };
        return { body: { number: newestBuildNumber } };
    } });
    let retryingReference = false;
    const screenshot = vi.fn((_viewportId?: string) => ({ pngBase64: png.toString('base64'), width: 1, height: 1 }));
    const machinesResponse = await account.request('/v1/machines', {}, { includeAuth: true });
    const machineRows = await machinesResponse.json();
    const repositoryBoundary = await answerExternalActionAccountForHome(home, serverId, {
        machineId: repoMachineId, tokenEpoch: 0, actionId: ACTION_INVOKE_ACTION_ID_V1, requesterInvocation: 'optional',
        machine: { metadata, active: mode !== 'offline', activeAt: Date.now() },
        ...(withdrawal || guest ? { custodian, accessClass: unknownRestricted ? 'restricted' as const : 'full' as const } : {}),
        ...(guest ? { sharedMachineRole: 'use' } : {}),
        execute(input, context) {
            expect(context.target).toEqual({ kind: 'machine', machineId: repoMachineId });
            expect(context.authorization?.binding.accountId).toBe(accountId);
            expect(context.invocation).toMatchObject({ surface: 'ui', authority: 'present_user', caller: { kind: 'host' } });
            const checked = ActionInvokeInputSchema.parse(input);
            const viewportId = retryingReference ? 'tablet' : multipleReferences ? captureOrder[screenshot.mock.calls.length] : 'narrow';
            expect(checked).toMatchObject({
                action: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.screenshot },
                input: { ref: repo, repoSaveBasis: basis, frameId: 'checkout', frameRevision: 7, viewportId, modeId: 'light' },
            });
            const picture = screenshot(viewportId);
            if (mode === 'reference-second-offline') {
                home.answer(serverId, `POST /v1/actions/${ACTION_INVOKE_ACTION_ID_V1}/execution-authorization`, {
                    status: 409, body: { error: 'invalid_request', code: 'target_unavailable',
                        diagnostic: { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' } },
                });
            }
            if (viewportId === 'narrow' && deniedAfterDraw) {
                const status = mode === 'reference-http-401' ? 401 : 403;
                const error = status === 401 ? 'invalid_token' : 'credential_scope_denied';
                home.answer(serverId, `POST /v1/actions/${ACTION_INVOKE_ACTION_ID_V1}/execution-authorization`, {
                    status, body: { error, failureCause: {
                        phase: 'execution_authorization', errorClass: 'Error', errorCode: error, httpStatus: status,
                    } },
                });
            }
            if (!multipleReferences || retryingReference) return picture;
            if (mode === 'reference-all-fail' && viewportId === 'narrow') return { errorCode: 'design_renderer_unavailable' };
            if (viewportId !== 'tablet') return picture;
            switch (mode) {
                case 'reference-viewport-unavailable': return { errorCode: 'design_viewport_unavailable' };
                case 'reference-mode-unavailable': return { errorCode: 'design_mode_unavailable' };
                case 'reference-unknown-draw-error': return { errorCode: 'test_new_size_capture_failure' };
                case 'reference-unusable-picture': return { ...picture, pngBase64: 'Zg==' };
                case 'reference-not-shared': return { errorCode: 'access-denied' };
                case 'reference-restricted':
                case 'reference-second-denied': return { errorCode: 'access_denied' };
                case 'reference-second-cancelled': return { errorCode: 'cancelled' };
                case 'reference-first-fails': return { errorCode: 'design_renderer_unavailable' };
                case 'reference-source-changed': return { errorCode: 'version_mismatch' };
                case 'reference-capture-failed': return { errorCode: 'capture_failed' };
                default: return { errorCode: 'source_unavailable' };
            }
        },
        failure: (result) => result && typeof result === 'object' && 'errorCode' in result && typeof result.errorCode === 'string'
            ? { errorCode: result.errorCode, error: result.errorCode, effectAttempted: false,
                ...(mode === 'reference-restricted' ? { failureCause: {
                    phase: 'execution_authorization', errorClass: 'RpcError', errorCode: 'access_denied',
                    nativeErrorReason: 'restricted_machine', httpStatus: null,
                } } : {}) }
            : mode === 'refused' ? { errorCode: 'access_denied', error: 'Path is outside the admitted checkout', effectAttempted: false }
            : mode === 'denied' ? { errorCode: 'source_unavailable', error: 'Open this Project on the Machine with this checkout.', effectAttempted: false } : null,
    });
    if (unknownRestricted) {
        home.answer(serverId, `POST /v1/actions/${ACTION_INVOKE_ACTION_ID_V1}/execution-authorization`,
            { status: 403, body: { error: 'credential_scope_denied', ...(mode === 'guest-unknown-restricted-manage' ? {
                failureCause: { phase: 'execution_authorization', errorClass: 'Error', httpStatus: null, errorCode: 'machine_manage_required' },
            } : {}) } });
    }
    for (const resource of ['/v1/machines', '/v1/machines?includeRevoked=true']) {
        home.answer(serverId, resource, { select: () => ({ body: shareWithdrawn ? machineRows : [...machineRows, repositoryBoundary.machine] }) });
    }
    home.answer(serverId, 'POST /v1/machines/read-batch', { select: async (body, request) => ({
        body: await createMachineReadBatchResponseFixture(body, id => id === repoMachineId
            ? shareWithdrawn ? null : repositoryBoundary.projectMachineRow(request.init) : machineRows.find((row: { id: string }) => row.id === id)).json(),
    }) });
    await publishMachineInventoryForTest(account.accountLifetime.scope, [sessionMachine, repoMachine]);
    const declaration = manifest.contributes.actions?.find(action => action.id === DESIGN_ACTION_IDS.screenshot)!;
    const occurrenceId = 'design-on-studio';
    const executionOrigin = { serverIdentityId, materializationRef: { machineId: repoMachineId, materializationId: occurrenceId, pluginId: DESIGN_PLUGIN_ID } };
    const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1, familiesById: {},
        installedPackagesById: { [DESIGN_PLUGIN_ID]: { id: DESIGN_PLUGIN_ID, displayName: 'Design', version: manifest.version, enabled: true,
            source: { kind: 'local', locator: '/plugins/design' }, occurrenceId, executionOrigin, declaresContributionPoints: false } },
        actionsById: { [buildQualifiedPluginContributionKey({ pluginId: DESIGN_PLUGIN_ID, localId: declaration.id })]: PluginProjectedActionV2Schema.parse({
            ...Object.fromEntries(Object.entries(declaration).filter(([field]) => Object.hasOwn(PluginProjectedActionV2Schema.shape, field))),
            pluginId: DESIGN_PLUGIN_ID, occurrenceId, executionOrigin, available: true,
        }) } });
    const snapshotSections = buildDeferredDaemonProjectionSections({ protocolVersion: 1, projectionDigest: 'a'.repeat(64), projection }, { bindingOverlay: true });
    const rpc = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc');
    const originalRpc = rpc.machineRpcWithServerScope;
    const readRepositoryComputer = vi.fn();
    const describeAtHome = vi.fn();
    vi.spyOn(rpc, 'machineRpcWithServerScope').mockImplementation(async request => {
        if (request.machineId !== repoMachineId) return originalRpc(request);
        if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) describeAtHome();
        if (shareWithdrawn) {
            if (request.method !== RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
                throw new Error(`The withdrawn Machine received ${request.method}`);
            }
            throw createRpcCallError({ error: 'Forbidden', errorCode: RPC_ERROR_CODES.FORBIDDEN, effectAttempted: false });
        }
        readRepositoryComputer(request.method);
        if (mode === 'offline') throw createRpcCallError({ error: 'RPC target unavailable', errorCode: 'target_unavailable',
            effectAttempted: false, details: { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' } });
        if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
            const { sectionRead, sectionDemand } = request.payload as { sectionDemand?: readonly string[];
                sectionRead?: { digest: string; offset: number; includeDigests?: readonly string[] } };
            const response = sectionRead ? snapshotSections.read(sectionRead.digest, sectionRead.offset, sectionRead.includeDigests)
                : snapshotSections.describe(sectionDemand);
            return JSON.parse(JSON.stringify(response)) as never;
        }
        if (request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ) {
            return { ok: true, inputSchema: declaration.inputSchema, outputSchema: declaration.resultSchema } as never;
        }
        throw new Error(`Unexpected repository computer request ${request.method}`);
    });
    const action = await import('@/components/sharing/documents/runDesignPreviewAction');
    const dispatch = vi.spyOn(action, 'runDesignPreviewAction');
    const answer = createDeferred<boolean>();
    const confirm = vi.spyOn(Modal, 'confirm').mockReturnValue(answer.promise);
    const restricted = refuseAgentActionWithoutRequesterSignInV1();
    const unexpected = mode === 'unexpected-claude' || mode === 'unexpected-codex';
    let refusal: Parameters<typeof reduceMcpFailure>[2] = unexpected
        ? { ok: false, errorCode: 'plugin_action_unavailable', error: 'Unexpected tool failure', effectAttempted: false }
        : restricted;
    const folder = buildSessionMediaSessionDirectory(buildSessionMediaCategoryDirectory('artifacts'), sessionId);
    const media = (name: string) => ({ mediaId: name, mediaKind: 'image', width: 1, height: 1, sizeBytes: png.length,
        file: { sessionId, storage: 'session', path: `${folder}/${name}.png`, sha256: hashBinaryContent(png), mimeType: 'image/png' } });
    const tablet = { ...failedViews[0]!, built: media('built'), missing: { reference: 'The reference was not captured.' } };
    const input = { designArtifactRef: { serverId, artifactId }, requestId: 'ee129ad7-a36a-4bf0-8073-e855f4eb9d22', sessionId,
        selection: { kind: 'repo', ref: repo, revision: basis, frameRevisions: { checkout: 7 } },
        views: [{ id: 'phone', frameId: 'checkout', viewportId: 'narrow', modeId: 'light', label: 'Phone portrait',
            ...(mode === 'agent-none' ? { missing: { reference: 'The reference was not captured.', built: 'Simulator unavailable' } }
                : (partial && !personPartial) || mode === 'reference-existing-pair' ? { built: media('built'), reference: media('reference') }
                    : { built: media('built'), missing: { reference: 'The reference was not captured.' } }),
        }, ...(multipleReferences ? [tablet, ...(callerFailure ? [failedViews[1]!] : [])] : partial || nothingNew ? failedViews : [])],
        ...(callerFailure ? { failedLook: { ...failedLook, viewIds: ['watch'] } } : {}),
        ...(mode === 'reference-resend-accepted' ? { observations: [{ id: 'phone-mark', number: 1, viewId: 'phone', text: 'Keep this spacing.' }] } : {}),
        ...(partial || nothingNew ? { failedLook: { ...failedLook,
            viewIds: personPartial ? ['phone', ...failedLook.viewIds] : partial ? failedLook.viewIds : [],
        } } : {}),
    };
    if (mode === 'reference-first-fails') input.views.reverse();
    let saved: unknown;
    if (mode === 'agent-partial' || mode === 'agent-partial-codex' || mode === 'agent-none') {
        const { designBuildActions } = await import('../../../../../../../packages/plugins/design/src/actions/designBuildActions');
        const { createPluginSurfaceDesignBuildsService } = await import('@/components/plugins/surfaces/pluginSurfaceDesignBuildsService');
        // The agent's computer saves through the same Home, but it can't draw a missing reference.
        const { renderMissingReferences: _drawnInApp, ...designBuilds } =
            createPluginSurfaceDesignBuildsService(transfer.accountScope, new AbortController().signal, undefined, sessionId);
        const context = { services: { designBuilds } } as PluginAccountActionContext;
        saved = await designBuildActions[DESIGN_ACTION_IDS.builtSave].run(JSON.parse(JSON.stringify(input)), context);
        expect(saved).toEqual({ number: 1, failedLook: input.failedLook });
        expect(uploads).toHaveLength(partial ? 1 : 0);
        expect(screenshot).not.toHaveBeenCalled();
    } else if (mode === 'agent' || mode === 'agent-codex') {
        const { launchPluginSurfaceAction } = await import('@/components/plugins/surfaces/launchPluginSurfaceAction');
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        await home.setActionPolicy(serverId, ACTION_INVOKE_ACTION_ID_V1, 'agent', 'allowed');
        const { outcome } = await launchPluginSurfaceAction({
            action: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.builtSave }, input: JSON.parse(JSON.stringify(input)),
            invocationSurface: 'agent', actionAccountLifetime: account.accountLifetime, clientAction: {},
            hostAction: { execute: createFrontDoorActionExecute(), context: { surface: 'agent', authority: 'account_automation',
                serverId, expectedAccountId: accountId, defaultSessionId: sessionId } },
        });
        expect(outcome).toMatchObject({
            ok: false, code: 'artifact_design_build_save_requires_person', effectAttempted: false,
        });
        expect(confirm).not.toHaveBeenCalled();
        expect(readRepositoryComputer).not.toHaveBeenCalled();
        expect(screenshot).not.toHaveBeenCalled();
        expect(home.requestsFor(savePath)).toHaveLength(0);
        if (outcome.ok) throw new Error('Expected the Agent to hand off to a person');
        refusal = { ok: false, errorCode: outcome.code, effectAttempted: outcome.effectAttempted,
            error: outcome.message ?? outcome.code };
    }
    const provider = mode.endsWith('-codex') ? 'codex' as const : 'claude' as const;
    const call = { actionId: formatQualifiedPluginActionId({ pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.builtSave }), input };
    // The CLI answers a kept Action with its result as one text block.
    const tool = saved === undefined ? await reduceMcpFailure(provider, call, refusal)
        : reduceMcpResult(provider, call, { isError: false, content: [{ type: 'text', text: JSON.stringify(saved) }] });
    const { PluginSurfaceDestinationNavigationBindingProvider } = await import('@/components/plugins/surfaces/pluginSurfaceDestinationNavigation');
    const openSurface = vi.fn<import('@/components/plugins/surfaces/openPluginSurface').PluginSurfaceOpenHandler>(async () => ({ ok: true }));
    const navigation = { targetKind: 'session' as const, openSurface, registerOwner: () => () => {} };
    const renderRow = (shown = tool) => renderScreen(<AppSessionTranscriptSourceProvider sessionId={sessionId} serverId={serverId}>
        <PluginSurfaceDestinationNavigationBindingProvider binding={navigation}>
            <ToolTimelineRow tool={shown} metadata={null} messageId="save-build" sessionId={sessionId} serverId={serverId} />
        </PluginSurfaceDestinationNavigationBindingProvider>
    </AppSessionTranscriptSourceProvider>);
    const screen = await renderRow();
    const secondWindow = resend ? await renderRow() : undefined;
    if (secondWindow) await vi.waitFor(() => expect(secondWindow.findByTestId(saveButton)?.props.disabled).toBe(false));
    const showsSavedPairAndFailedSizes = async (row: typeof screen) => {
        await vi.waitFor(() => expect(row.getTextContent()).toContain('Tablet landscape and Watch'));
        expect(row.getTextContent()).toContain(t('artifacts.browser.designBuild.built', { n: 1 }));
        expect(row.getTextContent()).toContain(failedLook.title);
        expect(row.getTextContent()).toContain(failedLook.reason);
        expect(row.getTextContent()).not.toContain(t('artifacts.browser.designBuild.notLookedAt'));
        expect(row.findByTestId('tool-timeline-row-error')).toBeNull();
        expect(row.findByTestId(saveButton)).toBeNull();
    };
    const laterLook = { title: 'The later look could not start', reason: 'The later attempt lost its connection', viewIds: ['phone', 'watch'] };
    const replaceTheStoredWarning = async () => {
        const { designBuildActions } = await import('../../../../../../../packages/plugins/design/src/actions/designBuildActions');
        const { createPluginSurfaceDesignBuildsService } = await import('@/components/plugins/surfaces/pluginSurfaceDesignBuildsService');
        const designBuilds = createPluginSurfaceDesignBuildsService(transfer.accountScope, new AbortController().signal, undefined, sessionId);
        const context = { services: { designBuilds } } as PluginAccountActionContext;
        const [phone] = input.views;
        const later = { ...input, requestId: '4ff1dd6d-6760-4c44-84dc-cb836fa82886', failedLook: laterLook,
            views: [{ id: phone!.id, frameId: phone!.frameId, viewportId: phone!.viewportId, modeId: phone!.modeId,
                missing: failedViews[1]!.missing }, failedViews[1]!] };
        expect(await designBuildActions[DESIGN_ACTION_IDS.builtSave].run(later, context)).toMatchObject({ number: 1, failedLook: laterLook });
        expect(decided).toMatchObject({ decisions: { t: 'plain', v: { failedLook: laterLook } } });
        expect(uploads).toHaveLength(1);
        // Built opens the same numbered Build with its decision history.
        const builtPage = await designBuildActions[DESIGN_ACTION_IDS.builtRead].run({ designArtifactRef: input.designArtifactRef, number: 1 }, context);
        expect(builtPage).toMatchObject({ number: 1, failedLook: laterLook });
    };
    const showsOnlyTheFailure = async (row: typeof screen) => {
        await vi.waitFor(() => expect(row.getTextContent()).toContain(t('artifacts.browser.designBuild.notLookedAt')));
        expect(row.getTextContent()).not.toContain(t('artifacts.browser.designBuild.built', { n: 1 }));
        expect(row.getTextContent()).not.toContain('Tablet landscape');
        expect(row.findByTestId('tool-timeline-row-error')).toBeNull();
    };
    if (mode === 'agent-partial' || mode === 'agent-partial-codex') {
        await showsSavedPairAndFailedSizes(screen);
        if (mode === 'agent-partial') {
            await replaceTheStoredWarning();
            await screen.unmount();
            const reopened = await renderRow();
            await showsSavedPairAndFailedSizes(reopened);
            expect(reopened.getTextContent()).not.toContain(laterLook.title);
            expect(reopened.getTextContent()).not.toContain(laterLook.reason);
        }
        return;
    }
    if (mode === 'agent-none') return showsOnlyTheFailure(screen);
    const saysFailed = () => screen.findByTestId('tool-timeline-row-error') !== null;
    if (unexpected) {
        expect(saysFailed()).toBe(true);
        expect(screen.findByTestId(saveButton)).toBeNull();
        expect(dispatch).not.toHaveBeenCalled();
        return;
    }
    await vi.waitFor(() => expect(screen.findByTestId(saveButton)).toBeTruthy());
    expect(saysFailed()).toBe(false);
    if (restrictedToFull) {
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(restrictedCopy));
        expect(screen.findByTestId(saveButton)?.props.disabled).toBe(true);
        const requests = home.requestsFor(`/v1/actions/${ACTION_INVOKE_ACTION_ID_V1}/execution-authorization`).length;
        await act(async () => screen.pressByTestId(saveButton));
        expect(confirm).not.toHaveBeenCalled();
        expect(dispatch).not.toHaveBeenCalled();
        expect(home.requestsFor(`/v1/actions/${ACTION_INVOKE_ACTION_ID_V1}/execution-authorization`)).toHaveLength(requests);
        await act(async () => publishMachineInventoryForTest(account.accountLifetime.scope, [sessionMachine, { ...repoMachine, accessClass: 'full' }]));
        await vi.waitFor(() => expect(screen.findByTestId(saveButton)?.props.disabled).toBe(false));
        expect(screen.getTextContent()).not.toContain(restrictedCopy);
        return;
    }
    if (restrictedOwnerOrManager) {
        expect(screen.findByTestId(saveButton)?.props.disabled).toBe(false);
        expect(screen.getTextContent()).not.toContain('You have Restricted access to this computer.');
        await act(async () => publishMachineInventoryForTest(account.accountLifetime.scope, [sessionMachine, {
            ...repoMachine, access: { custodian, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
        }]));
        expect(screen.findByTestId(saveButton)?.props.disabled).toBe(false);
        expect(screen.getTextContent()).not.toContain('You have Restricted access to this computer.');
        return;
    }
    if (unknownRestricted) expect(screen.findByTestId(saveButton)?.props.disabled).toBe(false);
    await act(async () => screen.pressByTestId(saveButton));
    if (status) {
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('artifacts.browser.designBuild.saveFailed')));
        expect(screen.findByTestId(saveButton)?.props.disabled).toBe(false);
        expect(confirm).not.toHaveBeenCalled();
        expect(readRepositoryComputer).not.toHaveBeenCalled();
        expect(home.requestsFor(savePath)).toHaveLength(0);
        home.answer(serverId, rowsRoute, rows);
        await act(async () => screen.pressByTestId(saveButton));
        await vi.waitFor(() => expect(confirm).toHaveBeenCalledOnce());
        await act(async () => { answer.resolve(false); });
        return;
    }
    if (cannotDrawReference) {
        if (receiptMismatch) {
            const saved = await dispatch.mock.results[dispatch.mock.calls.findIndex(call => call[1] === 'builtSave')]?.value;
            expect(saved).toMatchObject({ ok: true, result: { number: 2, failedLook: input.failedLook } });
            expect(decided.version).toBe(1);
            await vi.waitFor(() => expect(accessRequested).toHaveBeenCalledOnce());
            expect(screen.getTextContent()).not.toContain(t('artifacts.browser.designBuild.built', { n: 2 }));
            expect(screen.findByTestId('transcript-design-build')?.props.accessibilityLabel).toBe(t('artifacts.browser.designBuild.notLookedAt'));
            await act(async () => screen.pressByTestId('transcript-design-build'));
            expect(openSurface.mock.lastCall?.[0].input).toEqual({});
            await act(async () => {
                accessRead.resolve();
                const readAt = dispatch.mock.calls.findIndex(call => call[1] === 'builtList');
                expect(readAt).toBeGreaterThanOrEqual(0);
                await dispatch.mock.results[readAt]?.value;
            });
            if (mode === 'save-none-receipt-mismatch-access-error') {
                await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('common.unavailable')));
                expect(screen.findByTestId('transcript-design-build')).toBeNull();
                expect(screen.getTextContent()).not.toContain(t('artifacts.browser.designBuild.built', { n: 2 }));
                expect(home.requestsFor(`${savePath}/2`)).toHaveLength(0);
                expect(uploads).toHaveLength(0);
                expect(screenshot).not.toHaveBeenCalled();
                return;
            }
        }
        await showsOnlyTheFailure(screen);
        if (receiptMismatch) {
            expect(screen.getTextContent()).not.toContain(t('artifacts.browser.designBuild.built', { n: 2 }));
            expect(home.requestsFor(`${savePath}/2`)).toHaveLength(0);
            await act(async () => screen.pressByTestId('transcript-design-build'));
            expect(openSurface).toHaveBeenCalledTimes(2);
            expect(openSurface.mock.lastCall?.[0].input).toEqual({});
        }
        expect(uploads).toHaveLength(0);
        expect(screenshot).not.toHaveBeenCalled();
        return;
    }
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledOnce());
    expect(confirm).toHaveBeenCalledWith(
        widened ? t('approvals.designBuildPictures.title', { title: 'Checkout' }) : 'Draw the design from its repository?',
        expect.stringContaining(`The picture comes from ${mode === 'posix-backslash' ? literalRootName : 'storefront'} on Studio. Everyone who can open this design will see it.`),
        expect.objectContaining({ confirmText: t('common.save'), cancelText: t('common.cancel') }),
    );
    const facts = confirm.mock.calls[0]?.[2]?.facts;
    if (mode !== 'denied' && mode !== 'refused' && mode !== 'offline') {
        expect(facts?.at(-1)).toEqual({ label: 'File', value: displayedPath });
        expect(facts?.filter(fact => fact.label === 'File')).toHaveLength(1);
    }
    if (widened) {
        expect(facts?.slice(0, -1)).toEqual(expect.arrayContaining([expect.objectContaining({ value: expect.stringContaining('New Reader') })]));
    }
    expect(readRepositoryComputer).not.toHaveBeenCalled();
    expect(screenshot).not.toHaveBeenCalled();
    expect(home.requestsFor(savePath)).toHaveLength(0);
    if (mode === 'withdrawn-warm') {
        const { loadDaemonMergedProjectionCacheEntry } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
        const { daemonProjectionPluginSectionId } = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
        expect(await loadDaemonMergedProjectionCacheEntry({ machineId: repoMachineId, serverId, accountLifetime: account.accountLifetime,
            sections: [daemonProjectionPluginSectionId('actionsById', DESIGN_PLUGIN_ID)] })).toMatchObject({ kind: 'ready' });
        readRepositoryComputer.mockClear();
        describeAtHome.mockClear();
    }
    const machineReadPath = `/v1/machines/${repoMachineId}`;
    const actionPath = `/v1/actions/${ACTION_INVOKE_ACTION_ID_V1}`;
    const machineReads = () => home.requestsFor(machineReadPath).length + home.requestsFor('/v1/machines/read-batch').length;
    const initialMachineReads = machineReads();
    const handovers = home.requestsFor(actionPath).length;
    const authorizations = home.requestsFor(`${actionPath}/execution-authorization`).length;
    if (withdrawal) {
        shareWithdrawn = true;
        for (const resource of [machineReadPath, `${machineReadPath}/access`]) {
            home.answer(serverId, `GET ${resource}`, { status: 404, body: { error: 'not_found' } });
        }
    }
    if (withdrawnAtMint) {
        home.answer(serverId, `POST ${actionPath}/execution-authorization`, { select: () => {
            shareWithdrawn = true;
            return { status: 403, body: { error: 'credential_scope_denied' } };
        } });
    }
    let outcome: Awaited<ReturnType<typeof action.runDesignPreviewAction>> | undefined;
    await act(async () => {
        answer.resolve(mode !== 'cancel' && !ownCheckout);
        outcome = await dispatch.mock.results[0]?.value;
    });
    const nested = await dispatch.mock.results[dispatch.mock.calls.findIndex(call => call[1] === 'screenshot')]?.value;
    if (withdrawnAtMint) {
        expect(home.requestsFor(`${actionPath}/execution-authorization`)).toHaveLength(authorizations + 1);
        expect(nested).toMatchObject({ ok: false, code: 'credential_scope_denied', effectAttempted: false });
        expect(nested).not.toMatchObject({ failureCause: { nativeErrorReason: 'restricted_machine' } });
        expect(outcome).toMatchObject({ ok: false, code: 'artifact_design_build_reference_unavailable',
            details: { reason: 'credential_scope_denied' } });
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('artifacts.browser.designBuild.designNotDrawn')));
        expect(screen.getTextContent()).not.toContain('You have Restricted access to this computer.');
        expect(screenshot).not.toHaveBeenCalled();
        expect(uploads).toHaveLength(0);
        return;
    }
    if (unknownRestricted) {
        expect(home.requestsFor(`${actionPath}/execution-authorization`)).toHaveLength(authorizations + 1);
        const failure = { ok: false, code: 'access_denied', message: restrictedCopy, effectAttempted: false,
            failureCause: { nativeErrorReason: 'restricted_machine', httpStatus: 403 } };
        expect(nested).toMatchObject(failure);
        expect(outcome).toMatchObject(failure);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(restrictedCopy));
        expect(screenshot).not.toHaveBeenCalled();
        expect(uploads).toHaveLength(0);
        return;
    }
    if (withdrawal) {
        if (mode === 'withdrawn-warm') {
            expect(describeAtHome).not.toHaveBeenCalled();
            expect(machineReads()).toBeGreaterThan(initialMachineReads);
            expect(nested).toMatchObject({ ok: false, code: 'access_denied', effectAttempted: false,
                failureCause: { phase: 'rpc.admission.machine' } });
        } else {
            expect(describeAtHome).toHaveBeenCalledOnce();
        }
        expect(home.requestsFor(actionPath)).toHaveLength(handovers);
        expect(home.requestsFor(`${actionPath}/execution-authorization`)).toHaveLength(authorizations);
        expect(readRepositoryComputer).not.toHaveBeenCalled();
        expect(screenshot).not.toHaveBeenCalled();
        expect(home.requestsFor(savePath)).toHaveLength(0);
        await vi.waitFor(() => {
            expect(screen.getTextContent()).toContain(t('artifacts.browser.designBuild.notSavedYet'));
            expect(screen.getTextContent()).toContain(t('projects.deployments.overviewStatus.computerNotShared', { machine: null }));
        });
        expect(outcome).toMatchObject({ ok: false, code: 'artifact_design_build_reference_unavailable',
            details: { reason: 'access-denied' } });

        shareWithdrawn = false;
        home.answer(serverId, `GET ${machineReadPath}`, { select: (_input, request) => ({
            body: { machine: repositoryBoundary.projectMachineRow(request.init) },
        }) });
        home.answer(serverId, `GET ${machineReadPath}/access`, { select: (_input, request) => {
            const { access } = repositoryBoundary.projectMachineRow(request.init);
            return { body: { machineId: repoMachineId, custodian: access.custodian, access, canManage: access.role === 'manage',
                grants: [], ownDirectGrant: false, ownAccessSources: [] } };
        } });
        const restored = createDeferred<boolean>();
        confirm.mockReturnValue(restored.promise);
        await act(async () => screen.pressByTestId(saveButton));
        await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(2));
        await act(async () => {
            restored.resolve(true);
            const retry = dispatch.mock.results.filter((_, index) => dispatch.mock.calls[index]?.[1] === 'builtSave').at(-1)?.value;
            expect(await retry).toMatchObject({ ok: true, result: { number: 1 } });
        });
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('artifacts.browser.designBuild.built', { n: 1 })));
        expect(screenshot).toHaveBeenCalledOnce();
        expect(uploads).toHaveLength(1);
        return;
    }
    if (secondWindow) {
        const ids = callerFailure ? ['tablet', 'watch'] : ['tablet'];
        const sizes = callerFailure ? 'Tablet landscape and Watch' : 'Tablet landscape';
        const firstResult = mode === 'resend-whole' ? { number: 1 } : {
            number: 1, failedLook: { title: t('artifacts.browser.designBuild.notLookedAt'),
                reason: [t('artifacts.browser.designBuild.designRepositoryUnavailable'), ...(callerFailure ? [failedLook.reason] : [])].join(' '),
                viewIds: ids },
        };
        expect(outcome).toMatchObject({ ok: true, result: firstResult });
        if (mode === 'reference-resend-accepted') {
            const { designBuildActions } = await import('../../../../../../../packages/plugins/design/src/actions/designBuildActions');
            const { createPluginSurfaceDesignBuildsService } = await import('@/components/plugins/surfaces/pluginSurfaceDesignBuildsService');
            const designBuilds = createPluginSurfaceDesignBuildsService(transfer.accountScope, new AbortController().signal, undefined, sessionId);
            await designBuildActions[DESIGN_ACTION_IDS.builtAccept].run({
                designArtifactRef: input.designArtifactRef, number: 1, observationId: 'phone-mark', accepted: true,
            }, { services: { designBuilds } } as PluginAccountActionContext);
            expect(decided).toMatchObject({ decisions: { t: 'plain', v: { decisions: { 'phone-mark': 'accepted' } } } });
        }
        const original = JSON.stringify(decided);
        const firstDraws = screenshot.mock.calls.length;
        const writes = home.requestsFor(`${savePath}/1/decisions`).filter(({ method }) => method === 'PUT').length;
        await act(async () => secondWindow.pressByTestId(saveButton));
        const latestSave = dispatch.mock.results.filter((_, index) => dispatch.mock.calls[index]?.[1] === 'builtSave').at(-1)?.value;
        const replay = await latestSave;
        expect(JSON.stringify(decided)).toBe(original);
        expect(home.requestsFor(`${savePath}/1/decisions`).filter(({ method }) => method === 'PUT')).toHaveLength(writes);
        expect(replay).toMatchObject({ ok: true, result: firstResult });
        expect(uploads).toHaveLength(1);
        expect(screenshot).toHaveBeenCalledTimes(firstDraws);
        expect(confirm).toHaveBeenCalledOnce();
        await vi.waitFor(() => expect(secondWindow.getTextContent()).toContain(t('artifacts.browser.designBuild.built', { n: 1 })));
        if (mode !== 'resend-whole') expect(secondWindow.getTextContent()).toContain(sizes);
        return;
    }
    if (multipleReferences) {
        if (accessRefusal) {
            expect(uploads).toHaveLength(0);
            expect(decided.version).toBe(0);
            expect(screenshot.mock.calls.flat()).toEqual(deniedAfterDraw ? ['narrow'] : captureOrder);
            expect(outcome).toMatchObject({ ok: false });
            return;
        }
        const reasonKey = mode === 'reference-second-offline' ? 'designComputerOffline'
            : mode === 'reference-first-fails' || mode === 'reference-all-fail' || mode === 'reference-source-changed'
                || mode === 'reference-capture-failed' || mode === 'reference-second-cancelled' || mode === 'reference-viewport-unavailable'
                || mode === 'reference-mode-unavailable' || mode === 'reference-unknown-draw-error' || mode === 'reference-unusable-picture'
                ? 'designNotDrawn' : 'designRepositoryUnavailable';
        const reason = t(`artifacts.browser.designBuild.${reasonKey}`);
        const referenceRequests = dispatch.mock.calls.filter(call => call[1] === 'screenshot');
        expect(referenceRequests.map(call => call[2])).toEqual(captureOrder.map(viewportId => expect.objectContaining({ viewportId })));
        expect(screenshot.mock.calls.flat()).toEqual(mode === 'reference-second-offline' ? ['narrow'] : captureOrder);
        if (mode === 'reference-all-fail' || mode === 'reference-second-denied' || mode === 'reference-second-cancelled') {
            expect(uploads).toHaveLength(0);
            expect(decided.version).toBe(0);
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(reason));
            expect(outcome).toMatchObject({ ok: false, code: 'artifact_design_build_reference_unavailable',
                details: { reason: mode === 'reference-all-fail' ? 'design_renderer_unavailable'
                    : mode === 'reference-second-cancelled' ? 'cancelled' : 'access_denied' } });
            return;
        }
        const title = t('artifacts.browser.designBuild.notLookedAt');
        const warning = { title, reason, viewIds: ['tablet'] };
        expect(outcome).toMatchObject({
            ok: true, result: { number: 1, failedLook: warning },
        });
        expect(uploads).toHaveLength(1);
        expect(uploads[0]?.blobs).toHaveLength(3);
        expect(decided).toMatchObject({ decisions: { t: 'plain', v: { failedLook: { ...warning, targets: {
            selection: input.selection, views: [{ id: 'tablet', frameId: 'checkout', viewportId: 'tablet', modeId: 'light' }],
        } } } } });
        await vi.waitFor(() => {
            expect(screen.getTextContent()).toContain(t('artifacts.browser.designBuild.built', { n: 1 }));
            expect(screen.getTextContent()).toContain(`Tablet landscape ${title} ${reason}`);
        });
        expect(screen.getTextContent()).not.toContain(`Phone portrait ${title}`);
        await act(async () => screen.pressByTestId('transcript-design-build'));
        expect(openSurface.mock.lastCall?.[0].input).toEqual({ built: { number: 1, viewId: 'phone' } });
        const { designBuildActions } = await import('../../../../../../../packages/plugins/design/src/actions/designBuildActions');
        const { createPluginSurfaceDesignBuildsService } = await import('@/components/plugins/surfaces/pluginSurfaceDesignBuildsService');
        const { DesignBuildManifestV1Schema } = await import('../../../../../../../packages/plugins/design/src/artifacts/designBuildManifestV1');
        const { DesignBuildFailedLookV1Schema } = await import('@happier-dev/plugin-sdk/actions');
        const designBuilds = createPluginSurfaceDesignBuildsService(transfer.accountScope, new AbortController().signal, undefined, sessionId);
        const context = { services: { designBuilds } } as PluginAccountActionContext;
        const builtPage = await designBuildActions[DESIGN_ACTION_IDS.builtRead].run({ designArtifactRef: input.designArtifactRef, number: 1 }, context);
        expect(builtPage).toMatchObject({ number: 1, failedLook: warning });
        if (!builtPage || typeof builtPage !== 'object' || !('manifest' in builtPage)) throw new Error('Expected the Build page');
        const kept = DesignBuildManifestV1Schema.parse(builtPage.manifest);
        const failedSize = kept.views.find(view => view.id === 'tablet');
        const pairedSize = kept.views.find(view => view.id === 'phone');
        expect(failedSize).toMatchObject({ built: expect.anything(), missing: { reference: reason } });
        expect(failedSize?.reference).toBeUndefined();
        expect(pairedSize).toMatchObject({ reference: expect.anything(), built: expect.anything() });
        expect(uploads[0]?.blobs.map(blob => blob.blobId)).toEqual(mode === 'reference-first-fails'
            ? [failedSize?.built?.blobId, pairedSize?.reference?.blobId, pairedSize?.built?.blobId]
            : [pairedSize?.reference?.blobId, pairedSize?.built?.blobId, failedSize?.built?.blobId]);
        const { createDesignBuiltSource, designBuiltActions } = await import('../../../../../../../packages/plugins/design/src/ui/built/designBuiltSource');
        const { readSavedDesignBuildRetry } = await import('../../../../../../../packages/plugins/design/src/actions/savedDesignBuildHandoff');
        const { emptyWork } = await import('../../../../../../../packages/plugins/design/src/artifacts/designWorkCreation');
        let retryTargets: ReturnType<typeof readSavedDesignBuildRetry> | undefined;
        const actions = designBuiltActions(async (id, args) => {
            if (id !== DESIGN_ACTION_IDS.builtRead && id !== DESIGN_ACTION_IDS.builtList) throw new Error(id);
            return designBuildActions[id].run(args, context);
        }, input.designArtifactRef, {
            mayDelete: false, mayAnswer: false,
            ask: async request => {
                retryTargets = readSavedDesignBuildRetry(request, kept, DesignBuildFailedLookV1Schema.parse(builtPage.failedLook));
                return retryTargets?.sessionId;
            },
        });
        const page = createDesignBuiltSource({ actions, work: () => emptyWork, signal: new AbortController().signal, onChange() {} });
        await page.refresh();
        await page.controls()?.open(1, new AbortController().signal);
        const controls = page.controls();
        expect(controls?.missed).toMatchObject({ title, reason });
        expect(controls?.missed?.appliesTo?.('tablet')).toBe(true);
        expect(controls?.missed?.appliesTo?.('phone')).toBe(false);
        expect(controls?.onTryAgain).toBeTypeOf('function');
        if (mode !== 'reference-retry') return;
        await controls?.onTryAgain?.();
        expect(retryTargets?.viewIds).toEqual(['tablet']);
        expect(retryTargets?.targets?.selection).toEqual(input.selection);
        const retryViews = retryTargets?.targets?.views.map(target => ({ ...tablet, ...target }));
        expect(retryViews?.map(({ id }) => id)).toEqual(['tablet']);
        const firstUpload = JSON.stringify(uploads[0]);
        const originalDecision = JSON.stringify(decided);
        const retryInput = { ...input, requestId: '6a9910e3-14a9-49e8-8015-7957d02d26f2',
            selection: retryTargets?.targets?.selection, views: retryViews };
        const retryTool = await reduceMcpFailure(provider, { ...call, input: retryInput }, refusal);
        retryingReference = true;
        await screen.unmount();
        const retryScreen = await renderRow(retryTool);
        await vi.waitFor(() => expect(retryScreen.findByTestId(saveButton)?.props.disabled).toBe(false));
        await act(async () => retryScreen.pressByTestId(saveButton));
        await vi.waitFor(() => expect(retryScreen.getTextContent()).toContain(t('artifacts.browser.designBuild.built', { n: 2 })));
        expect(screenshot.mock.calls.flat()).toEqual(['narrow', 'tablet', 'tablet']);
        expect(uploads).toHaveLength(2);
        expect(uploads[1]?.requestId).toBe(retryInput.requestId);
        expect(uploads[1]?.blobs).toHaveLength(2);
        expect(uploads[1]?.manifest).toMatchObject({ t: 'plain', v: { views: [{ id: 'tablet', reference: expect.anything(), built: expect.anything() }] } });
        expect(JSON.stringify(uploads[0])).toBe(firstUpload);
        expect(JSON.stringify(decided)).toBe(originalDecision);
        await retryScreen.unmount();
        const original = await renderRow();
        await vi.waitFor(() => expect(original.getTextContent()).toContain(`Tablet landscape ${title} ${reason}`));
        expect(original.getTextContent()).toContain(t('artifacts.browser.designBuild.built', { n: 1 }));
        expect(uploads).toHaveLength(2);
        return;
    }
    if (mode === 'cancel' || ownCheckout) {
        await vi.waitFor(() => expect(screen.findByTestId(saveButton)?.props.disabled).toBe(false));
        expect(readRepositoryComputer).not.toHaveBeenCalled();
        expect(screenshot).not.toHaveBeenCalled();
        expect(home.requestsFor(savePath)).toHaveLength(0);
    } else if (mode === 'denied' || mode === 'refused' || mode === 'offline') {
        const message = mode === 'offline' ? 'The computer with the design is offline. Save again when it’s back.'
            : 'The design’s repository can’t be opened on its computer.';
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(message));
        expect(home.requestsFor(savePath)).toHaveLength(0);
        expect(outcome).toMatchObject({ ok: false, code: 'artifact_design_build_reference_unavailable',
            details: { reason: mode === 'refused' ? 'access_denied' : mode === 'denied' ? 'source_unavailable' : 'machine_offline' } });
        expect(screenshot, JSON.stringify({ outcome, nested })).toHaveBeenCalledTimes(mode === 'offline' ? 0 : 1);
    } else {
        expect(outcome, JSON.stringify(nested)).toMatchObject({ ok: true, result: { number: 1 } });
        await vi.waitFor(async () => {
            const reads = await Promise.all(dispatch.mock.results.flatMap((result, index) =>
                dispatch.mock.calls[index]?.[1] === 'builtRead' ? [result.value] : []));
            expect(screen.getTextContent(), JSON.stringify({ reads, stored: home.requestsFor(`${savePath}/1`).length }))
                .toContain(t('artifacts.browser.designBuild.built', { n: 1 }));
        });
        expect(screenshot).toHaveBeenCalledOnce();
        expect(uploads).toHaveLength(1);
        expect(uploads[0]?.blobs).toHaveLength(2);
        expect(home.requestsFor(`${savePath}/1`).some(request => request.method === 'GET')).toBe(true);
        await vi.waitFor(() => {
            for (const { blobId } of uploads[0]!.blobs) {
                expect(home.requestsFor(`/v1/artifacts/${artifactId}/blobs/${blobId}`).some(request => request.method === 'GET')).toBe(true);
            }
        });
    }
    expect(saysFailed()).toBe(false);
    expect(confirm).toHaveBeenCalledOnce();
    if (mode === 'save-partial') {
        await showsSavedPairAndFailedSizes(screen);
        expect(outcome).toMatchObject({ ok: true, result: { number: 1, failedLook } });
        expect(decided).toMatchObject({ decisions: { t: 'plain', v: { failedLook } } });

        await replaceTheStoredWarning();
        const readsBeforeReopen = home.requestsFor(`${savePath}/1?includeDecisions=true`).length;
        // Picture reads use the same Home URL, but are separate from the card's manifest read.
        const manifestReads = () => dispatch.mock.calls.filter(([, operation, input]) => operation === 'builtRead'
            && input && typeof input === 'object' && !Array.isArray(input) && !('picture' in input)).length;
        const manifestReadsBeforeReopen = manifestReads();
        await screen.unmount();
        const reopened = await renderRow();
        await vi.waitFor(() => expect(reopened.getTextContent()).toContain(laterLook.title));
        expect(reopened.getTextContent()).toContain(`Watch ${laterLook.title} ${laterLook.reason}`);
        expect(reopened.getTextContent()).not.toContain('Phone portrait');
        expect(reopened.getTextContent()).not.toContain('Tablet landscape');
        expect(reopened.getTextContent()).not.toContain(failedLook.title);
        expect(reopened.getTextContent()).not.toContain(failedLook.reason);
        expect(reopened.getTextContent()).toContain(t('artifacts.browser.designBuild.built', { n: 1 }));
        expect(home.requestsFor(`${savePath}/1?includeDecisions=true`)).toHaveLength(readsBeforeReopen + 1);
        expect(manifestReads()).toBe(manifestReadsBeforeReopen + 1);
    } else if (mode === 'save-partial-decision-refused') {
        expect(decided).toEqual({ version: 0 });
        const showsOnlyThePair = async (row: typeof screen) => {
            await vi.waitFor(() => expect(row.getTextContent()).toContain(t('artifacts.browser.designBuild.built', { n: 1 })));
            expect(row.getTextContent()).not.toContain('Tablet landscape');
            expect(row.getTextContent()).not.toContain(failedLook.title);
            expect(row.getTextContent()).not.toContain(failedLook.reason);
        };
        await showsOnlyThePair(screen);
        await screen.unmount();
        await showsOnlyThePair(await renderRow());
    }
});
