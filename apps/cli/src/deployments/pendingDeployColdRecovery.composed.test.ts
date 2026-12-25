import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { ActionExecutorContext, DeploymentPendingDeployV1 } from '@happier-dev/protocol';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { normalizeActionsSettingsV1, setActionApprovalOverride } from '@happier-dev/protocol/actions/actionSettings';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import { DeploymentDeployAdmissionInputV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { environmentDeployersShareIdV1 } from '@happier-dev/protocol/deployments/deploymentEnvironmentDeployerV1';
import { EMPTY_ITEM_SHARE_AUDIENCE_V1, setItemShareAudiencesV1 } from '@happier-dev/protocol/teams/itemShareRecordV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/storage/artifactStoredContent';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { createActionOperationCancellationFixture } from '@/daemon/actionOperations/actionOperationCancellation.testkit';
import { createHostActionOperationRuntime, runHostActionOperation } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { readRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { configuration } from '@/configuration';
import { adoptServerProfileHomeConnectionDescriptor } from '@/server/serverProfiles';
import { encodeBase64, encryptWithDataKey } from '@/api/encryption';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { createEnrolledArtifactReader, createKeepingArtifactHome, readCarrierMutation } from '@/api/artifacts/accountArtifactStore.testkit';
import { editItemShares } from '@/api/client/readShareRecord';
import { createRequesterBoundDeploymentActionDeps } from '@/daemon/externalActions/deploymentActionDeps';
import { createAccountSealCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { artifactReadResponse } from '@/testkit/http/artifactHome';
import { createEmptyActionAutomationPort, createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createDeploymentArtifactForHost } from './createArtifactForHost';
import { createDaemonDeploymentActionDeps } from './createDaemonDeploymentActionDeps';
import { createOwnServerDockerBoundary } from './targets/ownServer/ownServerDeployment.testkit';
import { createOwnServerDeploymentRuntimeForHost } from './targets/ownServer/ownServerDeploymentHostRuntime';

// Reload is represented by an empty real runner and an already persisted intent.
// Only Home HTTP and the Docker executable are substituted.
it('re-admits an encrypted cold pending intent through compact Deploy and clears it through public cancellation', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-pending-cold-'));
    const detail = createDeploymentEnvironmentDetailV1();
    const receipt = createDeploymentReceiptDetailV1();
    const serverId = 'srv_pending_cold';
    const machineId = 'machine-a';
    const accountId = 'custodian';
    const operationId = 'retained-cold-operation';
    let installationId = '';
    const scope = { accountId, machineId };
    const operations = createHostActionOperationRuntime({ serverId, machineId, resolveAccountId: async () => accountId,
        custodyBinding: { serverId, get installationId() { return installationId; } },
        generateOperationId: () => 'unrelated-new-operation' });
    const environment = { ...detail.environment, serverId, controllerMachineId: machineId, buildMachineId: machineId,
        owner: { kind: 'account' as const, accountId } };
    const link = detail.targetLinks[0].targetLink;
    const input = { serverId, environmentId: environment.id, targetLinkId: link.id,
        requestKey: 'retained-cold-request', whenBusy: 'supersede' as const };
    const key = new Uint8Array(32).fill(37);
    let dataEncryptionKey = ARTIFACT_PLAIN_DATA_KEY_MARKER;
    const encode = (value: unknown) => encodeBase64(encryptWithDataKey(value, key));
    let pendingDeploy: DeploymentPendingDeployV1 | undefined;
    let revision = environment.revision;
    let definition = detail.content.definition;
    const documents = new Map<string, { id: string } & Record<string, unknown>>();
    const readRow = (id: string): ({ id: string } & Record<string, unknown>) | null => documents.get(id) ?? ([environment.contentArtifactId, link.contentArtifactId,
        receipt.deployment.contentArtifactId].includes(id) ? { id, ownerAccountId: accountId, access: 'owner', publicAudience: 'none',
        encryptionMode: 'e2ee', dataEncryptionKey,
        header: encode({ kind: id === environment.contentArtifactId ? 'deployment-environment.v1'
            : id === link.contentArtifactId ? 'deployment-target-link.v1' : 'deployment-receipt.v1', title: 'Fixture' }),
        body: encode({ body: JSON.stringify(id === environment.contentArtifactId ? { ...detail.content, definition }
            : id === link.contentArtifactId ? {} : receipt.content) }),
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } : null);
    const writes: unknown[] = [];
    const clears: unknown[] = [];
    const unmatched = new Map<string, number>();
    const httpCalls: string[] = [];
    const fixture = await createActionOperationCancellationFixture({ mode: 'e2ee', accountId,
        accountSecret: new Uint8Array(32).fill(17),
        actionId: 'deployments.deploy', actionInput: input, admittedMachineRole: 'manage',
        deploymentCandidateSource: { id: environment.projectSourceId, revision: 1 },
        address: { serverId, machineId, operationId }, store: operations.store, runner: operations.runner,
        async requestHttp(request) {
            const path = new URL(request.url).pathname;
            httpCalls.push(`${request.method} ${path}`);
            if (request.method === 'GET' && path === '/v1/account/encryption') return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
            if (request.method === 'GET' && path === `/v1/deployments/environments/${environment.id}`) return { status: 200, data: {
                ok: true, environment: { ...environment, revision }, secretScope: detail.secretScope, targetLinks: [{ ...link, machines: [machineId],
                    members: [{ ...link.members[0]!, machineId, installationId }] }],
                ...(pendingDeploy ? { pendingDeploy, pendingAdmission: { requesterAccountId: accountId, serverId,
                    requestKey: input.requestKey, actionOperationId: operationId, controller: { machineId, installationId },
                    environmentRevision: revision } } : {}),
            } };
            if (request.method === 'GET' && path.endsWith('/deployments')) return { status: 200, data: {
                ok: true, items: [{ ...receipt.deployment, state: 'running' }], nextCursor: null,
            } };
            if (request.method === 'GET' && path === `/v1/deployments/receipts/${receipt.deployment.id}`) return {
                status: 200, data: { ok: true, deployment: receipt.deployment },
            };
            if (request.method === 'GET' && path.startsWith('/v1/artifacts/')) {
                const id = path.split('/')[3]!;
                const row = readRow(id);
                if (!row) return { status: 404, data: {} };
                return { status: 200, data: path.endsWith('/recipients') ? { artifactId: id, ownerAccountId: accountId,
                    access: 'owner', encryptionMode: 'e2ee', dataEncryptionKey: row.dataEncryptionKey,
                    callerDataEncryptionKey: row.dataEncryptionKey,
                    provenanceDataEncryptionKey: row.provenanceDataEncryptionKey,
                    callerProvenanceDataEncryptionKey: row.provenanceDataEncryptionKey, recipients: [] } : row };
            }
            if (request.method === 'POST' && path === '/v1/artifacts/read') return artifactReadResponse(request.body, readRow);
            if (request.method === 'POST' && path.startsWith('/v1/artifacts')) {
                const mutation = readCarrierMutation(request.body);
                const id = typeof mutation.id === 'string' ? mutation.id : path.split('/').at(-1)!;
                const prior = documents.get(id);
                const version = Number(prior?.bodyVersion ?? 0) + 1;
                documents.set(id, { ...prior, ...mutation, id, ownerAccountId: accountId, access: 'owner', publicAudience: 'none',
                    encryptionMode: 'e2ee', headerVersion: version, bodyVersion: version, seq: version, createdAt: 1, updatedAt: version });
                return { status: 200, data: { id, success: true, headerVersion: version, bodyVersion: version } };
            }
            if (request.method === 'POST' && path === `/v1/deployments/environments/${environment.id}/deploy`) {
                writes.push(request.body);
                return { status: 200, data: { ok: true, environmentId: environment.id, revision,
                    kind: 'pending', actionOperationId: operationId } };
            }
            if (request.method === 'POST' && path.endsWith('/secret-launch-admission')) return {
                status: 200, data: { ok: true, grants: [] },
            };
            if (request.method === 'POST' && path === '/v1/deployments/pending/cancel') {
                clears.push(request.body); pendingDeploy = undefined; revision++;
                return { status: 200, data: { kind: 'requested' } };
            }
            const name = `${request.method} ${path}`;
            unmatched.set(name, (unmatched.get(name) ?? 0) + 1);
            return undefined;
        } });
    installationId = fixture.installation.installationId;
    await adoptServerProfileHomeConnectionDescriptor({ observation: 'exact', createIfMissing: true, expectedProfileId: serverId,
        descriptor: { v: 1, homeServerIdentityId: serverId, canonicalServerUrl: 'https://cancel-home.invalid', revision: 1,
            endpoints: [{ kind: 'https', url: 'https://cancel-home.invalid' }] } });
    if (fixture.credentials.encryption?.type !== 'dataKey') throw new Error('Expected encrypted requester');
    dataEncryptionKey = encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy', dataKey: key,
        recipientPublicKey: fixture.credentials.encryption.publicKey, randomBytes: size => new Uint8Array(size).fill(17) }));
    fixture.setAccountSettings({ actionsSettingsV1: setActionApprovalOverride({ settings: normalizeActionsSettingsV1(null),
        actionId: 'deployments.deploy', surface: 'ui', approvalRequired: false }) });
    // The Home names itself to the signed-in Account; new content is sealed for that Home.
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: serverId } } })));
    const mounted = await createAdmittedPluginRuntimeFixture({ happyHomeDir: configuration.happyHomeDir,
        controller: pluginReloadController, runtimeOptions: { pluginIds: [] } });
    const previousPath = process.env.PATH;
    let fresh: Awaited<ReturnType<typeof fixture.prepareRoot>> = null;
    try {
        const docker = await createOwnServerDockerBoundary(directory);
        const image = await docker.registerImage('app', 'retained');
        const document = JSON.stringify({ services: { app: { image: image.registryReference } } });
        definition = { kind: 'stored', contentRevision: 1, document,
            composeDigest: `sha256:${createHash('sha256').update(document).digest('hex')}`, profiles: [], services: ['app'] };
        pendingDeploy = { t: 'encrypted', c: encode({ sourceIntent: definition, requestKey: input.requestKey,
            targetLinkId: link.id, actionOperationId: operationId }) };
        const retained = pendingDeploy;
        vi.stubEnv('PATH', `${directory}${delimiter}${previousPath ?? ''}`);
        fresh = await fixture.prepareRoot();
        expect(fresh, JSON.stringify(fixture.diagnostics)).not.toBeNull();
        if (!fresh) throw new Error('Fresh requester unavailable');
        const requester = readRequesterAccountActionContext(fresh.authorization);
        if (!requester) throw new Error('Fresh requester custody unavailable');
        const runtime = createOwnServerDeploymentRuntimeForHost({ credentials: requester.credentials, serverId,
            serverHttpBaseUrl: requester.serverHttpBaseUrl, machineId,
            resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' } as const),
            acquirePluginRuntimeRegistryLease: async () => mounted.lease });
        const deps = createDaemonDeploymentActionDeps({ credentials: requester.credentials, serverId,
            serverHttpBaseUrl: requester.serverHttpBaseUrl, machineId, runtime,
            resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' } as const),
            preparePendingDeploymentObservation: operations.preparePendingDeploymentObservation });
        const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...deps, serverId, machineId,
            actionAutomations: createEmptyActionAutomationPort(accountId),
            runActionOperation: operation => operations.runActionOperation({ ...operation,
                recoverPendingDeployment: () => deps.readPendingDeploymentRecovery(operation.input, operation.context) }) });
        const context: ActionExecutorContext = { authority: 'present_user', actionCaller: { kind: 'ui' }, surface: 'ui', serverId,
            externalActionExecutionAuthorization: fresh.authorization, originalActionEnvelope: fixture.envelope,
            actionsSettings: requester.accountSettingsContext!.settings.actionsSettingsV1 };
        expect(operations.store.get(scope, operationId)).toBeNull();
        const result = await executor.execute('deployments.deploy', input, context);
        expect(result, JSON.stringify({ ok: result.ok, ...(!result.ok ? { code: result.errorCode, cause: result.failureCause, details: result.details } : {}),
            unmatched: [...unmatched], httpCalls }))
            .toMatchObject({ ok: true, result: { kind: 'pending', actionOperationId: operationId,
                operation: { serverId, machineId, operationId } } });
        expect(operations.store.get(scope, 'unrelated-new-operation')).toBeNull();
        expect(writes).toHaveLength(1);
        expect(writes[0]).toMatchObject({ pendingDeploy: retained, requestKey: input.requestKey, actionOperationId: operationId });
        expect(await fixture.cancel(operationId), JSON.stringify(fixture.diagnostics)).toEqual({ kind: 'requested' });
        expect(clears).toEqual([{ serverId, machineId, operationId }]);
        expect(pendingDeploy).toBeUndefined();
        await expect(operations.runner.waitForTerminal(scope, operationId, undefined, true)).resolves.toMatchObject({ state: 'cancelled' });
        expect((await docker.readInvocations()).some(call => call.args.includes('up'))).toBe(false);
    } finally {
        operations.runner.cancel(scope, operationId);
        await operations.runner.waitForTerminal(scope, operationId, undefined, true);
        vi.unstubAllGlobals();
        await fresh?.dispose(); await mounted.dispose();
        if (previousPath === undefined) delete process.env.PATH; else process.env.PATH = previousPath;
        await rm(directory, { recursive: true, force: true });
    }
}, 120_000);

// The computer belongs to 'custodian'; 'requester' presses "Deploy when finished" there. Admission, stores, the owner's
// encrypted record and the operation runner are real. Home HTTP and sockets, and the Docker executable, are substituted.
it.each([
    { choice: 'kept', deploys: 2 },
    { choice: 'taken back while it waits', deploys: 1 },
] as const)('waits on the owner\u2019s computer for a person the owner chose, and starts only while they are chosen ($choice)', async ({ choice, deploys }) => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-pending-deployer-'));
    const detail = createDeploymentEnvironmentDetailV1();
    const receipt = createDeploymentReceiptDetailV1();
    const serverId = 'srv_pending_deployer';
    const machineId = 'machine-a';
    const accountId = 'requester';
    const operationId = 'waiting-operation';
    const homeUrl = 'https://cancel-home.invalid';
    const secret = new Uint8Array(32).fill(17);
    const readers = { custodian: await createEnrolledArtifactReader(serverId, 'custodian', new Uint8Array(32).fill(41)),
        requester: await createEnrolledArtifactReader(serverId, accountId, secret) };
    const installed = readers.custodian.credentials;
    const currentness = await createAccountSealCurrentnessFixture(installed, serverId);
    const homes = { custodian: createKeepingArtifactHome('custodian', readers), requester: createKeepingArtifactHome(accountId, readers) };
    homes.custodian.grant(accountId); homes.requester.grant('custodian');
    let installationId = '';
    const scope = { accountId, machineId };
    const operations = createHostActionOperationRuntime({ serverId, machineId, resolveAccountId: async () => 'custodian',
        custodyBinding: { serverId, get installationId() { return installationId; } }, generateOperationId: () => operationId });
    const owner = { kind: 'account' as const, accountId: 'custodian' };
    const environment = { ...detail.environment, serverId, controllerMachineId: machineId, buildMachineId: machineId, owner };
    const link = detail.targetLinks[0].targetLink;
    const input = { serverId, environmentId: environment.id, targetLinkId: link.id, requestKey: 'waiting-request', whenBusy: 'supersede' as const };
    let pendingDeploy: DeploymentPendingDeployV1 | undefined;
    let revision = environment.revision;
    let running = true;
    let receiptReads = 0;
    const writes: unknown[] = [];
    const httpCalls: string[] = [];
    const fixture = await createActionOperationCancellationFixture({ mode: 'e2ee', accountId, accountSecret: secret, installedCredentials: installed,
        actionId: 'deployments.deploy', actionInput: input, admittedMachineRole: 'use',
        deploymentCandidateSource: { id: environment.projectSourceId, revision: 1 },
        address: { serverId, machineId, operationId }, store: operations.store, runner: operations.runner,
        requestHttp(request) {
            const path = new URL(request.url).pathname;
            const caller = request.options?.headers?.Authorization === `Bearer ${installed.token}` ? 'custodian' as const : 'requester' as const;
            httpCalls.push(`${caller} ${request.method} ${path}`);
            if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
            if (caller === 'custodian' && path.startsWith('/v1/account/encryption/')) return { status: 200, data: currentness };
            if (path.startsWith('/v1/artifacts') || path.startsWith('/v1/kv')) {
                const id = path.split('/')[3];
                const home = Object.values(homes).find(candidate => id !== undefined && candidate.rows.has(id)) ?? homes[caller];
                return home.handle(request.method, path, request.method === 'GET' ? undefined : request.body,
                    { headers: { Authorization: `Bearer ${readers[caller].credentials.token}` } });
            }
            if (request.method === 'GET' && path === `/v1/deployments/environments/${environment.id}`) return { status: 200, data: {
                ok: true, environment: { ...environment, revision }, secretScope: detail.secretScope, targetLinks: [{ ...link, machines: [machineId],
                    members: [{ ...link.members[0]!, machineId, installationId }] }],
                ...(pendingDeploy ? { pendingDeploy, pendingAdmission: { requesterAccountId: accountId, serverId, requestKey: input.requestKey,
                    actionOperationId: operationId, controller: { machineId, installationId }, environmentRevision: revision } } : {}) } };
            if (request.method === 'GET' && path.endsWith('/deployments')) {
                receiptReads += Number(writes.length > 0);
                return { status: 200, data: { ok: true, items: running ? [{ ...receipt.deployment, state: 'running' }] : [], nextCursor: null } };
            }
            if (request.method === 'GET' && path === `/v1/deployments/receipts/${receipt.deployment.id}`) return { status: 200, data: { ok: true, deployment: receipt.deployment } };
            if (request.method === 'POST' && path === `/v1/deployments/environments/${environment.id}/deploy`) {
                writes.push(request.body);
                // The second one is the turn itself. The Home stops it here, so no container starts.
                if (writes.length > 1) return { status: 409, data: { ok: false, error: 'deployment_conflict' } };
                pendingDeploy = DeploymentDeployAdmissionInputV1Schema.parse(request.body).pendingDeploy;
                return { status: 200, data: { ok: true, environmentId: environment.id, revision: ++revision, kind: 'pending', actionOperationId: operationId } };
            }
            if (request.method === 'POST' && path.endsWith('/secret-launch-admission')) return { status: 200, data: { ok: true, grants: [] } };
            return undefined;
        } });
    installationId = fixture.installation.installationId;
    await adoptServerProfileHomeConnectionDescriptor({ observation: 'exact', createIfMissing: true, expectedProfileId: serverId,
        descriptor: { v: 1, homeServerIdentityId: serverId, canonicalServerUrl: homeUrl, revision: 1, endpoints: [{ kind: 'https', url: homeUrl }] } });
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: serverId } } })));
    const chooseDeployers = (accountIds: string[]) => editItemShares({ credentials: installed, serverBaseUrl: homeUrl }, 'artifact', document =>
        setItemShareAudiencesV1(document, [{ id: environmentDeployersShareIdV1(environment.id), audience: { ...EMPTY_ITEM_SHARE_AUDIENCE_V1, accountIds } }]));
    const mounted = await createAdmittedPluginRuntimeFixture({ happyHomeDir: configuration.happyHomeDir,
        controller: pluginReloadController, runtimeOptions: { pluginIds: [] } });
    const previousPath = process.env.PATH;
    let fresh: Awaited<ReturnType<typeof fixture.prepareRoot>> = null;
    try {
        const docker = await createOwnServerDockerBoundary(directory);
        const image = await docker.registerImage('app', 'retained');
        const document = JSON.stringify({ services: { app: { image: image.registryReference } } });
        const definition = { kind: 'stored', contentRevision: 1, document,
            composeDigest: `sha256:${createHash('sha256').update(document).digest('hex')}`, profiles: [], services: ['app'] };
        vi.stubEnv('PATH', `${directory}${delimiter}${previousPath ?? ''}`);
        // The owner's own device saves the encrypted Environment and names who may deploy it.
        const ownerArtifacts = createCredentialedAccountArtifactStore(installed, { serverIdentityId: serverId, getAccountEncryptionMode: async () => 'e2ee' });
        for (const [artifactId, kind, body] of [
            [environment.contentArtifactId, DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, { ...detail.content, definition }],
            [link.contentArtifactId, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, {}],
            [receipt.deployment.contentArtifactId, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, receipt.content],
        ] as const) await createDeploymentArtifactForHost({ artifacts: ownerArtifacts, owner, projectSourceId: environment.projectSourceId, environmentId: environment.id,
            publication: 'create', assertCurrent: async () => {}, content: { artifactId, header: { kind, title: 'Shop' }, body: JSON.stringify(body) } });
        await chooseDeployers([accountId]);
        const savedEnvironment = structuredClone(homes.custodian.rows.get(environment.contentArtifactId));

        fresh = await fixture.prepareRoot();
        expect(fresh, JSON.stringify(fixture.diagnostics)).not.toBeNull();
        if (!fresh) throw new Error('Fresh requester unavailable');
        const resolveRequesterIdentity = async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' } as const);
        const host = { credentials: installed, serverId, serverHttpBaseUrl: homeUrl, machineId, resolveRequesterIdentity };
        const deps = createRequesterBoundDeploymentActionDeps({ ...host, installedCredentials: installed,
            runtime: createOwnServerDeploymentRuntimeForHost({ ...host, acquirePluginRuntimeRegistryLease: async () => mounted.lease }),
            preparePendingDeploymentObservation: operations.preparePendingDeploymentObservation,
            executePreparedPendingDeploy: (prepared, context) => executor.execute('deployments.deploy', prepared, context) });
        const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...deps, serverId, machineId,
            actionAutomations: createEmptyActionAutomationPort(accountId),
            runActionOperation: operation => runHostActionOperation(operations.observeExecution, { ...operation,
                recoverPendingDeployment: () => deps.readPendingDeploymentRecovery(operation.input, operation.context) }, { machineAdmission: {
                actorAccountId: accountId, custodianAccountId: 'custodian', machineId, installationId, role: 'use', encryptionMode: 'e2ee' } }) });
        const context: ActionExecutorContext = { authority: 'present_user', actionCaller: { kind: 'ui' }, surface: 'ui', serverId,
            externalActionExecutionAuthorization: fresh.authorization, originalActionEnvelope: fixture.envelope,
            actionsSettings: setActionApprovalOverride({ settings: normalizeActionsSettingsV1(null), actionId: 'deployments.deploy', surface: 'ui', approvalRequired: false }) };
        const earlierSockets = new Set(fixture.socketServer.sockets.sockets.keys());

        const pressed = await executor.execute('deployments.deploy', input, context);
        expect(pressed, JSON.stringify({ pressed, httpCalls })).toMatchObject({ ok: true, result: { kind: 'pending', actionOperationId: operationId } });
        expect(pendingDeploy).toMatchObject({ t: 'encrypted' });
        await vi.waitFor(() => expect(receiptReads).toBeGreaterThan(0));
        expect(operations.store.get(scope, operationId)).toMatchObject({ state: 'running' });

        if (choice !== 'kept') await chooseDeployers([]);
        running = false;
        // The person's connection comes back, and the waiting deployment looks again.
        const connection = [...fixture.socketServer.sockets.sockets.values()].find(socket => !earlierSockets.has(socket.id));
        if (!connection) throw new Error('The waiting deployment had no connection');
        connection.conn.close();
        const ended = await operations.runner.waitForTerminal(scope, operationId, undefined, true);
        expect(ended).toMatchObject({ state: 'failed' });
        expect(writes, JSON.stringify({ ended, httpCalls })).toHaveLength(deploys);
        if (choice === 'kept') expect(writes[1]).toMatchObject({ pendingDeploy, requestKey: input.requestKey });
        else expect(JSON.stringify(ended)).toContain('artifact_encryption_material_unavailable');
        expect(homes.custodian.rows.get(environment.contentArtifactId)).toEqual(savedEnvironment);
        expect((await docker.readInvocations()).some(call => call.args.includes('up'))).toBe(false);
    } finally {
        operations.runner.cancel(scope, operationId);
        vi.unstubAllGlobals();
        await fresh?.dispose(); await mounted.dispose();
        if (previousPath === undefined) delete process.env.PATH; else process.env.PATH = previousPath;
        await rm(directory, { recursive: true, force: true });
    }
}, 120_000);
