import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import { ExternalActionExecutionAuthorizationV1Schema, bindExternalActionExecutionAuthorizationHttpPathV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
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
import { db } from '@/storage/db';
import { createAccountTokenForTests, createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { installationXWingPublicKeyFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createHarness as createInstalledProjectHarness } from '../../../../../../cli/src/daemon/externalActions/executeExternalAction.filesystemApprovals.testkit';
import { TokenStorage } from '../../../../../../ui/sources/auth/storage/tokenStorage';
import { createProjectManifestActionClient } from '../../../../../../ui/sources/components/projects/projectSetup/projectManifestActionClient';
import { createPlainProjectAccountRowListFixture } from '../../../../../../ui/sources/dev/testkit/fixtures/projectAccountRows';
import { setServerProfileIdentityForUrl, upsertServerProfile } from '../../../../../../ui/sources/sync/domains/server/serverProfiles';
import { captureLazyActionAccountContext } from '../../../../../../ui/sources/sync/ops/actions/actionAccountContext';
import { createUiProjectDefinitionAction } from '../../../../../../ui/sources/sync/ops/actions/projectDefinitionActionDeps';
import { resetRuntimeFetch, setRuntimeFetch } from '../../../../../../ui/sources/utils/system/runtimeFetch';
import type { ExternalActionDaemonDispatcher } from '../../socket/externalActionDispatcher';
import { registerExternalActionRoutes } from './registerExternalActionRoutes';

vi.mock('react-native', async () => (await import('../../../../../../ui/sources/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('../../../../../../ui/sources/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('../../../../../../ui/sources/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('../../../../../../ui/sources/modal', async () => (await import('../../../../../../ui/sources/dev/testkit/mocks/modal')).createModalModuleMock().module);

it('reads the Restricted Scripts card through Home and the installed daemon', async () => {
    const sqlite = await createLightSqliteHarness({ tempDirPrefix: 'restricted-project-scripts-', initAuth: true, initEncrypt: true,
        env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    let installed: Awaited<ReturnType<typeof createInstalledProjectHarness>> | undefined;
    let account: Awaited<ReturnType<typeof captureLazyActionAccountContext>> | undefined;
    try {
        const owner = await db.account.create({ data: { id: 'owner', tokenEpoch: 1, encryptionMode: 'plain' } });
        const guest = await db.account.create({ data: { id: 'account', tokenEpoch: 1, encryptionMode: 'plain' } });
        const token = await createAccountTokenForTests(guest.id, { kind: 'account', authority: 'present_user' });
        const headers = { authorization: `Bearer ${token}` };
        const homeId = await getOrCreateServerIdentityId();
        const dispatch = vi.fn<ExternalActionDaemonDispatcher>(async request => {
            const result = await installed?.deliverExternalAction({ ...request, surface: 'ui', machineAdmission: request.admittedMachine });
            if (result?.kind !== 'response') throw new Error(`The installed daemon refused ${request.actionId}: ${JSON.stringify(result)}`);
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

        const actionId = 'projects.inspect';
        const cliPolicy = { authentication: 'account', machineCustodianAccountId: owner.id, machineRole: 'use',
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

        const ref = installed.ref;
        const machineId = ref.machineId;
        const installationKey = deriveMachineInstallationMlDsa65PublicKey(decodeBase64(installed.installation.privateKey, 'base64url'));
        await db.machine.create({ data: { id: machineId, accountId: owner.id, active: true, installationId: installed.installation.installationId,
            installationMlDsa65PublicKey: installationKey, installationXWingPublicKey: installationXWingPublicKeyFixture(installationKey),
            metadata: encodePlainMachineStoredContent({ host: machineId, platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/fixture', happyHomeDir: '/home/fixture/.happier' }),
            dataEncryptionKey: Buffer.from(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
            lastActiveAt: new Date(), operationProtocolCapabilitiesRevision: 1, operationProtocolCapabilities: {
                externalActionExecutionAuthorization: { protocolVersions: [1] }, requesterExecutionIsolation: { protocolVersions: [1] },
                projectFiniteExecution: { protocolVersions: [1] },
            } } });
        await db.machineGrant.create({ data: { principalKind: 'account', machineId, accountId: guest.id,
            accessLevel: 'view', accessClass: 'restricted', createdByAccountId: owner.id } });
        const projectRows = createPlainProjectAccountRowListFixture({ workspaceRefs: [ref] });
        const mutated = await app.inject({ method: 'POST', url: '/v1/account/project-rows/mutate', headers, payload: {
            mutations: projectRows.rows.map(({ key, content }) => ({ key, content, expectedRevision: 'absent' })),
            expectedRefs: [], topologyChange: true,
        } });
        expect(mutated.json()).toMatchObject({ status: 'updated' });
        const parent = join(ref.rootPath, '.happier');
        await mkdir(parent, { recursive: true });
        await writeFile(join(parent, 'project.json'), JSON.stringify({ version: 1,
            scripts: { checked: { source: { kind: 'command', command: 'echo GUEST_SCRIPT' } } } }));

        const serverUrl = 'https://guest-project-scripts.example.test';
        const { id: profileId } = await upsertServerProfile({ serverUrl, name: 'Scripts Home' });
        expect(profileId).not.toBe(homeId);
        await setServerProfileIdentityForUrl(serverUrl, homeId);
        expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId: homeId }, { token })).toBe(true);
        // Keep the App and Home's request boundaries in process. All authorization and serialization still run.
        const actionRequests: string[] = [];
        setRuntimeFetch(async (url, init) => {
            const request = new Request(url, init);
            const address = new URL(request.url);
            expect(address.origin).toBe(serverUrl);
            if (address.pathname.startsWith('/v1/actions/')) actionRequests.push(await request.clone().text());
            const reply = await app.inject({ method: request.method === 'POST' ? 'POST' : 'GET', url: address.pathname + address.search,
                headers: Object.fromEntries(request.headers), ...(request.body ? { payload: await request.text() } : {}) });
            const responseHeaders = Object.fromEntries(Object.entries(reply.headers)
                .filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
            return new Response(reply.body || null, { status: reply.statusCode, headers: responseHeaders });
        });
        account = await captureLazyActionAccountContext(profileId);
        const executeDefinition = createUiProjectDefinitionAction(account);
        const workspace = { serverId: profileId, workspaceId: ref.id, machineId, rootPath: ref.rootPath };
        const card = createProjectManifestActionClient({ workspace, expectedAccountId: guest.id, execute: async (id, input, context) => {
            if (id !== actionId) throw new Error('Expected the Scripts inspection');
            const reply = await executeDefinition({ actionId: id, input, context: { ...context, surface: 'ui', authority: 'present_user',
                actionRequestId: 'scripts-card', actionCaller: { kind: 'host' } } });
            const failure = ActionExecuteFailureSchema.safeParse(reply);
            return failure.success ? failure.data : { ok: true, result: reply };
        } });
        expect(await card.inspect()).toMatchObject({ definition: { document: { status: 'valid', manifest: { scripts: {
            checked: { source: { kind: 'command', command: 'echo GUEST_SCRIPT' } },
        } } } } });
        expect(dispatch).toHaveBeenCalledOnce();
        expect(actionRequests).toHaveLength(2);
        for (const body of actionRequests) expect(body).not.toContain(ref.rootPath);
    } finally {
        account?.dispose();
        resetRuntimeFetch();
        await installed?.close();
        await app.close();
        await sqlite.close();
    }
}, 300_000);
