import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import { DeploymentDeployInputV1Schema, type ActionExecutorContext } from '@happier-dev/protocol';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { readDeploymentRefusalRecoveryV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import { environmentDeployersShareIdV1 } from '@happier-dev/protocol/deployments/deploymentEnvironmentDeployerV1';
import { createDeploymentCandidatePublicationV1 } from '@happier-dev/protocol/deployments/deploymentCandidatePublicationV1';
import { EMPTY_ITEM_SHARE_AUDIENCE_V1, setItemShareAudiencesV1 } from '@happier-dev/protocol/teams/itemShareRecordV1';

import { createCredentialedAccountArtifactStore, type AccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { createEnrolledArtifactReader, createKeepingArtifactHome } from '@/api/artifacts/accountArtifactStore.testkit';
import { editItemShares } from '@/api/client/readShareRecord';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readRequesterAccountActionContext, rebindRequesterAccountActionContext, requesterAccountEncryptionMode } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { projectRequesterAccountActionAuthorization } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { StoredCredentials } from '@/persistence';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { resolveScmHostingRefForHost } from '@/scm/hostingProviders/resolveRefForHost';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { startGitSmartHttpFixture } from '@/testkit/scm/gitSmartHttpFixture';
import { GITHUB_PLUGIN } from '../../../../packages/plugins/scm-github/src/manifest';
import { createAccountEncryptionCurrentnessFixture, createAccountSealCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createDeploymentArtifactForHost } from './createArtifactForHost';
import { createEnvironmentDeployerArtifactStore } from './openEnvironmentArtifactForHost';
import { validatePendingDeploymentInputForHost } from './pendingDeploy';
import { readDeploymentSourceIntentForHost } from './readDeploymentSourceIntentForHost';
import { openDeploymentReceiptForHost } from './readReceiptForHost';

const homeId = 'srv_environment_deployers';
const environmentId = 'environment-1';
const owner = { kind: 'account' as const, accountId: 'owner' };
const people = { owner: 41, carol: 91, dave: 92 };
/** The fixture Git host answers over the real network. */
const networkFetch = globalThis.fetch;
type Person = keyof typeof people;
type Deployer = Exclude<Person, 'owner'>;

/** HTTP is the boundary: every store, its codecs and the owner's encrypted record stay real. */
async function fixture() {
    const readers = Object.fromEntries(await Promise.all(Object.entries(people).map(async ([id, fill]) =>
        [id, await createEnrolledArtifactReader(homeId, id, new Uint8Array(32).fill(fill))]))) as Record<Person, Awaited<ReturnType<typeof createEnrolledArtifactReader>>>;
    const homes = { owner: createKeepingArtifactHome('owner', readers), carol: createKeepingArtifactHome('carol', readers), dave: createKeepingArtifactHome('dave', readers) };
    // The Home says that both may read the owner's content, and that the owner reads what they deploy.
    homes.owner.grant('carol'); homes.owner.grant('dave'); homes.carol.grant('owner'); homes.carol.grant('dave');
    const currentness = Object.fromEntries(await Promise.all(Object.entries(readers).map(async ([id, reader]) =>
        [id, await createAccountSealCurrentnessFixture(reader.credentials, homeId)])));
    const handle = (method: string) => async (url: string, body?: unknown, options?: { headers?: Record<string, unknown> }) => {
        const config = method === 'GET' ? body as typeof options : options;
        const caller = (JSON.parse(Buffer.from(String(config?.headers?.Authorization).split('.')[1]!, 'base64url').toString()) as { sub: Person }).sub;
        const { pathname } = new URL(url);
        if (pathname === '/v1/account/encryption') return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
        if (pathname === '/v1/account/encryption/currentness') return { status: 200, data: currentness[caller] };
        const id = pathname.split('/')[3];
        const home = Object.values(homes).find(candidate => id !== undefined && candidate.rows.has(id)) ?? homes[caller];
        return home.handle(method, pathname, method === 'GET' ? undefined : body, config);
    };
    vi.spyOn(axios, 'get').mockImplementation(handle('GET'));
    vi.spyOn(axios, 'post').mockImplementation(handle('POST'));
    vi.spyOn(axios, 'put').mockImplementation(handle('PUT'));
    const device = (id: Person) => createCredentialedAccountArtifactStore(readers[id].credentials, { serverIdentityId: homeId, getAccountEncryptionMode: async () => 'e2ee' });
    const requester = (id: Person): StoredCredentials => ({ token: readers[id].credentials.token, encryption: null });
    const authorizationHeaders = (id: Person) => async () => ({ Authorization: `Bearer ${readers[id].credentials.token}`, [requesterAccountEncryptionMode]: 'e2ee' as const });
    const publication = (id: Person, requestId = 'request') => createDeploymentCandidatePublicationV1({ accountId: id, serverIdentityId: homeId, actionId: 'deployments.deploy',
        requestId, requestEnvelopeDigest: 'a'.repeat(43), environmentId, source: { id: 'project-1', revision: 1 } });
    /** The deployment as the Home admitted it, on the owner's computer. */
    const admitted = (id: Person, mode: 'plain' | 'e2ee' = 'e2ee', actionId = 'deployments.deploy', read?: object): ActionExecutorContext => ({ externalActionExecutionAuthorization:
        ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fixture', binding: { accountId: id, custodianAccountId: 'owner',
            authentication: { kind: 'account', tokenEpoch: 1 }, serverIdentityId: homeId, accountEncryptionMode: mode, machineId: 'machine', installationId: 'installation',
            actionId, requestId: 'request', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'machine' },
            ...(actionId === 'deployments.deploy' ? { deploymentCandidatePublication: publication(id) } : {}), ...read } }) });
    /** The log of one deployment, as the Home admitted this person's read. */
    const admittedLog = (id: Person, kind: 'build' | 'runtime' = 'build', named = environmentId) => admitted(id, 'e2ee', 'deployments.logs.read', {
        deploymentReadAdmission: { actionId: 'deployments.logs.read', environmentId: named, deploymentId: 'deployment-1', targetLinkId: 'link-1', kind } });
    /** What the owner's computer opens for this person. A new one keeps nothing from the last, as after a daemon restart. */
    const deployer = (id: Person, context = admitted(id), installed: StoredCredentials = readers.owner.credentials) => createEnvironmentDeployerArtifactStore({
        requester: requester(id), installed, serverHttpBaseUrl: resolveServerHttpBaseUrl(), context });
    const readFor = async (id: Deployer, artifactId: string) => await deployer(id)!.read(artifactId, { prepareRecipients: false, includeSharedAudience: false,
        authorizationHeaders: authorizationHeaders(id) });
    const saveEnvironment = async (named = environmentId, body = '{"secret":"kept"}') => (await createDeploymentArtifactForHost({ artifacts: device('owner'), owner, projectSourceId: 'project-1',
        environmentId: named, publication: 'create', assertCurrent: async () => {}, content: { artifactId: `content-${named}`,
            header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Shop' }, body } })).artifactId;
    const writeReceipt = async (id: Deployer, body: string, artifacts: AccountArtifactStore = deployer(id)!) => (await createDeploymentArtifactForHost({ artifacts, owner,
        projectSourceId: 'project-1', environmentId, receiptOf: { targetLinkArtifactId: 'link-1', projectOwner: owner }, assertCurrent: async () => {},
        content: { artifactId: publication(id).contentArtifactId, prepareRecipients: true, header: { kind: DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, title: 'Shop' }, body,
            authorizationHeaders: authorizationHeaders(id) } })).artifactId;
    const chooseDeployers = (accountIds: Deployer[]) => editItemShares({ credentials: readers.owner.credentials, serverBaseUrl: resolveServerHttpBaseUrl() }, 'artifact', document =>
        setItemShareAudiencesV1(document, [{ id: environmentDeployersShareIdV1(environmentId), audience: { ...EMPTY_ITEM_SHARE_AUDIENCE_V1, accountIds } }]));
    await chooseDeployers(['carol']);
    return { chooseDeployers, homes, readers, device, deployer, admitted, admittedLog, readFor, saveEnvironment, writeReceipt, authorizationHeaders };
}
const locked = { code: 'artifact_encryption_material_unavailable' };

describe('a deployment that somebody else starts on the owner\u2019s computer', () => {
    beforeEach(() => { vi.stubGlobal('fetch', vi.fn(async () => Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: homeId } } }))); });
    afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

    it('opens the encrypted Environment for a person the owner chose, not for one that only the Home names', async () => {
        const f = await fixture();
        const content = await f.saveEnvironment();
        expect(await f.readFor('carol', content)).toMatchObject({ body: '{"secret":"kept"}', header: { environmentId } });
        await expect(f.readFor('dave', content)).rejects.toMatchObject(locked);
        // Nothing was sealed for anybody by that, so the person still can't read it on their own device.
        expect(f.homes.owner.envelopes.size).toBe(0);
    });

    it('opens no content that was saved for another Environment', async () => {
        const f = await fixture();
        await expect(f.readFor('carol', await f.saveEnvironment('environment-2'))).rejects.toMatchObject(locked);
    });

    it('opens an exact admitted copy source during Create only for its chosen deployer', async () => {
        const f = await fixture();
        const copy = (person: Deployer, source: string) => {
            const root = f.admitted(person, 'e2ee', DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1).externalActionExecutionAuthorization!;
            const context = { externalActionExecutionAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({
                ...root, binding: { ...root.binding, deploymentPreparationAdmission: {
                    operation: 'create', mode: 'preview', source: { id: 'project-1' }, requestKey: 'copy',
                    protection: 'nonProduction', purpose: 'standard', deployerMode: 'members',
                    copyFrom: { environmentId, expectedRevision: 1 },
                } },
            }) };
            return createEnvironmentDeployerArtifactStore({ requester: { token: f.readers[person].credentials.token, encryption: null },
                installed: f.readers.owner.credentials, serverHttpBaseUrl: resolveServerHttpBaseUrl(),
                context, createSourceEnvironmentId: source });
        };
        const source = await f.saveEnvironment();
        const other = await f.saveEnvironment('environment-2');
        const read = (person: Deployer, artifactId: string) => copy(person, environmentId)!.read(artifactId, {
            prepareRecipients: false, includeSharedAudience: false, authorizationHeaders: f.authorizationHeaders(person),
        });
        expect(copy('carol', 'environment-2')).toBeNull();
        await expect(read('carol', source)).resolves.toMatchObject({ body: '{"secret":"kept"}' });
        await expect(read('carol', other)).rejects.toMatchObject(locked);
        await expect(read('dave', source)).rejects.toMatchObject(locked);
        expect(f.homes.carol.writes).toEqual([]);
    });

    it('keeps the deployment\u2019s record for its person, and opens and saves it again after a restart', async () => {
        const f = await fixture();
        const receipt = await f.writeReceipt('carol', '{"step":1}');
        expect(await f.readFor('carol', receipt)).toMatchObject({ body: '{"step":1}', header: { environmentId } });
        expect(await f.writeReceipt('carol', '{"step":2}')).toBe(receipt);
        for (const id of ['carol', 'owner'] as const) {
            expect(await f.device(id).read(receipt, { includeSharedAudience: false }), id).toMatchObject({ body: '{"step":2}', header: { environmentId, targetLinkArtifactId: 'link-1' } });
        }
        await expect(f.readFor('dave', receipt)).rejects.toMatchObject(locked);
    });

    it.each([
        ['the branch of a public repository', 'opens'],
        ['the branch of a private repository', 'private'],
        ['a branch that is gone from a public repository', 'gone'],
        ['a branch while GitHub is out of reach', 'offline'],
    ] as const)('reads %s without anything of the encrypted member\u2019s own', async (_name, answer) => {
        const f = await fixture();
        const serverHttpBaseUrl = resolveServerHttpBaseUrl();
        const runtime = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: ['happier.scm.backend.git', GITHUB_PLUGIN.manifest.id] } });
        onTestFinished(() => runtime.dispose());
        const forge = await startGitSmartHttpFixture({ ...(answer === 'private' ? { authorization: 'Basic private-fixture' } : {}) });
        onTestFinished(() => forge.close());
        const cloneUrl = 'https://github.com/example/app.git';
        const homeFetch = globalThis.fetch;
        vi.stubGlobal('fetch', vi.fn(async (resource: string | URL | Request, init?: RequestInit) => {
            const url = String(resource instanceof Request ? resource.url : resource);
            if (answer === 'offline' && url.startsWith(`${cloneUrl}/`)) throw new TypeError('fetch failed');
            return url.startsWith(`${cloneUrl}/`) ? await networkFetch(`${forge.url}${url.slice(cloneUrl.length)}`, init) : await homeFetch(resource, init);
        }));
        const environment = createDeploymentEnvironmentDetailV1();
        environment.content.definition = { kind: 'repository', ref: answer === 'gone' ? 'deleted-branch' : forge.branch };
        vi.spyOn(axios, 'request').mockResolvedValue({ status: 200, data: { ok: true, canManage: false, canManageOwner: false, canManageSessionDefaults: false,
            source: { id: environment.environment.projectSourceId, revision: 1, name: 'App', owner, audience: [], createdByAccountId: 'owner', createdAt: 1, attachments: [],
                repository: { protocol: 'https', provider: { id: `${GITHUB_PLUGIN.manifest.id}/github`, kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
                    repository: { nameWithOwner: 'example/app', cloneUrl } } } } });
        // Carol's device and the owner's computer both belong to encrypted Accounts: her sign-in arrives, her keys and Settings don't.
        const credentials: StoredCredentials = { token: f.readers.carol.credentials.token, encryption: null };
        const isCurrent = async () => true;
        const root = f.admitted('carol').externalActionExecutionAuthorization!;
        const projected = await projectRequesterAccountActionAuthorization({ authorization: root, serverIdentityId: homeId, accountMaterialWithheld: true,
            bootstrap: { credentials, serverHttpBaseUrl, isCurrent,
                attribution: { serverId: homeId, accountId: 'carol', machineId: 'machine', installationId: 'installation' } } });
        if (!projected) throw new Error('Expected the custody of the encrypted member');
        const authorization = rebindRequesterAccountActionContext(projected, projected, {
            authorization: projected, credentials, serverHttpBaseUrl, isCurrent, accountSettingsContext: null,
            savedSecretOperationContext: createInvocationSavedSecretOperationContextV1({ credentials, snapshot: null, settingsWithheld: true,
                accountMaterialWithheld: true, machineAdmission: { actorAccountId: 'carol', custodianAccountId: 'owner', role: 'use' }, serverHttpBaseUrl, isCurrent }),
            accountEncryptionCurrentness: createAccountEncryptionCurrentnessFixture({ mode: 'e2ee' }),
            resolveEncryption: async () => null, refreshAccountSettings: isCurrent,
            subscribeEnvironmentAccess: () => () => undefined, retain: () => async () => undefined, dispose: async () => undefined,
        });
        const refusals: string[] = [];
        const source = readDeploymentSourceIntentForHost({ request: { environment, requireWorkspace: false, context: { externalActionExecutionAuthorization: authorization } },
            host: { credentials, serverId: homeId, serverHttpBaseUrl, machineId: 'machine', async assertAuthority() {},
                async resolveRequesterIdentity() { throw new Error('The platform builds the branch itself'); },
                resolveRepositoryRef: (repository, ref, context) => resolveScmHostingRefForHost({ repository, ref, context,
                    acquireRuntimeRegistryLease: () => runtime.controller.acquireRuntimeRegistry(),
                    // The GitHub Action first looks up which hosting account this person chose in their own Settings.
                    async executeSourceReadAction(_action, _input, current) {
                        try {
                            readRequesterAccountActionContext(current.externalActionExecutionAuthorization)!.savedSecretOperationContext.readSnapshot();
                        } catch (error) {
                            const refusal = parseActionExecuteFailure(error);
                            if (!refusal) throw error;
                            refusals.push(refusal.errorCode);
                            return refusal;
                        }
                        throw new Error('The Settings of an encrypted member must stay on their own devices');
                    } }) } });
        if (answer === 'opens') {
            await expect(source).resolves.toMatchObject({ sourceIntent: { kind: 'repository', sha: expect.stringMatching(/^[0-9a-f]{40}$/u) } });
            // The same member then keeps the record of this deployment on the owner's computer.
            await expect(f.writeReceipt('carol', '{"step":1}')).resolves.toEqual(expect.any(String));
        } else {
            const refused = parseActionExecuteFailure(await source.then(() => null, (error: unknown) => error));
            expect(refused).toMatchObject({ errorCode: 'deployment_source_unavailable' });
            // Only GitHub's request for a sign-in says that the repository is private.
            expect(readDeploymentRefusalRecoveryV1(refused!.errorCode, refused!.details, undefined, refused!.failureCause)?.remedy)
                .toEqual(answer === 'private' ? expect.stringMatching(/repository is private.*Ask that computer’s owner to deploy/) : expect.not.stringMatching(/private/));
        }
        expect(refusals).toEqual(['requester_account_material_unavailable']);
        if (answer !== 'offline') expect(forge.requests.length).toBeGreaterThan(0);
        expect(forge.requests.every(request => !request.hadAuthorizationHeader)).toBe(true);
    });

    it('opens the member’s first saved receipt for the Environment owner after the choice is withdrawn', async () => {
        const f = await fixture();
        const { deployment, content } = createDeploymentReceiptDetailV1();
        const contentArtifactId = await f.writeReceipt('carol', JSON.stringify(content));
        const header = { ...deployment, environmentId, contentArtifactId, contentHeaderVersion: 1, contentBodyVersion: 1 };
        const open = (id: Person) => openDeploymentReceiptForHost(header, {}, {
            open: artifactId => f.device(id).read(artifactId, { prepareRecipients: false, includeSharedAudience: false }),
            assertCurrent: async () => {},
        });

        await f.chooseDeployers([]);
        await expect(open('owner')).resolves.toMatchObject({ content });
        await expect(open('dave')).rejects.toMatchObject(locked);
    });

    it.each([
        ['is refused', { status: 503, data: { error: 'unavailable' } }],
        ['leaves the owner out', { status: 200, data: { appliedRecipientAccountIds: [], skippedRecipientAccountIds: ['owner'] } }],
    ])('refuses the receipt when the delivery of its owner\u2019s key %s, and delivers it on the next try', async (_name, answer) => {
        const f = await fixture();
        const home = f.homes.carol;
        const handle = home.handle.bind(home);
        home.handle = (method, pathname, ...rest) => pathname.endsWith('/key-envelopes') ? answer : handle(method, pathname, ...rest);
        await expect(f.writeReceipt('carol', '{"step":1}')).rejects.toThrow();
        home.handle = handle;

        const receipt = await f.writeReceipt('carol', '{"step":2}');
        expect(await f.device('owner').read(receipt, { prepareRecipients: false, includeSharedAudience: false })).toMatchObject({ body: '{"step":2}' });
    });

    it('lets a chosen person\u2019s deployment wait for the running one, and opens it again after a restart', async () => {
        const f = await fixture();
        const detail = createDeploymentEnvironmentDetailV1();
        const receipt = createDeploymentReceiptDetailV1();
        const contentArtifactId = await f.saveEnvironment(environmentId, JSON.stringify(detail.content));
        const candidate = await f.writeReceipt('carol', JSON.stringify(receipt.content));
        const saved = f.homes.owner.rows.get(contentArtifactId)!;
        const targetLink = detail.targetLinks[0]!.targetLink;
        const current = { ok: true as const, targetLinks: [targetLink], environment: { ...detail.environment, id: environmentId, contentArtifactId,
            contentHeaderVersion: Number(saved.headerVersion), contentBodyVersion: Number(saved.bodyVersion) } };
        const input = DeploymentDeployInputV1Schema.parse({ serverId: detail.environment.serverId, environmentId,
            expectedRevision: detail.environment.revision, targetLinkId: targetLink.id, expectedTargetLinkRevision: targetLink.revision,
            requestKey: 'request', contentArtifactId: candidate, contentHeaderVersion: 1, contentBodyVersion: 1, whenBusy: 'supersede' });
        // Each call has its own store, so the second one opens the waiting deployment as a restarted computer does.
        const press = (id: Deployer, pressed = input) => {
            const store = f.deployer(id)!;
            const options = { prepareRecipients: false, includeSharedAudience: false, authorizationHeaders: f.authorizationHeaders(id) };
            return validatePendingDeploymentInputForHost({ input: pressed, current, operationId: 'operation', context: f.admitted(id) }, {
                open: artifactId => store.read(artifactId, options), readResource: artifactId => store.readForUpdate(artifactId, options), assertCurrent: async () => {} });
        };
        const waiting = await press('carol');
        expect(waiting.intent).toMatchObject({ requestKey: 'request', actionOperationId: 'operation', sourceIntent: receipt.content.sourceIntent });
        expect(waiting.input.pendingDeploy).toMatchObject({ t: 'encrypted' });
        expect(await press('carol', waiting.input)).toEqual(waiting);
        await expect(f.deployer('dave')!.readForUpdate(contentArtifactId, { prepareRecipients: false, includeSharedAudience: false,
            authorizationHeaders: f.authorizationHeaders('dave') })).rejects.toMatchObject(locked);
    });

    it('opens no record again for a person the owner no longer chooses', async () => {
        const f = await fixture();
        const receipt = await f.writeReceipt('carol', '{"step":1}');
        const options = { prepareRecipients: false, includeSharedAudience: false, authorizationHeaders: f.authorizationHeaders('carol') };
        expect((await f.deployer('carol')!.readForUpdate(receipt, options))?.artifact).toMatchObject({ body: '{"step":1}' });
        await f.chooseDeployers([]);
        await expect(f.deployer('carol')!.readForUpdate(receipt, options)).rejects.toMatchObject(locked);
    });

    it('opens the Environment and its records for a chosen person\u2019s build log, and saves nothing', async () => {
        const f = await fixture();
        const content = await f.saveEnvironment();
        const other = await f.saveEnvironment('environment-2');
        const receipt = await f.writeReceipt('carol', '{"step":1}');
        const open = (id: Deployer, artifactId: string, context = f.admittedLog(id)) => f.deployer(id, context)!.read(artifactId, {
            prepareRecipients: false, includeSharedAudience: false, authorizationHeaders: f.authorizationHeaders(id) });
        await expect(open('carol', content)).resolves.toMatchObject({ body: '{"secret":"kept"}' });
        await expect(open('carol', receipt)).resolves.toMatchObject({ body: '{"step":1}' });
        // The Home lets Dave read through an exact Link; the owner didn't choose him.
        await expect(open('dave', content)).rejects.toMatchObject(locked);
        await expect(open('dave', receipt)).rejects.toMatchObject(locked);
        await expect(open('carol', other)).rejects.toMatchObject(locked);
        await expect(open('carol', content, f.admittedLog('carol', 'build', 'environment-2'))).rejects.toMatchObject(locked);

        const before = { environment: structuredClone(f.homes.owner.rows.get(content)), receipt: structuredClone(f.homes.carol.rows.get(receipt)),
            writes: f.homes.carol.writes.length };
        for (const artifactId of [content, receipt]) {
            const resource = await f.deployer('carol', f.admittedLog('carol'))!.readForUpdate(artifactId, { prepareRecipients: false, includeSharedAudience: false,
                authorizationHeaders: f.authorizationHeaders('carol') });
            await expect(resource!.update({ header: resource!.artifact.header, body: '{"step":2}' })).rejects.toMatchObject(locked);
            expect(() => resource!.sealArtifactJsonBody('{"step":2}')).toThrow(expect.objectContaining(locked));
        }
        await expect(f.writeReceipt('carol', '{"step":2}', f.deployer('carol', f.admittedLog('carol'))!))
            .rejects.toMatchObject({ code: 'deployment_content_unavailable' });
        expect({ environment: f.homes.owner.rows.get(content), receipt: f.homes.carol.rows.get(receipt), writes: f.homes.carol.writes.length }).toEqual(before);
        await f.chooseDeployers([]);
        await expect(open('carol', receipt)).rejects.toMatchObject(locked);
    });

    it('opens nothing of the owner\u2019s for a runtime log', async () => {
        const f = await fixture();
        expect(f.deployer('carol', f.admittedLog('carol', 'runtime'))).toBeNull();
    });

    it('never saves the owner\u2019s Environment for that person', async () => {
        const f = await fixture();
        const content = await f.saveEnvironment();
        const before = structuredClone(f.homes.owner.rows.get(content));
        const resource = await f.deployer('carol')!.readForUpdate(content, { prepareRecipients: false, includeSharedAudience: false,
            authorizationHeaders: f.authorizationHeaders('carol') });
        const change = { header: resource!.artifact.header, body: '{"secret":"replaced"}' };
        await expect(resource!.update(change)).rejects.toMatchObject(locked);
        await expect(resource!.prepareJsonUpdate(change)).rejects.toMatchObject(locked);
        expect(() => resource!.sealArtifactJsonBody(change.body)).toThrow(expect.objectContaining(locked));
        expect(f.homes.owner.rows.get(content)).toEqual(before);
    });

    it('writes nothing but deployment records for that person', async () => {
        const f = await fixture();
        await expect(f.deployer('carol')!.create({ artifactId: 'note', header: { kind: 'prompt_doc.v2', title: 'Note' }, body: 'Note',
            authorizationHeaders: f.authorizationHeaders('carol') })).rejects.toMatchObject(locked);
        expect(f.homes.carol.writes).toEqual([]);
    });

    it.each([
        ['the owner deploys', 'owner', 'e2ee', 'deployments.deploy', true],
        ['the person keeps an unencrypted Account', 'carol', 'plain', 'deployments.deploy', true],
        ['the change is no deployment', 'carol', 'e2ee', 'deployments.environments.update', true],
        ['the computer holds no Account key', 'carol', 'e2ee', 'deployments.deploy', false],
    ] as const)('changes nothing when %s', async (_name, id, mode, actionId, key) => {
        const f = await fixture();
        const { credentials } = f.readers.owner;
        expect(f.deployer(id, f.admitted(id, mode, actionId), key ? credentials : { token: credentials.token, encryption: null })).toBeNull();
    });
});
