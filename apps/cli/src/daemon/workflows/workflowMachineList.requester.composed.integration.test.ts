import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomUUID } from 'node:crypto';
import { beforeEach, afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createActionExecutor, encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { MACHINE_LIST_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { bindExternalActionExecutionAuthorizationHttpPathV1, ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createCliActionInventoryDeps } from '@/session/actions/cliActionDeps/createCliActionInventoryDeps';
import { withAuthenticatedTestApp } from '../../../../server/sources/app/api/testkit/sqliteFastify';
import { registerExternalActionRoutes } from '../../../../server/sources/app/api/routes/actions/registerExternalActionRoutes';
import { machinesRoutes } from '../../../../server/sources/app/api/routes/machines/machinesRoutes';
import { auth } from '../../../../server/sources/app/auth/auth';
import { getOrCreateServerIdentityId } from '../../../../server/sources/app/serverIdentity/serverIdentity';
import { db } from '../../../../server/sources/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '../../../../server/sources/testkit/lightSqliteHarness';
import { plainPrivateLabel } from '../../../../server/sources/testkit/privateLabelFixture';
import { materializeWorkflowAcceptedSnapshotFixture } from '../../../../server/sources/testkit/workflowAcceptedSnapshot';
import { buildWorkflowActionContext } from './workflowActionContext';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

let home: LightSqliteHarness;
beforeAll(async () => {
    home = await createLightSqliteHarness({ tempDirPrefix: 'workflow-inventory-requester-', initAuth: true });
}, 120_000);
afterAll(async () => { if (home) await home.close(); });

it('refuses Machine List in a detached Workflow started by a scoped API token with a typed result', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const installedToken = await auth.createToken(account.id, undefined,
        { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
    const machine = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, active: true,
        installationId: randomUUID(), installationMlDsa65PublicKey: new Uint8Array(installationKeyPairFixture().publicKey),
        dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
        metadata: encodePlainMachineStoredContent({ host: 'controller', platform: 'linux', happyCliVersion: 'test',
            homeDir: '/home/controller', happyHomeDir: '/home/controller/.happier' }),
    } });
    const pat = await auth.createApiToken({ accountId: account.id, tokenId: randomUUID(),
        label: plainPrivateLabel('Detached inventory'),
        grant: { ...API_TOKEN_FULL_GRANT_V1,
            actions: { families: [], ids: [WORKFLOW_RUN_START_ACTION_ID_V1, MACHINE_LIST_ACTION_ID_V1] },
            targets: { sessions: [], machines: [machine.id] },
        },
    });
    const homeId = await getOrCreateServerIdentityId();
    const runId = randomUUID();
    const origin = 'https://workflow-machine-list.test';
    const project = { machineId: machine.id, directory: '/repo' };
    const definition = { version: 1, blocks: [{ kind: 'action', id: 'list-machines',
        actionId: MACHINE_LIST_ACTION_ID_V1, input: {} }] };
    const machineReads: string[] = [];
    await withAuthenticatedTestApp(app => {
        app.addHook('onRequest', async request => {
            if (request.url.startsWith('/v1/machines')) machineReads.push(request.url);
        });
        registerExternalActionRoutes(app);
        machinesRoutes(app);
    }, async app => {
        const restoreHttp = installAxiosFastifyAdapter({ app, origin });
        try {
            const minted = await app.inject({ method: 'POST',
                url: bindExternalActionExecutionAuthorizationHttpPathV1(WORKFLOW_RUN_START_ACTION_ID_V1),
                headers: { authorization: `Bearer ${pat.token}` },
                payload: { v: 1, machineId: machine.id, envelope: {
                    v: 1, requestId: randomUUID(), target: { kind: 'machine', machineId: machine.id, project },
                    input: { runId, source: { kind: 'inline', definition }, executionTarget: { kind: 'detached_run' } },
                } },
            });
            expect(minted.statusCode, minted.body).toBe(200);
            const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(minted.json());
            const { binding } = authorization;
            if ('authentication' in binding) throw new Error('Expected the Home-issued API token root');
            const snapshot = await materializeWorkflowAcceptedSnapshotFixture({ definition,
                effects: { readActionContract: async () => freezeWorkflowActionContractV1(
                    actionSpecToActionDefinitionV1(getActionSpec(MACHINE_LIST_ACTION_ID_V1))) },
                context: { source: { kind: 'inline' }, inputs: {}, machineId: machine.id,
                    executionTarget: { kind: 'detached_run' }, workspaceTarget: { project: { ...project, checkoutRootPath: '/repo' } },
                    origin: { kind: 'direct' }, authorization: { externalActionExecutionAuthorization: authorization,
                        principal: { kind: 'api', accountId: binding.accountId,
                            credentialId: binding.credentialId, principalId: binding.principalId } } },
            });
            const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...createCliActionInventoryDeps({
                token: installedToken, credentials: { token: installedToken, encryption: null }, mode: 'plain', sessionId: '',
                ctx: null, serverId: homeId, serverIdentityId: homeId, serverHttpBaseUrl: origin,
            }) });
            const result = await executor.execute(MACHINE_LIST_ACTION_ID_V1, {}, buildWorkflowActionContext({
                runId, authorization: snapshot.authorization, origin: snapshot.origin,
            }));
            expect(result).toMatchObject({ ok: false, errorCode: 'requester_account_context_unavailable', effectAttempted: false });
            expect(machineReads).toEqual([]);
        } finally { restoreHttp(); }
    }, { authentication: 'real' });
});
