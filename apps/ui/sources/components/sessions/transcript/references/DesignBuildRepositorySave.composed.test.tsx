import { act } from 'react-test-renderer';
import { expect, it, onTestFinished, vi } from 'vitest';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ActionInvokeInputSchema } from '@happier-dev/protocol/actions/actionInvokeInput';
import { ArtifactDesignBuildUploadV1Schema } from '@happier-dev/protocol/artifacts/artifactDesignBuildUploadV1';
import { refuseAgentActionWithoutRequesterSignInV1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { buildDeferredDaemonProjectionSections, PluginProjectedActionV2Schema, PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createRpcCallError, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { buildSessionMediaCategoryDirectory, buildSessionMediaSessionDirectory } from '@happier-dev/protocol/sessions/messages/sessionMediaV1';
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

async function reduceMcpFailure(
    provider: 'claude' | 'codex',
    input: unknown,
    failure: ActionExecuteFailure,
) {
    const formatterModule = '../../../../../../cli/src/mcp/server/formatHappierMcpToolFailure';
    const { formatHappierMcpToolFailure } = await vi.importActual<{
        formatHappierMcpToolFailure: (failure: ActionExecuteFailure) => { isError: boolean; content: readonly unknown[] };
    }>(formatterModule);
    const formatted = formatHappierMcpToolFailure(failure);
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
    const [calling, failed] = normalized;
    if (!calling || !failed) throw new Error('Expected the provider tool call and result to normalize');
    const message = reducer(createReducer(), [calling, failed]).messages.find(item => item.kind === 'tool-call');
    if (!message) throw new Error('Expected a transcript tool call');
    expect(message.tool.state).toBe('error');
    return message.tool;
}

it.each(['save', 'widened', 'other-checkout', 'other-design', 'cancel', 'denied', 'refused', 'offline', 'agent', 'agent-codex', 'restricted-codex', 'unexpected-claude',
    'unexpected-codex', 'session-checkout', 'session-checkout-widened', 'posix-backslash', 'withdrawn-warm', 'withdrawn-cold', 'home-503', 'home-429'] as const)(
    'handles a repository Build press for %s', async mode => {
    const withdrawal = mode === 'withdrawn-warm' || mode === 'withdrawn-cold';
    let shareWithdrawn = false;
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
        metadata: { path: transfer.scope.rootPath, machineId: ownCheckout ? repoMachineId : transfer.scope.machineId, homeDir: '/home/person', host: 'session-computer' },
    });
    const store = getStorage();
    store.setState({ sessions: { ...store.getState().sessions, [sessionId]: session } });
    home.answer(serverId, `GET /v2/sessions/${sessionId}`, { body: createPlainSessionByIdResponseFixture(session) });
    const metadata = createMachineMetadataFixture({ displayName: 'Studio' });
    const repoMachine = createHydratedPlainMachineFixture({ id: repoMachineId, accountId,
        machine: { metadata, active: mode !== 'offline', activeAt: Date.now() } });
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
        : { body: { readers: [] } });
    const uploads: ReturnType<typeof ArtifactDesignBuildUploadV1Schema.parse>[] = [];
    home.answer(serverId, `POST ${savePath}`, { async select(_input, { init }) {
        const body = init?.body;
        const frame = Buffer.from(body && typeof body === 'object' && 'uri' in body && typeof body.uri === 'string'
            ? await new (await import('expo-file-system')).File(body.uri).bytes()
            : new Uint8Array(await new Response(body).arrayBuffer()));
        const headerEnd = frame.indexOf(10);
        expect(frame.subarray(headerEnd + 1)).toEqual(Buffer.concat([png, png]));
        const upload = ArtifactDesignBuildUploadV1Schema.parse(decodeBinaryUploadMetadataV1(frame.subarray(0, headerEnd)));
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
        return { body: { number: 1 } };
    } });
    home.answer(serverId, `GET ${savePath}/1`, { select: () => ({
        body: { number: 1, bytes: png.length * 2, createdAt: 1, manifest: uploads[0]?.manifest },
    }) });
    const screenshot = vi.fn(() => ({ pngBase64: png.toString('base64'), width: 1, height: 1 }));
    const machinesResponse = await account.request('/v1/machines', {}, { includeAuth: true });
    const machineRows = await machinesResponse.json();
    const repositoryBoundary = await answerExternalActionAccountForHome(home, serverId, {
        machineId: repoMachineId, tokenEpoch: 0, actionId: ACTION_INVOKE_ACTION_ID_V1, requesterInvocation: 'optional',
        machine: { metadata, active: mode !== 'offline', activeAt: Date.now() },
        ...(withdrawal ? { custodian: { accountId: 'studio-owner', displayName: 'Studio owner' }, accessClass: 'full' as const } : {}),
        execute(input, context) {
            expect(context.target).toEqual({ kind: 'machine', machineId: repoMachineId });
            expect(context.authorization?.binding.accountId).toBe(accountId);
            expect(context.invocation).toMatchObject({ surface: 'ui', authority: 'present_user', caller: { kind: 'host' } });
            expect(ActionInvokeInputSchema.parse(input)).toMatchObject({
                action: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.screenshot },
                input: { ref: repo, repoSaveBasis: basis, frameId: 'checkout', frameRevision: 7, viewportId: 'narrow', modeId: 'light' },
            });
            return screenshot();
        },
        failure: () => mode === 'refused' ? { errorCode: 'access_denied', error: 'Path is outside the admitted checkout', effectAttempted: false }
            : mode === 'denied' ? { errorCode: 'source_unavailable', error: 'Open this Project on the Machine with this checkout.', effectAttempted: false } : null,
    });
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
    const input = { designArtifactRef: { serverId, artifactId }, requestId: 'ee129ad7-a36a-4bf0-8073-e855f4eb9d22', sessionId,
        selection: { kind: 'repo', ref: repo, revision: basis, frameRevisions: { checkout: 7 } },
        views: [{ id: 'phone', frameId: 'checkout', viewportId: 'narrow', modeId: 'light',
            built: { mediaId: 'built', mediaKind: 'image', width: 1, height: 1, sizeBytes: png.length,
                file: { sessionId, storage: 'session', path: `${folder}/built.png`, sha256: hashBinaryContent(png), mimeType: 'image/png' } },
            missing: { reference: "The reference was not captured." },
        }],
    };
    if (mode === 'agent' || mode === 'agent-codex') {
        const { launchPluginSurfaceAction } = await import('@/components/plugins/surfaces/launchPluginSurfaceAction');
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        await home.setActionPolicy(serverId, ACTION_INVOKE_ACTION_ID_V1, 'agent', 'allowed');
        const { outcome } = await launchPluginSurfaceAction({
            action: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.builtSave }, input,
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
    const tool = await reduceMcpFailure(mode.endsWith('-codex') ? 'codex' : 'claude', {
        actionId: formatQualifiedPluginActionId({ pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.builtSave }), input,
    }, refusal);
    const screen = await renderScreen(<AppSessionTranscriptSourceProvider sessionId={sessionId} serverId={serverId}>
        <ToolTimelineRow tool={tool} metadata={null} messageId="save-build" sessionId={sessionId} serverId={serverId} />
    </AppSessionTranscriptSourceProvider>);
    const saysFailed = () => screen.findByTestId('tool-timeline-row-error') !== null;
    if (unexpected) {
        expect(saysFailed()).toBe(true);
        expect(screen.findByTestId(saveButton)).toBeNull();
        expect(dispatch).not.toHaveBeenCalled();
        return;
    }
    await vi.waitFor(() => expect(screen.findByTestId(saveButton)).toBeTruthy());
    expect(saysFailed()).toBe(false);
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
    let outcome: Awaited<ReturnType<typeof action.runDesignPreviewAction>> | undefined;
    await act(async () => {
        answer.resolve(mode !== 'cancel' && !ownCheckout);
        outcome = await dispatch.mock.results[0]?.value;
    });
    const nested = await dispatch.mock.results[dispatch.mock.calls.findIndex(call => call[1] === 'screenshot')]?.value;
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
});
