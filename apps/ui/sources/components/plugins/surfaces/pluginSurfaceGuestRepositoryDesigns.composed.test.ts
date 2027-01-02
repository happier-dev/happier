import { installationRecipientAnswerFixture, installationXWingFixture, installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ActionInvokeInputSchema } from '@happier-dev/protocol/actions/actionInvokeInput';
import { bindExternalActionExecutionAuthorizationHttpPathV1, ExternalActionExecutionAuthorizationRequestV1Schema, projectExternalActionContributedActionEnvelopeV1, projectExternalActionHttpError } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { openExternalActionRequestV2, prepareExternalActionResponseV2, projectExternalActionEncryptionBindingV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { openExternalActionInvocationTransportKeyV1, openExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { FileUploadSourceV1Schema } from '@happier-dev/protocol/actions/filesystemActionFamily';
import { ACTION_OPERATION_RPC_METHODS_V2, ActionOperationGetV2RequestSchema, ActionOperationGetV1ResponseSchema, type ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';
import { ACTION_OPERATION_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/operations/actionIdsV1';
import { PreparedTransferRpcRequestV1Schema, type PreparedTransferRpcResponseV1 } from '@happier-dev/protocol/machines/transfer/preparedTransferRpcV1';
import { settlePluginSurfaceHostApiRequest } from './createPluginSurfaceHostApi';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionKey';
import { PluginProjectedActionV2Schema, PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1, ProjectAccountRowMutationRequestV1Schema, buildProjectAccountRowPhysicalKeyV1, type ProjectAccountRowV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { createProjectAccountRowCipherV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createAccountEncryptionCurrentnessFixtureForCredentials, createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { computeSha256HexDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { createHydratedPlainMachineFixture, createMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { recordAccountStoredContentServerRequirements } from '@/sync/http/accountStoredContentCompatibility';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { activateAccount, manifest } from '../../../../../../packages/plugins/design/src/manifest';
import { emptyWork } from '../../../../../../packages/plugins/design/src/artifacts/designWorkCreation';
import { DESIGN_ACTION_IDS } from '../../../../../../packages/plugins/design/src/actions/designActionIds';

vi.mock('react-native', async importOriginal => {
    const actual = await importOriginal<typeof import('react-native')>();
    return { ...actual, Platform: { ...actual.Platform, OS: 'web' } };
});
vi.mock('@/utils/platform/tauri/transferFetch', () => ({ resolveTauriRuntimeFetch: async () => null }));
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { installPortableAccountPluginReleaseForTest } = await import('@/dev/testkit/harness/portableAccountPlugin');

const secret = new Uint8Array(32).fill(71);
const sealing = { material: { type: 'legacy' as const, secret }, randomBytes: getRandomBytes, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }) };
const installation = installationKeyPairFixture(new Uint8Array(32).fill(23));
const [machineId, installationId, serverIdentityId, accountId, workspaceId] = ['machine-1', 'their-installation', 'srv_home', 'guest', 'guest-checkout'];
const ownMachineId = 'guest-machine';
const ref = { kind: 'repo' as const, machineId, workspaceId, path: '.happier/designs/launch/work.json' };

describe("the Designs in an encrypted person's own Project on another person's computer", () => {
    let account: Awaited<ReturnType<typeof captureLazyActionAccountContext>>;
    let installed: Awaited<ReturnType<typeof installPortableAccountPluginReleaseForTest>>;
    let serverId: string;
    /** What each signed request brought to that computer. */
    let arrived: { machineId: string; accountId: string; localId: string; workspaceRefs: unknown; caller: unknown; authority: unknown; runs: unknown }[];
    let onComputer: (localId: string, input: unknown) => ActionExecuteResult;
    let readSavedOperation: ((input: unknown) => unknown) | undefined;
    let receiveActionFile: ((payload: unknown) => Promise<PreparedTransferRpcResponseV1>) | undefined;

    beforeEach(async ({ task }) => {
        await homes.reset();
        arrived = [];
        receiveActionFile = undefined;
        readSavedOperation = undefined;
        const plain = task.name.startsWith('keeps the plain');
        const ownCheckout = task.name.includes('on their own computer');
        const accountEncryptionMode = plain ? 'plain' as const : 'e2ee' as const;
        const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }), ...(plain ? {} : { secret: encodeBase64(secret, 'base64url') }) };
        serverId = await homes.addHome({ name: 'Home', serverUrl: 'https://guest-designs.test', serverIdentityId, accountId,
            currentAccount: true, accountEncryptionMode, credentials });
        if (task.name.includes('picture import')) {
            const features = createRootLayoutFeaturesResponse({
                features: { machines: { transfer: { enabled: true, serverRouted: { enabled: true }, directPeer: { enabled: false } } } },
                capabilities: { serverIdentity: { serverIdentityId } },
            });
            homes.answer(serverId, '/v1/features', { body: features });
            homes.answer(serverId, '/v1/features/authenticated', { body: features });
        }
        homes.answer(serverId, '/v1/account/encryption/currentness', { body: plain ? createPlainAccountEncryptionCurrentnessFixture() : { ...createAccountEncryptionCurrentnessFixtureForCredentials(credentials), accountScopedWriteV2At: null } });
        recordAccountStoredContentServerRequirements({ serverUrl: 'https://guest-designs.test',
            requirements: { v: 1, minimumProtocolVersion: 2, currentProtocolVersion: 3, declarationTransport: 'http-header-and-socket-auth-v1' } });
        await homes.setActionPolicy(serverId, ACTION_INVOKE_ACTION_ID_V1, 'ui', 'allowed');
        if (!plain) homes.answer(serverId, '/v2/account/settings', { body: { version: 7, content: { t: 'encrypted',
            c: sealAccountScopedBlobCiphertext({ kind: 'account_settings', ...sealing, payload: {} }) } } });
        const rows = new Map<string, ProjectAccountRowV1>();
        homes.answer(serverId, `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { select: () => ({ body: { status: 'listed', coverage: 'complete', rows: [...rows.values()] } }) });
        homes.answer(serverId, `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/mutate`, { select: body => {
            const updated = ProjectAccountRowMutationRequestV1Schema.parse(body).mutations.map(({ key, content }) => ({ key, content,
                revision: (rows.get(buildProjectAccountRowPhysicalKeyV1(key))?.revision ?? -1) + 1 }));
            for (const row of updated) rows.set(buildProjectAccountRowPhysicalKeyV1(row.key), row);
            return { body: { status: 'updated', rows: updated, cursor: 1 } };
        } });
        const custodian = ownCheckout ? accountId : 'custodian';
        const access = { role: plain && !ownCheckout ? 'use' as const : 'manage' as const, accessState: 'ready' as const,
            resourceMode: accountEncryptionMode, custodian: { accountId: custodian, displayName: 'Owner' } };
        const installationFields = { installationId, installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url') };
        const checkoutMachine = createHydratedPlainMachineFixture({ id: machineId, accountId: custodian, machine: {
            isShared: !ownCheckout, access, accessClass: 'full', activeAt: Date.now(), presenceProtocolVersion: 1,
            daemonState: { transfer: {
                supported: { import: true, export: true },
                listenerClasses: { loopback_http: { enabled: true, configured: true, active: false },
                    tailscale_serve_https: { enabled: false, configured: false, active: false } },
                lifecycle: { mode: 'lazy_idle_shutdown', version: 1 },
            } },
            ...installationFields,
        } });
        const sharedRow = createPlainMachineRowFixture({ id: machineId, accountId: custodian, machine: checkoutMachine });
        const ownMachine = createHydratedPlainMachineFixture({ id: ownMachineId, accountId,
            machine: { active: true, activeAt: Date.now(), presenceProtocolVersion: 1 } });
        const ownRow = { ...createPlainMachineRowFixture({ id: ownMachineId, accountId }), ...installationFields, access: ownMachine.access };
        homes.answer(serverId, `/v1/machines/${machineId}`, { body: { machine: sharedRow } });
        if (plain) {
            homes.answer(serverId, `/v1/machines/${ownMachineId}`, { body: { machine: ownRow } });
            homes.answer(serverId, '/v1/machines/read-batch', { select: async input => ({
                body: await createMachineReadBatchResponseFixture(input, id => id === machineId ? sharedRow : id === ownMachineId ? ownRow : null).json(),
            }) });
        }
        homes.answer(serverId, bindExternalActionExecutionAuthorizationHttpPathV1(ACTION_INVOKE_ACTION_ID_V1), { select: body => {
            const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            const contribution = projectExternalActionContributedActionEnvelopeV1({ actionId: ACTION_INVOKE_ACTION_ID_V1, envelope });
            if (!envelope.requestId || !contribution) throw new Error('Expected a contributed Action');
            const target = envelope.target?.kind === 'machine' ? envelope.target : { kind: 'machine' as const, machineId };
            const shared = target.machineId === machineId;
            return { body: { v: 1, token: 'home-proof', binding: { serverIdentityId, accountId, authentication: { kind: 'account', tokenEpoch: 0 },
                actionId: ACTION_INVOKE_ACTION_ID_V1, requestId: envelope.requestId, target, machineId: target.machineId, installationId,
                admittedMachineRole: shared ? access.role : 'manage', accountEncryptionMode, custodianAccountId: shared ? custodian : accountId,
                contributedActionId: formatQualifiedPluginActionId(contribution), requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                ...(envelope.v === 2 && envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}) },
                installationRecipient: installationRecipientAnswerFixture(installation, installationId) } };
        } });
        homes.answer(serverId, `/v1/actions/${ACTION_INVOKE_ACTION_ID_V1}`, { select: body => {
            const { envelope, executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            if (!executionAuthorization) throw new Error('Expected a signed request');
            const targetMachineId = executionAuthorization.binding.machineId;
            const recipient = { authorization: executionAuthorization, machineId: targetMachineId, installationId, serverIdentityId, installationXWing: installationXWingFixture(installation.secretKey) };
            const context = openExternalActionRequesterAccountContextV1({ ...recipient, includeInvocation: true, purpose: { kind: 'external_action' } });
            const material = envelope.v === 2 ? openExternalActionInvocationTransportKeyV1(recipient)! : undefined;
            const binding = projectExternalActionEncryptionBindingV2(executionAuthorization.binding);
            const value = envelope.v === 1 ? envelope.input : openExternalActionRequestV2({
                envelope, binding, material: material!, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
            })?.input;
            const { action, input } = ActionInvokeInputSchema.parse(value);
            arrived.push({ machineId: targetMachineId, accountId: executionAuthorization.binding.accountId, localId: action.localId, workspaceRefs: context?.invocation?.requesterPolicy?.projectRows?.workspaceRefs, caller: context?.invocation?.caller,
                authority: context?.invocation?.authority, runs: envelope.pluginInvocation });
            const execution = targetMachineId === ownMachineId
                ? { ok: false as const, errorCode: 'permission_denied', error: 'Permission denied' }
                : onComputer(action.localId, input);
            return { body: envelope.v === 1 ? { v: 1, actionId: ACTION_INVOKE_ACTION_ID_V1, requestId: envelope.requestId, execution }
                : prepareExternalActionResponseV2({ request: envelope, binding, executedMachineId: targetMachineId, material: material!,
                    randomBytes: getRandomBytes, execution }).response };
        } });
        account = await captureLazyActionAccountContext(serverId);
        installed = await installPortableAccountPluginReleaseForTest({ manifest, activate: activateAccount, accountLifetime: account.accountOnlyLifetime, publishProjection: true });
        const { storage } = await import('@/sync/domains/state/storage');
        const previous = storage.getState();
        onTestFinished(() => storage.setState(previous));
        storage.setState({ machineListByServerId: { [serverId]: [createMachineFixture({ id: machineId, isShared: true, access })] },
            machineListStatusByServerId: { [serverId]: 'idle' } });
        if (plain) await publishMachineInventoryForTest(account.accountLifetime.scope, ownCheckout ? [checkoutMachine] : [checkoutMachine, ownMachine]);
        await answerOverMachineRpc(ownCheckout);
        // Project Open on that computer names the folder; this device saves it as the person's own.
        const { saveProjectRequestRowsOnDevice } = await import('@/sync/api/projects/projectRequestDevice');
        const rootPath = '/home/owner/project';
        if (plain) {
            const key = { kind: 'workspace-ref', serverId: serverIdentityId, id: workspaceId } as const;
            const content = createProjectAccountRowCipherV1({ mode: 'plain' }).seal({ key,
                value: { id: workspaceId, serverId: serverIdentityId, machineId, rootPath, createdAtMs: 1 } });
            rows.set(buildProjectAccountRowPhysicalKeyV1(key), { key, content, revision: 1 });
        } else expect(await saveProjectRequestRowsOnDevice(account, machineId, 'projects.open', { ok: true, result: { kind: 'opened', directory: rootPath, setup: 'notRequired',
            workspace: { serverId: serverIdentityId, machineId, workspaceId, rootPath },
            accountRows: [{ id: workspaceId, serverId: serverIdentityId, machineId, rootPath, createdAtMs: 1 }] } })).toMatchObject({ ok: true });
    });
    afterEach(async () => { await installed?.dispose(); account?.dispose(); vi.restoreAllMocks(); await homes.reset(); });

    /** The direct way to that computer: it describes Design there, and has nobody's folders for an Action. */
    async function answerOverMachineRpc(ownCheckout: boolean) {
        const occurrenceId = 'design-there';
        const executionOrigin = { serverIdentityId, materializationRef: { machineId, materializationId: occurrenceId, pluginId: manifest.id } };
        const declarations = manifest.contributes.actions ?? [];
        const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1, familiesById: {},
            installedPackagesById: { [manifest.id]: { id: manifest.id, displayName: 'Design', version: manifest.version, enabled: true,
                source: { kind: 'local', locator: '/plugins/design' }, occurrenceId, executionOrigin, declaresContributionPoints: false } },
            actionsById: Object.fromEntries(declarations.map(declaration => [`${manifest.id}/${declaration.id}`, PluginProjectedActionV2Schema.parse({
                ...Object.fromEntries(Object.entries(declaration).filter(([field]) => Object.hasOwn(PluginProjectedActionV2Schema.shape, field))),
                pluginId: manifest.id, occurrenceId, executionOrigin, available: true })])) });
        const transport = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc');
        vi.spyOn(transport, 'machineRpcWithServerScope').mockImplementation(async request => {
            if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
                if (request.machineId !== ownMachineId) return { protocolVersion: 1, projection } as never;
                const origin = { ...executionOrigin, materializationRef: { ...executionOrigin.materializationRef, machineId: ownMachineId } };
                return { protocolVersion: 1, projection: PluginProjectionV2Schema.parse({ ...projection,
                    installedPackagesById: { [manifest.id]: { ...projection.installedPackagesById[manifest.id], executionOrigin: origin } },
                    actionsById: Object.fromEntries(Object.entries(projection.actionsById).map(([id, action]) => [id, { ...action, executionOrigin: origin }])) }) } as never;
            }
            if (request.method === RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE) {
                if (ownCheckout) {
                    const { qualifiedActionId } = request.payload as { qualifiedActionId: string };
                    const id = qualifiedActionId.slice(manifest.id.length + 1);
                    const reply = onComputer(id, (request.payload as { input?: unknown }).input);
                    arrived.push({ machineId: request.machineId, accountId: request.accountId!, localId: id,
                        workspaceRefs: undefined, caller: undefined, authority: undefined, runs: undefined });
                    return (reply.ok ? { ok: true, result: reply.result }
                        : { ok: false, code: reply.errorCode, message: reply.error }) as never;
                }
                return { ok: false, code: 'source_unavailable', message: 'Open this Project on the Machine with this checkout.' } as never;
            }
            if (request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ) {
                const { qualifiedActionId } = request.payload as { qualifiedActionId: string };
                const declaration = declarations.find(({ id }) => `${manifest.id}/${id}` === qualifiedActionId)!;
                return { ok: true, inputSchema: declaration.inputSchema, outputSchema: declaration.resultSchema } as never;
            }
            if (request.method === ACTION_OPERATION_RPC_METHODS_V2.get && readSavedOperation) {
                expect(request).toMatchObject({ machineId, accountId });
                return readSavedOperation(request.payload) as never;
            }
            if (receiveActionFile && request.payload && typeof request.payload === 'object'
                && 't' in request.payload && request.payload.t === 'prepared_machine_transfer_v1') {
                expect(request).toMatchObject({ machineId, accountId });
                return await receiveActionFile(request.payload) as never;
            }
            throw new Error(`Unexpected Machine request ${request.method}`);
        });
    }

    async function mountDesignTab() {
        const { createAppPageActionHostApi } = await import('@/dev/testkit/harness/appPluginPage');
        const { bindMountedPluginUiActivity } = await import('./createPluginSurfaceHostApi');
        const { createCanonicalPluginReactNativeHostApiAdapter } = await import('@/components/plugins/reactNative/hostApi');
        const { createPluginSurfaceContextFixture } = await import('@/dev/testkit/fixtures/pluginSurfaceContextFixture');
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const { accountOnlyLifetime } = account;
        const contributionId = 'project-design';
        const surfaceContext = { pluginId: manifest.id, contributionId, surfaceId: 'project-design', placement: 'appSurface' as const,
            platform: 'web' as const, channel: 'internal' as const, resourceScope: [], diagnostics: [] };
        const action = installed.projection.actionsById[`${manifest.id}/${DESIGN_ACTION_IDS.listRepo}`]!;
        const host = createAppPageActionHostApi({ surfaceContext, callerPageOrigin: { kind: 'account' }, actionAccountLifetime: accountOnlyLifetime, clientAction: {},
            callerBinding: { pluginId: manifest.id, contributionLocalId: contributionId, occurrenceId: action.occurrenceId!, pluginVersion: manifest.version },
            resolveContributedAction: identity => installed.projection.actionsById[`${identity.pluginId}/${identity.localId}`] ?? null,
            hostAction: { execute: createFrontDoorActionExecute(createDefaultActionExecutor()),
                context: { serverId, runtimeAccountId: accountId, authority: 'present_user' } } });
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({
            surface: createPluginSurfaceContextFixture({ accountScope: accountOnlyLifetime.scope, target: { kind: 'app' } }),
            requestSurface: surfaceContext, installedMethods: host.installedMethods, handleRequest: bindMountedPluginUiActivity(host.handleRequest, () => true), isCurrent: accountOnlyLifetime.isCurrent });
        onTestFinished(() => { adapter.dispose(); host.dispose?.(); });
        return { api: adapter.api, surfaceContext, handleRequest: bindMountedPluginUiActivity(host.handleRequest, () => true) };
    }

    async function openDesignTab() { return (await mountDesignTab()).api; }

    it('lists them with the folder that Project Open saved for this person', async () => {
        const listed = { works: [{ ref, title: 'Shared launch' }] };
        onComputer = () => ({ ok: true, result: listed });
        const page = await openDesignTab();
        const answer = await page.executeAction({ pluginId: manifest.id, localId: DESIGN_ACTION_IDS.listRepo }, { workspaceId, machineId })
            .catch((error: { data?: unknown }) => ({ refused: error.data ?? error }));
        expect(answer).toMatchObject(listed);
        expect(arrived).toMatchObject([{ localId: DESIGN_ACTION_IDS.repoList, caller: { kind: 'plugin', pluginId: manifest.id },
            workspaceRefs: [{ id: workspaceId, machineId, rootPath: '/home/owner/project' }] }]);
    });

    it('refuses to list, open and save repository designs locally on a Restricted computer', async () => {
        await publishMachineInventoryForTest(account.accountLifetime.scope, [createMachineFixture({
            id: machineId, isShared: true, accessClass: 'restricted',
            access: { role: 'use', accessState: 'ready', resourceMode: 'e2ee',
                custodian: { accountId: 'custodian', displayName: 'Owner' } },
        })]);
        homes.answer(serverId, `/v1/account/plugin-storage/${encodeURIComponent(manifest.id)}`, { body: { status: 'absent' } });
        const page = await openDesignTab();
        const { machineRpcWithServerScope } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc');
        const machineRequests = vi.mocked(machineRpcWithServerScope).mock.calls.length;
        const mintPath = bindExternalActionExecutionAuthorizationHttpPathV1(ACTION_INVOKE_ACTION_ID_V1);
        const homeMints = homes.requestsFor(mintPath).length;
        const machineReads = homes.requestsFor(`/v1/machines/${machineId}`).length;
        const basis = { manifestHash: 'a'.repeat(64), files: {} };
        const operations = [
            [DESIGN_ACTION_IDS.listRepo, { workspaceId, machineId }],
            [DESIGN_ACTION_IDS.read, { ref, includeAssets: 'scene' }],
            [DESIGN_ACTION_IDS.update, { ref, repoSaveBasis: basis, title: 'Renamed' }],
        ] as const;
        for (const [localId, input] of operations) {
            await expect(page.executeAction({ pluginId: manifest.id, localId }, input)).rejects.toMatchObject({
                code: 'access_denied',
                data: { message: 'You have Restricted access to this computer. To work with designs in its folders, ask Owner for Full access.',
                    failureCause: { nativeErrorReason: 'restricted_machine' } },
            });
        }
        expect(machineRpcWithServerScope).toHaveBeenCalledTimes(machineRequests);
        expect(homes.requestsFor(mintPath)).toHaveLength(homeMints);
        expect(homes.requestsFor(`/v1/machines/${machineId}`)).toHaveLength(machineReads);
        expect(arrived).toEqual([]);
    });

    it.each(['on the shared computer with their own computer reachable', 'on their own computer'])(
      'keeps the plain picture import on the checkout %s', async placement => {
        const receiveOnSharedComputer = placement.startsWith('on the shared computer');
        const { createFiniteTransferRecipient, openFiniteTransfer } = await import('@/sync/domains/transfers/runtime/transferRuntime/plumbing/finiteTransferCrypto');
        const { designPackageAssetIdFromSha256 } = await import('../../../../../../packages/plugins/design/src/artifacts/designPackageV1');
        const bytes = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64'));
        const sha256 = computeSha256HexDigest(bytes);
        const source = { sourceId: 'picked-picture', sizeBytes: bytes.length, sha256 };
        const assetId = designPackageAssetIdFromSha256('image/png', sha256);
        const recipient = await createFiniteTransferRecipient();
        const uploadId = 'checkout-picture';
        const operationId = 'checkout-edit';
        const now = Date.now();
        const expiresAt = now + 60_000;
        const path = `/machine-transfers/direct/imports/${uploadId}`;
        const repoSaveBasis = { manifestHash: 'a'.repeat(64), files: {} };
        const updatedBasis = { manifestHash: 'b'.repeat(64), files: {} };
        const operation: ActionOperationSnapshotV1 = {
            version: 1, operationId, revision: 3, actionId: buildQualifiedPluginContributionKey({ pluginId: manifest.id, localId: DESIGN_ACTION_IDS.repoSave }),
            title: 'Save repository design', state: 'succeeded', scope: { accountId, machineId }, createdAt: now,
            startedAt: now, settledAt: now, cancellation: 'unsupported',
            result: { repoSaveBasis: updatedBasis, frameRevision: 2, frameRevisions: { frame: 2 }, result: { inverse: [] } },
        };
        const { actionOperationStore } = await import('@/sync/domains/actionOperations/actionOperationStore');
        onTestFinished(() => actionOperationStore.reset());
        let finalized = false;
        let observed = 0;
        readSavedOperation = input => {
            expect(input).toMatchObject(ActionOperationGetV2RequestSchema.parse({ operationId, waitForTerminal: true }));
            expect(finalized).toBe(true);
            observed++;
            return ActionOperationGetV1ResponseSchema.parse({ kind: 'found', operation });
        };
        if (receiveOnSharedComputer) {
            const actionId = ACTION_OPERATION_GET_ACTION_ID_V1;
            const { createExternalActionAccountHttpBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
            await homes.setActionPolicy(serverId, actionId, 'ui', 'allowed');
            const boundary = await createExternalActionAccountHttpBoundary({ actionId, serverUrl: 'https://guest-designs.test',
                serverIdentityId, accountId, tokenEpoch: 0, machineId, installationId, accessClass: 'full',
                custodian: { accountId: 'custodian', displayName: 'Owner' }, requesterInvocation: 'optional',
                execute: (input, { authorization }) => {
                    expect(authorization?.binding).toMatchObject({ accountId, machineId, requesterOperationRead: true });
                    return readSavedOperation!(input);
                },
            });
            for (const path of [bindExternalActionExecutionAuthorizationHttpPathV1(actionId), `/v1/actions/${actionId}`]) {
                homes.answer(serverId, path, { select: async (_body, { url, init }) => {
                    const response = await boundary.handle(new URL(url), init);
                    if (!response) throw new Error('Expected the requester operation boundary');
                    return { status: response.status, body: await response.json() };
                } });
            }
        }
        const received: Uint8Array[] = [];
        const phases: string[] = [];
        receiveActionFile = async raw => {
            const request = PreparedTransferRpcRequestV1Schema.parse(raw);
            phases.push(request.path);
            if (request.path === `${path}/chunks/0`) {
                const body = request.body;
                if (!body || typeof body !== 'object' || !('payloadBase64' in body) || typeof body.payloadBase64 !== 'string'
                    || !('encryptedDataKeyEnvelopeBase64' in body) || typeof body.encryptedDataKeyEnvelopeBase64 !== 'string') {
                    throw new Error('Expected the sealed PNG chunk');
                }
                const reader = await openFiniteTransfer({
                    context: { homeId: serverIdentityId, accountId, grantId: uploadId, transferId: uploadId, direction: 'upload' },
                    manifest: { transferId: uploadId, sizeBytes: bytes.length, totalChunks: 1,
                        encryptedDataKeyEnvelopeBase64: body.encryptedDataKeyEnvelopeBase64 },
                    recipient,
                });
                received.push(await reader.openChunk(0, body.payloadBase64));
                return { status: 200, contentType: 'application/json', body: JSON.stringify({ success: true }) };
            }
            expect(request.path).toBe(`${path}/finalize`);
            finalized = true;
            return { status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, sha256, finalized: { success: true, sizeBytes: bytes.length, path: 'selected file' } }) };
        };
        onComputer = (localId, input) => {
            expect(localId).toBe(DESIGN_ACTION_IDS.repoSave);
            expect(FileUploadSourceV1Schema.parse((input as { source: unknown }).source)).toEqual(source);
            return { ok: true, result: { success: true, status: 'accepted', operationId, sourceId: source.sourceId, prepared: {
                uploadId, destDisplayPath: 'selected file', expectedSizeBytes: bytes.length, chunkSizeBytes: bytes.length,
                recipientPublicKeyBase64: recipient.recipientPublicKeyBase64, expiresAt,
                endpointCandidates: [{ kind: 'http', url: `http://127.0.0.1:46001${path}`, expiresAt }],
            } } };
        };
        const { surfaceContext, handleRequest } = await mountDesignTab();
        const request = { version: 1, requestId: 'pick-and-insert', surface: surfaceContext, method: 'executeAction',
            payload: { action: { pluginId: manifest.id, localId: DESIGN_ACTION_IDS.edit },
                input: { ref, repoSaveBasis, frameId: 'frame', mutationId: 'insert-photo', expectedFrameRevision: 1,
                    source, pickedImage: { mime: 'image/png' },
                    operations: [{ op: 'insert_layers', parentId: null, index: 0, layerTree: { roots: ['photo'],
                        nodes: { photo: { kind: 'element', namespace: 'html', tag: 'img', attributes: {}, styles: {}, children: [], assetId } } } }],
                } } } as const;
        const response = await settlePluginSurfaceHostApiRequest(request, () => handleRequest(request, {
            actionFile: new Blob([bytes], { type: 'image/png' }),
        }));
        expect(arrived, JSON.stringify(response)).toMatchObject([{ machineId, accountId, localId: DESIGN_ACTION_IDS.repoSave }]);
        expect(phases, JSON.stringify(response)).toEqual([`${path}/chunks/0`, `${path}/finalize`]);
        expect(received.map(chunk => Array.from(chunk))).toEqual([Array.from(bytes)]);
        expect(observed, JSON.stringify(response)).toBe(1);
        expect(response).toMatchObject({ kind: 'result', payload: { frameRevision: 2, repoSaveBasis: updatedBasis, verdict: 'committed' } });
    });

    it.each(['on the shared computer with their own computer reachable', 'on their own computer'])(
      'keeps the plain list in the App %s', async () => {
        const listed = { works: [{ ref, title: 'Shared launch' }] };
        onComputer = () => ({ ok: true, result: listed });
        const page = await openDesignTab();
        const answer = await page.executeAction({ pluginId: manifest.id, localId: DESIGN_ACTION_IDS.listRepo }, { workspaceId, machineId })
            .catch((error: { data?: unknown }) => ({ refused: error.data ?? error }));
        expect(arrived, JSON.stringify(answer)).toMatchObject([{ machineId, accountId, localId: DESIGN_ACTION_IDS.repoList }]);
        expect(answer).toMatchObject(listed);
    });

    it.each([
        { entry: DESIGN_ACTION_IDS.copyToRepo, leaf: DESIGN_ACTION_IDS.repoCreate,
            operand: () => ({ ref: { serverId: serverIdentityId, artifactId: 'original' }, target: ref }) },
        { entry: DESIGN_ACTION_IDS.copyToAccount, leaf: DESIGN_ACTION_IDS.repoRead,
            operand: () => ({ ref }) },
        { entry: DESIGN_ACTION_IDS.assetsImportRepoFolder, leaf: DESIGN_ACTION_IDS.assetsImport,
            operand: () => ({ ref, repoSaveBasis: { manifestHash: 'a'.repeat(64), files: {} },
                source: { kind: 'repo-folder', machineId, workspaceId, path: 'pictures' } }) },
        { entry: DESIGN_ACTION_IDS.extractCheckout, leaf: DESIGN_ACTION_IDS.extract,
            operand: () => ({ kind: 'repo', checkout: { projectKey: 'project', workspace: { serverId: serverIdentityId, machineId, workspaceId, rootPath: '/home/owner/project' } } }) },
    ])('keeps the plain guest $entry in the App when their own computer is reachable', async ({ entry, leaf, operand }) => {
        onComputer = () => ({ ok: false, errorCode: 'fixture_checkout_refusal', error: 'Fixture checkout refusal' });
        const page = await openDesignTab();
        const answer = await page.executeAction({ pluginId: manifest.id, localId: entry }, operand())
            .catch((error: { data?: unknown }) => ({ refused: error.data ?? error }));
        expect(arrived, JSON.stringify(answer)).toMatchObject([{ machineId, accountId, localId: leaf }]);
    });

    it('says that the person needs Can manage', async () => {
        const failureCause = { phase: 'execution_authorization', errorClass: 'Error', errorCode: 'machine_manage_required', httpStatus: null } as const;
        const denied = projectExternalActionHttpError('credential_scope_denied', undefined, undefined, undefined, undefined, undefined, failureCause);
        homes.answer(serverId, bindExternalActionExecutionAuthorizationHttpPathV1(ACTION_INVOKE_ACTION_ID_V1), { status: denied.statusCode, body: denied.payload });
        const page = await openDesignTab();
        const refused = await page.executeAction({ pluginId: manifest.id, localId: DESIGN_ACTION_IDS.listRepo }, { workspaceId, machineId })
            .then(() => null, (error: { data?: unknown }) => error.data);
        expect(refused).toMatchObject({ failureCause: { errorCode: 'machine_manage_required' } });
        expect(arrived).toEqual([]);
    });

    it('opens and saves one, each step with that folder', async () => {
        const basis = { manifestHash: 'a'.repeat(64), files: {} };
        onComputer = localId => ({ ok: true, result: localId === DESIGN_ACTION_IDS.repoSave ? { repoSaveBasis: basis, frameRevisions: {} }
            : { ref, title: 'Shared launch', work: emptyWork, diagnostics: [], repoSaveBasis: basis } });
        const page = await openDesignTab();
        const answer = await page.executeAction({ pluginId: manifest.id, localId: DESIGN_ACTION_IDS.update }, { ref, repoSaveBasis: basis, title: 'Renamed' })
            .catch((error: { data?: unknown }) => ({ refused: error.data ?? error }));
        expect(answer).toMatchObject({ repoSaveBasis: basis });
        const step = (localId: string) => ({ localId, authority: 'account_automation', runs: { kind: 'clientPluginAction', clientActionBinding: {
            pluginId: manifest.id, contributionLocalId: DESIGN_ACTION_IDS.update } }, workspaceRefs: [{ id: workspaceId, machineId, rootPath: '/home/owner/project' }] });
        expect(arrived).toMatchObject([step(DESIGN_ACTION_IDS.repoRead), step(DESIGN_ACTION_IDS.repoSave)]);
    });
});
