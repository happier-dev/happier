import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { x25519 } from '@noble/curves/ed25519';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { readDeploymentEnvironmentArtifactV1 } from '@happier-dev/deployments';
import { ArtifactJsonCreateHttpInputV1Schema } from '@happier-dev/protocol/artifacts/artifactMutationHttpV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { createAccountEncryptionCurrentnessFixture, createAccountSealCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createResourceDataKey } from '@/api/encryption/resourceDataKey';
import { encodeBase64, encryptWithDataKey } from '@/api/encryption';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createDaemonDeploymentActionDeps } from '../createDaemonDeploymentActionDeps';
import { ExternalActionExecutionAuthorizationV1Schema, projectDeploymentNativeAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { DeploymentBackupConfigureInputV1Schema } from '@happier-dev/protocol/deployments/deploymentBackupConfigureV1';
import { createHostReviewedChildPortV1 } from '@happier-dev/protocol/actions/executor/deploymentRoleChild';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { MachinePublishedRowV1Schema } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';
import { BACKUP_RECEIVER_SETUP_CHILDREN_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { StoredMachinePublishedDaemonStateV1Schema } from '@happier-dev/protocol/machines/machinePublishedContentV1';
import { DeploymentEnvironmentGetResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { accountSettingsParse } from '@happier-dev/protocol';
import { ArtifactHttpReadV1Schema, ArtifactReadBatchInputV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';

/** These fixtures store inline JSON bodies; a blob reference would be a different contract. */
function parseInlineBody(document: Readonly<{ body?: unknown }> | null | undefined): unknown {
    if (typeof document?.body !== 'string') throw new Error('Expected an inline Artifact body');
    return JSON.parse(document.body);
}

afterEach(() => vi.restoreAllMocks());

it.each([
    { mode: 'plain', label: 'advanced', delta: 1, status: 200, wrongEnvironment: false, accepted: true },
    { mode: 'e2ee', label: 'advanced', delta: 1, status: 200, wrongEnvironment: false, accepted: true },
    { mode: 'plain', label: 'same-revision', delta: 0, status: 200, wrongEnvironment: false, accepted: true },
    { mode: 'plain', label: 'future-revision', delta: 2, status: 200, wrongEnvironment: false, accepted: false },
    { mode: 'plain', label: 'older-revision', delta: -1, status: 200, wrongEnvironment: false, accepted: false },
    { mode: 'plain', label: 'wrong-environment', delta: 1, status: 200, wrongEnvironment: true, accepted: false },
    { mode: 'plain', label: 'wrong-status', delta: 1, status: 201, wrongEnvironment: false, accepted: false },
    { mode: 'plain', label: 'confirmed-rollback', delta: 0, status: 503, wrongEnvironment: false, accepted: false },
    { mode: 'plain', label: 'unconfirmed-timeout', delta: 0, status: 503, wrongEnvironment: false, accepted: false },
] as const)('handles $label save responses through the $mode daemon backup writer before any Target exists', async ({ mode, label, delta, status, wrongEnvironment, accepted }) => {
    const serverId = 'srv_backup_configure_test';
    const homeOrigin = 'https://home.test';
    const detail = createDeploymentEnvironmentDetailV1();
    delete detail.content.backup;
    detail.targetLinks = [];
    const futureSettings = { retention: ['keep', { count: 4 }] };
    detail.content = { ...detail.content, futureSettings };
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const machineKey = new Uint8Array(32).fill(7);
    const credentials = { token, encryption: mode === 'plain' ? null : {
        type: 'dataKey' as const, machineKey, publicKey: x25519.getPublicKey(machineKey),
        contentRoot: deriveAccountContentRootV2(machineKey),
    } };
    const currentness = await createAccountSealCurrentnessFixture(credentials, serverId);
    const resource = await createResourceDataKey({ suite: 'legacy', purpose: 'artifact', credentials, mode });
    const encode = (value: unknown) => resource.mode === 'plain' ? encodePlainArtifactStoredContent(value)
        : encodeBase64(encryptWithDataKey(value, resource.dataKey));
    const created = new Map<string, ReturnType<typeof ArtifactJsonCreateHttpInputV1Schema.parse>>();
    const savedSecretRequests: string[] = [];
    const recordSavedSecretRequest = (url: unknown) => {
        const resolved = new URL(String(url), homeOrigin);
        if (resolved.pathname.includes('/saved-secrets/')) savedSecretRequests.push(resolved.pathname);
        return resolved;
    };
    // Home HTTP is the boundary. Account codecs, Artifact publication, the daemon and configure coordinator remain real.
    vi.spyOn(axios, 'get').mockImplementation(async url => {
        const { pathname: path } = recordSavedSecretRequest(url);
        if (path.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: currentness };
        if (path.endsWith('/v1/account/encryption')) return { status: 200, data: { mode, updatedAt: 0 } };
        const id = path.split('/').at(-1)!;
        return { status: 200, data: { ...(created.get(id) ?? { id,
            header: encode({ kind: 'deployment-environment.v1', title: detail.content.name }),
            body: encode({ body: JSON.stringify(detail.content) }),
            dataEncryptionKey: resource.mode === 'plain' ? ARTIFACT_PLAIN_DATA_KEY_MARKER : resource.dataEncryptionKey }),
            ownerAccountId: 'owner', access: 'owner', publicAudience: 'none', encryptionMode: mode,
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } };
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, raw) => {
        recordSavedSecretRequest(url);
        const parsed = ArtifactJsonCreateHttpInputV1Schema.parse(raw);
        created.set(parsed.id, parsed);
        return { status: 200, data: { id: parsed.id, headerVersion: 1, bodyVersion: 1 } };
    });
    const writes: unknown[] = [];
    vi.spyOn(axios, 'request').mockImplementation(async request => {
        const url = recordSavedSecretRequest(request.url);
        if (request.method?.toUpperCase() === 'GET') return { status: 200, data: { ok: true,
            environment: detail.environment, targetLinks: [] } };
        expect(url.href).toBe(`${homeOrigin}/v1/deployments/environments/${detail.environment.id}/backup`);
        writes.push(request.data);
        if (status === 503) return { status, data: { error: label === 'unconfirmed-timeout'
            ? 'database_transaction_timeout' : 'database_transaction_conflict_exhausted', statusCode: status } };
        return { status, data: { ok: true, environmentId: wrongEnvironment ? 'other-environment' : detail.environment.id, revision: detail.environment.revision + delta } };
    });
    const artifacts = createCredentialedAccountArtifactStore(credentials, { serverIdentityId: serverId });
    let nativeAcquisitions = 0;
    const deps = createDaemonDeploymentActionDeps({ credentials, accountArtifacts: artifacts, serverId,
        serverHttpBaseUrl: homeOrigin, machineId: 'controller',
        resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
        readActiveBackupAutomationIds: async () => [],
        runtime: { async acquire() { nativeAcquisitions++; throw new Error('notNeeded cannot acquire native custody'); } } });
    const result = await runWithServerHttpBaseUrl(homeOrigin, () => deps.deploymentAction('deployments.backups.configure', { serverId,
        environmentId: detail.environment.id, expectedRevision: detail.environment.revision, intent: 'markNotNeeded' }, {}));
    if (label === 'unconfirmed-timeout') {
        expect(result).toMatchObject({ ok: false, errorCode: 'outcome_unknown',
            failureCause: { phase: 'home.database.transaction', errorCode: 'database_transaction_timeout', httpStatus: 503 } });
        expect(result).not.toHaveProperty('effectAttempted');
        expect(writes).toHaveLength(1);
        return;
    }
    if (status === 503) {
        expect(result).toMatchObject({ ok: false, errorCode: 'database_transaction_conflict_exhausted', effectAttempted: false,
            failureCause: { phase: 'home.database.transaction', errorCode: 'database_transaction_conflict_exhausted', httpStatus: 503 } });
        expect(writes).toHaveLength(1);
        return;
    }
    if (!accepted) {
        expect(result).toMatchObject({ ok: false, errorCode: 'invalid_action_output' });
        return;
    }
    expect(result).toMatchObject({ kind: 'notNeeded', environmentId: detail.environment.id, revision: detail.environment.revision + delta });
    expect(writes).toEqual([{ serverId, environmentId: detail.environment.id, expectedRevision: detail.environment.revision,
        contentArtifactId: [...created.keys()][0], contentHeaderVersion: 1, contentBodyVersion: 1 }]);
    const saved = await runWithServerHttpBaseUrl(homeOrigin, () => artifacts.read([...created.keys()][0]!, {
        prepareRecipients: false, includeSharedAudience: false }));
    expect(parseInlineBody(saved)).toEqual({ ...detail.content, backup: { notNeeded: true } });
    expect(readDeploymentEnvironmentArtifactV1({ contentArtifactId: [...created.keys()][0]!,
        contentHeaderVersion: 1, contentBodyVersion: 1 }, saved)).toMatchObject({
        ok: true, content: { backup: { notNeeded: true }, futureSettings },
    });
    const candidate = DeploymentBackupConfigureInputV1Schema.parse({ serverId,
        environmentId: detail.environment.id, expectedRevision: detail.environment.revision, intent: 'save',
        configuration: { configRevision: 1, destinationRef: { pluginId: 'example.storage', localId: 'local' },
            occurrenceId: 'reviewed', config: { path: '/backups' },
            credentialBindings: [{ purpose: 'backupDestination', configKey: 'destination', role: 'repositoryPassword' }],
            ownership: { environmentId: detail.environment.id, prefix: 'owned' },
            sources: [{ kind: 'volume', sourceId: 'data', service: 'app', volume: 'data', consistency: 'stopDuringCopy' }],
            retention: { kind: 'keepEverything' } },
    });
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-requester', binding: {
        accountId: 'requester', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 1 },
        serverIdentityId: serverId, machineId: 'controller', installationId: 'installed-controller',
        environmentId: candidate.environmentId,
        actionId: 'deployments.backups.configure', requestId: 'configure-requester', requestEnvelopeDigest: 'A'.repeat(43),
        deploymentNativeAdmission: projectDeploymentNativeAdmissionV1('deployments.backups.configure', candidate),
        target: { kind: 'machine', machineId: 'controller' }, accountEncryptionMode: mode,
    } });
    // A signed Account B request without its admitted private custody cannot borrow Account A's daemon credentials.
    await expect(deps.deploymentAction('deployments.backups.configure', candidate,
        { externalActionExecutionAuthorization: authorization })).rejects.toMatchObject({ code: 'client_required' });
    expect(created.size).toBe(1);
    expect(writes).toHaveLength(1);
    expect(savedSecretRequests).toEqual([]);
    expect(nativeAcquisitions).toBe(0);
});

it.each(['single', 'missing', 'multiple', 'missing-endpoint', 'same-machine'] as const)('checks the Another Machine destination before sender effects (%s)', async placement => {
    const detail = createDeploymentEnvironmentDetailV1();
    const runtime = detail.targetLinks[0]!.targetLink;
    runtime.machines = placement === 'multiple' ? ['source', 'source-other'] : ['source'];
    runtime.members = runtime.machines.map(machineId => ({ machineId, installationId: `installed-${machineId}`, state: 'active' }));
    detail.environment.runtimeTargetLinkId = placement === 'missing' ? undefined : runtime.id;
    detail.environment.controllerMachineId = 'controller';
    delete detail.content.backup;
    const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`, encryption: null };
    const machineReads: string[] = [];
    const writes: string[] = [];
    let environmentReads = 0;
    const network = { provider: { pluginId: 'happier.access.tailscale', localId: 'tailscale' },
        networkIdentity: 'private-network', displayName: null, dnsName: null, addresses: ['100.100.1.2'],
        state: 'ready', interfaceName: null, sourceRanges: [], magicDnsEnabled: null };
    // Genuine Home transport boundary: daemon registration, Account/Machine codecs,
    // Configure, placement selection and sender private-network preparation stay real.
    vi.spyOn(axios, 'get').mockImplementation(async url => {
        const path = new URL(String(url)).pathname;
        if (path === '/v1/account/encryption/currentness') return { status: 200,
            data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
        if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
        if (path.startsWith('/v1/machines/')) {
            const id = path.split('/').at(-1)!;
            machineReads.push(id);
            const daemonState = StoredMachinePublishedDaemonStateV1Schema.parse({ status: 'running', reachability: { revision: 1,
                management: { daemon: 'ready', providers: [], publicSsh: 'unknown' },
                privateNetworks: id === 'source' ? [] : [network], ingress: [] } });
            return { status: 200, data: { machine: MachinePublishedRowV1Schema.parse({ id, installationId: `installed-${id}`, metadata: null, metadataVersion: 0,
                dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, daemonStateVersion: 1,
                daemonState: encodePlainMachineStoredContent(daemonState) }) } };
        }
        if (path === `/v1/artifacts/${detail.environment.contentArtifactId}`) return { status: 200, data: ArtifactHttpReadV1Schema.parse({
            id: detail.environment.contentArtifactId, header: encodePlainArtifactStoredContent({ kind: 'deployment-environment.v1', title: detail.content.name }),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(detail.content) }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            ownerAccountId: 'owner', access: 'owner', publicAudience: 'none', encryptionMode: 'plain',
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }) };
        throw new Error(`Unexpected GET ${path}`);
    });
    vi.spyOn(axios, 'request').mockImplementation(async request => {
        if (request.method?.toUpperCase() === 'GET') {
            environmentReads++;
            return { status: 200, data: DeploymentEnvironmentGetResultV1Schema.parse({ ok: true, environment: detail.environment,
                targetLinks: detail.targetLinks.map(({ targetLink }) => targetLink) }) };
        }
        writes.push(String(request.url));
        throw new Error('No sender or Setup mutation is admitted');
    });
    vi.spyOn(axios, 'post').mockImplementation(async url => { writes.push(String(url)); throw new Error('No secret creation is admitted'); });
    const deps = createDaemonDeploymentActionDeps({ credentials, accountArtifacts: createCredentialedAccountArtifactStore(credentials),
        serverId: 'home', serverHttpBaseUrl: 'https://home.test', machineId: 'controller',
        resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
        runtime: { async acquire() { throw new Error('No native acquisition is admitted'); } } });
    const input = DeploymentBackupConfigureInputV1Schema.parse({ serverId: 'home', environmentId: detail.environment.id,
        expectedRevision: detail.environment.revision, intent: 'test', configuration: {
            configRevision: 1, destinationRef: { pluginId: 'example.storage', localId: 'sftp' }, occurrenceId: 'reviewed',
            config: {}, credentialBindings: [], ownership: { environmentId: detail.environment.id, prefix: 'owned' },
            sources: [{ kind: 'volume', sourceId: 'database-data', service: 'database', volume: 'data', consistency: 'stopDuringCopy' }],
            retention: { kind: 'keepEverything' } }, destinationSetup: { kind: 'anotherMachine',
                machineId: placement === 'same-machine' ? 'source' : 'receiver',
                expectedInstallationId: placement === 'same-machine' ? 'installed-source' : 'installed-receiver',
                receiverInputs: placement === 'missing-endpoint' ? {} : { endpoint: { host: '100.100.1.2', port: 2222 } } } });
    // The genuine child port is intentionally unadmitted; cold placement/network
    // facts must settle before any child invocation or secret generation.
    const context = { hostReviewedChild: createHostReviewedChildPortV1({ actionId: 'deployments.backups.configure', input, context: {} }) };
    const result = await deps.deploymentAction('deployments.backups.configure', input, context);
    expect(machineReads.sort(), JSON.stringify(result)).toEqual(placement === 'single' ? ['receiver', 'source'] : []);
    expect(result, JSON.stringify(result)).toMatchObject({ kind: 'setupIncomplete', errorCode: {
        single: 'no_shared_private_network',
        missing: 'source_unavailable',
        multiple: 'source_unavailable',
        'missing-endpoint': 'backup_receiver_endpoint_required',
        'same-machine': 'backup_receiver_same_machine',
    }[placement] });
    expect(environmentReads).toBe(1);
    expect(writes).toEqual([]);
});


it.each([
    { intent: 'test', receiver: false },
    { intent: 'test', receiver: true },
    { intent: 'save', receiver: false },
    { intent: 'initializeAndSave', receiver: false },
] as const)('plans bindings only for Backup Save (intent=$intent, receiver=$receiver)', async ({ intent, receiver }) => {
    const credentials = { token: 'test-token', encryption: null };
    const deps = createDaemonDeploymentActionDeps({ credentials,
        accountArtifacts: createCredentialedAccountArtifactStore(credentials), serverId: 'home',
        serverHttpBaseUrl: 'https://home.test', machineId: 'controller',
        resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
        runtime: { async acquire() { throw new Error('Child review cannot acquire native custody'); } } });
    const binding = { purpose: 'backupDestination', configKey: 'destination', role: 'repositoryPassword' };
    const input = DeploymentBackupConfigureInputV1Schema.parse({ serverId: 'home', environmentId: 'environment',
        expectedRevision: 1, intent, configuration: {
            configRevision: 1, destinationRef: { pluginId: 'example.storage', localId: 'local' }, occurrenceId: 'reviewed',
            config: { path: '/backups' }, credentialBindings: [binding], ownership: { environmentId: 'environment', prefix: 'owned' },
            sources: [{ kind: 'volume', sourceId: 'data', service: 'app', volume: 'data', consistency: 'stopDuringCopy' }],
        }, backupBindings: [{ ...binding, source: { kind: 'secret', ref: 'happier:shared-secret:v1:successor', resourceRevision: 1 } }],
        ...(receiver ? { destinationSetup: { kind: 'anotherMachine', machineId: 'receiver',
            expectedInstallationId: 'installed-receiver', receiverInputs: { endpoint: { host: '100.100.1.2', port: 2222 } } } } : {}),
    });
    const plan = await deps.prepareHostReviewedChildren?.({ actionId: 'deployments.backups.configure', input, context: {} });
    if (receiver) {
        expect(plan).toEqual({ children: Object.values(BACKUP_RECEIVER_SETUP_CHILDREN_V1).map(child => ({
            ...child, scopeInput: { homeId: 'home', machineId: 'receiver' },
        })) });
    } else {
        expect(plan).toEqual(intent === 'test' ? null : { children: [{ action: 'deployments.bindings.set', role: 'backup.bindings' }] });
    }
});

it('declares the existing password-binding child for a header-only re-key before native effects', async () => {
    const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`, encryption: null };
    const deps = createDaemonDeploymentActionDeps({ credentials,
        accountArtifacts: createCredentialedAccountArtifactStore(credentials), serverId: 'home',
        serverHttpBaseUrl: 'https://home.test', machineId: 'controller',
        resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
        runtime: { async acquire() { throw new Error('Child review cannot acquire native custody'); } } });
    const input = DeploymentBackupConfigureInputV1Schema.parse({ serverId: 'home', environmentId: 'environment',
        expectedRevision: 1, intent: 'rekeyAndSave',
        replacement: { ref: 'happier:shared-secret:v1:successor', resourceRevision: 1 } });
    expect(await deps.prepareHostReviewedChildren?.({ actionId: 'deployments.backups.configure', input, context: {} }))
        .toEqual({ children: [{ action: 'deployments.bindings.set', role: 'backup.bindings' }] });
});

function createBackupDefaultsPreviewFixture(linkCount: number) {
    const serverId = 'srv_backup_p45_test';
    const homeOrigin = 'https://backup-p45.test';
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const credentials = { token, encryption: null };
    const savedSecretOperationContext = runWithServerHttpBaseUrl(homeOrigin, () => createInvocationSavedSecretOperationContextV1({
        credentials, serverHttpBaseUrl: homeOrigin, isCurrent: async () => true,
        snapshot: { source: 'network', settings: accountSettingsParse({}), settingsVersion: 1,
            loadedAtMs: 1, scopeKey: resolveAccountSettingsScopeKey(credentials), settingsSecretsReadKeys: [] },
    }));
    const ownerContext = (signal?: AbortSignal) => ({
        authority: 'present_user' as const,
        signal: signal ?? new AbortController().signal,
        machineAdmission: {
            actorAccountId: 'owner', custodianAccountId: 'owner', machineId: 'controller',
            installationId: 'installed-controller', role: 'manage' as const, encryptionMode: 'plain' as const,
        },
        verifyMachineAdmissionCurrent: async () => true,
    });
    const detail = createDeploymentEnvironmentDetailV1();
    const templateLink = detail.targetLinks[0]!.targetLink;
    const managedLinks = Array.from({ length: linkCount }, (_, index) => ({
        ...templateLink,
        id: `database-link-${index + 1}`,
        role: 'data' as const,
        targetKind: 'neon',
        source: { kind: 'plugin' as const, contribution: { pluginId: 'happier.deployment.neon', localId: `database-${index + 1}` } },
        machines: [],
        members: [],
        contentArtifactId: `database-link-content-${index + 1}`,
        contentHeaderVersion: 1,
        contentBodyVersion: 1,
    }));
    detail.environment.serverId = serverId;
    detail.environment.runtimeTargetLinkId = undefined;
    detail.environment.buildMachineId = undefined;
    detail.targetLinks = [];
    detail.content.definition = { kind: 'repository', ref: 'main' };

    const plainArtifactRow = (id: string, kind: string, title: string, bodyObj: unknown, bodyVersion = 1) => ({
        id, ownerAccountId: 'owner', access: 'owner' as const, publicAudience: 'none' as const,
        encryptionMode: 'plain' as const, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        header: encodePlainArtifactStoredContent({ kind, title }),
        body: encodePlainArtifactStoredContent({ body: JSON.stringify(bodyObj) }),
        headerVersion: 1, bodyVersion, seq: 1, createdAt: 1, updatedAt: 1,
    });
    const envRow = plainArtifactRow(detail.environment.contentArtifactId, DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1,
        'Backup preview', detail.content, detail.environment.contentBodyVersion);
    const linkRowsById = new Map(managedLinks.map((link, index) => [
        link.contentArtifactId,
        plainArtifactRow(link.contentArtifactId, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, `Linked database ${index + 1}`,
            { data: { engine: 'postgres' } }, link.contentBodyVersion),
    ]));
    const input = {
        serverId,
        environmentId: detail.environment.id,
        expectedRevision: detail.environment.revision,
        contentArtifactId: detail.environment.contentArtifactId,
        contentHeaderVersion: detail.environment.contentHeaderVersion,
        contentBodyVersion: detail.environment.contentBodyVersion,
        mode: 'preview' as const,
        defaultsFor: 'backups' as const,
    };
    return { serverId, homeOrigin, credentials, savedSecretOperationContext, ownerContext, detail, managedLinks, envRow, linkRowsById, input };
}

it.each([2, 8] as const)('batches selected managed data Links via openMany for ordinary Account backup defaults preview (N=%d)', async linkCount => {
    const f = createBackupDefaultsPreviewFixture(linkCount);
    const artifactGetIds: string[] = [];
    const artifactBatchCalls: string[][] = [];
    vi.spyOn(axios, 'request').mockImplementation(async request => {
        const path = new URL(String(request.url)).pathname;
        expect(request.method).toBe('GET');
        if (path === `/v1/deployments/environments/${f.detail.environment.id}`) {
            return { status: 200, data: { ok: true, environment: f.detail.environment, secretScope: f.detail.secretScope, targetLinks: f.managedLinks } };
        }
        if (path === `/v1/projects/sources/${f.detail.environment.projectSourceId}`) {
            return { status: 200, data: { ok: true, canManage: true, source: { id: f.detail.environment.projectSourceId, revision: 6,
                name: 'App', owner: { kind: 'account', accountId: 'owner' }, audience: [], createdByAccountId: 'owner' } } };
        }
        if (path === `/v1/projects/${f.detail.environment.projectSourceId}/deployment-defaults`) {
            return { status: 200, data: { ok: true, projectSourceId: f.detail.environment.projectSourceId, sourceRevision: 6, revision: 0, content: null } };
        }
        throw new Error(`Unexpected backup preview transport ${path}`);
    });
    vi.spyOn(axios, 'get').mockImplementation(async url => {
        if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
        if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
        const id = decodeURIComponent(new URL(url).pathname.slice('/v1/artifacts/'.length));
        artifactGetIds.push(id);
        if (id === f.detail.environment.contentArtifactId) return { status: 200, data: f.envRow };
        const linkRow = f.linkRowsById.get(id);
        if (linkRow) return { status: 200, data: linkRow };
        return { status: 404, data: { error: 'Artifact not found' } };
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
        expect(new URL(String(url)).pathname).toBe('/v1/artifacts/read');
        const parsed = ArtifactReadBatchInputV1Schema.parse(body);
        artifactBatchCalls.push([...parsed.artifactIds]);
        return {
            status: 200,
            data: {
                items: parsed.artifactIds.map(artifactId => {
                    const row = f.linkRowsById.get(artifactId);
                    return row
                        ? { artifactId, ok: true, artifact: row, recipientCensus: null }
                        : { artifactId, ok: false, error: 'artifact_not_found', status: 404, retryable: false };
                }),
            },
        };
    });
    const receivedLinks: Array<{ id: string; content: unknown }> = [];
    const deps = createDaemonDeploymentActionDeps({
        credentials: f.credentials,
        accountArtifacts: createCredentialedAccountArtifactStore(f.credentials, { serverIdentityId: f.serverId }),
        serverId: f.serverId,
        serverHttpBaseUrl: f.homeOrigin,
        machineId: 'controller',
        savedSecretOperationContext: f.savedSecretOperationContext,
        resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
        runtime: {
            async acquire() { throw new Error('Backup defaults preview must not acquire native custody'); },
            async prepareBackupSourceChoices({ environment }) {
                receivedLinks.push(...environment.targetLinks.map(row => ({ id: row.targetLink.id, content: row.content })));
                return environment.targetLinks.map(row => ({
                    kind: 'dump' as const, sourceId: `dump:${row.targetLink.id}`, service: row.targetLink.id, consistency: 'logical' as const,
                }));
            },
        },
    });
    const result = await deps.deploymentAction('deployments.environments.update', f.input, f.ownerContext());
    expect(result).toMatchObject({
        ok: true,
        backupSourceChoices: f.managedLinks.map(link => ({
            kind: 'dump', sourceId: `dump:${link.id}`, service: link.id, consistency: 'logical',
        })),
    });
    // Wave 1: exact Environment GET. Wave 2: 1 batched POST /v1/artifacts/read for all N selected Links (0 per-Link GETs).
    expect(artifactGetIds).toEqual([f.detail.environment.contentArtifactId]);
    expect(artifactBatchCalls).toEqual([f.managedLinks.map(link => link.contentArtifactId)]);
    expect(receivedLinks).toEqual(f.managedLinks.map(link => ({
        id: link.id,
        content: { data: { engine: 'postgres' } },
    })));
});

it('keeps exact per-purpose Artifact GETs for signed-purpose backup defaults preview', async () => {
    const f = createBackupDefaultsPreviewFixture(2);
    const artifactGetIds: string[] = [];
    const batchCalls: unknown[] = [];
    const signedPaths: string[] = [];
    vi.spyOn(axios, 'request').mockImplementation(async request => {
        const path = new URL(String(request.url)).pathname;
        if (path === `/v1/deployments/environments/${f.detail.environment.id}`) {
            return { status: 200, data: { ok: true, environment: f.detail.environment, secretScope: f.detail.secretScope, targetLinks: f.managedLinks } };
        }
        if (path === `/v1/projects/sources/${f.detail.environment.projectSourceId}`) {
            return { status: 200, data: { ok: true, canManage: true, source: { id: f.detail.environment.projectSourceId, revision: 6,
                name: 'App', owner: { kind: 'account', accountId: 'owner' }, audience: [], createdByAccountId: 'owner' } } };
        }
        if (path === `/v1/projects/${f.detail.environment.projectSourceId}/deployment-defaults`) {
            return { status: 200, data: { ok: true, projectSourceId: f.detail.environment.projectSourceId, sourceRevision: 6, revision: 0, content: null } };
        }
        throw new Error(`Unexpected backup preview transport ${path}`);
    });
    vi.spyOn(axios, 'get').mockImplementation(async url => {
        if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
        if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
        const id = decodeURIComponent(new URL(url).pathname.slice('/v1/artifacts/'.length));
        artifactGetIds.push(id);
        if (id === f.detail.environment.contentArtifactId) return { status: 200, data: f.envRow };
        const linkRow = f.linkRowsById.get(id);
        if (linkRow) return { status: 200, data: linkRow };
        return { status: 404, data: { error: 'Artifact not found' } };
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
        batchCalls.push({ url, body });
        throw new Error('Signed-purpose backup defaults preview must not call batch /v1/artifacts/read');
    });
    const authorization = {
        ...ExternalActionExecutionAuthorizationV1Schema.parse({
            v: 1,
            token: 'admitted-signed-preview',
            binding: {
                accountId: 'owner',
                custodianAccountId: 'owner',
                authentication: { kind: 'account', tokenEpoch: 1 },
                serverIdentityId: f.serverId,
                machineId: 'controller',
                installationId: 'installed-controller',
                environmentId: f.detail.environment.id,
                actionId: 'deployments.environments.update',
                requestId: 'backup-preview-signed',
                requestEnvelopeDigest: 'B'.repeat(43),
                admittedMachineRole: 'manage',
                target: { kind: 'machine', machineId: 'controller' },
                accountEncryptionMode: 'plain',
            },
        }),
        requesterAccountProjection: {
            accountId: 'owner',
            serverId: f.serverId,
            accountEncryptionMode: 'plain' as const,
            projectAccountRowCipher: { open: () => { throw new Error('The preview must not open Project rows'); } },
            isCurrent: async () => true,
            readArtifact: async () => { throw new Error('The preview must read through its signed requester requests'); },
        },
        requesterHttpProjection: {
            accountId: 'owner',
            serverId: f.serverId,
            serverIdentityId: f.serverId,
            serverHttpBaseUrl: f.homeOrigin,
            accountEncryptionMode: 'plain' as const,
            isCurrent: async () => true,
            async createRequestHeaders(req: { method: string; path: string }) {
                signedPaths.push(`${req.method} ${req.path}`);
                return { Authorization: 'Bearer signed-purpose-token' };
            },
        },
    };
    const deps = createDaemonDeploymentActionDeps({
        credentials: f.credentials,
        accountArtifacts: createCredentialedAccountArtifactStore(f.credentials, { serverIdentityId: f.serverId }),
        serverId: f.serverId,
        serverHttpBaseUrl: f.homeOrigin,
        machineId: 'controller',
        savedSecretOperationContext: f.savedSecretOperationContext,
        resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
        runtime: {
            async acquire() { throw new Error('Backup defaults preview must not acquire native custody'); },
            async prepareBackupSourceChoices({ environment }) {
                return environment.targetLinks.map(row => ({
                    kind: 'dump' as const, sourceId: `dump:${row.targetLink.id}`, service: row.targetLink.id, consistency: 'logical' as const,
                }));
            },
        },
    });
    const result = await deps.deploymentAction('deployments.environments.update', f.input, {
        externalActionExecutionAuthorization: authorization,
    });
    expect(result).toMatchObject({
        ok: true,
        backupSourceChoices: f.managedLinks.map(link => ({
            kind: 'dump', sourceId: `dump:${link.id}`, service: link.id, consistency: 'logical',
        })),
    });
    expect(batchCalls).toEqual([]);
    expect(artifactGetIds).toEqual([
        f.detail.environment.contentArtifactId,
        ...f.managedLinks.map(link => link.contentArtifactId),
    ]);
    expect(signedPaths).toContain(`GET /v1/artifacts/${f.managedLinks[0]!.contentArtifactId}`);
    expect(signedPaths).toContain(`GET /v1/artifacts/${f.managedLinks[1]!.contentArtifactId}`);
});

it.each([
    { failureKind: 'missing', expectedErrorCode: 'deployment_content_unavailable' },
    { failureKind: 'conflict', expectedErrorCode: 'deployment_conflict' },
    { failureKind: 'abort', expectedErrorCode: 'cancelled' },
] as const)('returns no partial backup source choices on $failureKind during batched Link read', async ({ failureKind, expectedErrorCode }) => {
    const f = createBackupDefaultsPreviewFixture(3);
    const controller = new AbortController();
    let prepareCalls = 0;
    vi.spyOn(axios, 'request').mockImplementation(async request => {
        const path = new URL(String(request.url)).pathname;
        if (path === `/v1/deployments/environments/${f.detail.environment.id}`) {
            return { status: 200, data: { ok: true, environment: f.detail.environment, secretScope: f.detail.secretScope, targetLinks: f.managedLinks } };
        }
        if (path === `/v1/projects/sources/${f.detail.environment.projectSourceId}`) {
            return { status: 200, data: { ok: true, canManage: true, source: { id: f.detail.environment.projectSourceId, revision: 6,
                name: 'App', owner: { kind: 'account', accountId: 'owner' }, audience: [], createdByAccountId: 'owner' } } };
        }
        if (path === `/v1/projects/${f.detail.environment.projectSourceId}/deployment-defaults`) {
            return { status: 200, data: { ok: true, projectSourceId: f.detail.environment.projectSourceId, sourceRevision: 6, revision: 0, content: null } };
        }
        throw new Error(`Unexpected backup preview transport ${path}`);
    });
    vi.spyOn(axios, 'get').mockImplementation(async url => {
        if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
        if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
        const id = decodeURIComponent(new URL(url).pathname.slice('/v1/artifacts/'.length));
        if (id === f.detail.environment.contentArtifactId) return { status: 200, data: f.envRow };
        throw new Error(`Expected batched Link read instead of GET /v1/artifacts/${id}`);
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
        expect(new URL(String(url)).pathname).toBe('/v1/artifacts/read');
        const parsed = ArtifactReadBatchInputV1Schema.parse(body);
        if (failureKind === 'abort') {
            controller.abort(new Error('aborted'));
            const abortError = new Error('aborted');
            abortError.name = 'AbortError';
            throw abortError;
        }
        return {
            status: 200,
            data: {
                items: parsed.artifactIds.map((artifactId, index) => {
                    if (failureKind === 'missing' && index === 1) {
                        return { artifactId, ok: false, error: 'artifact_not_found', status: 404, retryable: false };
                    }
                    const row = f.linkRowsById.get(artifactId)!;
                    if (failureKind === 'conflict' && index === 1) {
                        return { artifactId, ok: true, artifact: { ...row, bodyVersion: row.bodyVersion + 1 }, recipientCensus: null };
                    }
                    return { artifactId, ok: true, artifact: row, recipientCensus: null };
                }),
            },
        };
    });
    const deps = createDaemonDeploymentActionDeps({
        credentials: f.credentials,
        accountArtifacts: createCredentialedAccountArtifactStore(f.credentials, { serverIdentityId: f.serverId }),
        serverId: f.serverId,
        serverHttpBaseUrl: f.homeOrigin,
        machineId: 'controller',
        savedSecretOperationContext: f.savedSecretOperationContext,
        resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
        runtime: {
            async acquire() { throw new Error('Backup defaults preview must not acquire native custody'); },
            async prepareBackupSourceChoices() {
                prepareCalls++;
                return [];
            },
        },
    });
    const result = await deps.deploymentAction('deployments.environments.update', f.input, f.ownerContext(controller.signal));
    expect(result).toMatchObject({ ok: false, errorCode: expectedErrorCode });
    expect(result).not.toHaveProperty('backupSourceChoices');
    expect(prepareCalls).toBe(0);
});
