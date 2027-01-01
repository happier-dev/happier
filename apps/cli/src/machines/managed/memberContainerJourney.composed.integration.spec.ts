import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import nacl from 'tweetnacl';
import { expect, it, onTestFinished, vi } from 'vitest';
import type { ActionExecutorDeps } from '@happier-dev/protocol';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createCliApprovalsArtifactStore } from '@/session/actions/approvals/artifactStore';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { readEncryptedDataKeyEnvelopeV1Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { ENCRYPTED_DATA_KEY_OTHER_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { signMachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { resolveMachineRegistrationPath, type MachineRegistration } from '@happier-dev/cli-common/firstPartyRuntime/cliMachineRegistration';
import { HomeConnectionDescriptorV1Schema } from '@happier-dev/protocol/auth/accountDirectory';
import { ManagedAcceptedV1Schema, ManagedAcquireInputV1Schema, ManagedGetOutputV1Schema, managedMachineActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { readManagedMachineRead } from './readManagedMachine';
import type { ManagedAcquireInputV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { hydrateManagedOpaquePresetMachineV1 } from '@happier-dev/cli-common/machines/managed';
import { PresetMutationResultV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { createManagedMachinePresetAcquireOverrideV1, openManagedMachinePresetRecipientProjectionWithDataKeyV1, sealManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { AcquireResultV1Schema } from '@happier-dev/protocol/machines/managed/providerFactsV1';
import type { ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { seedCliDataKeyAuthForServer } from '../../../../../packages/tests/src/testkit/cliAuth';
import { startInterruptibleTcpProxy } from '../../../../../packages/tests/src/testkit/network/interruptibleTcpProxy';
import { kvRoutes } from '../../../../server/sources/app/api/routes/kv/kvRoutes';
import { registerAutomationActionIndexRoutes } from '../../../../server/sources/app/api/routes/automations/registerAutomationActionIndexRoutes';
import { createDeploymentSocketHome } from '../../../../server/sources/testkit/deploymentSocketHome.testkit.mjs';
import { createSignedAccountContentBinding, enrollE2eeFixtureAccount } from '../../../../server/sources/testkit/accountEncryption';
import { prepareCurrentE2eePrivateLabelForAccount } from '../../../../server/sources/testkit/privateLabelFixture';
import { decodeMachineStoredContent } from '../../../../server/sources/storage/sessionMachineStoredContent';
import { db } from '../../../../server/sources/storage/db';
import { auth } from '../../../../server/sources/app/auth/auth';
import { createMachinePreset, readMachinePresetRecipientCensus } from '../../../../server/sources/app/machines/managed/machinePresetService';
import { createMachinePool, resolveMachinePool } from '../../../../server/sources/app/machines/pools/machinePoolService';
import type { MachineDaemonPresenceSocketServer } from '../../../../server/sources/app/machines/machineDaemonPresence';
import { openResourceDataKeyEnvelope, readOwnAccountXWingPublicKey } from '@/api/encryption/resourceDataKey';
import { createMachineContentCodec } from '@/api/machine/machineStoredContent';
import { dispatchOriginalAccountAction, executeOriginalAccountRequesterOperation } from '@/api/externalActionExecutionAuthorization';
import { decodeStoredCredentials, encodeStoredCredentials } from '@/persistence';
import { reloadConfiguration } from '@/configuration';
import { createDaemonPluginRuntimeOwner } from '@/plugins/daemon/runtimeOwner';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { registerCapabilitiesHandlers } from '@/rpc/handlers/capabilities';
import { registerDaemonContributionRegistryProjectionHandler } from '@/rpc/handlers/daemonContributionRegistryProjection';
import { CURRENT_MACHINE_OPERATION_PROTOCOL_CAPABILITIES_V1 } from '@/api/apiMachine';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import * as installationStore from '@/daemon/identity/store';
import { readInstallationXWingPublicKey } from '@/daemon/identity/readInstallationXWingPublicKey';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { createS0DeploymentDaemonIngress, installationBoundary, readS0ControllerCredentials } from '@/deployments/deploymentDaemonIngress.composed.testkit';
import { fixture as nativeFixture } from '@/plugins/runtime/invocation/actions/managedCustody.testkit';
import { acquireEnrollmentJourneyGuest } from './enrollmentJourney.testkit';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { readCliMachineOwnerShareMaterial } from '@/api/machine/machineOwnerShareMaterial';
import { readItemShares } from '@/api/client/readShareRecord';
import { sessionRoutes } from '../../../../server/sources/app/api/routes/session/sessionRoutes';
import { accessKeysRoutes } from '../../../../server/sources/app/api/routes/accessKeys/accessKeysRoutes';
import { commitDaemonLaunchSession } from '@/daemon/spawn/commitDaemonLaunchSession';
import { createMachineSessionDirectTargetTransport } from '@/rpc/handlers/sessionServerStartLifecycleAdapter';
import { createSpawnNewSessionLifecycleActionHandler } from '@/session/actions/lifecycle/createSpawnNewSessionLifecycleActionHandler';
import { registerSessionCreationDirectoryPreflightRpc } from '@/session/creation/registerSessionCreationTargetPreparationRpc';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

// Delegated cap admission/release edge cases remain covered by
// apps/server/sources/app/api/routes/actions/registerExternalActionRoutes.managedOrigination.composed.integration.spec.ts:
// "releases the delegated preset slot when a member deletes canceled uncertain Devcontainer creation through native reconciliation".
// Run this same journey with HAPPIER_MEMBER_JOURNEY_FAULT=missing-payload-root,
// invalid-archive or remote-stderr to falsify its successful enrollment assertion.
const memberJourneys = [
    { name: 'admits the encrypted member’s shared preset through enrollment, Session start and deletion', unprepared: true, scenarios: ['exact'] },
    { name: 'enrolls exact and pool Team containers as their member and preserves bootstrap failure causes', unprepared: false,
        scenarios: ['missing-native-option', 'missing-payload-root', 'invalid-archive', 'stderr', 'admin', 'exact', 'pool'] },
] as const;
it.skipIf(process.platform !== 'linux').each(memberJourneys)('$name', async ({ unprepared, scenarios }) => {
    const homeDirectory = await createTempDir('member-container-journey-');
    onTestFinished(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); reloadConfiguration(); await removeTempDir(homeDirectory); });
    vi.stubEnv('HAPPIER_HOME_DIR', homeDirectory);
    vi.stubEnv('HAPPIER_ACCOUNT_SETTINGS_MODE', 'auto');
    reloadConfiguration();
    if (unprepared) {
        const claudeExecutable = join(homeDirectory, 'claude');
        await writeFile(claudeExecutable, '#!/bin/sh\necho 2.0.0\n', { mode: 0o700 });
        vi.stubEnv('HAPPIER_CLAUDE_PATH', claudeExecutable);
        const unusedAccountService = async (): Promise<never> => { throw new Error('No connected account is selected for this Session'); };
        onTestFinished(() => pluginReloadController.shutdown());
        await createDaemonPluginRuntimeOwner({ happyHomeDir: homeDirectory, staleCandidateCleanup: 'disabled',
            reloadController: pluginReloadController, connectedAccounts: {
                getBinding: unusedAccountService, requestSelection: unusedAccountService, materialize: unusedAccountService,
                listAccounts: unusedAccountService, materializeListedAccount: unusedAccountService,
                watch: () => { throw new Error('No connected account is selected for this Session'); },
            } }).initialize();
    }
    let presence: MachineDaemonPresenceSocketServer;
    const managedReadPath = managedMachineActionEndpointPathV1('machines.managed.get');
    let managedStartRead: { status: number; refusal?: unknown } | undefined;
    const home = await createDeploymentSocketHome({ encryptionMode: 'e2ee', enrollPqAccount: true,
        prepareMachineContent: (key, metadata) => createMachineContentCodec({ encryptionMode: 'e2ee', encryptionKey: key,
            encryptionVariant: 'dataKey' }).encodeStored(metadata),
        configureApp: app => {
            if (unprepared) {
                kvRoutes(app);
                registerAutomationActionIndexRoutes(app);
                sessionRoutes(app);
                accessKeysRoutes(app);
                app.addHook('onSend', async (request, reply, payload) => {
                    if (request.method === 'POST' && request.url === managedReadPath) {
                        managedStartRead ??= { status: reply.statusCode,
                            ...(reply.statusCode === 403 && typeof payload === 'string' ? { refusal: JSON.parse(payload) } : {}) };
                    }
                    return payload;
                });
            }
            if (!app.machineDaemonPresence) throw new Error('The real Home must publish daemon presence');
            presence = app.machineDaemonPresence;
        },
    });
    onTestFinished(() => home.close());
    const recoverySecret = nacl.randomBytes(32);
    const content = nacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(recoverySecret));
    const signing = nacl.sign.keyPair.fromSeed(recoverySecret);
    const member = await db.account.create({ data: {
        ...createSignedAccountContentBinding(content.publicKey, signing), encryptionMode: 'e2ee',
    } });
    signing.secretKey.fill(0);
    const enrollment = await enrollE2eeFixtureAccount(member.id, recoverySecret);
    const requester = { accountId: member.id,
        token: await auth.createToken(member.id, undefined, { signIn: 'new', kind: 'account', authority: 'present_user',
            authenticationEvidence: [{ kind: 'home_method', methodId: 'key_challenge' }] }),
        encryption: { type: 'dataKey' as const, publicKey: content.publicKey, machineKey: content.secretKey,
            contentRoot: deriveAccountContentRootV2(recoverySecret) } };
    const memberTerminalToken = await auth.createToken(member.id, undefined, { signIn: 'new', kind: 'terminal', authority: 'account_automation' });
    const signInId = (await auth.verifyToken(memberTerminalToken))?.signIn?.id;
    if (!signInId) throw new Error('Expected the member computer sign-in');

    // Seed the member's existing paired computer. The guest still pairs through public enrollment.
    const cliHome = unprepared ? await mkdtemp(join(home.baseDir, 'requester-cli-')) : homeDirectory;
    const seededCli = unprepared ? await seedCliDataKeyAuthForServer({
        cliHome, serverUrl: home.baseUrl, token: memberTerminalToken, ...requester.encryption,
    }) : undefined;
    const memberMachineId = seededCli?.machineId ?? randomUUID();
    const identityPath = join(cliHome, 'installation-identity.json');
    const memberInstallation = await installationStore.readOrCreateInstallationIdentity(identityPath);
    const memberXWing = await readInstallationXWingPublicKey(memberInstallation, identityPath);
    const binding = await signMachineInstallationBindingV1({ recoverySecret, randomBytes: nacl.randomBytes,
        accountMlDsa65Pk: enrollment.binding.mlDsa65Pk,
        payload: { v: 1, homeId: home.serverId, accountId: member.id, machineId: memberMachineId,
            installationId: memberInstallation.installationId, installationMlDsa65Pk: readInstallationMlDsa65PublicKey(memberInstallation),
            installationXWingPk: memberXWing },
    });
    recoverySecret.fill(0);
    if (!binding) throw new Error('Expected the member computer pairing');
    const memberMachineKey = nacl.randomBytes(32);
    await db.machine.create({ data: {
        id: memberMachineId, accountId: member.id, signInId, accessClass: 'full', active: true,
        installationId: memberInstallation.installationId, installationBinding: binding,
        installationPublicKey: Buffer.from(memberInstallation.publicKey, 'base64url'), installationMlDsa65PublicKey: Buffer.from(readInstallationMlDsa65PublicKey(memberInstallation), 'base64url'),
        installationXWingPublicKey: Buffer.from(memberXWing, 'base64url'),
        metadata: createMachineContentCodec({ encryptionMode: 'e2ee', encryptionKey: memberMachineKey,
            encryptionVariant: 'dataKey' }).encodeStored({ host: 'Team member computer' }),
    } });
    const memberRegistration = { accountId: member.id, machineId: memberMachineId, confirmedByServer: true,
        installationBindingByMachineId: { [memberMachineId]: binding } } satisfies MachineRegistration;
    if (seededCli) {
        const path = resolveMachineRegistrationPath(join(cliHome, 'servers'), seededCli.serverId);
        await writeFile(path, JSON.stringify(memberRegistration), { mode: 0o600 });
    } else {
        await updateMachineRegistration(() => memberRegistration);
    }
    // Each daemon has its own physical installation file in the real system.
    const readLocalXWingSeed = installationStore.readOrCreateInstallationXWingSeed;
    vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(identity =>
        identity.installationId === memberInstallation.installationId
            ? readLocalXWingSeed(identity, identityPath) : readMachineSecretGrantTestSeedForIdentity(identity));
    vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockImplementation(
        () => installationBoundary.getStore() ?? memberInstallation);

    const runRequesterAction = seededCli ? await (async () => {
        const { serverId } = seededCli;
        // Model a still-reachable former HTTPS ingress. Home has moved its
        // approval route, while the requester's saved descriptor is one revision behind.
        const retiredIngress = await startInterruptibleTcpProxy(home.baseUrl);
        onTestFinished(() => retiredIngress.close());
        const readDescriptor = async () => {
            const response = await fetch(`${home.baseUrl}/v1/features/authenticated`, {
                headers: { Authorization: `Bearer ${memberTerminalToken}` },
            });
            expect(response.ok).toBe(true);
            return HomeConnectionDescriptorV1Schema.parse((await response.json()).homeConnectionDescriptor);
        };
        const retiredUrl = retiredIngress.baseUrl.replace(/^http:/, 'https:');
        vi.stubEnv('HAPPIER_PUBLIC_SERVER_URL', retiredUrl);
        const savedDescriptor = await readDescriptor();
        vi.stubEnv('HAPPIER_PUBLIC_SERVER_URL', home.baseUrl);
        const currentDescriptor = await readDescriptor();
        expect(currentDescriptor.revision).toBeGreaterThan(savedDescriptor.revision);
        expect(savedDescriptor.endpoints).toEqual([{ kind: 'https', url: retiredUrl }]);
        expect(currentDescriptor.endpoints).toEqual([{ kind: 'https', url: home.baseUrl }]);
        const settingsPath = join(cliHome, 'settings.json');
        const settings = JSON.parse(await readFile(settingsPath, 'utf8'));
        settings.servers[serverId].homeConnectionDescriptor = savedDescriptor;
        settings.servers[serverId].homeConnectionDescriptorAuthority = 'exact';
        await writeFile(settingsPath, JSON.stringify(settings));
        const sourceRuntime = fileURLToPath(new URL('../../../../../packages/cli-common/registerSourceRuntime.mjs', import.meta.url));
        const entry = fileURLToPath(new URL('../../index.ts', import.meta.url));
        return async (actionId: string, input: Record<string, unknown>) => {
            const output = await promisify(execFile)(process.execPath, ['--conditions=happier-source', '--import', sourceRuntime,
                entry, 'actions', 'invoke', actionId, '--input-json', JSON.stringify(input), '--yes', '--json'], {
                env: { ...process.env, HAPPIER_HOME_DIR: cliHome, HAPPIER_SERVER_URL: home.baseUrl, HAPPIER_WEBAPP_URL: home.baseUrl },
            }).catch((error: unknown) => {
                if (typeof error === 'object' && error !== null && 'stdout' in error && typeof error.stdout === 'string' && error.stdout) {
                    return { stdout: error.stdout };
                }
                throw error;
            });
            const envelope = JSON.parse(output.stdout);
            if (!envelope.ok) throw new Error(`${actionId} failed: ${JSON.stringify({ errorCode: envelope.errorCode, error: envelope.error })}`);
            return { ok: true, result: envelope.data };
        };
    })() : undefined;
    const team = await db.team.create({ data: { name: 'Member container journey' } });
    await db.teamMembership.createMany({ data: [
        { teamId: team.id, accountId: home.accountId, role: 'owner' },
        { teamId: team.id, accountId: member.id, role: 'member' },
    ] });
    const seed = nativeFixture({ privateNative: true, credentialPurposes: [] });
    const manifest = { ...seed.manifest, contributes: { ...seed.manifest.contributes,
        machineProvisioners: seed.manifest.contributes.machineProvisioners.map(value => ({ ...value, resourceKind: 'container' })) } };
    seed.retire();
    const poolId = randomUUID();
    const exactId = randomUUID();
    const sessionPoolId = randomUUID();
    const otherSessionPoolId = randomUUID();
    const pooledId = randomUUID();
    const failurePresets = { 'missing-payload-root': randomUUID(), 'invalid-archive': randomUUID(), stderr: randomUUID(), 'missing-native-option': randomUUID() };
    const controller = { machineId: home.machineId, installationId: home.installationId };
    const provider = { pluginId: 'acme.compute', localId: 'vm' };
    const sealedPresets = new Map<string, ReturnType<typeof sealManagedMachinePresetContentV1>>();
    let installed = false;
    const controllerHome = { ...home, async prepareControllerProvisioner(raw: unknown) {
        if (installed) return;
        await home.prepareControllerProvisioner(raw);
        const poolName = await prepareCurrentE2eePrivateLabelForAccount(home.accountId,
            { entity: 'machine_pool', field: 'name', id: poolId }, 'Team container controllers', { teamIds: [team.id] });
        const pool = await createMachinePool({ accountId: home.accountId,
            authentication: { authenticationAuthority: 'present_user' }, io: presence,
            input: { poolId, name: poolName, audience: { kind: 'team', teamId: team.id },
                members: [{ machineId: home.machineId, priorityTier: 0, enabled: true }] } });
        expect(pool, pool.ok ? undefined : JSON.stringify(pool.error)).toMatchObject({ ok: true });
        for (const id of [exactId, pooledId, ...Object.values(failurePresets)]) {
            const target = id === pooledId ? { controllerPoolId: poolId } : { controller };
            const census = await readMachinePresetRecipientCensus({ accountId: home.accountId,
                authentication: { authenticationAuthority: 'present_user' },
                input: { homeId: home.serverId, owner: { kind: 'team', teamId: team.id }, ...target } });
            if (census.kind !== 'ready') throw new Error(`Preset census refused: ${census.code}`);
            const sealed = await sealManagedMachinePresetContentV1({ presetId: id, mode: 'e2ee', homeId: home.serverId, teamId: team.id,
                actor: { accountId: home.accountId, readXWingPublicKey: () => readOwnAccountXWingPublicKey(home) },
                content: { v: 1, name: 'Team container', launch: { provider, schemaVersion: 1, name: 'Member container', choices: {} },
                    ...(id === exactId ? { credentialBroker: true } : {}) },
                recipientCensus: census.recipients, randomBytes: nacl.randomBytes });
            sealedPresets.set(id, sealed);
            expect(await createMachinePreset({ accountId: home.accountId,
                authentication: { authenticationAuthority: 'present_user' }, input: {
                    id, homeId: home.serverId, contentEncryptionMode: 'e2ee', content: sealed.content, recipients: sealed.recipients, owner: { kind: 'team', teamId: team.id },
                    ...(id === pooledId ? { controllerPoolId: poolId } : { controller }),
                    teamAcquireDelegated: true, simultaneousLimit: { maximum: 2 },
                    retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
                } })).toMatchObject({ kind: 'saved' });
        }
        for (const id of [exactId, pooledId]) {
            const response = await fetch(`${home.baseUrl}/v1/machines/presets/get`, { method: 'POST',
                headers: { Authorization: `Bearer ${requester.token}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({ homeId: home.serverId, id }) });
            expect(response.status).toBe(200);
            const result = await response.json();
            expect(result).toMatchObject({ kind: 'found', preset: { teamAcquireDelegated: true, content: { t: 'encrypted' } } });
            expect(result.preset).not.toHaveProperty('delegatedAcquire');
        }
        expect(await db.machineGrant.count({ where: { machineId: home.machineId, accountId: member.id } })).toBe(0);
        installed = true;
    } };
    await controllerHome.prepareControllerProvisioner(manifest);
    const controllerCredentials = readS0ControllerCredentials(home);
    if (unprepared) {
        for (const id of [sessionPoolId, otherSessionPoolId]) {
            const name = await prepareCurrentE2eePrivateLabelForAccount(member.id,
                { entity: 'machine_pool', field: 'name', id }, 'Session computers');
            const saved = await createMachinePool({ accountId: member.id, io: presence,
                authentication: { authenticationAuthority: 'present_user' }, input: { poolId: id, name,
                    members: [{ presetId: exactId, priorityTier: 0, enabled: true, maximumMachines: 1, sessionsPerMachine: 1 }] } });
            expect(saved, JSON.stringify(saved)).toMatchObject({ ok: true });
        }
    }
    const resolveSessionPool = (poolId: string, requestKey: string) => resolveMachinePool({
        accountId: member.id, authentication: { authenticationAuthority: 'present_user' }, io: presence,
        input: { poolId, requestKey, purpose: 'session' },
    });
    const projectFilesSource = { target: { serverId: home.serverId, machineId: memberMachineId }, directory: homeDirectory };
    const savedChoices = { roleId: 'reviewer', title: 'Review these files', permissionMode: 'default' } as const;
    const ownerActions = createCliActionExecutorFromCredentials({ credentials: controllerCredentials,
        readCredentials: async () => controllerCredentials, serverId: home.serverId,
        serverIdentityId: home.serverId, serverApiUrl: home.baseUrl, machineId: home.machineId });
    const readOwnerRecords = () => readItemShares({ credentials: controllerCredentials, serverBaseUrl: home.baseUrl }, 'machine_preset');
    async function saveSwitch(expectedRevision: number, teamAcquireDelegated: boolean) {
        const actionId = 'machines.presets.update';
        const result = await ownerActions.execute(actionId, { homeId: home.serverId, id: exactId, expectedRevision,
            patch: { teamAcquireDelegated } }, { surface: 'cli', authority: 'present_user',
            serverId: home.serverId, actionRequestId: randomUUID(), presentUserConfirmation: { actionId } });
        if (!result.ok) throw new Error(`Preset save refused: ${result.errorCode}`);
        const saved = PresetMutationResultV1Schema.parse(result.result);
        if (saved.kind !== 'saved') throw new Error(`Preset save returned ${saved.kind}`);
        return saved.preset.revision;
    }
    async function pressAsMember(actionId: Parameters<typeof dispatchOriginalAccountAction>[0]['actionId'], body: unknown,
        machineId = home.machineId, actor: Pick<typeof home, 'token' | 'encryption' | 'accountId'> = requester,
        restrictedSpawnBeforeActionSelection?: Parameters<typeof dispatchOriginalAccountAction>[0]['restrictedSpawnBeforeActionSelection'],
        requestId = randomUUID()) {
        const credentials = decodeStoredCredentials(encodeStoredCredentials({ token: actor.token, encryption: actor.encryption }));
        if (!credentials) throw new Error('Expected the member’s Account credentials');
        const target = { kind: 'machine' as const, machineId };
        return dispatchOriginalAccountAction({ actionId, input: body, requestId, target, credentials,
            serverHttpBaseUrl: home.baseUrl, serverIdentityId: home.serverId, restrictedSpawnBeforeActionSelection,
            invocation: { surface: 'ui', authority: 'present_user', caller: { kind: 'host' },
                presentUserConfirmation: { actionId, requestId, accountId: actor.accountId,
                    serverId: home.serverId, target, inputDigest: computeActionInputApprovalDigestV1(actionId, body) } } });
    }
    const acquire = (id: string, revision: number) => pressAsMember('machines.managed.acquire', {
        selection: { kind: 'preset', homeId: home.serverId, id, revision },
    });
    const ownerShareRequired = { ok: false, errorCode: 'machine_owner_share_required', effectAttempted: false };
    let currentAction: NonNullable<ActionExecutorDeps['managedMachineAction']>;
    const operationProtocolCapabilities = { externalActionExecutionAuthorization:
        CURRENT_MACHINE_OPERATION_PROTOCOL_CAPABILITIES_V1.externalActionExecutionAuthorization };
    let ingress: Awaited<ReturnType<typeof createS0DeploymentDaemonIngress>> | undefined;
    const nativeContainers = new Set<string>();
    let payloadTransfers = 0;
    const missingPayload = await mkdtemp(join(home.baseDir, 'missing-payload-'));
    const successful: Array<{ guestId: string; nativeId: string;
        owner: Pick<typeof home, 'accountId' | 'token' | 'encryption'>; action: typeof currentAction }> = [];
    const fault = process.env.HAPPIER_MEMBER_JOURNEY_FAULT;
    /** The start reads the record of the computer it runs on. No other record, input or route opens with it. */
    async function expectOnlyOwnManagedRead(authorization: ExternalActionExecutionAuthorizationV1, machineId: string) {
        const own = await db.managedMachine.findFirstOrThrow({ where: { enrolledMachineId: machineId } });
        const others: string[] = [];
        for (const enrollmentAccountId of [member.id, home.accountId]) {
            const { homeId, custodianAccountId, presetId, admittedInput, launch, retention, wakeOnAcceptedMessage } = own;
            const id = randomUUID();
            await db.managedMachine.create({ data: JSON.parse(JSON.stringify({ id, admittedActionRequestId: id, homeId, custodianAccountId,
                presetId, launch, retention, wakeOnAcceptedMessage, admittedInput: Object.assign({}, admittedInput, { enrollmentAccountId }) })) });
            others.push(id);
        }
        const read = (managedId: string) => readManagedMachineRead({ authorization, homeId: home.serverId,
            serverHttpBaseUrl: home.baseUrl, managedId });
        await expect(read(own.id)).resolves.toMatchObject({ machine: { id: own.id, enrolledMachineId: machineId } });
        for (const managedId of [...others, randomUUID()]) {
            await expect(read(managedId)).rejects.toMatchObject({ code: 'managed_not_found' });
        }
        await db.managedMachine.deleteMany({ where: { id: { in: others } } });
        const post = async (path: string, signedBody: unknown, body = signedBody) => {
            const headers = await authorization.requesterHttpProjection!.createRequestHeaders({
                effectActionId: authorization.binding.actionId, method: 'POST', path, body: signedBody });
            const response = await fetch(`${home.baseUrl}${path}`, { method: 'POST',
                headers: { ...Object.fromEntries(Object.entries(headers ?? {})), 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
            return response.status;
        };
        const target = { homeId: home.serverId, managedId: own.id };
        expect(await post(managedReadPath, target)).toBe(200);
        // Changed after signing, several records at once, another Home and other managed routes.
        for (const status of [
            await post(managedReadPath, target, { ...target, managedId: others[0]! }),
            await post(managedReadPath, { homeId: home.serverId, managedIds: [own.id] }),
            await post(managedReadPath, { ...target, homeId: 'another-home' }),
            await post(managedMachineActionEndpointPathV1('machines.managed.list'), { homeId: home.serverId }),
            await post(managedMachineActionEndpointPathV1('machines.managed.birth.get'), target),
        ]) expect([401, 403]).toContain(status);
    }
    for (const scenario of scenarios) {
        const owner = scenario === 'admin' ? home : requester;
        let terminal: ActionOperationSnapshotV1 | undefined;
        const nativeId = randomUUID();
        const commandLines: string[] = [];
        let stopGuest: (() => Promise<void>) | undefined;
        let launchedSessionId: string | undefined;
        const presetId = scenario === 'pool' ? pooledId : scenario in failurePresets
            ? failurePresets[scenario as keyof typeof failurePresets] : exactId;
        const sealed = sealedPresets.get(presetId)!;
        const recipientEnvelope = sealed.recipients.find(recipient => recipient.accountId === owner.accountId)?.envelope;
        if (!recipientEnvelope || !owner.encryption) throw new Error('Expected preset recipient');
        const presetContentOverride = unprepared ? undefined : await (async () => {
            const dataKey = await openResourceDataKeyEnvelope({
                credentials: owner, dataEncryptionKey: recipientEnvelope.encryptedDataKey, purpose: 'machine-preset',
            });
            if (!dataKey) throw new Error('Expected the requester to open the preset key');
            try {
                const override = createManagedMachinePresetAcquireOverrideV1({ presetId, mode: 'e2ee',
                    projection: { content: sealed.content, recipientEnvelope }, dataKey,
                    enrollmentIdentity: { kind: 'existingUser', role: 'adopted' }, randomBytes: nacl.randomBytes });
                if (!override) throw new Error('Expected sealed acquisition choices');
                return override;
            } finally {
                dataKey.fill(0);
            }
        })();
        const input = ManagedAcquireInputV1Schema.parse({ ...(presetContentOverride ? { presetContentOverride } : {}),
            selection: { kind: 'preset', homeId: home.serverId,
                id: presetId, revision: 0 },
            ...(unprepared ? {} : {
                ...(scenario === 'pool' ? {} : { controller }), retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            }) });
        let followUpCommand: string | undefined;
        type FollowUpResult = { ok?: boolean; data?: { kind?: string; artifactId?: string }; error?: { code?: string;
            failureCause?: { phase?: string } } };
        let invokeFollowUp: ((newRequestId?: string) => Promise<FollowUpResult>) | undefined;
        let invokeWithoutFiles: (() => Promise<FollowUpResult>) | undefined;
        const invokeAcquire = async (requestId: string) => {
            const accountCliHome = await mkdtemp(join(home.baseDir, 'account-cli-'));
            await seedCliDataKeyAuthForServer({
                cliHome: accountCliHome, serverUrl: home.baseUrl, token: requester.token, ...requester.encryption,
            });
            const selection = await resolveSessionPool(sessionPoolId, requestId);
            if (!selection.ok || selection.value.kind !== 'start_preset') throw new Error(JSON.stringify(selection));
            const spawn = {
                ...savedChoices,
                directory: { kind: 'path', path: homeDirectory },
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
                sessionPlacement: { kind: 'preset', homeId: selection.value.preset.homeId,
                    presetId: selection.value.preset.id, poolId: selection.value.poolId,
                    projectFiles: { kind: 'copy_once' }, projectFilesSource },
                initialInput: { text: "Open the member's `literal` $draft" },
            };
            const sourceRuntime = fileURLToPath(new URL('../../../../../packages/cli-common/registerSourceRuntime.mjs', import.meta.url));
            const entry = fileURLToPath(new URL('../../index.ts', import.meta.url));
            const env = { ...process.env, HAPPIER_HOME_DIR: accountCliHome, HAPPIER_SERVER_URL: home.baseUrl,
                HAPPIER_CLI_INVOKER_NAME: 'happier', NO_COLOR: '1' };
            type AcquireOutput = { ok?: boolean; data?: { acquire?: unknown; command?: string };
                error?: { code?: string; failureCause?: { phase?: string } } };
            const startFromTerminal = async (sessionPlacement: Omit<typeof spawn.sessionPlacement, 'poolId'> & { poolId?: string },
                cliRequestId: string): Promise<AcquireOutput> => {
                const child = await promisify(execFile)(process.execPath, [
                    '--conditions=happier-source', '--import', sourceRuntime, entry, 'actions', 'invoke', 'session.spawn_new',
                    '--input-json', JSON.stringify({ ...spawn, sessionPlacement }), '--request-id', cliRequestId, '--yes', '--json',
                ], { env }).catch(error => ({ stdout: typeof error.stdout === 'string' ? error.stdout : '' }));
                return JSON.parse(child.stdout) as AcquireOutput;
            };
            const { poolId, ...exactPlacement } = spawn.sessionPlacement;
            const selectedCount = await db.managedMachine.count({ where: { presetId: exactId } });
            await expect(startFromTerminal({ ...exactPlacement, poolId }, randomUUID())).resolves.toMatchObject({
                ok: false, error: { code: 'full_access_required' },
            });
            expect(await db.managedMachine.count({ where: { presetId: exactId } })).toBe(selectedCount);
            for (const id of [sessionPoolId, otherSessionPoolId]) {
                await expect(resolveSessionPool(id, randomUUID())).resolves.toMatchObject({
                    ok: true, value: { kind: 'start_preset', poolId: id, preset: { id: exactId } },
                });
            }
            const output = await startFromTerminal(exactPlacement, requestId);
            expect(output.ok, [output.error?.code, output.error?.failureCause?.phase].filter(Boolean).join(' / ')).toBe(true);
            followUpCommand = output.data?.command;
            expect(Boolean(followUpCommand?.startsWith('happier actions invoke session.spawn_new '))).toBe(true);
            invokeFollowUp = async newRequestId => {
                const child = await promisify(execFile)('sh', ['-c',
                    'happier() { "$TEAMCLI_NODE" --conditions=happier-source --import "$TEAMCLI_SOURCE_RUNTIME" "$TEAMCLI_ENTRY" "$@"; }\n'
                        + (newRequestId ? followUpCommand?.replace(/--request-id [^ ]+/u, '--request-id ' + newRequestId) : followUpCommand) + ' --json'],
                { env: { ...env, TEAMCLI_NODE: process.execPath, TEAMCLI_SOURCE_RUNTIME: sourceRuntime, TEAMCLI_ENTRY: entry } })
                    .catch(error => ({ stdout: typeof error.stdout === 'string' ? error.stdout : '' }));
                return JSON.parse(child.stdout) as FollowUpResult;
            };
            const accepted = ManagedAcceptedV1Schema.parse(output.data?.acquire);
            const withoutFilesRequestId = randomUUID();
            invokeWithoutFiles = async () => {
                const child = await promisify(execFile)(process.execPath, [
                    '--conditions=happier-source', '--import', sourceRuntime, entry, 'actions', 'invoke', 'session.spawn_new',
                    '--managed-id', accepted.managedId, '--request-id', withoutFilesRequestId, '--json', '--input-json',
                    JSON.stringify({ ...spawn, creationKey: `manual:${withoutFilesRequestId}`, sessionPlacement: {
                        kind: 'preset', homeId: exactPlacement.homeId, presetId: exactPlacement.presetId,
                    } }),
                ], { env }).catch(error => ({ stdout: typeof error.stdout === 'string' ? error.stdout : '' }));
                return JSON.parse(child.stdout) as FollowUpResult;
            };
            expect(await db.session.count({ where: { accountId: requester.accountId } })).toBe(0);
            return { ok: true as const, result: accepted };
        };
        const injected = scenario === 'admin' ? fault : scenario;
        let guestStartupError: unknown;
        const journey = acquireEnrollmentJourneyGuest(controllerHome, { requester: owner,
            ...(runRequesterAction ? { runRequesterAction } : {}),
            acquireInput: input, confirmWholeOperation: true, ...(unprepared ? { invokeAcquire,
                beforeSignInAnswer: async () => {
                    expect(await invokeFollowUp?.()).toMatchObject({ ok: false, error: { code: 'managed_lifecycle_pending' } });
                },
            } : {}), onSettled: operation => { terminal = operation; },
            native: { manifest, ...(injected === 'missing-payload-root' ? { payloadRoot: missingPayload } : {}),
                async execute(role, body, _context, next) {
                    if (role === 'acquire' && scenario === 'missing-native-option') return AcquireResultV1Schema.parse({
                        kind: 'rejected', code: 'provider_unavailable', nativeCause: { httpStatusClass: '4xx', code: 'not_found' },
                    });
                    if (role === 'acquire') {
                        nativeContainers.add(nativeId);
                        return { kind: 'bound', resource: { contributionRef: provider, schemaVersion: 1, value: { guest: nativeId }, origin: 'created' } };
                    }
                    if (role === 'destroy') { nativeContainers.delete(nativeId); return { kind: 'confirmed' }; }
                    if (role === 'putFile') payloadTransfers++;
                    if (role === 'exec' && body && typeof body === 'object' && !Array.isArray(body) && Array.isArray(body.argv)) {
                        const command = body.argv[2];
                        if (typeof command !== 'string') throw new Error('Missing guest command');
                        commandLines.push(command);
                        if (injected === 'invalid-archive' && command.includes('self __install-payload')) return {
                            termination: { observed: { kind: 'exit', exitCode: 1 }, requestedBy: { kind: 'none' } },
                            stdoutBase64: '', stderrBase64: Buffer.from(JSON.stringify({ error: 'invalid_payload',
                                message: 'Injected installCli archive is invalid' })).toString('base64'),
                            stdoutTruncated: false, stderrTruncated: false,
                        };
                        if ((scenario === 'stderr' || injected === 'remote-stderr') && /\bauth\b/u.test(command) && /\brequest\b/u.test(command)) return {
                            termination: { observed: { kind: 'exit', exitCode: 42 }, requestedBy: { kind: 'none' } },
                            stdoutBase64: '', stderrBase64: Buffer.from(JSON.stringify({ v: 1, ok: false, kind: 'auth_request',
                                error: { code: 'ERR_BAD_REQUEST', category: 'http_error', status: 409,
                                    message: 'private remote failure detail', token: 'private-guest-token' } })).toString('base64'),
                            stdoutTruncated: false, stderrTruncated: false,
                        };
                    }
                    await next();
                },
            },
            startController: async action => {
                currentAction = action;
                ingress ??= await createS0DeploymentDaemonIngress({ home, operationProtocolCapabilities,
                    ...(unprepared ? { readOwnerShareCustody: () => ({ installed: controllerCredentials,
                        read: async () => {
                            const material = readCliMachineOwnerShareMaterial(controllerCredentials, home.baseUrl);
                            const row = await db.machine.findUniqueOrThrow({ where: { id: home.machineId },
                                select: { metadataVersion: true } });
                            return material ? { ...material, metadataVersion: row.metadataVersion, statement: undefined } : null;
                        } }) } : {}),
                    managedMachineAction: (...args) => currentAction(...args),
                    configureRpc: async rpc => {
                        registerCapabilitiesHandlers(rpc);
                        return [RPC_METHODS.CAPABILITIES_INVOKE];
                    } });
                if (unprepared) {
                    expect((await readOwnerRecords())?.items ?? []).toEqual([]);
                    await expect(acquire(exactId, 0)).resolves.toMatchObject(ownerShareRequired);
                    expect(await db.managedMachine.count({ where: { presetId: exactId } })).toBe(0);
                    expect(await saveSwitch(0, true)).toBe(0);
                    expect((await readOwnerRecords())?.items).toEqual([{ id: exactId,
                        audience: { accountIds: [], teamIds: [team.id], groupIds: [] } }]);
                    const other = failurePresets['missing-native-option'];
                    await expect(acquire(other, 0)).resolves.toMatchObject(ownerShareRequired);
                    expect(await db.managedMachine.count({ where: { presetId: other } })).toBe(0);
                }
                return ingress;
            },
            startGuest: async (guest, nativeBoundary) => {
                // One daemon per computer: the one that signs in again replaces the earlier one.
                await stopGuest?.();
                const receiver = await createS0DeploymentDaemonIngress({ home: guest, nativeBoundary, operationProtocolCapabilities,
                    ...(unprepared ? { publishInstallationPublicKey: true, restrictedSignIn: true, configureRpc: rpc => {
                        registerSessionCreationDirectoryPreflightRpc({ rpcHandlerManager: rpc });
                        registerCapabilitiesHandlers(rpc);
                        registerDaemonContributionRegistryProjectionHandler(rpc);
                        return [RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT, RPC_METHODS.CAPABILITIES_DETECT,
                            RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE];
                    }, sessionSpawnDirectTargetTransport: createMachineSessionDirectTargetTransport({
                        machineId: guest.machineId,
                        readMachineMetadataSnapshot: () => ({ status: 'ready', metadataVersion: 1, metadata: {} }),
                        spawnLifecycleHandler: createSpawnNewSessionLifecycleActionHandler({ serverId: home.serverId,
                            stopSession: async () => true,
                            awaitAgentSessionOpen: async ({ sessionId }) => {
                                expect(sessionId).toBe(launchedSessionId);
                                return { status: 'opened', request: { kind: 'create', sessionId, cwd: homeDirectory } };
                            },
                            // Substitute the guest Agent process and stop at durable birth, before grants and attach.
                            spawnSession: async options => {
                                expect(launchedSessionId).toBeUndefined();
                                const token = guest.daemonToken;
                                const authorization = options.spawnActionContext?.externalActionExecutionAuthorization;
                                if (!token || !authorization) throw new Error('Home did not authorize the Restricted guest’s Session birth');
                                await expectOnlyOwnManagedRead(authorization, guest.machineId);
                                const stopAfterBirth = new Error('Durable birth reached');
                                const committed = await commitDaemonLaunchSession({
                                    api: { getOrCreateSession: async () => { throw new Error('Expected the signed Restricted birth'); } },
                                    credentials: { token, encryption: null }, options, directory: options.directory,
                                    onCommitted: birth => {
                                        expect(birth.created).toBe(true);
                                        launchedSessionId = birth.sessionId;
                                        throw stopAfterBirth;
                                    },
                                }).catch(error => { if (error !== stopAfterBirth) throw error; });
                                if (committed && !committed.ok) return committed.result;
                                if (!launchedSessionId) throw new Error('The Restricted guest did not create its Session');
                                return { type: 'success', sessionId: launchedSessionId,
                                    sessionCreationOutcome: { disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] } } };
                            } }),
                    }) } : {}),
                }).catch(error => {
                    guestStartupError = error;
                    throw error;
                });
                stopGuest = () => receiver.close();
                onTestFinished(stopGuest);
            },
            ...(scenario === 'exact' && !unprepared ? { giveFullAccess: async restricted => {
                // Nobody signs an encrypted member's computer in fully for them: it starts restricted, until they ask for more.
                expect(await db.machine.findUniqueOrThrow({ where: { id: restricted.machineId } })).toMatchObject({ accountId: owner.accountId, accessClass: 'restricted' });
                const row = await db.managedMachine.findFirstOrThrow({ where: { enrolledMachineId: restricted.machineId } });
                return { homeId: home.serverId, managedId: row.id, expectedIntentRevision: row.intentRevision, signInAgain: true as const };
            } } : {}),
        });
        if (unprepared) {
            const guest = await journey.catch(error => { throw guestStartupError ?? error; });
            expect(Boolean(followUpCommand)).toBe(true);
            expect(guest.accountId).toBe(member.id);
            expect(await db.machine.findUniqueOrThrow({ where: { id: guest.machineId } }))
                .toMatchObject({ accountId: member.id, accessClass: 'restricted' });
            expect(terminal).toMatchObject({ state: 'succeeded', actionId: 'machines.managed.acquire' });
            const managed = await db.managedMachine.findFirstOrThrow({ where: { enrolledMachineId: guest.machineId } });
            expect(managed).toMatchObject({ machinePoolId: null, presetId: exactId, admittedInput: { enrollmentAccountId: member.id } });
            const open = await invokeFollowUp?.();
            expect(open?.ok, [open?.error?.code, open?.error?.failureCause?.phase].filter(Boolean).join(' / ')).toBe(true);
            expect(open?.data).toMatchObject({ kind: 'approval_request_created', artifactId: expect.any(String) });
            const artifactId = open?.data?.artifactId;
            if (!artifactId) throw new Error('Expected the Session approval');
            expect((await invokeFollowUp?.())?.data?.artifactId).toBe(artifactId);
            const stored = await db.artifact.findUniqueOrThrow({ where: { id: artifactId },
                select: { accountId: true, header: true, body: true, dataEncryptionKey: true } });
            expect(stored.accountId).toBe(requester.accountId);
            expect(readEncryptedDataKeyEnvelopeV1Tag(stored.dataEncryptionKey)).toBe(ENCRYPTED_DATA_KEY_OTHER_TAG);
            expect(Buffer.from(stored.header).includes("Open the member's")).toBe(false);
            expect(Buffer.from(stored.body).includes("Open the member's")).toBe(false);
            expect(Buffer.from(stored.body).includes(guest.machineId)).toBe(false);
            expect(await db.session.count({ where: { accountId: requester.accountId } })).toBe(0);
            const credentials = decodeStoredCredentials(encodeStoredCredentials({ token: requester.token, encryption: requester.encryption }));
            if (!credentials) throw new Error('Expected the member’s Account credentials');
            const started = await runWithServerHttpBaseUrl(home.baseUrl, async () => {
                const artifactStore = createCliApprovalsArtifactStore({ credentials, serverId: home.serverId,
                    serverIdentityId: home.serverId, serverHttpBaseUrl: home.baseUrl });
                let currentMachineId = home.machineId;
                let reviewingCopy = true;
                let reviewedCopyInput: unknown;
                const app = createActionExecutor({
                    approvalsGet: artifactStore.approvalsGet, approvalsUpdate: artifactStore.approvalsUpdate,
                    isApprovalExecutionOriginCurrent: async ({ origin }) => origin.machineId === currentMachineId
                        && origin.target?.kind === 'machine' && origin.target.machineId === currentMachineId,
                    sessionSpawnNew: async ({ admittedInput, context }) => {
                        expect(context?.approvedActionReplay?.scopedRequesterSessionStart).toBe(true);
                        expect(context?.presentUserConfirmation?.requesterDisclosure).toBeDefined();
                        if (!admittedInput || !context?.actionRequestId) throw new Error('Expected the reviewed Session start');
                        expect(admittedInput).toMatchObject({
                            executionTarget: { serverId: home.serverId, machineId: guest.machineId },
                            directory: { kind: 'path', path: homeDirectory },
                            initialInput: { text: "Open the member's `literal` $draft" },
                        });
                        expect(admittedInput).toMatchObject(savedChoices);
                        if (reviewingCopy) {
                            reviewedCopyInput = admittedInput;
                            // The guest fixture supports Session birth. Project Open transport has its own composed test.
                            return { ok: false as const, errorCode: 'target_unavailable',
                                error: 'Project Open is unavailable in this transport', effectAttempted: false };
                        }
                        const result = await pressAsMember('session.spawn_new', admittedInput, guest.machineId, requester, [], context.actionRequestId);
                        return result.ok ? result.result : result;
                    },
                });
                const press = { surface: 'ui' as const, authority: 'present_user' as const, runtimeAccountId: requester.accountId,
                    serverId: home.serverId, serverIdentityId: home.serverId };
                const decide = { artifactId, decision: 'approve' as const };
                await expect(app.execute('approval.request.decide', decide, { ...press, authority: 'account_automation' }))
                    .resolves.toMatchObject({ ok: false });
                await expect(app.execute('approval.request.decide', decide, { ...press, runtimeAccountId: home.accountId }))
                    .resolves.toMatchObject({ ok: false });
                const wrongMachine = await invokeFollowUp?.(randomUUID());
                if (!wrongMachine?.data?.artifactId) throw new Error('Expected an approval for the wrong Machine check');
                await expect(app.execute('approval.request.decide', { artifactId: wrongMachine.data.artifactId, decision: 'approve' }, press))
                    .resolves.toMatchObject({ ok: false });
                currentMachineId = guest.machineId;
                const declinedRequestId = randomUUID();
                const other = await invokeFollowUp?.(declinedRequestId);
                if (!other?.data?.artifactId) throw new Error('Expected another approval to decline');
                await expect(app.execute('approval.request.decide', { artifactId: other.data.artifactId, decision: 'reject' }, press))
                    .resolves.toMatchObject({ ok: true });
                expect(await invokeFollowUp?.(declinedRequestId)).toMatchObject({ ok: false, error: { code: 'approval_rejected' } });
                expect(await db.session.count({ where: { accountId: requester.accountId } })).toBe(0);
                const copyDecision = await app.execute('approval.request.decide', decide, press);
                expect(copyDecision, JSON.stringify(copyDecision)).toMatchObject({
                    ok: true, result: { status: 'failed', execution: { ok: false } },
                });
                expect(reviewedCopyInput, JSON.stringify(copyDecision)).toMatchObject({ ...savedChoices, sessionPlacement: {
                    kind: 'machine', target: { serverId: home.serverId, machineId: guest.machineId },
                    projectFiles: { kind: 'copy_once' }, projectFilesSource,
                } });
                const withoutFiles = await invokeWithoutFiles?.();
                const withoutFilesId = withoutFiles?.data?.artifactId;
                if (!withoutFilesId) throw new Error('Expected the separate Session approval without Project files');
                reviewingCopy = false;
                managedStartRead = undefined;
                const decision = await app.execute('approval.request.decide', { artifactId: withoutFilesId, decision: 'approve' }, press);
                expect(decision, decision.ok ? undefined : decision.errorCode).toMatchObject({ ok: true,
                    result: { status: 'executed', execution: { ok: true } } });
                return decision.ok && decision.result && typeof decision.result === 'object'
                    ? Reflect.get(Reflect.get(decision.result, 'execution'), 'result') : undefined;
            });
            expect(managedStartRead).toEqual({ status: 200 });
            expect(launchedSessionId, JSON.stringify(started)).toEqual(expect.any(String));
            expect(started).toMatchObject({ type: 'success', sessionId: launchedSessionId });
            expect((await invokeWithoutFiles?.())?.ok).toBe(true);
            expect(await db.session.count({ where: { accountId: requester.accountId } })).toBe(1);
            expect(await db.session.findUniqueOrThrow({ where: { id: launchedSessionId! } }))
                .toMatchObject({ accountId: requester.accountId, encryptionMode: 'e2ee', managedCreationId: managed.id });
            expect(await db.accessKey.findFirst({ where: { accountId: requester.accountId, sessionId: launchedSessionId,
                machineId: guest.machineId } })).not.toBeNull();
            // Home adds its signed installer selection to this member's exact request.
            const upgrade = await pressAsMember('machines.managed.bootstrap.retry', {
                homeId: home.serverId, managedId: managed.id, expectedIntentRevision: managed.intentRevision,
                signInAgain: true,
            });
            expect(upgrade, JSON.stringify(upgrade)).toMatchObject({
                ok: true, result: { managedId: managed.id, operation: { operationId: expect.any(String) } },
            });
            const deletion = { homeId: home.serverId, managedId: managed.id, expectedRevision: managed.intentRevision,
                intent: 'delete', when: 'now', reviewedDependencies: true };
            const revision = await saveSwitch(0, false);
            expect((await readOwnerRecords())?.items ?? []).toEqual([]);
            const acquireWhileOff = await acquire(exactId, revision);
            expect(acquireWhileOff, JSON.stringify(acquireWhileOff)).toMatchObject({ ok: false, effectAttempted: false });
            expect(await db.managedMachine.count({ where: { presetId: exactId } })).toBe(1);
            await expect(pressAsMember('machines.managed.delete', deletion)).resolves.toMatchObject(ownerShareRequired);
            expect(nativeContainers.has(nativeId)).toBe(true);
            expect(await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } }))
                .toMatchObject({ intentRevision: managed.intentRevision });
            const operationAddress = { serverId: home.serverId, machineId: home.machineId, operationId: terminal!.operationId };
            const address = { ...operationAddress, managed: { homeId: home.serverId, managedId: managed.id } };
            await expect(pressAsMember('action.operations.get', address)).resolves.toMatchObject({
                ok: true, result: { kind: 'found', operation: { operationId: terminal!.operationId, state: 'succeeded' } },
            });
            const cancelActionId = 'action.operations.cancel';
            const cancelRequestId = randomUUID();
            const cancelCredentials = decodeStoredCredentials(encodeStoredCredentials({
                token: requester.token, encryption: requester.encryption,
            }));
            if (!cancelCredentials) throw new Error('Expected the member’s Account credentials');
            const cancel = await executeOriginalAccountRequesterOperation({
                operation: { actionId: cancelActionId, input: operationAddress }, credentials: cancelCredentials,
                serverIdentityId: home.serverId, serverHttpBaseUrl: home.baseUrl, requestId: cancelRequestId,
                context: { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                    presentUserConfirmation: { actionId: cancelActionId, requestId: cancelRequestId, accountId: requester.accountId,
                        serverId: home.serverId, target: { kind: 'machine', machineId: home.machineId },
                        inputDigest: computeActionInputApprovalDigestV1(cancelActionId, operationAddress) } },
            });
            expect(cancel, JSON.stringify(cancel)).toMatchObject({ ok: true, result: { kind: 'already_settled' } });
            const differentAccount = await pressAsMember('action.operations.get', address, home.machineId, home);
            expect(differentAccount, JSON.stringify(differentAccount)).toMatchObject(differentAccount.ok
                ? { result: { kind: 'not_found' } } : { effectAttempted: false });
            const requestIdentity = { actionId: terminal!.actionId, requestId: terminal!.requestId! };
            const list = await pressAsMember('action.operations.list', { serverId: home.serverId, machineId: home.machineId,
                managed: address.managed, requestIdentity });
            expect(list, JSON.stringify(list)).toMatchObject({
                ok: true, result: { items: [expect.objectContaining({ operationId: terminal!.operationId })] },
            });
            await expect(pressAsMember('machines.agentIsolation.preview', { serverId: home.serverId, machineId: home.machineId, enabled: true }))
                .resolves.toMatchObject({ ok: false, effectAttempted: false });
            await saveSwitch(revision, true);
            const deleted = await pressAsMember('machines.managed.delete', deletion);
            expect(deleted, JSON.stringify(deleted)).toMatchObject({
                ok: true, result: { managedId: managed.id },
            });
            const { store, runner } = ingress!.actionOperations;
            const scope = { accountId: requester.accountId, machineId: home.machineId };
            const deletionOperation = store.list(scope).items.find(value => value.actionId === 'machines.managed.delete'
                && value.domainRef?.kind === 'managedMachine' && value.domainRef.id === managed.id);
            expect(deletionOperation).toBeDefined();
            await expect(runner.waitForTerminal(scope, deletionOperation!.operationId)).resolves.toMatchObject({ state: 'succeeded' });
            expect(nativeContainers.has(nativeId)).toBe(false);
            for (const address of [operationAddress, { ...operationAddress, managed: { homeId: home.serverId, managedId: managed.id } }]) {
                // The member still reads the work of their own computer, but not by the managing computer's address alone.
                await expect(pressAsMember('action.operations.get', { ...address, operationId: deletionOperation!.operationId }))
                    .resolves.toMatchObject('managed' in address
                        ? { ok: true, result: { kind: 'found', operation: { operationId: deletionOperation!.operationId } } }
                        : { ok: false, errorCode: 'machine_owner_share_required' });
            }
        } else if (scenario in failurePresets) {
            await expect(journey).rejects.toThrow('S0 acquisition failed');
            expect(terminal, JSON.stringify(terminal)).toMatchObject({ state: 'failed', error: { failureCause: {
                phase: 'machines.managed.acquire', errorCode: scenario === 'missing-native-option' ? 'provider_unavailable'
                    : scenario === 'missing-payload-root' ? 'guest_payload_missing' : 'remote_command_failed',
            } } });
            if (scenario === 'missing-native-option') {
                const domainRef = terminal?.domainRef;
                if (domainRef?.kind !== 'managedMachine') throw new Error('Expected the managed machine receipt');
                const managedId = domainRef.id;
                const response = await fetch(home.baseUrl + managedMachineActionEndpointPathV1('machines.managed.get'), {
                    method: 'POST',
                    headers: { Authorization: `Bearer ${owner.token}`, 'Content-Type': 'application/json' },
                    body: JSON.stringify({ homeId: home.serverId, managedId }),
                });
                expect(response.status).toBe(200);
                const read = ManagedGetOutputV1Schema.parse(await response.json());
                if (!('machine' in read)) throw new Error('Expected the requester’s encrypted preset projection');
                expect(read.machine).toMatchObject({ id: managedId, allocation: 'confirmed-absent' });
                expect(read.machine.startRefusal).toBeUndefined();
                const opened = await openManagedMachinePresetRecipientProjectionWithDataKeyV1({ presetId, projection: read.presetContent,
                    openDataKey: dataEncryptionKey => openResourceDataKeyEnvelope({
                        credentials: owner, dataEncryptionKey, purpose: 'machine-preset',
                    }),
                });
                if (!opened) throw new Error('Expected the requester to reopen the sealed refusal');
                expect(hydrateManagedOpaquePresetMachineV1({ machine: read.machine, opened }))
                    .toMatchObject({ startRefusal: 'provider_unavailable' });
                expect(terminal?.requestId).toEqual(expect.any(String));
                expect(terminal?.error).toMatchObject({ errorCode: 'provider_unavailable',
                    details: { kind: 'managedNative', nativeCause: { httpStatusClass: '4xx', code: 'not_found' } } });
            }
            if (scenario === 'stderr') {
                expect(terminal?.error?.error).toContain('exit 42');
                expect(terminal?.error?.error).toContain('code ERR_BAD_REQUEST');
                expect(terminal?.error?.error).toContain('category http_error');
                expect(terminal?.error?.error).toContain('HTTP 409');
                expect(JSON.stringify(terminal)).not.toMatch(/private remote failure detail|private-guest-token/);
            }
            ingress = undefined; // The failed journey has retired its own controller.
        } else {
            const guest = await journey.catch(error => {
                const cause = error instanceof Error ? error.message : String(error);
                throw new Error(`${scenario} journey failed: ${cause}`, { cause: error });
            });
            expect(guest.accountId).toBe(owner.accountId);
            expect(guest.token === owner.token).toBe(true);
            const registered = await db.machine.findUniqueOrThrow({ where: { id: guest.machineId } }).then(decodeMachineStoredContent);
            expect(registered).toMatchObject({ accountId: owner.accountId, accessClass: scenario === 'pool' ? 'restricted' : 'full' });
            if (scenario === 'exact') {
                if (!guest.machineEncryptionKey) throw new Error('Expected a key for the enrolled Machine');
                const metadata = createMachineContentCodec({ encryptionMode: 'e2ee', encryptionKey: guest.machineEncryptionKey,
                    encryptionVariant: 'dataKey' }).decodeStored(registered.metadata);
                expect(metadata).toMatchObject({ rolesV1: { active: expect.arrayContaining(['broker']) } });
            }
            expect(await db.managedMachine.findFirstOrThrow({ where: { enrolledMachineId: guest.machineId } }))
                .toMatchObject({ presetId: scenario === 'pool' ? pooledId : exactId,
                    controllerMachineId: controller.machineId, controllerInstallationId: controller.installationId });
            expect(commandLines.some(command => command.includes('self __install-payload') && command.includes('--payload-root'))).toBe(true);
            successful.push({ guestId: guest.machineId, nativeId, owner, action: currentAction! });
            if (scenario === 'exact' && !unprepared) await verifyCapAndDelete(input);
        }
    }
    expect(await db.machineGrant.count({ where: { machineId: home.machineId, accountId: member.id } })).toBe(0);
    async function verifyCapAndDelete(cappedInput: ManagedAcquireInputV1) {
        expect(payloadTransfers).toBeGreaterThan(0);
        const response = await fetch(`${home.baseUrl}/v1/machines`, { headers: { Authorization: `Bearer ${requester.token}` } });
        expect(response.status).toBe(200);
        const visible = JSON.stringify(await response.json());
        expect(visible).not.toContain(home.machineId);
        expect(visible).not.toContain(successful[0]!.guestId);
        for (const guest of successful.slice(1)) expect(visible).toContain(guest.guestId);
        const memberCredentials = decodeStoredCredentials(encodeStoredCredentials({ token: requester.token, encryption: requester.encryption }));
        if (!memberCredentials) throw new Error('The member requires its real credential');
        const cappedRequestId = randomUUID();
        const cappedTarget = { kind: 'machine' as const, machineId: home.machineId };
        const capped = await dispatchOriginalAccountAction({ actionId: 'machines.managed.acquire', input: cappedInput,
            requestId: cappedRequestId, target: cappedTarget, credentials: memberCredentials,
            serverHttpBaseUrl: home.baseUrl, serverIdentityId: home.serverId,
            invocation: { surface: 'ui', authority: 'present_user', caller: { kind: 'host' },
                presentUserConfirmation: { actionId: 'machines.managed.acquire', requestId: cappedRequestId,
                    inputDigest: computeActionInputApprovalDigestV1('machines.managed.acquire', cappedInput),
                    accountId: requester.accountId, serverId: home.serverId, target: cappedTarget } } });
        expect(capped).toMatchObject({ ok: false, errorCode: 'preset_limit_reached' });
        for (const { guestId, nativeId, owner, action } of successful) {
            currentAction = action;
            const managed = await db.managedMachine.findFirstOrThrow({ where: { enrolledMachineId: guestId } });
            const credentials = decodeStoredCredentials(encodeStoredCredentials({ token: owner.token, encryption: owner.encryption }));
            if (!credentials) throw new Error('The enrolled owner requires its real credential');
            const actionId = 'machines.managed.delete';
            const requestId = randomUUID();
            const target = { kind: 'machine' as const, machineId: home.machineId };
            const input = { homeId: home.serverId, managedId: managed.id, expectedRevision: managed.intentRevision,
                intent: 'delete', when: 'now', reviewedDependencies: true };
            const deletion = await dispatchOriginalAccountAction({ actionId, input, requestId, target, credentials,
                serverHttpBaseUrl: home.baseUrl, serverIdentityId: home.serverId,
                invocation: { surface: 'ui', authority: 'present_user', caller: { kind: 'host' },
                    presentUserConfirmation: { actionId, requestId, inputDigest: computeActionInputApprovalDigestV1(actionId, input),
                        accountId: owner.accountId, serverId: home.serverId, target } } });
            expect(deletion, JSON.stringify(deletion)).toMatchObject({ ok: true, result: { managedId: managed.id } });
            const operations = ingress!.actionOperations;
            const operation = operations.store.list({ accountId: owner.accountId, machineId: home.machineId }).items
                .find(value => value.actionId === actionId && value.domainRef?.kind === 'managedMachine' && value.domainRef.id === managed.id);
            expect(operation).toBeDefined();
            expect(await operations.runner.waitForTerminal({ accountId: owner.accountId, machineId: home.machineId }, operation!.operationId))
                .toMatchObject({ state: 'succeeded' });
            expect(await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } }))
                .toMatchObject({ allocation: 'confirmed-absent' });
            expect(nativeContainers.has(nativeId)).toBe(false);
        }
    }
}, 4 * 300_000);
