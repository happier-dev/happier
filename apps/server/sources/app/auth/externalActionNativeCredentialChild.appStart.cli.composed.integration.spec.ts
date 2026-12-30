import nacl from 'tweetnacl';
import { tmpdir } from 'node:os';
import { decodeBase64 } from 'privacy-kit';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createActionExecutor, type ActionExecutorContext } from '@happier-dev/protocol/actions';
import { createExternalActionDaemonDispatchResponseV1, ExternalActionDaemonDispatchRequestSchema,
    ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { MachineOperationProtocolCapabilitiesV1Schema, type WorkflowAcceptedAuthorizationV1 } from '@happier-dev/protocol';
import { AutomationRunCauseSchema, type AutomationRunCause } from '@happier-dev/protocol/automations/run-cause';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest/v2';
import { SessionModelSelectionV2Schema, sessionModelSelectionV2TeamBindingIntent } from '@happier-dev/protocol/providers/selection/v2';
import { openExternalActionRequesterAccountContextV1, openManagedControllerActionCodecV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { SessionSpawnNewInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { resolveHomeTargetFromDescriptor } from '@happier-dev/cli-common/homeTarget';
import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { registerAccountProfileRoute } from '@/app/api/routes/account/registerAccountProfileRoute';
import { registerAccountSettingsRoutes } from '@/app/api/routes/account/registerAccountSettingsRoutes';
import { registerExternalActionRoutes } from '@/app/api/routes/actions/registerExternalActionRoutes';
import { registerAutomationActionIndexRoutes } from '@/app/api/routes/automations/registerAutomationActionIndexRoutes';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { registerTeamCredentialResourceRoutes } from '@/app/teams/credentials/registerTeamCredentialResourceRoutes';
import { createExternalActionDaemonDispatcher } from '@/app/api/socket/externalActionDispatcher';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { verifyCurrentExternalActionPrincipal } from '@/app/auth/externalActionExecutionAuthorization';
import { createReleaseLessDeclarationV1 } from '@/app/plugins/availability/currentDeclaration';
import { createOrRejoinLayout1SessionByTagInTx } from '@/app/session/create/createOrRejoinLayout1SessionByTag';
import { prepareLayout1SessionCreate } from '@/app/session/create/prepareLayout1SessionCreate';
import { readAcceptedSessionTeamCredentialProviderModelBindingInTx } from '@/app/teams/credentials/sessionBinding';
import { createNativeSessionTeamCredentialFixture, TEST_AUTHENTICATION } from '@/app/teams/credentials/sessionBinding.testkit';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { readCurrentContributionRegistry } from '../../../../cli/src/agent/catalog/snapshot';
import { createAccountServerActionDeps } from '../../../../cli/src/api/accountServerActionDeps';
import { dispatchOriginalAccountAction } from '../../../../cli/src/api/externalActionExecutionAuthorization';
import { mintExternalActionExecutionAuthorization } from '../../../../cli/src/api/externalActionAuthorizationHttp';
import { createHostActionOperationRuntime } from '../../../../cli/src/daemon/actionOperations/createHostActionOperationRuntime';
import { createConnectedAccountPurposeBindingOwner } from '../../../../cli/src/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { createManagedProviderOperationAuthority } from '../../../../cli/src/daemon/connectedServices/purposeBindings/managedProviderOperationAuthority';
import { createConnectedAccountRequestAuthSubjectRegistry } from '../../../../cli/src/daemon/connectedServices/requestAuth/ConnectedAccountRequestAuthSubjectRegistry';
import { createDaemonExternalActionTargetResolver } from '../../../../cli/src/daemon/externalActions/daemonExternalActionTargetResolver';
import { executeExternalAction } from '../../../../cli/src/daemon/externalActions/executeExternalAction';
import { createDaemonSessionTeamCredentialNativeOpen } from '../../../../cli/src/daemon/providers/sessionTeamCredentialProviderBindingComposition';
import { releaseDaemonSessionTeamCredentialNativeBindings } from '../../../../cli/src/daemon/providers/sessionTeamCredentialNativeLifetime';
import { buildWorkflowActionContext } from '../../../../cli/src/daemon/workflows/workflowActionContext';
import { prepareRequesterAccountActionContext } from '../../../../cli/src/daemon/sessionEncryption/requesterAccountActionProjection';
import { createManagedMachineAcquisitionDriver, type ManagedMachineAcquisitionDriverInput } from '../../../../cli/src/machines/managed/acquire';
import { fixture as nativeProviderFixture } from '../../../../cli/src/plugins/runtime/invocation/actions/managedCustody.testkit';
import { createCliActionExecutor } from '../../../../cli/src/session/actions/createCliActionExecutor';
import { readSessionTeamCredentialResourceCatalog } from '../../../../cli/src/session/services/sessionTeamCredentialCatalog';
import { normalizeSessionTeamCredentialLaunch } from '../../../../cli/src/session/services/sessionTeamCredentialLaunch';
import { createUnavailableActionTransportDeps } from '../../../../cli/src/testkit/actionTransportDeps';
import { createRequesterCurrentnessSocketHarness } from '../../../../cli/src/testkit/backends/requesterCurrentnessSocketHarness';
import { installAxiosFastifyAdapter } from '../../../../cli/src/testkit/http/axiosAdapter';
import * as installationStore from '../../../../cli/src/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/testkit/machineSecretGrantKeys.testkit';
import { installationRecipientFixture, installationXWingFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { testAccountActionCustody } from '../../../../cli/src/rpc/handlers/externalAction.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

type Fixture = Awaited<ReturnType<typeof createNativeSessionTeamCredentialFixture>>;
type NormalizedBindings = NonNullable<Awaited<ReturnType<typeof normalizeSessionTeamCredentialLaunch>>['options']['teamCredentialBindings']>;

const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
const agentTargetKey = buildBackendTargetKeyV2(agentTarget);
const origin = 'https://native-start-home.test';

/** The whole way of one start with a Team key that the cloud provider sets in. Real: the App's
 * request, both computers' own code and every Home route. Replaced: the provider's API, the key
 * store of the person who shared the key, and the socket between Home and a computer. */
describe('a start with a Team key that the cloud provider delivers', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-native-app-start-', initAuth: true, initEncrypt: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: `srv_${'a'.repeat(32)}`, AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_FEATURE_TEAMS__ENABLED: '1',
                HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: '1' } });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    async function openHome() {
        const f = await createNativeSessionTeamCredentialFixture({ agentTargetKey });
        /** What the cloud provider sets in for this computer now: one apply replaces everything before it. */
        let atProvider = new Map<string, unknown>();
        let applied = 0;
        const packets: Readonly<{ body: unknown; codec: unknown; signIn: unknown }>[] = [];
        const provider = nativeProviderFixture({ nativeCredentialDelivery: true, nativeCredentialService: true, privateNative: true,
            credentialPurposes: [], onAction: async (localId, input, context) => {
                if (localId !== 'native-credential-apply') return;
                applied += 1;
                const { bindings } = input as { bindings: { bindingKey: string }[] };
                const next = new Map<string, unknown>();
                for (const { bindingKey } of bindings) next.set(bindingKey,
                    await context.services.machineProvisioners.materializeNativeCredentialHeaders({ bindingKey }));
                atProvider = next;
            } });
        const manifest = PluginManifestV2Schema.parse(provider.manifest);
        const declaration = createReleaseLessDeclarationV1(manifest);
        const launch = { provider: { pluginId: manifest.id, localId: 'vm' }, schemaVersion: 1, name: 'Guest', choices: {} };
        await db.managedMachine.update({ where: { id: f.row.id }, data: { launch,
            resource: { contributionRef: launch.provider, schemaVersion: 1, value: {} } } });
        await db.accountPluginIntent.updateMany({ where: { accountId: f.custodian.id }, data: { pluginId: manifest.id, releaseLessDeclaration: declaration } });
        await db.pluginMachineMaterialization.updateMany({ where: { machineId: f.controller.id }, data: { pluginId: manifest.id,
            version: manifest.version, archiveDigestSha256: declaration.manifestDigestSha256 } });
        const guestKeys = nacl.sign.keyPair();
        const controllerKeys = nacl.sign.keyPair();
        for (const [machine, keys] of [[f.guest, guestKeys], [f.controller, controllerKeys]] as const) {
            const recipient = installationRecipientFixture(keys, machine.installationId!);
            await db.machine.update({ where: { id: machine.id }, data: { active: true, installationPublicKey: new Uint8Array(keys.publicKey),
                installationXWingPublicKey: Uint8Array.from(recipient.installationXWing.publicKey),
                installationXWingKeySignature: Uint8Array.from(Buffer.from(recipient.installationXWingKeySignature!, 'base64url')),
                metadata: encodePlainMachineStoredContent({ host: 'native', platform: 'linux', happyCliVersion: 'test',
                    homeDir: '/home/native', happyHomeDir: '/home/native/.happier' }),
                dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
                operationProtocolCapabilities: MachineOperationProtocolCapabilitiesV1Schema.parse({
                    externalActionExecutionAuthorization: { protocolVersions: [1] }, ownerShareAdmission: { protocolVersions: [1] } }),
                operationProtocolCapabilitiesRevision: 1 } });
        }
        const signIn = async (accountId: string) => ({ encryption: null, token: await auth.createToken(accountId, undefined,
            { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' }) });
        const [person, custodian] = await Promise.all([signIn(f.creator.id), signIn(f.custodian.id)]);

        // The managing computer: its real driver against this Home.
        const unavailable = async (): Promise<never> => { throw new Error('Unexpected connected account operation'); };
        const controller = { machineId: f.controller.id, installationId: f.controller.installationId! };
        const native = f.sourceResponse.status === 'success' ? f.sourceResponse.groups[0]!.rows[0]!.nativeSource! : null;
        if (!native) throw new Error('Expected the shared key source');
        const driverInput: ManagedMachineAcquisitionDriverInput = { token: custodian.token, credentials: custodian, serverUrl: origin,
            externalActionMachineRequestPrivateKey: controllerKeys.secretKey, homeId: f.homeId, controller,
            runtimeRegistry: provider.runtimeRegistry,
            managedProviderOperationAuthority: createManagedProviderOperationAuthority({ materializationBaseDir: tmpdir(),
                purposeBindingOwner: createConnectedAccountPurposeBindingOwner({
                    store: { read: async () => ({ v: 1, bindings: [] }), update: unavailable, subscribe: () => ({ dispose() {} }) },
                    selectTarget: unavailable, resolveTarget: unavailable, materializeAccount: unavailable,
                    projectTargetAccounts: unavailable, assertTargetAccountMaterializable: unavailable }),
                requestAuthRegistry: createConnectedAccountRequestAuthSubjectRegistry(), resolveRequestAuthHttpPort: () => 43123,
                createRedactionLease: () => ({ add() {}, close() {} }) }),
            homeTarget: resolveHomeTargetFromDescriptor({ authority: 'current_connection', descriptor: { v: 1, homeServerIdentityId: f.homeId,
                canonicalServerUrl: origin, revision: 1, endpoints: [{ kind: 'https', url: origin }] } }),
            prepareTeamCredentialNativeSource: async () => ({ ok: true, source: { authorizationTicket: native.authorizationTicket,
                providerTicket: native.providerTicket, sourceRevision: f.nativeSource.sourceRevision, endpoint: native.endpoint,
                credentialTransport: native.credentialTransport,
                readRenderedHeaders: async () => ({ ok: true, headers: { Authorization: 'Bearer shared-team-key' } }),
                redact: value => value, cleanup: async () => {} } }),
        };
        const driver = createManagedMachineAcquisitionDriver(driverInput);
        const receiver = createCliActionExecutor({ token: custodian.token, credentials: custodian, sessionId: '', mode: 'plain', ctx: null,
            serverId: f.homeId, serverIdentityId: f.homeId, serverHttpBaseUrl: origin,
            externalActionMachineRequestPrivateKey: controllerKeys.secretKey, externalActionMachineInstallationId: controller.installationId,
            runActionOperation: createHostActionOperationRuntime({ serverId: f.homeId, machineId: controller.machineId,
                resolveAccountId: async () => f.custodian.id }).runActionOperation,
            managedMachineAction: ({ actionId, input, context }) => driver.execute(actionId, input, { requestId: context.actionRequestId!, context }) });
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        app.decorate('forwardRpcForUser', async (call: { method: string }) => ({ ok: true,
            result: call.method.endsWith(':machines.provisioners.check')
                ? { available: true, nativeCredentialDelivery: { status: 'supported' } } : f.sourceResponse }));
        registerExternalActionRoutes(app, { dispatch: createExternalActionDaemonDispatcher({ io: {} as never, forwardRpc: async request => {
            const dispatch = ExternalActionDaemonDispatchRequestSchema.parse(request.callParams);
            const opener = { authorization: dispatch.executionAuthorization, machineId: controller.machineId, installationId: controller.installationId,
                serverIdentityId: f.homeId, installationXWing: installationXWingFixture(controllerKeys.secretKey) };
            packets.push({ body: request.callParams, codec: openManagedControllerActionCodecV1({ ...opener, includeInvocation: true }),
                signIn: openExternalActionRequesterAccountContextV1({ ...opener, purpose: { kind: 'external_action' } }) });
            const result = await executeExternalAction({ receivingCustody: testAccountActionCustody, ...dispatch, executor: receiver, currentMachineId: controller.machineId,
                currentInstallationId: controller.installationId, currentServerId: f.homeId,
                externalActionMachineRequestPrivateKey: controllerKeys.secretKey,
                verifyExecutionAuthorization: async ({ authorization }) => await verifyCurrentExternalActionPrincipal(authorization.binding) !== null,
                resolveTarget: createDaemonExternalActionTargetResolver({ credentials: custodian }) });
            if (result.kind !== 'response') throw new Error(`The managing computer rejected the request: ${result.kind}`);
            return { ok: true, result: createExternalActionDaemonDispatchResponseV1(result.prepared) };
        } }) });
        machinesRoutes(app);
        registerTeamCredentialResourceRoutes(app);
        registerAccountProfileRoute(app);
        registerAccountEncryptionRoutes(app);
        registerAccountSettingsRoutes(app);
        registerAutomationActionIndexRoutes(app);
        await app.ready();
        const restoreHttp = installAxiosFastifyAdapter({ app, origin });
        const sockets = await createRequesterCurrentnessSocketHarness();
        const requesters: NonNullable<Awaited<ReturnType<typeof prepareRequesterAccountActionContext>>>[] = [];
        const guest = { machineId: f.guest.id, serverHttpBaseUrl: origin,
            installationIdentity: { installationId: f.guest.installationId!, privateKey: guestKeys.secretKey },
            resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: f.guest.id, serverIdentityId: f.homeId }) };

        /** The Home signs what the person pressed, and the new computer admits them with it. */
        async function admit(actionId: 'session.spawn_new' | 'workflow.run.start',
            envelope: Parameters<typeof mintExternalActionExecutionAuthorization>[0]['envelope']) {
            const minted = await mintExternalActionExecutionAuthorization({ actionId, envelope,
                machineId: f.guest.id, serverHttpBaseUrl: origin, pat: person.token });
            if (!minted.ok) throw new Error(`The Home did not admit the start: ${JSON.stringify(minted)}`);
            const requester = await prepareRequesterAccountActionContext({
                authorization: ExternalActionExecutionAuthorizationV1Schema.parse(minted.authorization), purpose: { kind: 'external_action' },
                machineId: f.guest.id, installationId: f.guest.installationId!, installationPrivateKey: guestKeys.secretKey,
                serverId: f.homeId, serverIdentityId: f.homeId, serverHttpBaseUrl: origin, ownCredentials: person,
                isCurrent: async () => true, createExecutor: () => createActionExecutor(createUnavailableActionTransportDeps()) });
            if (!requester) throw new Error('The new computer did not admit the person');
            requesters.push(requester);
            return requester;
        }

        /** The App's start up to the saved Session. `open` is what the new computer does before it runs the Agent. */
        async function start(resolved: (bindings: NormalizedBindings) => Promise<NormalizedBindings> = async own => own) {
            // The App: the person chose a Team key and a model. It knows nothing else.
            const modelSelection = SessionModelSelectionV2Schema.parse({ v: 2, updatedAt: 1, ref: { source: 'team_resource',
                teamId: f.team.id, resourceId: f.credential.id, expectedResourceRevision: f.credential.revision,
                deliveryMode: 'vendor-native', agentTargetKey, modelId: 'shared-model' } });
            const spawnInput = SessionSpawnNewInputV2Schema.parse({ directory: { kind: 'path', path: '/workspace' },
                executionTarget: { serverId: f.homeId, machineId: f.guest.id }, agentTarget, modelSelection,
                teamCredentialBindings: [sessionModelSelectionV2TeamBindingIntent(modelSelection)] });
            const target = { kind: 'machine' as const, machineId: f.guest.id };
            const envelope = { v: 1 as const, requestId: crypto.randomUUID(), target, input: StrictJsonValueSchema.parse(spawnInput) };
            const requester = await admit('session.spawn_new', envelope);
            const root = requester.authorization;

            // The new computer: resolves the choice, saves the Session, asks for the key.
            const { homeDomainAction } = createAccountServerActionDeps({ token: person.token, credentials: person,
                serverId: f.homeId, serverHttpBaseUrl: origin });
            if (!homeDomainAction) throw new Error('Expected Home actions');
            const normalized = await normalizeSessionTeamCredentialLaunch({ agentId: 'codex', agentTargetKey, executionMachineId: f.guest.id,
                options: { directory: '/workspace', modelSelection, teamCredentialBindings: spawnInput.teamCredentialBindings },
                contributions: readCurrentContributionRegistry(), applications: [f.application],
                readCatalog: scope => readSessionTeamCredentialResourceCatalog({ ...scope, homeDomainAction, executionMachineId: f.guest.id }) });
            const preparation = prepareLayout1SessionCreate({ accountId: f.creator.id, tag: crypto.randomUUID(),
                metadata: JSON.stringify({ v: 1 }), ownerMetadata: { t: 'plain', v: { v: 1 } }, agentState: null, dataEncryptionKey: null,
                requestedEncryptionMode: undefined, requestedStorageState: undefined, organizationPlacement: undefined,
                teamCredentialBindings: await resolved(normalized.options.teamCredentialBindings!), accountEncryptionMode: 'plain',
                storagePolicy: 'optional', defaultAccountMode: 'e2ee' });
            if (!preparation.ok) throw new Error(preparation.rejection.reason);
            const birth = await inTx(tx => createOrRejoinLayout1SessionByTagInTx(tx, preparation.prepared, TEST_AUTHENTICATION, root.binding));
            if (birth.kind !== 'created') throw new Error(`The Home did not save the Session: ${JSON.stringify(birth)}`);
            const sessionId = birth.session.id;
            await db.session.update({ where: { id: sessionId }, data: { active: true } });
            const binding = await inTx(tx => readAcceptedSessionTeamCredentialProviderModelBindingInTx(tx, sessionId));
            if (!binding?.resourceId) throw new Error('Expected the accepted Team key');
            const spawnActionContext = { externalActionExecutionAuthorization: requester.authorization, externalActionTarget: target,
                originalActionEnvelope: envelope };
            const open = (session = { sessionId, binding }, context: ActionExecutorContext = spawnActionContext) => createDaemonSessionTeamCredentialNativeOpen({
                ...guest, accountId: f.creator.id, credentials: person, spawnActionContext: context })({ consumer: { kind: 'session', sessionId: session.sessionId }, agentTargetKey,
                modelId: 'shared-model', binding: session.binding, signal: new AbortController().signal });
            return { sessionId, binding, open };
        }

        return { f, person, packets, start, admit, signIn,
            keys: () => [...atProvider.keys()], headers: () => JSON.stringify([...atProvider.values()]), applied: () => applied,
            /** The end of a Session on the new computer. */
            end: ({ sessionId, binding }: Pick<Awaited<ReturnType<typeof start>>, 'sessionId' | 'binding'>) =>
                releaseDaemonSessionTeamCredentialNativeBindings({ sessionId, owningAccountId: f.creator.id, bindings: [binding] },
                    { ...guest, credentials: person }),
            async close() {
                for (const requester of requesters) await requester.dispose();
                await sockets.close();
                restoreHttp();
                await app.close();
            } };
    }

    async function withHome(run: (home: Awaited<ReturnType<typeof openHome>>) => Promise<void>) {
        const home = await openHome();
        try { await run(home); } finally { await home.close(); }
    }

    it('sets the chosen key in at the provider for each Session, removes it at its end, and never sends the person\'s sign-in', async () => {
        await withHome(async home => {
            const first = await home.start();
            const opened = await first.open();
            const key = (session: typeof first) => session.binding.nativeDelivery!.bindingKey;
            expect(home.keys()).toEqual([key(first)]);
            expect(home.headers()).toContain('shared-team-key');
            expect(JSON.stringify(opened)).not.toContain('shared-team-key');
            expect(opened).toMatchObject({ placeholder: expect.any(String), model: { selection: { modelId: 'shared-model' } } });

            const second = await home.start();
            await second.open();
            expect(home.keys().sort()).toEqual([key(first), key(second)].sort());

            await home.end(first);
            expect(home.keys()).toEqual([key(second)]);
            // The same end once more, as after a lost answer.
            const before = home.applied();
            await home.end(first);
            expect(home.applied()).toBe(before);
            // "Nothing left to remove" is no key: an Agent that wants one for this Session doesn't start.
            await expect(first.open()).rejects.toMatchObject({ name: 'Error', message: expect.stringContaining('Team credential') });
            expect(home.applied()).toBe(before);
            await home.end(second);
            expect(home.keys()).toEqual([]);

            expect(home.packets).toHaveLength(4);
            for (const { body, codec, signIn } of home.packets) {
                expect(Object.keys(codec as object).filter(name => name !== 'invocation')).toEqual(['material']);
                expect(signIn).toBeNull();
                expect(JSON.stringify(body)).not.toContain(home.person.token);
                expect(JSON.stringify(codec)).not.toContain(home.person.token);
            }
        });
    });

    const withdrawals = [
        ['may not use the key', (f: Fixture) => db.teamCredentialMemberGrant.deleteMany({ where: { resourceId: f.credential.id } })],
        ['lost the role', (f: Fixture) => db.teamMembership.delete({ where: { id: f.membership.id } })],
    ] as const;
    it.each(withdrawals)('sets nothing in for a member who %s', async (_name, withdraw) => {
        await withHome(async home => {
            await withdraw(home.f);
            await expect(home.start()).rejects.toMatchObject({ reason: 'access_removed' });
            expect(home.applied()).toBe(0);
        });
        await withHome(async home => {
            const session = await home.start();
            await withdraw(home.f);
            await expect(session.open()).rejects.toMatchObject({ phase: 'binding' });
            expect(home.applied()).toBe(0);
        });
    });

    it('sets nothing in when the new computer uses another key than the person named', async () => {
        await withHome(async home => {
            const { f } = home;
            const { sessionUsePolicy, disclosureCeiling, sourceBindingJson } = f.credential;
            const other = await db.teamCredentialResource.create({ data: { teamId: f.team.id, custodianAccountId: f.custodian.id,
                displayName: 'Another shared key', sessionUsePolicy, disclosureCeiling, sourceBindingJson,
                memberGrants: { create: { teamMembershipId: f.membership.id, deliveryMode: '["vendor-native"]' } } } });
            const session = await home.start(async bindings => bindings.map(binding => binding.resourceId === null ? binding
                : { ...binding, resourceId: other.id, expectedResourceRevision: other.revision }));
            await expect(session.open()).rejects.toMatchObject({ phase: 'binding' });
            expect(home.applied()).toBe(0);
        });
    });

    it('sets nothing in for one Session with the start of another', async () => {
        await withHome(async home => {
            const [one, other] = [await home.start(), await home.start()];
            await expect(one.open(other)).rejects.toMatchObject({ phase: 'binding' });
            expect(home.applied()).toBe(0);
        });
    });

    // Why a Workflow refuses such a key before it makes a computer (`needsOwnStartTeamKeyV1`).
    it('sets nothing in for a step of a Workflow Run, pressed by the person or started by a trigger', async () => {
        await withHome(async home => {
            const { f } = home;
            const session = await home.start();
            const runId = crypto.randomUUID();
            const pressed = await home.admit('workflow.run.start', { v: 1, requestId: crypto.randomUUID(),
                target: { kind: 'machine', machineId: f.guest.id }, input: { runId, source: { kind: 'inline', definition: {
                    version: 1, defaults: { agentTarget }, blocks: [{ kind: 'step', id: 'check', document: { text: 'Check it' } }] } } } });
            const step = (authorization: WorkflowAcceptedAuthorizationV1, automationCause?: AutomationRunCause) => buildWorkflowActionContext({
                runId, authorization, sessionStartup: true, ...(automationCause ? { automationCause } : {}) });
            const byHand = step({ admittedPermissionCeiling: 'default', principal: { kind: 'host' },
                externalActionExecutionAuthorization: pressed.authorization });
            const byTrigger = step({ admittedPermissionCeiling: 'default', principal: { kind: 'host' } }, AutomationRunCauseSchema.parse({ kind: 'trigger',
                triggerId: 'daily', triggerRevision: 1, triggerKind: 'schedule', occurrenceKey: 'A'.repeat(43), occurredAt: 1, evidence: { scheduledFor: 1 } }));
            // The Home knows who pressed, but gives a key only to the start of a Session itself.
            await expect(session.open(undefined, byHand)).rejects.toMatchObject({ phase: 'binding' });
            await expect(session.open(undefined, byTrigger)).rejects.toThrow('Team credential');
            expect(home.applied()).toBe(0);
            // The same Session and key with the person's own start.
            await session.open();
            expect(home.keys()).toEqual([session.binding.nativeDelivery!.bindingKey]);
        });
    });

    it('removes a key only for its own person and computer', async () => {
        await withHome(async home => {
            const { f } = home;
            const session = await home.start();
            await session.open();
            const facet = session.binding.nativeDelivery!;
            const { launch, resource, admittedInput, allocation } = await db.managedMachine.findUniqueOrThrow({ where: { id: f.row.id } });
            const otherGuest = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: f.creator.id, metadata: '{}',
                installationId: crypto.randomUUID(), active: true } });
            const otherComputer = await db.managedMachine.update({ where: { id: (await f.create()).id }, data: { allocation,
                launch: launch!, resource: resource!, admittedInput: admittedInput!, enrolledMachineId: otherGuest.id } });
            const release = (credentials: typeof home.person, managedId: string) => dispatchOriginalAccountAction({
                actionId: 'machines.managed.credentials.install', input: { homeId: f.homeId, managedId, sessionId: session.sessionId,
                    bindingKey: facet.bindingKey, expectedResourceRevision: session.binding.expectedResourceRevision,
                    expectedSourceRevision: facet.sourceRevision, expectedProviderTicket: facet.providerTicket, operation: 'release' },
                requestId: crypto.randomUUID(), target: { kind: 'machine', machineId: f.controller.id }, credentials,
                serverHttpBaseUrl: origin, serverIdentityId: f.homeId, authority: 'account_automation' });
            const before = home.applied();
            for (const refused of [await release(await home.signIn(f.custodian.id), facet.managedId), await release(home.person, otherComputer.id)]) {
                expect(refused).toMatchObject({ ok: false });
            }
            expect(home.applied()).toBe(before);
            expect(home.keys()).toEqual([facet.bindingKey]);
            expect(await release(home.person, facet.managedId)).toMatchObject({ ok: true, result: { kind: 'confirmed' } });
            expect(home.keys()).toEqual([]);
        });
    });

    it('asks the provider for nothing when a Session ends after its computer is gone', async () => {
        await withHome(async home => {
            const session = await home.start();
            await session.open();
            await db.managedMachine.update({ where: { id: home.f.row.id }, data: { allocation: 'confirmed-absent', archivedAt: new Date() } });
            const before = home.applied();
            await expect(home.end(session)).rejects.toMatchObject({ phase: 'binding' });
            expect(home.applied()).toBe(before);
        });
    });
});
