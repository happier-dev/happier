import { visitorExperimentRoundsV1 } from '@happier-dev/protocol/workflows/builtins/visitorExperimentRound';
import { literal } from '@happier-dev/protocol/workflows/builtins/definitionParts';
import { buildWorkflowActionContext } from '../../../../cli/src/daemon/workflows/workflowActionContext';
import { createInMemoryWorkflowCoordinatorStore, createTestWorkflowCoordinator } from '../../../../cli/src/daemon/workflows/workflowCoordinator.testkit';
import { installationXWingPublicKeyFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createPageEditorRecordTransport } from '../../../../ui/sources/sync/domains/browser/pageEdits/recordTransport';
import { deploymentArtifactReadFailureV1 } from '@happier-dev/protocol/deployments/deploymentArtifactContentReferenceV1';
import { randomUUID } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { admitArtifactRecipientsV1, prepareOwedArtifactRecipientKeysV1 } from '@happier-dev/protocol/artifacts/artifactRecipientKeyPreparationV1';
import { artifactDataKeyOpeningBindingV1, artifactDataKeyOpeningPurposesV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { openArtifactSealedHeaderV1 } from '@happier-dev/protocol/artifacts/artifactSealedForV1';
import { CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION } from '@happier-dev/protocol';
import { ArtifactHttpReadV1Schema, ArtifactOwedRecipientCensusPageV1Schema, ArtifactRecipientKeyEnvelopeCommitResponseV1Schema,
    ARTIFACT_ACCESS_GRANTS_SET_ACTION_ID_V1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { nameArtifactProjectSourceV1 } from '@happier-dev/protocol/artifacts/artifactProjectSourceV1';
import { PROJECT_SOURCE_UPDATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/projectSourcesActionIdsV1';
import { describeApprovalActionFields } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { APPROVAL_REQUEST_DECIDE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { computeExternalActionRequestEnvelopeDigestV1, projectSessionActionOriginContextV1 } from '@happier-dev/protocol/actions';
import { verifyExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { createDeploymentEnvironmentContentArtifactIdV1 } from '@happier-dev/protocol/deployments/deploymentCandidatePublicationV1';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { bindHomeDomainActionHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, DEPLOYMENT_VERSION_SET_AUDIENCE_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_VERSION_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { DeploymentVersionDraftV1Schema, DeploymentVersionListResultV1Schema, type DeploymentVersionDraftV1, type DeploymentVersionServingV1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { createHostApprovalOriginCurrentness } from '../../../../cli/src/session/actions/approvals/hostOriginCurrentness';
import { fetchServerFeaturesSnapshot } from '../../../../cli/src/features/serverFeaturesClient';
import { createAccountServerActionDeps } from '../../../../cli/src/api/accountServerActionDeps';
import { createCliActionExecutor } from '../../../../cli/src/session/actions/createCliActionExecutor';
import { projectExternalActionRequesterHttpAuthorization } from '../../../../cli/src/api/externalActionExecutionAuthorization';
import { projectRequesterAccountActionAuthorization } from '../../../../cli/src/daemon/sessionEncryption/requesterAccountActionProjection';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { openExternalActionRequestV2, projectExternalActionEncryptionBindingV2, sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { createDaemonApprovalExecutionAuthorizationPreparer } from '../../../../cli/src/daemon/externalActions/approvalExecutionAuthorization';
import { createInstalledAccountActionCustody, projectInstalledAccountEncryption } from '../../../../cli/src/daemon/externalActions/installedAccountEncryption';
import { verifyExternalActionExecutionAuthorizationCurrent } from '../../../../cli/src/api/externalActionExecutionAuthorization';
import { createDaemonApprovalExecutionOriginCurrentness } from '../../../../cli/src/daemon/externalActions/daemonExternalActionTargetResolver';
import { auth } from '@/app/auth/auth';
import { teamResourceGrantFixture } from '@/testkit/resourceGrant.testkit';
import { createCliActionExecutorFromCredentials } from '../../../../cli/src/session/actions/createCliActionExecutorFromCredentials';
import { createCredentialedAccountArtifactStore } from '../../../../cli/src/api/artifacts/accountArtifactStore';
import { readItemShareAdmissionsIfReadable } from '../../../../cli/src/api/client/readShareRecord';
import { decryptWithDataKey } from '../../../../cli/src/api/encryption';
import { openResourceDataKey } from '../../../../cli/src/api/encryption/resourceDataKey';
import { createCliApprovalsArtifactStore } from '../../../../cli/src/session/actions/approvals/artifactStore';
import { runWithServerHttpBaseUrl } from '../../../../cli/src/api/client/serverHttpBaseUrl';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { registerExternalActionRoutes } from '@/app/api/routes/actions/registerExternalActionRoutes';
import { registerAutomationActionIndexRoutes } from '@/app/api/routes/automations/registerAutomationActionIndexRoutes';
import { registerDeploymentRoutes } from '@/app/api/routes/deployments/deploymentRoutes';
import { projectSourceRoutes } from '@/app/api/routes/projects/projectSourceRoutes';
import { kvRoutes } from '@/app/api/routes/kv/kvRoutes';
import { featuresRoutes } from '@/app/api/routes/features/featuresRoutes';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { createSignedAccountContentBinding, enrollE2eeFixtureAccount } from '@/testkit/accountEncryption';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { repository } from './hostedDeploymentTargetRead.testFixture';

const installationBoundary = vi.hoisted(() => ({ current: null as null | { version: 1; installationId: string; createdAt: number; publicKey: string; privateKey: string } }));
vi.mock('../../../../cli/src/daemon/identity/store', async importOriginal => ({
    ...await importOriginal<typeof import('../../../../cli/src/daemon/identity/store')>(),
    readInstallationIdentityIfExistsSync: () => installationBoundary.current,
}));

const serverId = `srv_${'e'.repeat(32)}`;
const key = 'welcome-copy';
const draft = (title: string): DeploymentVersionDraftV1 => ({
    title, sentence: `${title} is only for the editor`, choices: [{ id: 'plain', name: `${title} choice`, sentence: null }],
});

describe('Prepare deployment wording', () => {
    let sqlite: LightSqliteHarness;
    beforeAll(async () => {
        sqlite = await createLightSqliteHarness({ tempDirPrefix: 'deployment-version-draft-save-', initAuth: true, initEncrypt: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: serverId, HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', AUTH_REQUIRED_LOGIN_PROVIDERS: '' } });
    }, 180_000);
    afterAll(async () => { if (sqlite) await sqlite.close(); });

    it.each([
        { mode: 'e2ee', unreadable: false },
        { mode: 'plain', unreadable: false },
        { mode: 'e2ee', unreadable: true },
    ] as const)('registers confirmed visitor versions with $mode and unreadable=$unreadable', async ({ mode, unreadable }) => {
        const secret = tweetnacl.randomBytes(32);
        const { secretKey: machineKey, publicKey } = tweetnacl.box.keyPair();
        const account = await db.account.create({ data: { encryptionMode: mode,
            ...(mode === 'e2ee' ? createSignedAccountContentBinding(publicKey, tweetnacl.sign.keyPair.fromSeed(secret)) : {}),
        } });
        if (mode === 'e2ee') await enrollE2eeFixtureAccount(account.id, secret);
        const owner = { kind: 'account', accountId: account.id } as const;
        const source = await inTx(tx => createProjectSourceInTx(tx, account.id, {
            serverId, owner, requestKey: randomUUID(), name: 'Visitor project', audience: [], repository,
        }));
        if (!source.ok) throw new Error('Expected a Project Source');
        const token = await createAccountTokenForTests(account.id, { kind: 'account', authority: 'present_user' });
        const encryption = mode === 'e2ee'
            ? { type: 'dataKey' as const, machineKey, publicKey, contentRoot: deriveAccountContentRootV2(secret) } : null;
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        let unavailableArtifactId: string | undefined;
        const publications: unknown[] = [];
        app.addHook('preHandler', async (request, reply) => {
            if (request.method === 'GET' && request.url.split('?')[0] === `/v1/artifacts/${unavailableArtifactId}`) {
                return reply.code(404).send({ error: 'not_found' });
            }
            if (request.method === 'POST' && request.url.includes('/versions/save')) publications.push(request.body);
        });
        registerAccountEncryptionRoutes(app);
        artifactsRoutes(app);
        registerDeploymentRoutes(app);
        featuresRoutes(app);
        const serverHttpBaseUrl = await app.listen({ host: '127.0.0.1', port: 0 });
        try {
            await runWithServerHttpBaseUrl(serverHttpBaseUrl, async () => {
                const credentials = { token, encryption };
                const cli = createCliActionExecutorFromCredentials({
                    credentials, serverId, serverIdentityId: serverId, serverApiUrl: serverHttpBaseUrl,
                    pluginActionExecutionOwner: 'current_process',
                });
                const artifacts = createCredentialedAccountArtifactStore(credentials, { serverIdentityId: serverId });
                const content = await artifacts.create({
                    owner, header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Visitor environment' }, body: '{}',
                });
                const environment = await db.deploymentEnvironment.create({ data: {
                    projectSourceId: source.source.id, createdByAccountId: account.id, protection: 'nonProduction',
                    purpose: 'standard', deployerMode: 'managers', contentArtifactId: content.artifactId,
                    contentHeaderVersion: content.revision.headerVersion, contentBodyVersion: content.revision.bodyVersion,
                } });
                const scope = { serverId, environmentId: environment.id, key };
                const context = { surface: 'cli', authority: 'present_user', bypassApprovals: true, runtimeAccountId: account.id } as const;
                const original = 'original';
                const startingDraft = DeploymentVersionDraftV1Schema.parse({
                    ...draft('Private flag'),
                    links: { session: { id: 'existing-session', title: 'Existing session' } },
                    choices: [{ id: 'owned', name: 'Person’s name', sentence: 'Person’s sentence' }],
                    pageEditor: { pageAddress: 'https://example.test/welcome', where: 'thisPage', versions: [{ id: 'a', entries: [{
                        id: 'existing-entry', by: { kind: 'person' }, hidden: false, device: 'both',
                        partKind: null, partName: null, payload: { kind: 'css', text: 'h1 { color: rebeccapurple; }' },
                    }] }] },
                });
                const initial = await cli.execute(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, {
                    ...scope, expectedRevision: null, draft: startingDraft,
                    serving: { versions: [{ id: original, value: { kind: 'text', text: 'Welcome' } }],
                        originalVersionId: original, rules: [{ id: original, versionId: original, kind: 'everyone', off: false }],
                        allowedOrigins: [] },
                }, context);
                expect(initial, JSON.stringify(initial)).toMatchObject({ ok: true, result: { revision: 1 } });
                const read = async () => {
                    const listed = await cli.execute(DEPLOYMENT_VERSION_LIST_ACTION_ID_V1,
                        { serverId, projectSourceId: source.source.id }, context);
                    if (!listed.ok) throw new Error(JSON.stringify(listed));
                    const row = DeploymentVersionListResultV1Schema.parse(listed.result).items.find(item =>
                        item.environmentId === scope.environmentId && item.mayChange && item.key === scope.key);
                    if (!row?.mayChange || !row.content) throw new Error('Expected the saved draft');
                    return { ...row, content: row.content };
                };
                const before = await read();
                if (unreadable) unavailableArtifactId = before.content.artifactId;
                const loop = visitorExperimentRoundsV1()[1];
                const group = loop?.kind === 'loop' ? loop.body[0] : undefined;
                if (group?.kind !== 'group') throw new Error('Expected the visitor round');
                const action = (id: string) => {
                    const block = group.body.find(leaf => leaf.id === id);
                    if (block?.kind !== 'action') throw new Error(`Missing Action ${id}`);
                    const { onlyWhen: _onlyWhen, ...leaf } = block;
                    return leaf;
                };
                const register = group.body.find(leaf => leaf.kind === 'action' && leaf.actionId === DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1);
                if (register?.kind !== 'action') throw new Error('Missing registration Action');
                const list = action('visitor-list');
                const save = action('visitor-save');
                const previews = action('visitor-site-previews');
                const address = { kind: 'visitors', ...scope };
                const { previous: _previous, expectedRevision: _expectedRevision, ...saveInput } = save.input;
                const registrationInput = { ...register.input,
                    serverId: literal(serverId), environmentId: literal(environment.id), key: literal(key) };
                const registration = { ...register, input: registrationInput };
                const choices = [
                    { versionId: 'owned', name: 'Generated replacement' },
                    { versionId: 'new', name: 'A generated name' },
                    { versionId: 'broken', name: 'Broken preview' },
                ];
                const store = createInMemoryWorkflowCoordinatorStore();
                const coordinator = createTestWorkflowCoordinator({
                    store,
                    resolveWorkspace: async () => ({ ok: true, workspace: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } }),
                    executeStep: async () => { throw new Error('No external Agent step in this test'); },
                    action: {
                        executor: cli,
                        buildContext: async args => ({ ...buildWorkflowActionContext(args), ...context }),
                        observeRun: async () => { throw new Error('No external Run in this test'); },
                    },
                });
                await coordinator.run({
                    runId: randomUUID(), inputs: {}, executionTarget: { kind: 'session' }, hasApprovedOperation: false,
                    authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' },
                    definition: { version: 1, inputs: [], defaults: {}, blocks: [
                        { ...list, input: { ...list.input, serverId: literal(serverId), projectSourceId: literal(source.source.id) } },
                        { ...previews, input: { ...previews.input,
                            planned: literal(choices.map(({ versionId }) => ({ id: versionId, branch: `variant-${versionId}`, share: 10 }))),
                            previews: literal(choices.map(({ versionId }) => ({ versionId, available: versionId !== 'broken' }))),
                            priorIdeas: literal(choices), baselineShare: literal(70), fallback: literal(true),
                        } },
                        { ...save, input: { ...saveInput, address: literal(address) } },
                        registration,
                    ] },
                });
                const registered = store.list().find(row => row.blockId === registration.id);
                expect(registered?.result, JSON.stringify(store.list().map(row => [row.blockId, row.lifecycle, row.reason, row.result])))
                    .toMatchObject({ revision: 2 });
                unavailableArtifactId = undefined;
                const saved = await read();
                expect(saved.revision).toBe(2);
                expect(saved.serving?.versions.map(v => v.id)).toEqual([original, 'owned', 'new']);
                expect(JSON.stringify(saved.serving)).not.toContain('A generated name');
                expect(publications).toHaveLength(2);
                if (mode === 'e2ee') expect(JSON.stringify(publications[1])).not.toContain('A generated name');
                if (unreadable) expect(saved.content).toEqual(before.content);
                const opened = await artifacts.read(saved.content.artifactId, { expectedOwner: owner, prepareRecipients: false });
                expect(opened?.body && JSON.parse(opened.body)).toEqual(unreadable ? startingDraft : {
                    ...startingDraft, choices: [...startingDraft.choices, { id: 'new', name: 'A generated name', sentence: null }],
                });
            });
        } finally {
            await app.close();
        }
    }, 60_000);

    it.each([
        { mode: 'e2ee', guest: false, teamScope: false }, { mode: 'e2ee', guest: true, teamScope: false },
        { mode: 'plain', guest: true, teamScope: false }, { mode: 'e2ee', guest: true, teamScope: true },
        { mode: 'plain', guest: true, teamScope: true },
    ] as const)('uses $mode with guest=$guest and team=$teamScope through the Home', async ({ mode, guest, teamScope }) => {
        const secret = tweetnacl.randomBytes(32);
        const { secretKey: machineKey, publicKey } = tweetnacl.box.keyPair();
        const account = await db.account.create({ data: { encryptionMode: mode,
            ...(mode === 'e2ee' ? createSignedAccountContentBinding(publicKey, tweetnacl.sign.keyPair.fromSeed(secret)) : {}),
        } });
        if (mode === 'e2ee') await enrollE2eeFixtureAccount(account.id, secret);
        const owner = { kind: 'account', accountId: account.id } as const;
        const source = await inTx(tx => createProjectSourceInTx(tx, account.id, {
            serverId, owner, requestKey: randomUUID(), name: 'Welcome project', audience: [], repository,
        }));
        if (!source.ok) throw new Error('Expected a Project Source');
        const token = await createAccountTokenForTests(account.id, { kind: 'account', authority: 'present_user' });
        const agentToken = await createAccountTokenForTests(account.id, { kind: 'terminal', authority: 'account_automation' });
        const encryption = mode === 'e2ee'
            ? { type: 'dataKey' as const, machineKey, publicKey, contentRoot: deriveAccountContentRootV2(secret) } : null;
        const installed = guest ? await db.account.create({ data: { encryptionMode: 'plain' } }) : account;
        const signing = tweetnacl.sign.keyPair();
        const machine = await db.machine.create({ data: { accountId: installed.id, id: randomUUID(),
            metadata: guest || mode === 'plain' ? encodePlainMachineStoredContent({ host: 'Session host', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/host', happyHomeDir: '/home/host/.happier' }) : 'opaque',
            ...(guest || mode === 'plain' ? { dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64') } : {}),
            active: true, lastActiveAt: new Date(), installationXWingPublicKey: installationXWingPublicKeyFixture(signing.publicKey),
            installationId: randomUUID(), installationPublicKey: new Uint8Array(signing.publicKey),
        } });
        const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(),
            metadata: '{}', encryptionMode: mode } });
        if (guest) {
            const team = await db.team.create({ data: { name: 'Session host' } });
            await db.teamMembership.createMany({ data: [
                { teamId: team.id, accountId: installed.id, role: 'owner' },
                { teamId: team.id, accountId: account.id, role: 'member' },
            ] });
            await db.machineGrant.create({ data: { ...teamResourceGrantFixture({ teamId: team.id, accessLevel: 'view',
                createdByAccountId: installed.id }), machineId: machine.id } });
        }
        await db.accessKey.create({ data: { accountId: account.id, machineId: machine.id, sessionId: session.id, data: 'session' } });
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        app.decorate('resolveCurrentSessionMachine', async (input: { sessionId: string }) => input.sessionId === session.id ? machine.id : null);
        const requests: { path: string; body: unknown }[] = [];
        const statuses: [string, number][] = [];
        app.addHook('onResponse', async (request, reply) => { statuses.push([request.url, reply.statusCode]); });
        app.addHook('preHandler', async request => { requests.push({ path: request.url, body: request.body }); });
        registerAccountEncryptionRoutes(app);
        artifactsRoutes(app);
        registerDeploymentRoutes(app);
        projectSourceRoutes(app);
        kvRoutes(app);
        registerAutomationActionIndexRoutes(app);
        registerExternalActionRoutes(app, { dispatch: async () => ({ kind: 'placement_error', code: 'target_unavailable' }) });
        featuresRoutes(app);
        const serverHttpBaseUrl = await app.listen({ host: '127.0.0.1', port: 0 });
        try {
            await runWithServerHttpBaseUrl(serverHttpBaseUrl, async () => {
                const settings = ActionsSettingsV1Schema.parse({ v: 1, actions: {
                    [DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1]: { approvalRequiredSurfaces: ['cli', 'agent'] },
                } });
                const settingsProvider = { getActionsSettings: () => settings,
                    getAccountSettings: () => accountSettingsParse({ actionsSettingsV1: settings }) };
                const localExecutor = (credentials: { token: string; encryption: typeof encryption }, sessionId = '',
                    opts: Partial<Parameters<typeof createCliActionExecutor>[0]> = {}) =>
                    createCliActionExecutor({ token: credentials.token, credentials, sessionId, mode: 'plain', ctx: null,
                        serverId, serverIdentityId: serverId, serverHttpBaseUrl, actionsSettingsProvider: settingsProvider,
                        accountServerActionDeps: createAccountServerActionDeps({ token: credentials.token, credentials,
                            serverId, serverIdentityId: serverId, serverHttpBaseUrl }),
                        ...(sessionId && machine?.installationId ? { externalActionMachineRequestPrivateKey: signing.secretKey,
                            externalActionMachineInstallationId: machine.installationId } : {}),
                        isApprovalExecutionOriginCurrent: createHostApprovalOriginCurrentness({ credentials, serverId,
                            serverApiUrl: serverHttpBaseUrl,
                            resolveServerFeaturesSnapshot: () => fetchServerFeaturesSnapshot({ serverUrl: serverHttpBaseUrl, token: credentials.token }),
                        }),
                        ...opts,
                    });
                const makeExecutor = (bearer: string) => createCliActionExecutorFromCredentials({
                    credentials: { token: bearer, encryption }, serverId, serverIdentityId: serverId, serverApiUrl: serverHttpBaseUrl,
                    pluginActionExecutionOwner: 'current_process', actionsSettingsProvider: settingsProvider,
                });
                const cli = makeExecutor(token);
                const agent = makeExecutor(agentToken);
                const artifacts = createCredentialedAccountArtifactStore({ token, encryption }, { serverIdentityId: serverId });
                const agentArtifacts = createCredentialedAccountArtifactStore({ token: agentToken, encryption }, { serverIdentityId: serverId });
                const { artifactId: environmentArtifactId, revision: environmentContent } = await artifacts.create({
                    owner, header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Welcome environment' }, body: '{}',
                });
                const environment = await db.deploymentEnvironment.create({ data: {
                    projectSourceId: source.source.id, createdByAccountId: account.id, protection: 'nonProduction',
                    purpose: 'standard', deployerMode: 'managers', contentArtifactId: environmentArtifactId,
                    contentHeaderVersion: environmentContent.headerVersion, contentBodyVersion: environmentContent.bodyVersion,
                } });
                const scope = { serverId, environmentId: environment.id, key };
                const cliContext = { surface: 'cli', authority: 'present_user', bypassApprovals: true, runtimeAccountId: account.id } as const;
                const agentContext = { ...cliContext, surface: 'agent', authority: 'account_automation' } as const;
                const first = draft('Private first welcome');
                const serving = {
                    versions: [{ id: 'public-original', value: { kind: 'text', text: 'Public welcome' } }],
                    originalVersionId: 'public-original', rules: [], allowedOrigins: [],
                } satisfies Omit<DeploymentVersionServingV1, 'test'>;
                const requestsBeforeInlineSave = requests.length;
                const initial = await cli.execute(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, {
                    ...scope, expectedRevision: null, serving, draft: first,
                }, cliContext);
                expect(initial, JSON.stringify(initial)).toMatchObject({ ok: true, result: { revision: 1 } });
                expect(requests.slice(requestsBeforeInlineSave).filter(({ path }) => path === '/v1/account/encryption')).toHaveLength(1);

                const team = await db.team.create({ data: { name: 'Team project' } });
                const readerSecret = tweetnacl.randomBytes(32);
                const readerKey = tweetnacl.box.keyPair();
                const teamReader = await db.account.create({ data: { encryptionMode: mode,
                    ...(mode === 'e2ee' ? createSignedAccountContentBinding(readerKey.publicKey, tweetnacl.sign.keyPair.fromSeed(readerSecret)) : {}),
                } });
                if (mode === 'e2ee') await enrollE2eeFixtureAccount(teamReader.id, readerSecret);
                await db.teamMembership.createMany({ data: [
                    { teamId: team.id, accountId: teamReader.id, role: 'owner' },
                    { teamId: team.id, accountId: account.id, role: 'member' },
                ] });
                const teamSource = await inTx(tx => createProjectSourceInTx(tx, teamReader.id, {
                    serverId, owner: { kind: 'team', teamId: team.id }, requestKey: randomUUID(), name: 'Team project', audience: [], repository,
                }));
                if (!teamSource.ok) throw new Error('Expected a Team Project Source');
                const teamEnvironment = await db.deploymentEnvironment.create({ data: {
                    projectSourceId: teamSource.source.id, createdByAccountId: teamReader.id, protection: 'nonProduction',
                    purpose: 'standard', deployerMode: 'members', contentArtifactId: environmentArtifactId,
                    contentHeaderVersion: environmentContent.headerVersion, contentBodyVersion: environmentContent.bodyVersion,
                } });
                const readerToken = await createAccountTokenForTests(teamReader.id, { kind: 'account', authority: 'present_user' });
                const readerEncryption = mode === 'e2ee' ? { type: 'dataKey' as const, machineKey: readerKey.secretKey,
                    publicKey: readerKey.publicKey, contentRoot: deriveAccountContentRootV2(readerSecret) } : null;
                const readerArtifacts = createCredentialedAccountArtifactStore({ token: readerToken, encryption: readerEncryption },
                    { serverIdentityId: serverId });
                const readAsTeamOwner = (artifactId: string) => app.inject({ method: 'GET', url: `/v1/artifacts/${artifactId}`,
                    headers: { authorization: `Bearer ${readerToken}` } });

                {
                    if (!machine.installationId) throw new Error('Missing Session installation');
                    const target = { kind: 'machine' as const, machineId: machine.id };
                    const sessionKey = 'session-copy';
                    const selected = teamScope ? teamEnvironment : environment;
                    const stale = teamScope && mode === 'plain';
                    const input = { ...scope, environmentId: selected.id, key: sessionKey, expectedRevision: stale ? 7 : null,
                        serving, draft: draft('Session welcome') };
                    const installationId = machine.installationId;
                    const keys = projectInstalledAccountEncryption({ token, encryption });
                    const authorize = async <T extends { environmentId: string }>(
                        actionId: typeof DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1 | typeof DEPLOYMENT_VERSION_SET_AUDIENCE_ACTION_ID_V1,
                        input: T,
                    ) => {
                        const authentication = { kind: 'account', tokenEpoch: account.tokenEpoch } as const;
                        const requestId = randomUUID();
                        const envelope = keys ? sealExternalActionRequestV2({
                            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                            projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
                            binding: { serverIdentityId: serverId, accountId: account.id, authentication,
                                actionId: actionId, requestId, target },
                            material: keys.material, randomBytes: tweetnacl.randomBytes, input,
                        }) : { v: 1 as const, requestId, target, input };
                        const caller = { kind: 'session' as const, sessionId: session.id, starterDepth: 0, turnDepth: 0 };
                        const origin = { v: 1 as const, caller, sourceTurnId: 'draft-turn', callerPermissionMode: 'default' as const,
                            requestId: envelope.requestId };
                        const minted = await auth.mintExternalActionExecutionAuthorization({
                            serverIdentityId: serverId, accountId: account.id, authentication,
                            actionId: actionId, machineId: machine.id, target, requestId: envelope.requestId,
                            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                            sessionActionOrigin: origin, sessionActionSource: { machineId: machine.id, installationId },
                            ...(envelope.v === 2 && envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}),
                        }, { input, resolveCurrentSessionMachine: async () => machine.id });
                        expect(minted.binding).toMatchObject({ accountId: account.id, custodianAccountId: installed.id, environmentId: input.environmentId });
                        const requester = await projectRequesterAccountActionAuthorization({ authorization: minted, serverIdentityId: serverId,
                            bootstrap: { credentials: { token, encryption }, serverHttpBaseUrl, isCurrent: async () => true,
                                attribution: { serverId, accountId: account.id, machineId: machine.id, installationId },
                                getBoundSessionId: () => session.id,
                                readAccountSettings: async () => settingsProvider.getAccountSettings() },
                        });
                        if (!requester) throw new Error('Missing retained requester custody');
                        const signed = await projectExternalActionRequesterHttpAuthorization({ authorization: requester,
                            serverId, serverIdentityId: serverId, serverHttpBaseUrl, target, installationId, privateKey: signing.secretKey });
                        if (!signed?.requesterHttpProjection) throw new Error('Missing signed requester HTTP custody');
                        const invoke = (value: T) => localExecutor({ token, encryption }, session.id)
                            .execute(actionId, value, {
                                ...projectSessionActionOriginContextV1(origin), surface: 'agent', authority: 'account_automation',
                                actionCaller: caller, actionRequestId: envelope.requestId, runtimeAccountId: account.id,
                                defaultSessionMachineId: machine.id, approvalProfileId: null,
                                externalActionExecutionAuthorization: signed, externalActionTarget: target, originalActionEnvelope: envelope,
                            });
                        return { invoke, minted };
                    };
                    const { invoke, minted } = await authorize(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, input);
                    const another = await db.deploymentEnvironment.create({ data: { projectSourceId: source.source.id,
                        createdByAccountId: account.id, protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
                        contentArtifactId: environmentArtifactId, contentHeaderVersion: environmentContent.headerVersion,
                        contentBodyVersion: environmentContent.bodyVersion,
                    } });
                    const beforeSigned = await db.artifact.count();
                    await expect(invoke({ ...input, environmentId: another.id })).resolves.toMatchObject({ ok: false });
                    expect(await db.artifact.count()).toBe(beforeSigned);
                    const result = await invoke(input);
                    const candidate = createDeploymentEnvironmentContentArtifactIdV1({ ...minted.binding, environmentId: selected.id });
                    expect(result, JSON.stringify({ result, statuses })).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
                    if (!result.ok || !result.result || typeof result.result !== 'object'
                        || !('artifactId' in result.result) || typeof result.result.artifactId !== 'string')
                        throw new Error('Expected a Session Approval');
                    const approval = await createCliApprovalsArtifactStore({ credentials: { token, encryption },
                        serverId, serverIdentityId: serverId, serverHttpBaseUrl })
                        .approvalsGet({ artifactId: result.result.artifactId, serverId });
                    const revision = { artifactId: candidate, headerVersion: 1, bodyVersion: 1 };
                    expect(approval).toMatchObject({ actionArgs: { content: revision }, preview: { deploymentReview: revision } });
                    expect(JSON.stringify(approval)).not.toContain(input.draft.title);
                    if (approval?.v !== 2 || !approval.executionOriginV1.externalActionInputSignature)
                        throw new Error('Expected the signed replay input');
                    const { externalActionInputSignature } = approval.executionOriginV1;
                    expect(approval.executionOriginV1).not.toHaveProperty('originalActionEnvelope');
                    expect(verifyExternalActionApprovalInputV1({
                        authorizationToken: minted.token, actionId: DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1,
                        target, input: approval.actionArgs, signature: externalActionInputSignature,
                        publicKey: signing.publicKey,
                        ...(approval.requesterConfirmation ? { requesterConfirmation: approval.requesterConfirmation } : {}),
                    })).toBe(true);
                    expect(await db.artifact.count()).toBe(beforeSigned + 2);
                    const installedToken = await createAccountTokenForTests(installed.id, { kind: 'account', authority: 'present_user' });
                    const installedRead = await app.inject({ method: 'GET', url: `/v1/artifacts/${candidate}`,
                        headers: { authorization: `Bearer ${installedToken}` } });
                    expect(installedRead.statusCode).toBe(guest ? 404 : 200);
                    if (teamScope) expect((await readAsTeamOwner(candidate)).statusCode).toBe(404);
                    expect(await db.artifact.findUnique({ where: { id: candidate }, select: { accountId: true } }))
                        .toEqual({ accountId: account.id });
                    expect(await db.deploymentVersion.findUnique({ where: { environmentId_key: {
                        environmentId: selected.id, key: sessionKey,
                    } } })).toBeNull();

                    if (mode === 'e2ee' || teamScope) {
                        const proof = approval.executionOriginV1.proposalKeyEvidence;
                        if (guest) {
                            expect(proof).toBeUndefined();
                        } else {
                            if (!proof || !keys) throw new Error('Expected the installed Account proof of the prepared reference');
                            expect(openExternalActionRequestV2({ envelope: proof, material: keys.material,
                                binding: projectExternalActionEncryptionBindingV2(minted.binding),
                                projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
                            })?.input).toEqual({ requestEnvelopeDigest: minted.binding.requestEnvelopeDigest, environmentId: selected.id, content: revision });
                        }
                        installationBoundary.current = { version: 1, installationId, createdAt: 1,
                            publicKey: Buffer.from(signing.publicKey).toString('base64url'),
                            privateKey: Buffer.from(signing.secretKey).toString('base64url') };
                        const verify = (proof: Parameters<typeof verifyExternalActionExecutionAuthorizationCurrent>[0]) =>
                            verifyExternalActionExecutionAuthorizationCurrent({ ...proof, installationId,
                                privateKey: signing.secretKey, serverHttpBaseUrl });
                        const resolveCurrentMachineExecutionOriginContext = async () => ({ machineId: machine.id, serverIdentityId: serverId });
                        const prepare = createDaemonApprovalExecutionAuthorizationPreparer({
                            machineId: machine.id, serverId, serverBaseUrl: serverHttpBaseUrl, installedAccountId: installed.id,
                            receivingCustody: createInstalledAccountActionCustody({ token: installedToken, encryption: guest ? null : encryption }, installed.id),
                            resolveCurrentMachineExecutionOriginContext,
                            resolveEncryption: async () => keys ? { ...keys, serverIdentityId: serverId } : null,
                            prepareRequesterAccountContext: async ({ authorization }) => {
                                const retained = await projectRequesterAccountActionAuthorization({ authorization, serverIdentityId: serverId,
                                    bootstrap: { credentials: { token, encryption }, serverHttpBaseUrl, isCurrent: async () => true,
                                        attribution: { serverId, accountId: account.id, machineId: machine.id, installationId },
                                        getBoundSessionId: () => session.id, readAccountSettings: async () => settingsProvider.getAccountSettings() },
                                });
                                return retained ? { authorization: retained, executor: localExecutor({ token, encryption }, session.id),
                                    dispose: async () => {} } : null;
                            },
                            daemonWorkSignal: new AbortController().signal,
                        });
                        const current = createDaemonApprovalExecutionOriginCurrentness({
                            accountId: account.id, machineId: machine.id, serverId, resolveCurrentMachineExecutionOriginContext,
                            externalActionMachinePublicKey: signing.publicKey, isAccountCurrent: async () => true,
                            resolveCurrentPermissionMode: async () => 'default',
                            listAccountApiTokens: async () => ({ tokens: [] }), verifyExternalExecutionAuthorization: verify,
                            resolveTarget: async ({ target }) => target?.kind === 'machine' && target.machineId === machine.id ? target : null,
                        });
                        const deciding = localExecutor({ token, encryption }, session.id, {
                            prepareApprovalExecutionAuthorization: prepare, isApprovalExecutionOriginCurrent: current,
                        });
                        const countBeforeReplay = await db.artifact.count();
                        const beforeWrites = requests.filter(request => request.path.endsWith('/versions/save')).length;
                        const decision = await deciding.execute(APPROVAL_REQUEST_DECIDE_ACTION_ID_V1,
                            { artifactId: result.result.artifactId, decision: 'approve' },
                            { ...cliContext, surface: 'ui', actionCaller: { kind: 'host' }, defaultSessionMachineId: machine.id });
                        expect(decision, JSON.stringify({ decision, statuses })).toMatchObject({
                            ok: true, result: { status: stale ? 'failed' : 'executed', execution: stale
                                ? { ok: false, errorCode: 'deployment_conflict' } : { ok: true } },
                        });
                        expect(await db.artifact.count()).toBe(countBeforeReplay);
                        expect(requests.filter(request => request.path.endsWith('/versions/save')).slice(beforeWrites)
                            .map(request => request.body)).toEqual([expect.objectContaining({ key: sessionKey, content: revision })]);
                        const saved = await db.deploymentVersion.findUnique({ where: { environmentId_key: {
                            environmentId: selected.id, key: sessionKey,
                        } } });
                        if (stale) {
                            expect(saved).toBeNull();
                            expect((await readAsTeamOwner(candidate)).statusCode).toBe(404);
                        } else {
                            expect(saved).toMatchObject({ revision: 1, contentArtifactId: candidate });
                            expect(await artifacts.read(candidate, { expectedOwner: owner, prepareRecipients: false }))
                                .toMatchObject({ body: JSON.stringify(input.draft) });
                            if (teamScope) {
                                expect(await readerArtifacts.read(candidate, { prepareRecipients: false }))
                                    .toMatchObject({ body: JSON.stringify(input.draft) });
                                await db.teamMembership.updateMany({ where: { teamId: team.id, accountId: account.id },
                                    data: { status: 'suspended' } });
                                expect((await app.inject({ method: 'GET', url: `/v1/artifacts/${candidate}`,
                                    headers: { authorization: `Bearer ${token}` } })).statusCode).toBe(404);
                            }
                        }
                        if (guest && !teamScope) {
                            const production = await db.deploymentEnvironment.create({ data: {
                                projectSourceId: source.source.id, createdByAccountId: account.id, protection: 'production',
                                purpose: 'standard', deployerMode: 'managers', contentArtifactId: environmentArtifactId,
                                contentHeaderVersion: environmentContent.headerVersion, contentBodyVersion: environmentContent.bodyVersion,
                            } });
                            const location = { ...scope, environmentId: production.id, key: 'rollout-steps' };
                            const release = { id: 'release', value: { kind: 'text' as const, text: 'New welcome' } };
                            const original = { id: serving.originalVersionId, versionId: serving.originalVersionId, kind: 'everyone' as const, off: false };
                            const published = await cli.execute(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, { ...location,
                                expectedRevision: null, serving: { ...serving, versions: [...serving.versions, release], rules: [original] },
                            }, cliContext);
                            expect(published, JSON.stringify(published)).toMatchObject({ ok: true, result: { revision: 1 } });

                            const actionId = DEPLOYMENT_VERSION_SET_AUDIENCE_ACTION_ID_V1;
                            const rule = { id: 'rollout', versionId: release.id, kind: 'share' as const, off: false, percent: 50 };
                            const operands = { ...location, expectedRevision: 1, rules: [rule, original],
                                steps: { ruleId: rule.id, versionId: release.id, percents: [10, 50, 100] } };
                            const rollout = await authorize(actionId, operands);
                            expect(rollout.minted.binding).toMatchObject({
                                accountId: account.id, custodianAccountId: installed.id, environmentId: production.id,
                            });
                            const refused = bindHomeDomainActionHttpRequestV1(actionId, operands);
                            expect((await app.inject({ method: 'POST', url: refused.path, payload: refused.body as object,
                                headers: { authorization: `Bearer ${installedToken}` },
                            })).statusCode).toBe(403);
                            const pending = await rollout.invoke(operands);
                            expect(pending, JSON.stringify(pending)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
                            if (!pending.ok || !pending.result || typeof pending.result !== 'object'
                                || !('artifactId' in pending.result) || typeof pending.result.artifactId !== 'string')
                                throw new Error('Expected the rollout approval');
                            const artifactId = pending.result.artifactId;
                            const review = await createCliApprovalsArtifactStore({ credentials: { token, encryption },
                                serverId, serverIdentityId: serverId, serverHttpBaseUrl }).approvalsGet({ artifactId, serverId });
                            expect(review).toMatchObject({ actionId, actionArgs: operands });
                            expect(describeApprovalActionFields({ actionId, actionArgs: review?.actionArgs, preview: review?.preview }).rows)
                                .toEqual(expect.arrayContaining([
                                    expect.objectContaining({ path: 'rules' }), expect.objectContaining({ path: 'steps' }),
                                ]));
                            const where = { environmentId_key: { environmentId: production.id, key: location.key } };
                            expect(await db.deploymentVersion.findUniqueOrThrow({ where })).toMatchObject({ revision: 1, steps: null });
                            const replayed = await deciding.execute(APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, { artifactId, decision: 'approve' },
                                { ...cliContext, surface: 'ui', actionCaller: { kind: 'host' }, defaultSessionMachineId: machine.id });
                            expect(replayed, JSON.stringify({ replayed, statuses })).toMatchObject({
                                ok: true, result: { status: 'executed', execution: { ok: true } },
                            });
                            const listed = await cli.execute(DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, {
                                serverId, projectSourceId: source.source.id, includeSteps: true,
                            }, cliContext);
                            if (!listed.ok) throw new Error(listed.errorCode);
                            expect(DeploymentVersionListResultV1Schema.parse(listed.result).items).toEqual(expect.arrayContaining([
                                expect.objectContaining({ key: location.key, environmentId: production.id, revision: 2,
                                    serving: expect.objectContaining({ rules: [rule, original] }),
                                    steps: expect.objectContaining({ activeIndex: 1, restore: { kind: 'off' } }),
                                    latestPublication: expect.objectContaining({ accountId: account.id }),
                                }),
                            ]));
                        }
                        installationBoundary.current = null;
                    }
                }

                if (teamScope) return;

                const assertCurrent = async (revision: number, expected: DeploymentVersionDraftV1) => {
                    for (const [executor, context, store] of [[cli, cliContext, artifacts], [agent, agentContext, agentArtifacts]] as const) {
                        const listed = await executor.execute(DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, { serverId, projectSourceId: source.source.id }, context);
                        if (!listed.ok) throw new Error(`List failed: ${listed.errorCode}`);
                        const item = DeploymentVersionListResultV1Schema.parse(listed.result).items.find(row => row.environmentId === environment.id && row.key === key);
                        // The first save adds the rule that everybody still sees the original.
                        const everyone = { id: serving.originalVersionId, versionId: serving.originalVersionId, kind: 'everyone', off: false };
                        expect(item).toMatchObject({ revision, serving: { ...serving, rules: [everyone], test: null }, content: { artifactId: expect.any(String) } });
                        if (!item || !('content' in item) || !item.content) throw new Error('Expected the current draft reference');
                        const opened = await store.read(item.content.artifactId, { expectedOwner: owner, prepareRecipients: false });
                        const { artifactId, headerVersion, bodyVersion } = item.content;
                        expect(opened).toMatchObject({ artifactId, revision: { headerVersion, bodyVersion }, body: JSON.stringify(expected) });
                    }
                };
                const forApproval = draft('Private approval wording');
                const countBefore = await db.artifact.count({ where: { accountId: account.id } });
                const pending = await cli.execute(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, {
                    ...scope, expectedRevision: 1, draft: forApproval,
                }, { ...cliContext, bypassApprovals: false });
                expect(pending, JSON.stringify(pending)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
                if (!pending.ok || !pending.result || typeof pending.result !== 'object'
                    || !('artifactId' in pending.result) || typeof pending.result.artifactId !== 'string')
                    throw new Error('Expected an Approval');
                const approval = await createCliApprovalsArtifactStore({ credentials: { token, encryption }, serverId, serverIdentityId: serverId, serverHttpBaseUrl }).approvalsGet({ artifactId: pending.result.artifactId, serverId });
                const staged = { artifactId: expect.any(String), headerVersion: 1, bodyVersion: 1 };
                expect(approval).toMatchObject({ actionArgs: { content: staged }, preview: { deploymentReview: staged } });
                expect(JSON.stringify(approval)).not.toContain(forApproval.title);
                expect(await db.artifact.count({ where: { accountId: account.id } })).toBe(countBefore + 2);
                await assertCurrent(1, first);
                const acknowledged = await localExecutor({ token, encryption }).execute(APPROVAL_REQUEST_DECIDE_ACTION_ID_V1,
                    { artifactId: pending.result.artifactId, decision: 'approve' },
                    { ...cliContext, surface: 'ui', actionCaller: { kind: 'host' } });
                expect(acknowledged, JSON.stringify({ acknowledged, statuses })).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
                expect(await db.artifact.count({ where: { accountId: account.id } })).toBe(countBefore + 2);
                await assertCurrent(2, forApproval);
                const saveRequests = () => requests.filter(request => request.path === `/v1/deployments/environments/${environment.id}/versions/save`);
                if (mode === 'plain') {
                    expect(saveRequests().map(request => request.body)).toEqual([expect.objectContaining({ draft: first }), expect.objectContaining({ content: { artifactId: expect.any(String), headerVersion: 1, bodyVersion: 1 } })]);
                    return;
                }

                const second = draft('Private second welcome');
                await expect(agent.execute(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, { ...scope, expectedRevision: 2, draft: second }, agentContext))
                    .resolves.toMatchObject({ ok: true, result: { revision: 3 } });
                await assertCurrent(3, second);

                const appDraft = draft('Private App welcome');
                // The App's Save wire contract supplies the immutable version of an Account Artifact it sealed on the device.
                const { artifactId, revision } = await artifacts.create({
                    owner, header: nameArtifactProjectSourceV1({ environmentId: environment.id,
                        kind: DEPLOYMENT_VERSION_ARTIFACT_KIND_V1, title: appDraft.title ?? '' }, source.source.id, owner, account.id),
                    body: JSON.stringify(appDraft),
                });
                const save = bindHomeDomainActionHttpRequestV1(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, {
                    ...scope, expectedRevision: 3, content: { artifactId, ...revision },
                });
                const response = await app.inject({ method: 'POST', url: save.path, headers: { authorization: `Bearer ${token}` }, payload: save.body as object });
                expect(response.statusCode).toBe(200);
                await assertCurrent(4, appDraft);

                const stale = draft('Private stale welcome');
                await expect(agent.execute(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, { ...scope, expectedRevision: 2, draft: stale }, agentContext))
                    .resolves.toMatchObject({ ok: false, errorCode: 'deployment_conflict' });
                await assertCurrent(4, appDraft);
                expect(saveRequests()).toHaveLength(6);
                for (const { body } of saveRequests()) {
                    expect(body).toMatchObject({ content: { artifactId: expect.any(String) } });
                    expect(body).not.toHaveProperty('draft');
                }
                const row = await db.deploymentVersion.findUniqueOrThrow({ where: { environmentId_key: { environmentId: environment.id, key } } });
                const stored = await db.artifact.findMany({ where: { accountId: account.id }, select: { header: true, body: true } });
                const readable = [JSON.stringify(requests), JSON.stringify(row), ...stored.flatMap(artifact => [
                    Buffer.from(artifact.header).toString('utf8'), artifact.body ? Buffer.from(artifact.body).toString('utf8') : '',
                ])];
                for (const copy of [first, second, appDraft, stale]) {
                    for (const bytes of readable) expect(bytes).not.toContain(copy.title!);
                }
                if (guest) return;
                const pageTarget = { environmentId: environment.id, key: 'welcome-page' };
                const pageAddress = 'https://example.test/welcome';
                const entry = {
                    id: 'welcome-text', hidden: false, device: 'both', partKind: null, partName: null,
                    payload: { kind: 'css', text: 'h1 { color: rebeccapurple; }' },
                };
                const boundAgent = localExecutor({ token: agentToken, encryption }, session.id, {
                    getCurrentSessionMetadata: () => ({ flavor: 'codex' }),
                });
                const pageSaved = await boundAgent.execute(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, {
                    serverId, ...pageTarget, expectedRevision: null,
                    draft: { ...draft('Page welcome'), pageEditor: { pageAddress, where: 'thisPage',
                        versions: [{ id: 'a', entries: [entry] }] } },
                }, {
                    ...agentContext, actionCaller: { kind: 'session', sessionId: session.id, starterDepth: 0, turnDepth: 0 },
                    defaultSessionId: session.id, sessionInputSource: { sourceSessionId: session.id, sourceTurnId: 'draft-turn', via: 'action' },
                });
                expect(pageSaved, JSON.stringify(pageSaved)).toMatchObject({ ok: true, result: { revision: 1 } });
                const unused = async (): Promise<never> => { throw new Error('Reopening is read-only'); };
                const editor = createPageEditorRecordTransport(pageTarget, {
                    async read(target) {
                        const listed = await cli.execute(DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, { serverId, projectSourceId: source.source.id }, cliContext);
                        if (!listed.ok) return listed;
                        const row = DeploymentVersionListResultV1Schema.parse(listed.result).items.find(item =>
                            item.mayChange && item.environmentId === target.environmentId && item.key === target.key);
                        expect(row).toMatchObject({ serving: null, latestPublication: null });
                        return { ok: true, result: row?.mayChange ? { revision: row.revision, content: row.content,
                            latestPublication: row.latestPublication, audience: null } : null };
                    },
                    async openDraft(_environmentId, ref) {
                        const opened = await artifacts.read(ref.artifactId, { expectedOwner: owner, prepareRecipients: false });
                        if (!opened?.body || opened.revision.bodyVersion !== ref.bodyVersion || opened.revision.headerVersion !== ref.headerVersion)
                            return deploymentArtifactReadFailureV1('missing');
                        return { ok: true, title: 'Page welcome', content: DeploymentVersionDraftV1Schema.parse(JSON.parse(opened.body)) };
                    },
                    prepareDraft: unused, save: unused, turnOff: unused,
                });
                await expect(editor.reopen()).resolves.toMatchObject({
                    kind: 'ok', value: { revision: 1, publication: null, draft: { pageAddress, versions: [{
                        id: 'a', entries: [{ ...entry, by: { kind: 'agent', sessionId: session.id, turnId: 'draft-turn', agentId: 'codex' } }],
                    }] } },
                });

                const destination = await db.team.create({ data: { name: 'Destination Team' } });
                const destinationOwner = { kind: 'team', teamId: destination.id } as const;
                await db.teamMembership.createMany({ data: [
                    { teamId: destination.id, accountId: account.id, role: 'owner' },
                    { teamId: destination.id, accountId: teamReader.id, role: 'member' },
                ] });
                await db.machineGrant.create({ data: { ...teamResourceGrantFixture({ teamId: destination.id, accessLevel: 'admin',
                    createdByAccountId: account.id }), machineId: machine.id } });
                await db.deploymentEnvironment.updateMany({ where: { projectSourceId: source.source.id }, data: {
                    controllerMachineId: machine.id, deployerMode: 'members', referencedSavedSecretRevisions: [],
                } });
                const environmentGrant = await cli.execute(ARTIFACT_ACCESS_GRANTS_SET_ACTION_ID_V1, {
                    artifactId: environmentArtifactId, principal: destinationOwner, accessLevel: 'admin',
                }, cliContext);
                expect(environmentGrant, JSON.stringify(environmentGrant)).toMatchObject({ ok: true, result: { changed: true } });
                expect((await readAsTeamOwner(artifactId)).statusCode).toBe(404);
                const moved = await cli.execute(PROJECT_SOURCE_UPDATE_ACTION_ID_V1, {
                    serverId, sourceId: source.source.id, expectedRevision: source.source.revision, patch: { owner: destinationOwner },
                }, cliContext);
                expect(moved, JSON.stringify(moved)).toMatchObject({ ok: true, result: { ok: true, source: { owner: destinationOwner } } });
                const draftAsNewMember = await readerArtifacts.read(artifactId, { prepareRecipients: false });
                expect(draftAsNewMember?.revision).toEqual(revision);
                expect(draftAsNewMember && typeof draftAsNewMember.body === 'string' && JSON.parse(draftAsNewMember.body)).toEqual(appDraft);

                const laterSecret = tweetnacl.randomBytes(32);
                const laterKey = tweetnacl.box.keyPair();
                const later = await db.account.create({ data: {
                    encryptionMode: 'e2ee', ...createSignedAccountContentBinding(laterKey.publicKey, tweetnacl.sign.keyPair.fromSeed(laterSecret)),
                } });
                await db.teamMembership.create({ data: { teamId: destination.id, accountId: later.id, role: 'member' } });
                const laterToken = await createAccountTokenForTests(later.id, { kind: 'account', authority: 'present_user' });
                const draftPath = `/v1/artifacts/${artifactId}`;
                const beforeWake = await app.inject({ method: 'GET', url: draftPath, headers: { authorization: `Bearer ${laterToken}` } });
                expect(beforeWake.statusCode).toBe(409);
                expect(beforeWake.json()).toMatchObject({ reason: 'key_not_held' });
                await enrollE2eeFixtureAccount(later.id, laterSecret);
                const ownerCredentials = { token, encryption };
                const ownerRequest = async (method: 'GET' | 'POST', url: string, payload?: object) => {
                    const response = await app.inject({ method, url, payload, headers: {
                        authorization: `Bearer ${token}`,
                        'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION),
                    } });
                    expect(response.statusCode, response.body).toBe(200);
                    return response.json();
                };
                const bindings = artifactDataKeyOpeningPurposesV1(DEPLOYMENT_VERSION_ARTIFACT_KIND_V1)
                    .map(purpose => artifactDataKeyOpeningBindingV1(purpose, artifactId));
                const storedDraft = ArtifactHttpReadV1Schema.parse(await ownerRequest('GET', draftPath));
                let openedDataKey: Uint8Array | null = null;
                const ownerRecord = await readItemShareAdmissionsIfReadable({ credentials: ownerCredentials, serverBaseUrl: serverHttpBaseUrl }, 'artifact');
                expect(ownerRecord).not.toBeNull();
                let sawOwedDraft = false;
                await prepareOwedArtifactRecipientKeysV1({
                    homeId: serverId, randomBytes: tweetnacl.randomBytes, actor: { accountId: account.id },
                    readOwedPage: async cursor => {
                        const path = '/v1/artifacts/access/recipients/owed';
                        const page = ArtifactOwedRecipientCensusPageV1Schema.parse(await ownerRequest('GET',
                            cursor === null ? path : `${path}?cursor=${encodeURIComponent(cursor)}`));
                        const items = page.items.filter(item => item.artifactId === artifactId);
                        sawOwedDraft ||= items.some(item => item.recipients.some(recipient => recipient.recipientAccountId === later.id));
                        return { ...page, items };
                    },
                    openKeys: async census => {
                        const key = await openResourceDataKey({ credentials: ownerCredentials, mode: 'e2ee', bindings,
                            dataEncryptionKey: census.callerDataEncryptionKey ?? census.dataEncryptionKey });
                        if (!key.dataKey) return null;
                        openedDataKey = key.dataKey;
                        return { dataKey: key.dataKey, provenanceDataKey: null };
                    },
                    readAdmission: census => admitArtifactRecipientsV1(census, {
                        accountId: account.id,
                        readRecorded: async () => ownerRecord && (entry => ownerRecord(entry.artifactId)),
                        readOpenedItem: async () => {
                            const dataKey = openedDataKey;
                            if (!dataKey) return null;
                            const opened = openArtifactSealedHeaderV1(decryptWithDataKey(decodeBase64(storedDraft.header, 'base64'), dataKey), census.artifactId);
                            return opened && { ...opened, privateDetails: null };
                        },
                    }),
                    commit: async input => ArtifactRecipientKeyEnvelopeCommitResponseV1Schema.parse(
                        await ownerRequest('POST', `/v1/artifacts/${input.artifactId}/access/key-envelopes`, input)),
                });
                expect(sawOwedDraft).toBe(true);
                const laterArtifacts = createCredentialedAccountArtifactStore({ token: laterToken, encryption: {
                    type: 'dataKey', machineKey: laterKey.secretKey, publicKey: laterKey.publicKey, contentRoot: deriveAccountContentRootV2(laterSecret),
                } }, { serverIdentityId: serverId });
                const repaired = await laterArtifacts.read(artifactId, { prepareRecipients: false });
                expect(repaired?.revision).toEqual(revision);
                expect(repaired && typeof repaired.body === 'string' && JSON.parse(repaired.body)).toEqual(appDraft);
            });
        } finally {
            await app.close();
        }
    });
});
