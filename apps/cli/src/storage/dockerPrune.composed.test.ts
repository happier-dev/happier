import axios from 'axios';
import { randomBytes } from 'node:crypto';
import { delimiter, join } from 'node:path';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { afterEach, expect, it, vi } from 'vitest';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent, computeContentPublicKeyFingerprint,
    DeploymentActionInputSchemasV1, DeploymentEnvironmentGetResultV1Schema, DeploymentReceiptListResultV1Schema,
    deriveBoxPublicKeyFromSeed, sealEncryptedDataKeyEnvelopeV1,
    type ActionExecutorContext } from '@happier-dev/protocol';
import { AUTH_TOKEN_KIND_AUTHORITIES } from '@happier-dev/protocol/auth/authToken';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { socketRpcCodec, type SocketRpcContent } from '@happier-dev/sync-client';
import { bindHomeDomainHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainHttpBinding';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { HappierStorageSummaryV1Schema, MachineStorageDockerPruneResultV1Schema } from '@happier-dev/protocol/storage/storageV1';
import { HOME_MONITOR_EVENT_REFS_V1, readHomeMonitorRemediationV1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { buildHomeMonitorIncidentPayloadV1 } from '@happier-dev/protocol/deployments/healthCheckSourceV1';
import { ArtifactHttpReadV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { MachineDeploymentReferencesPageV1Schema } from '@happier-dev/protocol/machines/machineReferenceCensusV1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol';
import { createDeploymentReceiptArtifactHeaderV1 } from '@happier-dev/deployments';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import {
    createDeploymentReceiptHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { createOwnServerDockerBoundary } from '@/deployments/targets/ownServer/ownServerDeployment.testkit';
import { resolveNativeComposeDeploymentImageReferences } from '@/daemon/local/services/launch/nativeComposeImageIdentity';
import { resolveOwnServerDeploymentEnvironmentInstanceIdForHost } from '@/deployments/targets/ownServer/paths';
import { createStorageDeploymentImageRetention } from './deploymentImageRetention';
import { machineNativeEffectAdmission } from '@/daemon/local/services/launch/machineNativeEffectAdmission';
import { createDaemonStorageRoutes } from '@/rpc/handlers/storage';
import { createStoragePolicyFixture } from '@/storage/storagePolicy.testkit';
import { createStorageService } from '@/storage/storageService';
import { createStorageDockerForHost } from '@/storage/dockerStorage';
import { createCliActionExecutor } from '@/session/actions/createCliActionExecutor';
import { ApiMachineClient } from '@/api/apiMachine';
import type { Machine } from '@/api/types';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createResourceDataKey } from '@/api/encryption/resourceDataKey';
import { encryptWithDataKey, encodeBase64, decodeBase64, decrypt } from '@/api/encryption';
import { readStoredCredentialsForServerId, writeStoredCredentialsForServerId, type StoredCredentials } from '@/persistence';
import { addServerProfile, adoptServerProfileHomeConnectionDescriptor } from '@/server/serverProfiles';
import { configuration } from '@/configuration';
import * as installation from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

const socketBoundary = vi.hoisted(() => ({ create: undefined as (() => unknown) | undefined }));
vi.mock('socket.io-client', () => ({ io: vi.fn(() => {
    if (!socketBoundary.create) throw new Error('Storage Socket.IO boundary is not installed');
    return socketBoundary.create();
}) }));

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

async function fixture(run: (value: Readonly<{
    invoke(selection?: 'explicit' | 'safe' | 'unowned' | 'incident', signal?: AbortSignal): Promise<ReturnType<typeof MachineStorageDockerPruneResultV1Schema.parse>>;
    summary(role?: 'manage' | 'use'): Promise<ReturnType<typeof HappierStorageSummaryV1Schema.parse>>;
    docker: Awaited<ReturnType<typeof createOwnServerDockerBoundary>>;
    ids: Readonly<Record<'active' | 'retained' | 'dangling' | 'foreign' | 'unowned' | 'running' | 'owned', string>>;
    engineId: string;
    headerReads: Readonly<{ census: number; environment: number; receipts: number }>;
    bindMarker: string;
    readRetention: ReturnType<typeof createStorageDeploymentImageRetention>;
    addForeignReceipt(): void;
    setPending(pending: boolean): void;
    beforeHeaderRecheck(run: () => Promise<void>): void;
    replaceRetentionRoute(): void;
    changeOnHeaderRecheck(kind: 'environment' | 'receipt'): void;
    retire(): void;
}>) => Promise<void>, mode: 'plain' | 'e2ee' = 'plain', serverSelection: 'canonical' | 'profile' = 'canonical',
    nativeStore: 'containerd' | 'default' = 'default') {
    const root = await mkdtemp(join(tmpdir(), 'happier-storage-prune-'));
    const previous = { happyHomeDir: configuration.happyHomeDir, settingsFile: configuration.settingsFile,
        serversDir: configuration.serversDir, activeServerId: configuration.activeServerId };
    let client: ApiMachineClient | undefined;
    let routes: ReturnType<typeof createDaemonStorageRoutes> | undefined;
    let active = true;
    let machineRole: 'manage' | 'use' = 'manage';
    const previousHttpAdapter = axios.defaults.adapter;
    const httpTrace: Array<{ method: string; path: string; code?: string }> = [];
    try {
        Object.assign(configuration, { happyHomeDir: root, settingsFile: join(root, 'settings.json'), serversDir: join(root, 'servers') });
        const profile = await addServerProfile({ name: 'prune', serverUrl: 'https://prune.invalid', webappUrl: 'https://prune.invalid' });
        const homeServerIdentityId = 'srv_prune_fixture';
        const target = { serverId: homeServerIdentityId, machineId: 'machine-a' };
        const daemonTarget = { ...target, serverId: serverSelection === 'profile' ? profile.id : homeServerIdentityId };
        await adoptServerProfileHomeConnectionDescriptor({ expectedProfileId: profile.id, observation: 'exact', descriptor: {
            v: 1, homeServerIdentityId, canonicalServerUrl: profile.serverUrl, revision: 1,
            endpoints: [{ kind: 'https', url: profile.serverUrl }],
        } });
        configuration.activeServerId = profile.id;
        const tokenClaims = { sub: 'owner', provenance: { v: 1, kind: 'terminal', authority: AUTH_TOKEN_KIND_AUTHORITIES.terminal } };
        const token = `e30.${Buffer.from(JSON.stringify(tokenClaims)).toString('base64url')}.signature`;
        const machineKey = new Uint8Array(randomBytes(32));
        const publicKey = deriveBoxPublicKeyFromSeed(machineKey);
        const machineContentKey = new Uint8Array(randomBytes(32));
        const publishedMachineKey = mode === 'plain' ? MACHINE_PLAIN_DATA_KEY_MARKER
            : encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey: machineContentKey, recipientPublicKey: publicKey,
                randomBytes: length => new Uint8Array(randomBytes(length)) }));
        const stored: StoredCredentials = { token, encryption: mode === 'plain' ? null
            : { type: 'dataKey', machineKey, publicKey } };
        // Only the real stored-sign-in reader may attest a person-origin CLI
        // invocation. A structurally identical raw credential is automation.
        await writeStoredCredentialsForServerId(profile.id, stored);
        const credentials = await readStoredCredentialsForServerId(profile.id);
        if (!credentials) throw new Error('Fixture terminal sign-in was not readable');
        const currentness = createAccountEncryptionCurrentnessFixture({ mode,
            contentKeyFingerprint: mode === 'plain' ? null : computeContentPublicKeyFingerprint(publicKey) });
        const engineId = 'prune-engine';
        const docker = await createOwnServerDockerBoundary(join(root, 'tools'), { engineId });
        vi.stubEnv('PATH', `${join(root, 'tools')}${delimiter}${process.env.PATH ?? ''}`);
        vi.spyOn(installation, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
        vi.spyOn(installation, 'readInstallationIdentityIfExistsSync').mockReturnValue({ version: 1, createdAt: 1,
            installationId: 'installation-a', publicKey: 'fixture-public-key', privateKey: 'fixture-private-key' });
        // The alias regression needs only the active/retained protection and
        // one expired contrast, not the unrelated native inventory cases.
        const names = serverSelection === 'profile' ? ['active', 'retained', 'dangling'] as const
            : ['active', 'retained', 'dangling', 'foreign', 'unowned', 'running', 'owned'] as const;
        // The executable boundary has one state file; fixture state mutations
        // are ordered just like its Docker commands, not parallel read/writes.
        const images: Awaited<ReturnType<typeof docker.registerImage>>[] = [];
        const imageIds: Array<readonly [typeof names[number], string]> = [];
        for (const name of names) {
            const image = await docker.registerImage(name, 'prune', { containerd: nativeStore === 'containerd' });
            images.push(image);
            imageIds.push([name, await docker.setImagePruneState(image.registryReference!, {
                repoTags: name === 'foreign' ? ['foreign/keep:latest'] : [], repoDigests: [],
            })]);
        }
        const ids = Object.fromEntries(imageIds) as Record<typeof names[number], string>;
        const environment = createDeploymentEnvironmentDetailV1();
        environment.environment = { ...environment.environment, serverId: target.serverId,
            owner: { kind: 'account', accountId: 'owner' }, buildMachineId: target.machineId, controllerMachineId: target.machineId };
        environment.content.retainPreviousDeployments = 1;
        const link = environment.targetLinks[0]!.targetLink;
        link.activeDeploymentId = 'active';
        const receipts = names.filter(name => name !== 'foreign' && name !== 'unowned').map((name, index) => {
            const receipt = createDeploymentReceiptDetailV1();
            receipt.deployment = createDeploymentReceiptHeaderV1({ ...receipt.deployment, id: name,
                environmentId: environment.environment.id, targetLinkId: link.id, state: 'succeeded',
                contentArtifactId: `receipt-${name}`, requestedAtMs: name === 'active' ? 20 : name === 'retained' ? 19 : index,
                acceptedExecution: { v: 1,
                    controller: { machineId: target.machineId, installationId: 'installation-a' },
                    builder: { machineId: target.machineId, installationId: 'installation-a' } } });
            receipt.content.machineResults = name === 'active' ? [{ machineId: target.machineId, installationId: 'installation-a',
                steps: [], activation: 'succeeded', health: 'healthy', currentDeploymentId: name }] : [];
            receipt.content.images = [images[names.indexOf(name)]!];
            return receipt;
        });
        // Every removable reference comes from the canonical receipt producer.
        // The unowned tagless object has no receipt and is never discovered as
        // deletion-eligible merely because Docker calls it dangling.
        for (const receipt of receipts) {
            const refs = resolveNativeComposeDeploymentImageReferences({
                environmentInstanceId: resolveOwnServerDeploymentEnvironmentInstanceIdForHost(homeServerIdentityId, environment.environment.id),
                deploymentId: receipt.deployment.id, image: receipt.content.images[0]! });
            const name = names.find(name => name === receipt.deployment.id);
            if (!name) throw new Error('Fixture receipt has no native image');
            const repoTags = [refs.ownedTag, refs.activationRef];
            const repoDigests: string[] = [];
            if (nativeStore === 'containerd' && name === 'owned') {
                // This digest is a true native reference, even though its
                // spelling also matches the digest projected for the tags.
                const digest = `${refs.ownedTag.slice(0, refs.ownedTag.lastIndexOf(':'))}@${ids.owned}`;
                repoTags.push(digest);
                repoDigests.push(digest);
            }
            await docker.setImagePruneState(ids[name], { repoTags, repoDigests });
        }
        if (serverSelection !== 'profile') await docker.setImageContainerReference(ids.running, 'running');
        const bindMarker = join(root, 'bind-marker');
        await writeFile(bindMarker, 'retained bind data');
        let pending = false;
        let foreignReceipt = false;
        let changeOnRecheck: 'environment' | 'receipt' | undefined;
        let beforeRecheck: (() => Promise<void>) | undefined;
        const storageRoute = (actionId: 'deployments.environments.get' | 'deployments.receipts.list') => {
            const spec = getActionSpec(actionId);
            if (!spec.serverTransport) throw new Error('Missing canonical deployment read transport');
            const bound = bindHomeDomainHttpRequestV1({ transport: spec.serverTransport, inputSchema: DeploymentActionInputSchemasV1[actionId],
                input: { serverId: target.serverId, environmentId: environment.environment.id } });
            return new URL(bound.path, profile.serverUrl);
        };
        const envRoute = storageRoute('deployments.environments.get');
        const receiptsRoute = storageRoute('deployments.receipts.list');
        const headerReads = { census: 0, environment: 0, receipts: 0 };
        let retentionOrigin = 'https://storage-api.prune.invalid';
        const storedArtifactContents = new Map<string, Readonly<{ dataEncryptionKey: string; header: string; body: string }>>();
        const response = async (url: string) => {
            const requestUrl = new URL(url);
            const path = requestUrl.pathname;
            const matchesRoute = (expected: URL) => {
                if (path !== expected.pathname) return false;
                // The canonical GET binding retains serverId and any schema
                // defaults in its query. Never ignore the selected Home.
                expect([...requestUrl.searchParams].sort()).toEqual([...expected.searchParams].sort());
                return true;
            };
            if (path === '/v1/account/encryption/currentness') return { status: 200, data: currentness };
            if (path === '/v1/account/profile') return { status: 200, data: { id: 'owner' } };
            if (path === '/v1/account/encryption') return { status: 200,
                data: { mode: currentness.mode, updatedAt: currentness.updatedAt } };
            if (path === `/v1/machines/${target.machineId}`) return { status: 200, data: { machine: {
                id: target.machineId, installationId: 'installation-a', storageMode: mode, dataEncryptionKey: publishedMachineKey,
                revokedAt: null, replacedByMachineId: null,
            } } };
            if (path === '/v1/deployments/machine-references') {
                expect(requestUrl.origin).toBe(retentionOrigin);
                headerReads.census++;
                expect([...requestUrl.searchParams].sort()).toEqual([
                    ['homeId', target.serverId], ['machineId', target.machineId],
                ].sort());
                return { status: 200, data: MachineDeploymentReferencesPageV1Schema.parse({ homeId: target.serverId,
                machineId: target.machineId, coverage: 'complete', references: [{ kind: 'deployment_environment',
                    id: environment.environment.id, name: 'Environment', deploymentRoles: ['runtime', 'build'] }], nextCursor: null }) };
            }
            if (matchesRoute(envRoute)) {
                expect(requestUrl.origin).toBe(retentionOrigin);
                headerReads.environment++;
                if (headerReads.environment === 2) await beforeRecheck?.();
                if (headerReads.environment > 1 && changeOnRecheck === 'environment') {
                    environment.environment = { ...environment.environment, revision: environment.environment.revision + 1 };
                    changeOnRecheck = undefined;
                }
                return { status: 200, data: DeploymentEnvironmentGetResultV1Schema.parse({ ok: true, environment: environment.environment,
                    targetLinks: environment.targetLinks.map(value => value.targetLink) }) };
            }
            const current = receipts.map(row => row.deployment.id === 'dangling' && pending
                ? { ...row, deployment: { ...row.deployment, state: 'outcome_unknown' as const, requestedAtMs: 21 } } : row);
            if (matchesRoute(receiptsRoute)) {
                expect(requestUrl.origin).toBe(retentionOrigin);
                headerReads.receipts++;
                const items = current.map(row => headerReads.receipts > 1 && changeOnRecheck === 'receipt'
                    && row.deployment.id === 'dangling' ? { ...row.deployment, revision: row.deployment.revision + 1 } : row.deployment);
                if (headerReads.receipts > 1 && changeOnRecheck === 'receipt') changeOnRecheck = undefined;
                if (foreignReceipt) items.push(createDeploymentReceiptHeaderV1({ environmentId: 'foreign-environment' }));
                return { status: 200, data: DeploymentReceiptListResultV1Schema.parse({ ok: true, items, nextCursor: null }) };
            }
            const id = path.startsWith('/v1/artifacts/') ? decodeURIComponent(path.slice('/v1/artifacts/'.length)) : undefined;
            const receipt = current.find(value => value.deployment.contentArtifactId === id);
            const body = id === environment.environment.contentArtifactId ? environment.content
                : id === link.contentArtifactId ? environment.targetLinks[0]!.content : receipt?.content;
            const header = id === environment.environment.contentArtifactId ? { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Environment' }
                : id === link.contentArtifactId ? { kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, title: 'Target' }
                    : receipt ? createDeploymentReceiptArtifactHeaderV1('Receipt', receipt.content) : undefined;
            if (!id || !body || !header) throw new Error(`Unexpected Storage HTTP boundary: ${path}`);
            expect(requestUrl.origin).toBe(retentionOrigin);
            // Use the canonical resource-key/envelope producer and content
            // codec in both Account modes; no opener or retention mock.
            let content = storedArtifactContents.get(id);
            if (!content) {
                const key = await createResourceDataKey({ suite: 'legacy', purpose: 'artifact', credentials, mode });
                const encode = (value: unknown) => key.mode === 'plain' ? encodePlainArtifactStoredContent(value)
                    : encodeBase64(encryptWithDataKey(value, key.dataKey));
                content = { dataEncryptionKey: key.mode === 'plain' ? ARTIFACT_PLAIN_DATA_KEY_MARKER : key.dataEncryptionKey,
                    header: encode(header), body: encode({ body: JSON.stringify(body) }) };
                storedArtifactContents.set(id, content);
            }
            return { status: 200, data: ArtifactHttpReadV1Schema.parse({ id, ownerAccountId: 'owner', access: 'owner', publicAudience: 'none',
                encryptionMode: mode, ...content,
                headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }) };
        };
        // HTTP, the installed identity filesystem adapter and Docker executable
        // are boundaries. Retention, schema parsing, custody and Actions stay real.
        const boundaryRead = async (method: string, url: string) => {
            const observed: { method: string; path: string; code?: string } = { method, path: new URL(url).pathname };
            httpTrace.push(observed);
            try { return await response(url); }
            catch (error) {
                observed.code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
                    ? error.code : error instanceof Error ? error.name : 'unknown_error';
                throw error;
            }
        };
        vi.spyOn(axios, 'request').mockImplementation(async request => boundaryRead(String(request.method ?? 'GET').toUpperCase(), axios.getUri(request)));
        vi.spyOn(axios, 'get').mockImplementation(async (url, config) => boundaryRead('GET', axios.getUri({ ...config, url: String(url) })));
        // Catch an uncovered genuine HTTP method without issuing a network
        // request. Diagnostics contain method/path/code, never headers or body.
        axios.defaults.adapter = async config => {
            httpTrace.push({ method: String(config.method ?? 'GET').toUpperCase(), path: new URL(axios.getUri(config)).pathname,
                code: 'fixture_http_unhandled' });
            throw Object.assign(new Error('fixture_http_unhandled'), { code: 'fixture_http_unhandled' });
        };
        const machine: Machine = { id: target.machineId, metadataVersion: 1,
            daemonState: null, daemonStateVersion: 0, metadata: { host: 'prune', platform: 'linux', happyCliVersion: 'dev',
                homeDir: root, happyHomeDir: root }, ...(mode === 'plain' ? { encryptionMode: 'plain' }
                    : { encryptionMode: 'e2ee', encryptionKey: machineContentKey, encryptionVariant: 'dataKey' }) };
        client = new ApiMachineClient(token, machine);
        Reflect.set(client, 'socket', createApiSessionSocketStub({ connected: true }));
        const native = createStorageDockerForHost({ credentials, ...daemonTarget, readServerHttpBaseUrl: () => retentionOrigin,
            installationId: 'installation-a', happyHomeDir: root, async assertInstalledCurrent() {
                if (!active) throw Object.assign(new Error('retired'), { code: 'unauthorized' });
            } });
        const policy = await createStoragePolicyFixture();
        const identity = { ...daemonTarget, installationId: 'installation-a', custodianAccountId: 'owner' };
        routes = createDaemonStorageRoutes({ target: () => active ? identity : null, readOwnSessionIds: () => new Set(),
            deps: () => ({ ...identity, resourcesPolicy: policy, ...native,
                catalog: { happyHomeDir: join(root, 'uncreated-storage-home'), activeServerDir: join(root, 'uncreated-server'),
                    tempRoot: join(root, 'uncreated-temp'), readProjects: () => ({ status: 'ready', projects: [] }),
                    readInUsePaths: () => ({ reliable: true, paths: [] }) }, readVolumes: () => [] }) });
        client.registerStorageRoutes(routes);
        const installed = client;
        const content: SocketRpcContent = mode === 'plain' ? { mode: 'plain' } : { mode: 'e2ee', cipher: {
            encryptRaw: async value => encodeBase64(encryptWithDataKey(value, machineContentKey)),
            decryptRaw: async value => decrypt(machineContentKey, 'dataKey', decodeBase64(value)),
        } };
        // Only the Home/Socket.IO boundary is substituted. The real sender
        // resolves the published Machine key, binds/encrypts its RPC, and the
        // installed receiver runs its real Storage admission and Action owner.
        socketBoundary.create = () => createApiSessionSocketStub({ emitWithAck: async (event, packet) => {
            if (event !== SOCKET_RPC_EVENTS.CALL || !packet || typeof packet !== 'object') {
                throw new Error('Unexpected Storage Socket.IO event');
            }
            const method = Reflect.get(packet, 'method');
            if (typeof method !== 'string' || !method.startsWith(`${target.machineId}:`)) {
                throw new Error('Storage RPC did not target the installed Machine');
            }
            const opened = await socketRpcCodec.decodeRequestParams(content, Reflect.get(packet, 'params'), method);
            const result = await installed.invokeLocalMachineAction(method.slice(target.machineId.length + 1), opened.params,
                { rpcContext: { callerAuthority: 'present_user',
                    machineAdmission: { ...identity, actorAccountId: 'owner', role: machineRole, encryptionMode: mode },
                    verifyMachineAdmissionCurrent: async () => active } });
            return { ok: true, result: await socketRpcCodec.encodeResponse(content, result, opened.callId) };
        } });
        const executor = createCliActionExecutor({ token, credentials, sessionId: 'cli-global', ...target,
            serverHttpBaseUrl: profile.serverUrl, mode, ctx: null });
        const context: ActionExecutorContext = { surface: 'cli', authority: 'present_user', serverId: target.serverId,
            presentUserConfirmation: { actionId: 'machines.storage.docker.prune' } };
        if (serverSelection === 'profile') {
            expect(await executor.execute('machines.storage.docker.prune', { ...target, serverId: 'srv_foreign',
                selection: { kind: 'unusedBuildCacheAndUnreferencedImages' } }, context)).toMatchObject({ ok: false });
            expect(await docker.readInvocations()).toEqual([]);
        }
        const invoke = async (selection: 'explicit' | 'safe' | 'unowned' | 'incident' = 'safe', signal?: AbortSignal) => {
            if (selection === 'incident') {
                const option = readHomeMonitorRemediationV1({ eventRef: HOME_MONITOR_EVENT_REFS_V1.daemonOffline,
                    payload: buildHomeMonitorIncidentPayloadV1({
                        kind: 'daemon_offline', target: { machineId: target.machineId },
                        intervalSeconds: 60, timeoutMs: 1_000, consecutiveFailuresBeforeAlerting: 2,
                    }, 'failed') });
                if (!option || option.target.kind !== 'machine') throw new Error('Expected the incident’s Machine remediation');
                const outcome = await executor.execute(option.actionId,
                    { ...target, machineId: option.target.machineId, selection: option.selection }, context);
                expect(outcome.ok, JSON.stringify({ outcome, httpTrace })).toBe(true);
                if (!outcome.ok) throw new Error(JSON.stringify(outcome));
                return MachineStorageDockerPruneResultV1Schema.parse(outcome.result);
            }
            const selectedName = selection === 'unowned' ? 'unowned' : 'dangling';
            const selectedImage = images[names.indexOf(selectedName)]!;
            const outcome = await executor.execute('machines.storage.docker.prune', { ...target, expectedEngineId: engineId,
                selection: selection === 'safe' ? { kind: 'unusedBuildCacheAndUnreferencedImages' }
                    : { kind: 'explicit', images: [{ nativeId: ids[selectedName], configDigest: selectedImage.configDigest,
                        platform: selectedImage.platform }], buildCacheIds: [] } }, { ...context, ...(signal ? { signal } : {}) });
            expect(outcome.ok, JSON.stringify({ outcome, httpTrace })).toBe(true);
            if (!outcome.ok) throw new Error(JSON.stringify(outcome));
            return MachineStorageDockerPruneResultV1Schema.parse(outcome.result);
        };
        expect(await docker.readInvocations()).toEqual([]);
        const summary = async (role: 'manage' | 'use' = 'manage') => {
            machineRole = role;
            const outcome = await executor.execute('machines.storage.summary.get', target, { ...context,
                presentUserConfirmation: undefined });
            expect(outcome.ok, JSON.stringify({ outcome, httpTrace })).toBe(true);
            if (!outcome.ok) throw new Error(JSON.stringify(outcome));
            return HappierStorageSummaryV1Schema.parse(outcome.result);
        };
        await run({ invoke, summary, docker, ids, engineId, headerReads, bindMarker, setPending(value) { pending = value; }, retire() { active = false; },
            beforeHeaderRecheck(callback) { beforeRecheck = callback; },
            replaceRetentionRoute() { retentionOrigin = 'https://replacement-storage-api.prune.invalid'; },
            changeOnHeaderRecheck(kind) { changeOnRecheck = kind; },
            addForeignReceipt() { foreignReceipt = true; },
            readRetention: createStorageDeploymentImageRetention({ credentials, serverId: profile.id,
                readServerHttpBaseUrl: () => retentionOrigin, machineId: target.machineId, installationId: 'installation-a', assertCurrent: async () => {} }),
        });
    } finally {
        socketBoundary.create = undefined;
        routes?.dispose();
        await client?.shutdown();
        Object.assign(configuration, previous);
        axios.defaults.adapter = previousHttpAdapter;
        await rm(root, { recursive: true, force: true });
    }
}

it('reads deployment-aware Docker runtime unavailability at the Storage owner', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-storage-docker-summary-'));
    const service = createStorageService({ resourcesPolicy: await createStoragePolicyFixture(),
        catalog: { happyHomeDir: join(root, 'absent-home'), activeServerDir: join(root, 'absent-server'),
            tempRoot: join(root, 'absent-temp'), readProjects: () => ({ status: 'ready', projects: [] }),
            readInUsePaths: () => ({ reliable: true, paths: [] }) }, readVolumes: () => [] });
    const options = { actor: { accountId: 'owner', custodianAccountId: 'owner', kind: 'person' as const,
        assertCurrent: async () => {}, assertCurrentAuthority: async () => {} },
        context: { surface: 'ui' as const, authority: 'present_user' as const } };
    try {
        expect(await service.summary(options)).toMatchObject({ docker: { kind: 'unavailable', reason: 'native_runtime_unavailable' } });
    } finally { service.dispose(); await rm(root, { recursive: true, force: true }); }
});

it.each(['plain', 'e2ee'] as const)('reads deployment-aware Docker storage facts through the installed summary Action (%s)', async mode => {
    await fixture(async ({ summary, docker, ids, engineId, invoke }) => {
        expect(await docker.readInvocations()).toEqual([]);
        const result = await summary();
        expect(result).toMatchObject({ docker: { kind: 'ready', engineId,
            images: { sizeBytes: 700, count: 7, reclaimableBytes: 160,
                custody: { kind: 'complete', candidates: expect.arrayContaining([
                    expect.objectContaining({ nativeId: ids.dangling, sizeBytes: 100, reclaimableBytes: 80 }),
                    expect.objectContaining({ nativeId: ids.owned, sizeBytes: 100, reclaimableBytes: 80 }),
                ]) } },
            volumes: { count: 1, sizeBytes: 200, alwaysKept: true },
            buildCache: { count: 1, sizeBytes: 300, reclaimableBytes: 0, reason: 'build_cache_custody_unavailable' },
            releases: { kind: 'ready', environments: [expect.objectContaining({ keptReleaseCount: 1 })] },
        } });
        const reads = await docker.readInvocations();
        if (result.docker?.kind !== 'ready' || result.docker.images.custody.kind !== 'complete') throw new Error('Expected complete custody');
        expect(result.docker.images.custody.candidates.map(image => image.nativeId).sort()).toEqual([ids.dangling, ids.owned].sort());
        expect(reads.filter(row => row.args[0] === 'system' && row.args[1] === 'dial-stdio')).toHaveLength(1);
        expect(reads.some(row => row.args[0] === 'image' && ['save', 'rm', 'prune'].includes(row.args[1]!))).toBe(false);
        expect(await summary('use')).not.toHaveProperty('docker');
        expect(await docker.readInvocations()).toEqual(reads);
        await summary();
        expect(await invoke('explicit')).toMatchObject({ kind: 'completed' });
        expect(await summary()).toMatchObject({ docker: { kind: 'ready', images: { count: 6,
            custody: { candidates: [expect.objectContaining({ nativeId: ids.owned })] } } } });
    }, mode);
});

it('keeps native sizes visible when deployment image custody is unavailable', async () => {
    await fixture(async ({ summary, setPending }) => {
        setPending(true);
        expect(await summary()).toMatchObject({ docker: { kind: 'ready',
            images: { sizeBytes: 700, custody: { kind: 'unavailable', reason: 'image_custody_unavailable' } },
            volumes: { alwaysKept: true }, buildCache: { reclaimableBytes: 0 },
        } });
    });
});

it('does not promise reclaim bytes for unmeasured layers or candidates for unproven native identities', async () => {
    await fixture(async ({ summary, docker, ids }) => {
        await docker.setStorageImageUsage(ids.dangling, { SharedSize: -1 });
        await docker.setStorageImageUsage(ids.owned, { Descriptor: null });
        const result = await summary();
        if (result.docker?.kind !== 'ready' || result.docker.images.custody.kind !== 'complete') throw new Error('Expected complete custody');
        expect(result.docker.images.custody.candidates).toEqual([
            expect.objectContaining({ nativeId: ids.dangling, sizeBytes: 100 }),
        ]);
        expect(result.docker.images.custody.candidates[0]?.reclaimableBytes).toBeUndefined();
        expect(result.docker.images.reclaimableBytes).toBeUndefined();
    });
});

it('settles a failed Docker read as a typed section while retaining the Storage summary', async () => {
    await fixture(async ({ summary, docker }) => {
        await docker.setStorageDiskUsageUnavailable(true);
        expect(await summary()).toMatchObject({ categories: expect.any(Array),
            docker: { kind: 'unavailable', reason: 'native_inventory_unavailable' } });
        await docker.setStorageDiskUsageUnavailable(false);
        expect(await summary()).toMatchObject({ docker: { kind: 'ready' } });
    });
});

it.each([
    { mode: 'plain', selection: 'safe' }, { mode: 'plain', selection: 'explicit' },
    { mode: 'e2ee', selection: 'safe' }, { mode: 'e2ee', selection: 'explicit' },
] as const)('prunes only receipt-proven expired images through installed Storage ($mode/$selection)', async ({ mode, selection }) => {
    await fixture(async ({ invoke, docker, ids, bindMarker }) => {
        const result = await invoke(selection);
        expect(result.kind).toBe('completed');
        const remaining = await docker.readPruneImageIds();
        expect(remaining).not.toContain(ids.dangling);
        for (const key of ['active', 'retained', 'foreign', 'unowned', 'running'] as const) expect(remaining).toContain(ids[key]);
        if (selection === 'safe') expect(remaining).not.toContain(ids.owned);
        else expect(remaining).toContain(ids.owned);
        expect(await readFile(bindMarker, 'utf8')).toBe('retained bind data');
        const effects = (await docker.readInvocations()).filter(row => row.args[0] === 'image' && row.args[1] === 'rm');
        expect(effects.length).toBeGreaterThan(0);
        expect(effects.every(row => row.args[2] === '--no-prune' && row.args.length === 4)).toBe(true);
        expect((await docker.readInvocations()).some(row => row.args.includes('--force')
            || ['system', 'volume', 'builder'].includes(row.args[0] ?? '') || row.args[1] === 'prune')).toBe(false);
    }, mode);
});
it('executes one approved incident cleanup against canonical Home image references through a saved profile alias', async () => {
    await fixture(async ({ invoke, docker, ids, bindMarker }) => {
        expect(await docker.readInvocations()).toEqual([]);
        const before = await docker.readPruneImageIds();
        expect(before).toContain(ids.dangling);
        expect(await invoke('incident')).toMatchObject({ kind: 'completed' });
        expect(await docker.readPruneImageIds()).toEqual(before.filter(id => id !== ids.dangling));
        expect(await readFile(bindMarker, 'utf8')).toBe('retained bind data');
    }, 'plain', 'profile');
});

it('previews and prunes exact expired tags with Docker 29 derived digests while preserving independent references', async () => {
    await fixture(async ({ invoke, docker, ids, summary, bindMarker }) => {
        const before = await summary();
        expect(before.docker).toMatchObject({ images: { custody: { kind: 'complete',
            candidates: [expect.objectContaining({ nativeId: ids.dangling })] } } });
        expect(await invoke('explicit')).toMatchObject({ kind: 'completed', removed: [expect.any(String), expect.any(String)] });
        expect((await docker.readPruneImageIds()).sort()).toEqual(Object.values(ids).filter(id => id !== ids.dangling).sort());
        const removed = (await docker.readInvocations()).filter(row => row.args[0] === 'image' && row.args[1] === 'rm');
        expect(removed.every(row => !row.args[3]?.includes('@'))).toBe(true);
        expect(await readFile(bindMarker, 'utf8')).toBe('retained bind data');
    }, 'plain', 'canonical', 'containerd');
});

it('refuses unknown receipt custody and colliding engine work, then permits cleanup after actual settlement', async () => {
    await fixture(async ({ invoke, docker, engineId, setPending }) => {
        setPending(true);
        expect(await invoke()).toMatchObject({ kind: 'unavailable', reason: 'image_custody_unavailable' });
        expect((await docker.readInvocations()).filter(row => row.args[1] === 'rm')).toEqual([]);
        setPending(false);
        let release!: () => void;
        let entered!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        const acquired = new Promise<void>(resolve => { entered = resolve; });
        const build = machineNativeEffectAdmission.run({ operation: { operationId: 'native-build', kind: 'build' },
            keys: [{ kind: 'composeProject', dockerEndpoint: engineId, projectName: 'another-environment' }] }, async () => { entered(); await held; });
        await acquired;
        try {
            expect(await invoke()).toMatchObject({ kind: 'effect_in_progress', actionOperationId: 'native-build' });
            expect((await docker.readInvocations()).filter(row => row.args[1] === 'rm')).toEqual([]);
            await machineNativeEffectAdmission.run({ operation: { operationId: 'other-engine', kind: 'build' },
                keys: [{ kind: 'dockerEngine', dockerEndpoint: `${engineId}-other` }] }, async () => {});
        } finally { release(); await build; }
        expect(await invoke()).toMatchObject({ kind: 'completed' });
    });
});

it('refuses an entire foreign Environment receipt page in image retention', async () => {
    await fixture(async ({ addForeignReceipt, readRetention }) => {
        expect(await readRetention({})).toMatchObject({ status: 'complete' });
        addForeignReceipt();
        await expect(readRetention({})).rejects.toMatchObject({ code: 'deployment_invalid' });
    });
});

it('refuses explicit tagless selectors that have no exact expired receipt alias', async () => {
    await fixture(async ({ invoke, docker, ids }) => {
        expect(await invoke('unowned')).toMatchObject({ kind: 'unsupported', reason: 'image_custody_unavailable', removed: [] });
        expect(await docker.readPruneImageIds()).toContain(ids.unowned);
        expect((await docker.readInvocations()).filter(row => row.args[1] === 'rm')).toEqual([]);
    });
});

it.each(['environment', 'receipt'] as const)('refuses changed %s headers before any irreversible effect', async kind => {
    await fixture(async ({ invoke, docker, changeOnHeaderRecheck }) => {
        changeOnHeaderRecheck(kind);
        expect(await invoke()).toMatchObject({ kind: 'changed', removed: [] });
        expect((await docker.readInvocations()).filter(row => row.args[1] === 'rm')).toEqual([]);
    });
});

it('reconciles lost native deletion acknowledgement only from known same-engine alias absence without replaying it', async () => {
    await fixture(async ({ invoke, docker, engineId }) => {
        await docker.loseImageRemovalAcknowledgement(true);
        try {
            expect(await invoke('explicit')).toMatchObject({ kind: 'outcome_unknown' });
            const removals = (await docker.readInvocations()).filter(row => row.args[0] === 'image' && row.args[1] === 'rm');
            expect(removals).toHaveLength(1);
            const reference = removals[0]!.args[3]!;
            expect(await docker.readPruneReference(reference)).toBeNull();
            await docker.setImageAliasInventoryUnavailable(true);
            expect(await invoke('explicit')).toMatchObject({ kind: 'effect_in_progress' });
            expect((await docker.readInvocations()).filter(row => row.args[0] === 'image' && row.args[1] === 'rm')).toHaveLength(1);
            await docker.setImageAliasInventoryUnavailable(false);
            await docker.loseImageRemovalAcknowledgement(false);
            expect(await invoke('explicit')).toMatchObject({ kind: 'completed' });
            const settled = (await docker.readInvocations()).filter(row => row.args[0] === 'image' && row.args[1] === 'rm');
            expect(settled.filter(row => row.args[3] === reference)).toHaveLength(1);
        } finally {
            await docker.setImageAliasInventoryUnavailable(false);
            await docker.loseImageRemovalAcknowledgement(false);
            // Always retire this test's unknown admission from native evidence,
            // even when an earlier assertion failed; never replay the effect.
            const removals = (await docker.readInvocations()).filter(row => row.args[0] === 'image' && row.args[1] === 'rm');
            const reference = removals[0]?.args[3];
            if (reference) await machineNativeEffectAdmission.reconcileUnknown({
                keys: [{ kind: 'dockerEngine', dockerEndpoint: engineId }],
                observeSettled: async () => await docker.readPruneReference(reference) === null,
            });
        }
    });
});

it('refuses a replaced reviewed engine before deletion and preserves stopped-container images', async () => {
    await fixture(async ({ invoke, docker, ids, engineId }) => {
        await docker.setPruneEngineId(`${engineId}-replacement`);
        expect(await invoke()).toMatchObject({ kind: 'changed', removed: [] });
        expect((await docker.readInvocations()).filter(row => row.args[1] === 'rm')).toEqual([]);
        await docker.setPruneEngineId(engineId);
        await docker.setImageContainerReference(ids.running, 'exited');
        expect(await invoke()).toMatchObject({ kind: 'completed' });
        expect(await docker.readPruneImageIds()).toContain(ids.running);
    });
});

it.each(['{malformed native JSON', '[{"Id":"unproven","RepoTags":[],"RepoDigests":[]}]'])(
    'returns typed unavailable for an unprovable native inventory without deletion (%s)', async output => {
        await fixture(async ({ invoke, docker }) => {
            await docker.setImageInspectionOutput(output);
            expect(await invoke()).toMatchObject({ kind: 'unavailable', reason: 'native_inventory_unavailable', removed: [] });
            expect((await docker.readInvocations()).filter(row => row.args[0] === 'image' && row.args[1] === 'rm')).toEqual([]);
        });
    });

// The two owned tags belong to one physical image; deployment facts do not
// need a separate census for each alias in that admitted image cleanup.
it('rechecks deployment headers once for an image with two expired aliases', async () => {
    await fixture(async ({ invoke, docker, ids, headerReads, beforeHeaderRecheck, replaceRetentionRoute }) => {
        beforeHeaderRecheck(async () => replaceRetentionRoute());
        expect(await invoke('explicit')).toMatchObject({ kind: 'completed', removed: [expect.any(String), expect.any(String)] });
        expect(headerReads).toEqual({ census: 2, environment: 2, receipts: 2 });
        expect(await docker.readPruneImageIds()).not.toContain(ids.dangling);
        const invocations = await docker.readInvocations();
        const effects = invocations.filter(row => row.args[0] === 'image' && row.args[1] === 'rm');
        expect(effects).toHaveLength(2);
        const exports = invocations.filter(row => row.args[0] === 'image' && row.args[1] === 'save');
        expect(Object.fromEntries(Object.entries(ids).map(([name, id]) =>
            [name, exports.filter(row => row.args.at(-1) === id).length]))).toEqual({
            active: 0, retained: 0, dangling: 1, foreign: 0, unowned: 0, running: 0, owned: 0,
        });
    }, 'plain', 'canonical', 'containerd');
});

it('preserves an image that gains a stopped container during the header recheck', async () => {
    await fixture(async ({ invoke, docker, ids, beforeHeaderRecheck }) => {
        beforeHeaderRecheck(() => docker.setImageContainerReference(ids.dangling, 'exited'));
        expect(await invoke('explicit')).toMatchObject({ kind: 'completed', removed: [], kept: [ids.dangling] });
        expect(await docker.readPruneImageIds()).toContain(ids.dangling);
    }, 'plain', 'canonical', 'containerd');
});

it('refuses to remove an alias that moves during the header recheck', async () => {
    await fixture(async ({ invoke, docker, ids, beforeHeaderRecheck }) => {
        let moved: string | undefined;
        beforeHeaderRecheck(async () => {
            const aliases: string[] = [];
            for (const { args } of await docker.readInvocations()) {
                const reference = args.at(-1);
                if (args[0] === 'image' && args[1] === 'inspect' && reference
                    && await docker.readPruneReference(reference) === ids.dangling) aliases.push(reference);
            }
            const [first, remaining] = aliases;
            if (!first || !remaining || first === remaining) throw new Error('Expected two observed aliases');
            moved = first;
            await docker.setImagePruneState(ids.dangling, { repoTags: [remaining], repoDigests: [] });
            await docker.setImagePruneState(ids.foreign, { repoTags: [first], repoDigests: [] });
        });
        expect(await invoke('explicit')).toMatchObject({ kind: 'changed', removed: [] });
        if (!moved) throw new Error('Expected the alias to move before removal');
        expect(await docker.readPruneReference(moved)).toBe(ids.foreign);
    }, 'plain', 'canonical', 'containerd');
});
