import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import {
    buildAccountStoredContentCompatibilityHttpHeadersV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
    encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER,
} from '@happier-dev/protocol';
import { ExternalActionExecutionAuthorizationV1Schema, ExternalActionResponseEnvelopeV2Schema, bindExternalActionExecutionAuthorizationHttpPathV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { ActionOperationGetV1ResponseSchema } from '@happier-dev/protocol/actions/operations/v1';
import { ACTION_OPERATION_RPC_METHODS_V2 } from '@happier-dev/protocol/actions/operations/methodsV1';
import { admitAccountWritePolicy, deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createProjectAccountRowCipherV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import tweetnacl from 'tweetnacl';
import { deriveMachineInstallationMlDsa65PublicKey } from '@happier-dev/protocol/machines/identity/installationSignature';
import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { registerAccountSettingsRoutes } from '@/app/api/routes/account/registerAccountSettingsRoutes';
import { registerAccountProfileRoute } from '@/app/api/routes/account/registerAccountProfileRoute';
import { authRoutes } from '@/app/api/routes/auth/authRoutes';
import { featuresRoutes } from '@/app/api/routes/features/featuresRoutes';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { registerProjectAccountRowRoutes } from '@/app/api/routes/projects/registerProjectAccountRowRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { computeMachineOwnerEnvelopeFingerprintV1 } from '@happier-dev/protocol/machines/machineOwnerEnvelopeFingerprintV1';
import { createEncryptionFixtureAccount, sealEnrolledRecipientKey } from '@/app/deployments/deploymentAccountRecipient.testkit';
import { encryptWithDataKey } from '../../../../../../cli/src/api/encryption';
import { registerWorkspaceExecutionConfigRoutes } from '@/app/projects/execution/registerWorkspaceExecutionConfigRoutes';
import { createSignedAccountContentBinding, enrollE2eeFixtureAccount } from '@/testkit/accountEncryption';
import { db } from '@/storage/db';
import { createAccountTokenForTests, createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { installationKeyFingerprintsFixture, installationXWingPublicKeyFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createHarness as createInstalledProjectHarness } from '../../../../../../cli/src/daemon/externalActions/executeExternalAction.filesystemApprovals.testkit';
import { TokenStorage } from '../../../../../../ui/sources/auth/storage/tokenStorage';
import { createProjectManifestActionClient } from '../../../../../../ui/sources/components/projects/projectSetup/projectManifestActionClient';
import { createPlainProjectAccountRowListFixture } from '../../../../../../ui/sources/dev/testkit/fixtures/projectAccountRows';
import { setServerProfileIdentityForUrl, upsertServerProfile } from '../../../../../../ui/sources/sync/domains/server/serverProfiles';
import { createMachineFixture } from '../../../../../../ui/sources/dev/testkit/fixtures/machineFixtures';
import { storage } from '../../../../../../ui/sources/sync/domains/state/storage';
import { captureLazyActionAccountContext } from '../../../../../../ui/sources/sync/ops/actions/actionAccountContext';
import { createMachineRpcTerminalStreamCarrier } from '../../../../../../ui/sources/sync/domains/terminal/stream/carrier';
import { createFrontDoorActionExecute } from '../../../../../../ui/sources/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { prepareAccountSettingsV2Content } from '../../../../../../cli/src/settings/accountSettings/updateAccountSettingsV2WithRetry';
import { resetRuntimeFetch, setRuntimeFetch } from '../../../../../../ui/sources/utils/system/runtimeFetch';
import type { ExternalActionDaemonDispatcher } from '../../socket/externalActionDispatcher';
import { registerExternalActionRoutes } from './registerExternalActionRoutes';

vi.mock('react-native', async () => (await import('../../../../../../ui/sources/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('../../../../../../ui/sources/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('../../../../../../ui/sources/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('../../../../../../ui/sources/modal', async () => (await import('../../../../../../ui/sources/dev/testkit/mocks/modal')).createModalModuleMock().module);

it.each(['plain', 'e2ee'] as const)('runs Project scripts from the App through Home for a %s guest', async mode => {
    const sqlite = await createLightSqliteHarness({ tempDirPrefix: 'restricted-project-scripts-', initAuth: true, initEncrypt: true,
        env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    let installed: Awaited<ReturnType<typeof createInstalledProjectHarness>> | undefined;
    let account: Awaited<ReturnType<typeof captureLazyActionAccountContext>> | undefined;
    const priorStorage = storage.getState();
    try {
        const owner = await createEncryptionFixtureAccount(mode);
        const recovery = mode === 'e2ee' ? tweetnacl.randomBytes(32) : undefined;
        const machineKey = recovery && deriveAccountMachineKeyFromRecoverySecret(recovery);
        const encryption = machineKey && recovery && { type: 'dataKey' as const, machineKey,
            contentRoot: deriveAccountContentRootV2(recovery), publicKey: tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey };
        const guest = await db.account.create({ data: { id: 'account', tokenEpoch: 1, encryptionMode: mode,
            ...(encryption && recovery ? createSignedAccountContentBinding(encryption.publicKey, tweetnacl.sign.keyPair.fromSeed(recovery)) : {}) } });
        if (recovery) await enrollE2eeFixtureAccount(guest.id, recovery);
        const accountCurrentness = await db.account.findUniqueOrThrow({ where: { id: guest.id }, select: { accountScopedWriteV2At: true } });
        const token = await createAccountTokenForTests(guest.id, { kind: 'account', authority: 'present_user' });
        const headers = { authorization: `Bearer ${token}` };
        const homeId = await getOrCreateServerIdentityId();
        const dispatch = vi.fn<ExternalActionDaemonDispatcher>(async request => {
            const result = await installed?.deliverExternalAction({ ...request, surface: 'ui', machineAdmission: request.admittedMachine });
            if (result?.kind !== 'response') throw new Error(`The installed daemon refused ${request.actionId}: ${result?.kind}`);
            return { kind: 'response', prepared: result.prepared };
        });
        registerExternalActionRoutes(app, { dispatch });
        authRoutes(app);
        featuresRoutes(app);
        registerAccountEncryptionRoutes(app);
        registerAccountSettingsRoutes(app);
        registerAccountProfileRoute(app);
        registerProjectAccountRowRoutes(app);
        machinesRoutes(app);
        registerWorkspaceExecutionConfigRoutes(app);

        const rawSettings = { actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'projects.script.run': ['ui'] } } };
        const writePolicy = admitAccountWritePolicy({ mode, accountScopedWriteV2At: accountCurrentness.accountScopedWriteV2At?.getTime() ?? null });
        const content = encryption
            ? prepareAccountSettingsV2Content({ writePolicy, credentials: { token, encryption }, raw: rawSettings, envelopeKind: 'encrypted' })
            : { t: 'plain', v: rawSettings };
        const settings = await app.inject({ method: 'POST', url: '/v2/account/settings', headers: {
            ...headers, ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
        }, payload: { expectedVersion: 0, content } });
        expect(settings.statusCode).toBe(200);
        expect(settings.json()).toMatchObject({ success: true });

        const actionId = 'projects.script.run';
        const cliPolicy = { authentication: 'account', machineCustodianAccountId: owner.id, machineRole: 'use', additionalActionIds: ['projects.inspect', 'machines.terminal.read'],
            ...(mode === 'e2ee' ? { encryptedGuest: true } : {}),
            agentIsolation: { read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) },
        } as const;
        installed = await createInstalledProjectHarness(actionId, 'allowed', false, homeId, {
            token,
            async mintAuthorization(id, envelope) {
                if (envelope.target?.kind !== 'machine') throw new Error('Expected the installed Machine');
                const issued = await app.inject({ method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1(id),
                    headers, payload: { v: 1, machineId: envelope.target.machineId, envelope } });
                return ExternalActionExecutionAuthorizationV1Schema.parse(issued.json());
            },
            async request({ method, path, body, headers }) {
                if (!path.includes('/execution-authorization/verify')) return null;
                const reply = await app.inject({ method, url: path, headers, ...(body === undefined ? {} : { payload: JSON.stringify(body) }) });
                return { status: reply.statusCode, data: reply.json() };
            },
        }, false, false, cliPolicy);

        const daemon = installed;
        const ref = daemon.ref;
        const machineId = ref.machineId;
        const installationKey = deriveMachineInstallationMlDsa65PublicKey(decodeBase64(installed.installation.privateKey, 'base64url'));
        const metadata = { host: machineId, platform: 'linux', happyCliVersion: 'test',
            homeDir: '/home/fixture', happyHomeDir: '/home/fixture/.happier', ...installationKeyFingerprintsFixture(installationKey) };
        const dataKey = mode === 'e2ee' ? tweetnacl.randomBytes(32) : undefined;
        const ownerEnvelope = dataKey && decodeBase64((await sealEnrolledRecipientKey(owner.id, dataKey, 'machine')).encryptedDataKey);
        await db.machine.create({ data: { id: machineId, accountId: owner.id, active: true, installationId: installed.installation.installationId,
            installationMlDsa65PublicKey: installationKey, installationXWingPublicKey: installationXWingPublicKeyFixture(installationKey),
            metadata: dataKey ? encodeBase64(encryptWithDataKey(metadata, dataKey)) : encodePlainMachineStoredContent(metadata),
            dataEncryptionKey: Buffer.from(ownerEnvelope ?? decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
            lastActiveAt: new Date(), operationProtocolCapabilitiesRevision: 1, operationProtocolCapabilities: {
                externalActionExecutionAuthorization: { protocolVersions: [1] }, requesterExecutionIsolation: { protocolVersions: [1] },
                projectFiniteExecution: { protocolVersions: [1] },
            } } });
        await db.machineGrant.create({ data: { principalKind: 'account', machineId, accountId: guest.id,
            accessLevel: 'view', accessClass: 'restricted', createdByAccountId: owner.id } });
        if (dataKey && ownerEnvelope) {
            const recipient = await sealEnrolledRecipientKey(guest.id, dataKey, 'machine');
            await db.machineKeyEnvelope.create({ data: { machineId, recipientAccountId: guest.id,
                machineOwnerEnvelopeFingerprint: computeMachineOwnerEnvelopeFingerprintV1(ownerEnvelope),
                recipientContentPublicKeyFingerprint: recipient.recipientContentPublicKeyFingerprint,
                encryptedDataKey: Buffer.from(decodeBase64(recipient.encryptedDataKey)),
            } });
        }
        const otherRef = {
            ...ref, id: 'other-checkout', rootPath: join(installed.directory, 'other'),
        };
        const projectRows = createPlainProjectAccountRowListFixture({ workspaceRefs: [ref, otherRef] });
        const cipher = encryption && createProjectAccountRowCipherV1({ mode, writePolicy,
            material: encryption, randomBytes: tweetnacl.randomBytes });
        const mutated = await app.inject({ method: 'POST', url: '/v1/account/project-rows/mutate', headers, payload: {
            mutations: projectRows.rows.map(({ key, content }) => ({
                key, content: cipher && content.t === 'plain' ? cipher.seal(content.v) : content, expectedRevision: 'absent',
            })),
            expectedRefs: [], topologyChange: true,
        } });
        expect(mutated.json()).toMatchObject({ status: 'updated' });
        const parent = join(ref.rootPath, '.happier');
        await mkdir(parent, { recursive: true });
        await writeFile(join(parent, 'project.json'), JSON.stringify({ version: 1,
            scripts: { checked: { source: { kind: 'command', command: 'echo GUEST_SCRIPT' } } } }));

        await writeFile(join(ref.rootPath, 'package.json'), JSON.stringify({ scripts: { native: 'echo GUEST_NATIVE' } }));

        const serverUrl = 'https://guest-project-scripts.example.test';
        const { id: profileId } = await upsertServerProfile({ serverUrl, name: 'Scripts Home' });
        expect(profileId).not.toBe(homeId);
        await setServerProfileIdentityForUrl(serverUrl, homeId);
        expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId: homeId }, { token, ...(encryption ? {
            encryption: { publicKey: encodeBase64(encryption.publicKey), machineKey: encodeBase64(encryption.machineKey),
                contentRoot: encodeBase64(encryption.contentRoot) },
        } : {}) })).toBe(true);
        // Keep the App and Home's request boundaries in process. All authorization and serialization still run.
        const actionRequests: string[] = [];
        const outputResponses: string[] = [];
        setRuntimeFetch(async (url, init) => {
            const request = new Request(url, init);
            const address = new URL(request.url);
            expect(address.origin).toBe(serverUrl);
            if (address.pathname.startsWith('/v1/actions/')) actionRequests.push(await request.clone().text());
            const reply = await app.inject({ method: request.method === 'POST' ? 'POST' : 'GET', url: address.pathname + address.search,
                headers: Object.fromEntries(request.headers), ...(request.body ? { payload: await request.text() } : {}) });
            if (address.pathname === '/v1/actions/machines.terminal.read' && reply.statusCode === 200) outputResponses.push(reply.body);
            const responseHeaders = Object.fromEntries(Object.entries(reply.headers)
                .filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
            return new Response(reply.body || null, { status: reply.statusCode, headers: responseHeaders });
        });
        account = await captureLazyActionAccountContext(profileId);
        // A signed-in guest has already opened the Machine in the App before opening the Project.
        storage.setState({ profileScope: account.accountLifetime.scope });
        storage.getState().applyMachines([createMachineFixture({ id: machineId, storageMode: mode,
            installationId: installed.installation.installationId, metadata })]);
        const workspace = { serverId: profileId, workspaceId: ref.id, machineId, rootPath: ref.rootPath };
        const card = createProjectManifestActionClient({ workspace, expectedAccountId: guest.id });
        const named = { kind: 'named', name: 'checked' } as const;
        const scripts = await card.inspect();
        const detected = scripts.detection.entries.find(entry => entry.usage === 'script'
            && entry.source.kind === 'native' && entry.source.tool === 'package_script' && entry.source.target === 'native');
        if (!detected) throw new Error('The Scripts list did not find the package script');
        const native = { kind: 'native', source: detected.source } as const;
        await expect.soft(card.inspect({ kind: 'detail', sources: [detected] })).resolves.toMatchObject({
            detection: { entries: [expect.objectContaining({ usage: 'script', source: detected.source })] },
        });
        const streamOptions = { machineId, serverId: profileId, accountId: guest.id };
        const scriptDispatches = () => dispatch.mock.calls.flatMap(([request]) => request.actionId === actionId ? [request] : []);
        const operationIds = new Set<string>();
        const scope = { accountId: guest.id, role: 'use' } as const;
        const readOperation = async (operationId: string, sinceRevision?: number) => {
            const response = ActionOperationGetV1ResponseSchema.parse(await daemon.terminalPressAs(
                scope, ACTION_OPERATION_RPC_METHODS_V2.get, { operationId, waitForTerminal: true, sinceRevision }));
            if (response.kind !== 'found') throw new Error('The run is missing from the operation history');
            return response.operation;
        };
        const read = (terminalId: string, workspaceRefId = workspace.workspaceId) => createMachineRpcTerminalStreamCarrier({ ...streamOptions, workspaceRefId })
            .read({ terminalId, cursor: { mode: 'byte-offset', value: 0 } });
        let latestTerminalId = '';
        for (const selection of [named, native, named, native]) {
            const count = scriptDispatches().length;
            const result = await card.runScript(selection);
            if (!('operation' in result)) throw new Error('The guest script needs setup consent');
            operationIds.add(result.operation.operationId);
            const presses = scriptDispatches().slice(count);
            expect(presses).toHaveLength(1);
            expect(presses[0].executionAuthorization?.binding.target).toEqual({ kind: 'machine', machineId,
                project: { machineId, directory: '.', workspaceRefId: ref.id } });
            const pty = await Promise.race([
                installed.waitForSpawn(count).then(process => ({ kind: 'spawned' as const, process })),
                installed.terminalPressAs({ accountId: guest.id, role: 'use' }, ACTION_OPERATION_RPC_METHODS_V2.get,
                    { operationId: result.operation.operationId, waitForTerminal: true }).then(result => ({ kind: 'settled' as const, result })),
            ]);
            expect(pty).toMatchObject({ kind: 'spawned', process: { cwd: ref.rootPath } });
            if (pty.kind !== 'spawned') throw new Error('The Project script did not start');
            const printed = 'GUEST_PROJECT_TERMINAL_OUTPUT';
            const output = expect.objectContaining({ t: 'bytes', bytes: new Uint8Array(Buffer.from(printed)) });
            try {
                let current = result.operation;
                while (current.domainRef?.kind !== 'projectCommand' || !current.domainRef.terminalId) {
                    const next = await readOperation(current.operationId, current.revision);
                    expect(next.revision).toBeGreaterThan(current.revision);
                    current = next;
                }
                latestTerminalId = current.domainRef.terminalId;
                pty.process.emitBytes(Buffer.from(printed));
                await expect.soft(read(latestTerminalId)).resolves.toMatchObject({ ok: true, frames: expect.arrayContaining([output]) });
            } finally {
                pty.process.exit(0);
            }
            const completed = await readOperation(result.operation.operationId);
            expect(completed.domainRef).toMatchObject({ kind: 'projectCommand', terminalId: latestTerminalId });
            await expect.soft(read(latestTerminalId)).resolves.toMatchObject({ ok: true, done: true,
                frames: expect.arrayContaining([output, expect.objectContaining({ t: 'exit', exitCode: 0 })]) });
        }
        expect(operationIds.size).toBe(4);
        const forbidden = { ok: false, code: 'terminal_forbidden', message: 'terminal_forbidden' };
        await expect.soft(read(latestTerminalId, otherRef.id)).resolves.toEqual(forbidden);
        await expect.soft(read('missing-terminal')).resolves.toEqual(forbidden);
        expect.soft(dispatch.mock.calls.some(([request]) => request.actionId === 'machines.terminal.read')).toBe(true);
        if (mode === 'e2ee') {
            expect.soft(outputResponses).not.toHaveLength(0);
            for (const body of outputResponses) {
                expect(ExternalActionResponseEnvelopeV2Schema.parse(JSON.parse(body)).actionId).toBe('machines.terminal.read');
                expect(body).not.toContain('GUEST_PROJECT_TERMINAL_OUTPUT');
                expect(body).not.toContain(Buffer.from('GUEST_PROJECT_TERMINAL_OUTPUT').toString('base64'));
            }
        }
        for (const read of [{ kind: 'scripts' }, { kind: 'overview', detectedRows: 6 }, { kind: 'rail', detectedRows: 12 }] as const) {
            expect(await card.inspect(read)).toMatchObject({ definition: { document: { status: 'valid', manifest: { scripts: {
                checked: { source: { kind: 'command', command: 'echo GUEST_SCRIPT' } },
            } } } } });
        }

        for (const body of actionRequests) expect(body).not.toContain(ref.rootPath);

        const execute = createFrontDoorActionExecute();
        const context = { surface: 'ui', authority: 'present_user', serverId: profileId, expectedAccountId: guest.id } as const;
        expect(await execute(actionId, { workspace, selection: named, choice: { kind: 'primary' },
            environmentBindings: { v: 1, bindings: { CHECK_TOKEN: { ref: 'fixture-token' } } } }, context))
            .toMatchObject({ ok: false, errorCode: 'requester_account_material_unavailable' });
        expect(await execute(actionId, { workspace, selection: named, choice: {
            kind: 'workers', destination: { kind: 'machine', machineId: 'worker' },
        } }, context)).toMatchObject({ ok: false });
        expect(await execute(actionId, { workspace: { ...workspace, workspaceId: 'other-project' }, selection: named }, context))
            .toMatchObject({ ok: false });
        expect(scriptDispatches()).toHaveLength(4);
        const terminalDispatches = () => dispatch.mock.calls.filter(([request]) => request.actionId.startsWith('machines.terminal.'));
        const beforeRefusals = terminalDispatches().length;
        for (const [id, input] of [
            ['machines.terminal.write', { terminalId: latestTerminalId, event: { t: 'text', text: 'do not write' } }],
            ['machines.terminal.close', { terminalId: latestTerminalId }],
            ['machines.terminal.list', {}],
            ['machines.terminal.open', { terminalKey: 'other-shell' }],
        ] as const) {
            expect(await execute(id, { machineId, serverId: profileId, ...input }, context)).toMatchObject({ ok: false });
        }
        await db.machineGrant.deleteMany({ where: { machineId, accountId: guest.id } });
        await expect.soft(read(latestTerminalId)).rejects.toMatchObject({ code: expect.any(String) });
        expect(terminalDispatches()).toHaveLength(beforeRefusals);
    } finally {
        account?.dispose();
        storage.setState(priorStorage, true);
        resetRuntimeFetch();
        await installed?.close();
        await app.close();
        await sqlite.close();
    }
}, 300_000);
