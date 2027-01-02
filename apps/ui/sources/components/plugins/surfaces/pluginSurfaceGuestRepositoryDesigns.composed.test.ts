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
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { PluginProjectedActionV2Schema, PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1, ProjectAccountRowMutationRequestV1Schema, buildProjectAccountRowPhysicalKeyV1, type ProjectAccountRowV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { createMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { recordAccountStoredContentServerRequirements } from '@/sync/http/accountStoredContentCompatibility';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { activateAccount, manifest } from '../../../../../../packages/plugins/design/src/manifest';
import { emptyWork } from '../../../../../../packages/plugins/design/src/artifacts/designWorkCreation';
import { DESIGN_ACTION_IDS } from '../../../../../../packages/plugins/design/src/actions/designActionIds';

// In a browser the App runs an Account Action itself when the person has no computer of their own.
vi.mock('@/utils/platform/tauri/transferFetch', () => ({ resolveTauriRuntimeFetch: async () => null }));
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { installPortableAccountPluginReleaseForTest } = await import('@/dev/testkit/harness/portableAccountPlugin');

const secret = new Uint8Array(32).fill(71);
const sealing = { material: { type: 'legacy' as const, secret }, randomBytes: getRandomBytes, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }) };
const installation = installationKeyPairFixture(new Uint8Array(32).fill(23));
const [machineId, installationId, serverIdentityId, accountId, workspaceId] = ['machine-1', 'their-installation', 'srv_home', 'guest', 'guest-checkout'];
const ref = { kind: 'repo' as const, machineId, workspaceId, path: '.happier/designs/launch/work.json' };

describe("the Designs in an encrypted person's own Project on another person's computer", () => {
    let account: Awaited<ReturnType<typeof captureLazyActionAccountContext>>;
    let installed: Awaited<ReturnType<typeof installPortableAccountPluginReleaseForTest>>;
    let serverId: string;
    /** What each signed request brought to that computer. */
    let arrived: { localId: string; workspaceRefs: unknown; caller: unknown; authority: unknown; runs: unknown }[];
    let onComputer: (localId: string, input: unknown) => ActionExecuteResult;

    beforeEach(async () => {
        await homes.reset();
        arrived = [];
        const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }), secret: encodeBase64(secret, 'base64url') };
        serverId = await homes.addHome({ name: 'Home', serverUrl: 'https://guest-designs.test', serverIdentityId, accountId,
            currentAccount: true, accountEncryptionMode: 'e2ee', credentials });
        homes.answer(serverId, '/v1/account/encryption/currentness', { body: { ...createAccountEncryptionCurrentnessFixtureForCredentials(credentials), accountScopedWriteV2At: null } });
        recordAccountStoredContentServerRequirements({ serverUrl: 'https://guest-designs.test',
            requirements: { v: 1, minimumProtocolVersion: 2, currentProtocolVersion: 3, declarationTransport: 'http-header-and-socket-auth-v1' } });
        await homes.setActionPolicy(serverId, ACTION_INVOKE_ACTION_ID_V1, 'ui', 'allowed');
        homes.answer(serverId, '/v2/account/settings', { body: { version: 7, content: { t: 'encrypted',
            c: sealAccountScopedBlobCiphertext({ kind: 'account_settings', ...sealing, payload: {} }) } } });
        const rows = new Map<string, ProjectAccountRowV1>();
        homes.answer(serverId, `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { select: () => ({ body: { status: 'listed', coverage: 'complete', rows: [...rows.values()] } }) });
        homes.answer(serverId, `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/mutate`, { select: body => {
            const updated = ProjectAccountRowMutationRequestV1Schema.parse(body).mutations.map(({ key, content }) => ({ key, content,
                revision: (rows.get(buildProjectAccountRowPhysicalKeyV1(key))?.revision ?? -1) + 1 }));
            for (const row of updated) rows.set(buildProjectAccountRowPhysicalKeyV1(row.key), row);
            return { body: { status: 'updated', rows: updated, cursor: 1 } };
        } });
        const access = { role: 'manage' as const, accessState: 'ready' as const, resourceMode: 'e2ee' as const, custodian: { accountId: 'custodian', displayName: 'Owner' } };
        homes.answer(serverId, `/v1/machines/${machineId}`, { body: { machine: { ...createPlainMachineRowFixture({ id: machineId, accountId: 'custodian' }),
            installationId, installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'), access } } });
        homes.answer(serverId, bindExternalActionExecutionAuthorizationHttpPathV1(ACTION_INVOKE_ACTION_ID_V1), { select: body => {
            const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            const contribution = projectExternalActionContributedActionEnvelopeV1({ actionId: ACTION_INVOKE_ACTION_ID_V1, envelope });
            if (!envelope.requestId || !contribution) throw new Error('Expected a contributed Action');
            return { body: { v: 1, token: 'home-proof', binding: { serverIdentityId, accountId, authentication: { kind: 'account', tokenEpoch: 0 },
                actionId: ACTION_INVOKE_ACTION_ID_V1, requestId: envelope.requestId, target: { kind: 'machine', machineId }, machineId, installationId,
                admittedMachineRole: 'manage', accountEncryptionMode: 'e2ee', custodianAccountId: 'custodian',
                contributedActionId: formatQualifiedPluginActionId(contribution), requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                ...(envelope.v === 2 && envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}) },
                installationRecipient: installationRecipientAnswerFixture(installation, installationId) } };
        } });
        homes.answer(serverId, `/v1/actions/${ACTION_INVOKE_ACTION_ID_V1}`, { select: body => {
            const { envelope, executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            if (!executionAuthorization || envelope.v !== 2) throw new Error('Expected the signed and protected request');
            const recipient = { authorization: executionAuthorization, machineId, installationId, serverIdentityId, installationXWing: installationXWingFixture(installation.secretKey) };
            const context = openExternalActionRequesterAccountContextV1({ ...recipient, includeInvocation: true, purpose: { kind: 'external_action' } });
            const material = openExternalActionInvocationTransportKeyV1(recipient)!;
            const binding = projectExternalActionEncryptionBindingV2(executionAuthorization.binding);
            const opened = openExternalActionRequestV2({ envelope, binding, material, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 });
            const { action, input } = ActionInvokeInputSchema.parse(opened?.input);
            arrived.push({ localId: action.localId, workspaceRefs: context?.invocation?.requesterPolicy?.projectRows?.workspaceRefs, caller: context?.invocation?.caller,
                authority: context?.invocation?.authority, runs: envelope.pluginInvocation });
            return { body: prepareExternalActionResponseV2({ request: envelope, binding, executedMachineId: machineId, material,
                randomBytes: getRandomBytes, execution: onComputer(action.localId, input) }).response };
        } });
        account = await captureLazyActionAccountContext(serverId);
        installed = await installPortableAccountPluginReleaseForTest({ manifest, activate: activateAccount, accountLifetime: account.accountOnlyLifetime, publishProjection: true });
        const { storage } = await import('@/sync/domains/state/storage');
        const previous = storage.getState();
        onTestFinished(() => storage.setState(previous));
        storage.setState({ machineListByServerId: { [serverId]: [createMachineFixture({ id: machineId, isShared: true, access })] },
            machineListStatusByServerId: { [serverId]: 'idle' } });
        await answerOverMachineRpc();
        // Project Open on that computer names the folder; this device saves it as the person's own.
        const { saveProjectRequestRowsOnDevice } = await import('@/sync/api/projects/projectRequestDevice');
        const rootPath = '/home/owner/project';
        expect(await saveProjectRequestRowsOnDevice(account, machineId, 'projects.open', { ok: true, result: { kind: 'opened', directory: rootPath, setup: 'notRequired',
            workspace: { serverId: serverIdentityId, machineId, workspaceId, rootPath },
            accountRows: [{ id: workspaceId, serverId: serverIdentityId, machineId, rootPath, createdAtMs: 1 }] } })).toMatchObject({ ok: true });
    });
    afterEach(async () => { await installed?.dispose(); account?.dispose(); vi.restoreAllMocks(); await homes.reset(); });

    /** The direct way to that computer: it describes Design there, and has nobody's folders for an Action. */
    async function answerOverMachineRpc() {
        const occurrenceId = 'design-there';
        const executionOrigin = { serverIdentityId, materializationRef: { machineId, materializationId: occurrenceId, pluginId: manifest.id } };
        const declarations = (manifest.contributes.actions ?? []).filter(({ execution }) =>
            execution !== null && typeof execution === 'object' && 'target' in execution && execution.target === 'daemon',
        );
        const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1, familiesById: {},
            installedPackagesById: { [manifest.id]: { id: manifest.id, displayName: 'Design', version: manifest.version, enabled: true,
                source: { kind: 'local', locator: '/plugins/design' }, occurrenceId, executionOrigin, declaresContributionPoints: false } },
            actionsById: Object.fromEntries(declarations.map(declaration => [`${manifest.id}/${declaration.id}`, PluginProjectedActionV2Schema.parse({
                ...Object.fromEntries(Object.entries(declaration).filter(([field]) => Object.hasOwn(PluginProjectedActionV2Schema.shape, field))),
                pluginId: manifest.id, occurrenceId, executionOrigin, available: true })])) });
        const transport = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc');
        vi.spyOn(transport, 'machineRpcWithServerScope').mockImplementation(async request => {
            if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return { protocolVersion: 1, projection } as never;
            if (request.method === RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE) {
                return { ok: false, code: 'source_unavailable', message: 'Open this Project on the Machine with this checkout.' } as never;
            }
            if (request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ) {
                const { qualifiedActionId } = request.payload as { qualifiedActionId: string };
                const declaration = declarations.find(({ id }) => `${manifest.id}/${id}` === qualifiedActionId)!;
                return { ok: true, inputSchema: declaration.inputSchema, outputSchema: declaration.resultSchema } as never;
            }
            throw new Error(`Unexpected Machine request ${request.method}`);
        });
    }

    async function openDesignTab() {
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
        return adapter.api;
    }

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
