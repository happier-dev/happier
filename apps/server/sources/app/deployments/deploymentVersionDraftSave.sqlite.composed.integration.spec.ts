import { installationXWingPublicKeyFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomUUID } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { APPROVAL_REQUEST_DECIDE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { computeExternalActionRequestEnvelopeDigestV1, projectSessionActionOriginContextV1 } from '@happier-dev/protocol/actions';
import { verifyExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { createDeploymentEnvironmentContentArtifactIdV1 } from '@happier-dev/protocol/deployments/deploymentCandidatePublicationV1';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { bindHomeDomainActionHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_VERSION_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { DeploymentVersionListResultV1Schema, type DeploymentVersionDraftV1, type DeploymentVersionServingV1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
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
import { createCliApprovalsArtifactStore } from '../../../../cli/src/session/actions/approvals/artifactStore';
import { runWithServerHttpBaseUrl } from '../../../../cli/src/api/client/serverHttpBaseUrl';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { registerExternalActionRoutes } from '@/app/api/routes/actions/registerExternalActionRoutes';
import { registerAutomationActionIndexRoutes } from '@/app/api/routes/automations/registerAutomationActionIndexRoutes';
import { registerDeploymentRoutes } from '@/app/api/routes/deployments/deploymentRoutes';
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

describe('Prepare personal deployment wording', () => {
    let sqlite: LightSqliteHarness;
    beforeAll(async () => {
        sqlite = await createLightSqliteHarness({ tempDirPrefix: 'deployment-version-draft-save-', initAuth: true, initEncrypt: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: serverId, HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', AUTH_REQUIRED_LOGIN_PROVIDERS: '' } });
    }, 180_000);
    afterAll(async () => { if (sqlite) await sqlite.close(); });

    it.each([
        { mode: 'e2ee', guest: false }, { mode: 'e2ee', guest: true }, { mode: 'plain', guest: true },
    ] as const)('uses $mode with guest=$guest and opens the current draft through the Home', async ({mode, guest}) => {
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
                await db.teamMembership.create({ data: { teamId: team.id, accountId: account.id, role: 'owner' } });
                const teamSource = await inTx(tx => createProjectSourceInTx(tx, account.id, {
                    serverId, owner: { kind: 'team', teamId: team.id }, requestKey: randomUUID(), name: 'Team project', audience: [], repository,
                }));
                if (!teamSource.ok) throw new Error('Expected a Team Project Source');
                const teamEnvironment = await db.deploymentEnvironment.create({ data: {
                    projectSourceId: teamSource.source.id, createdByAccountId: account.id, protection: 'nonProduction',
                    purpose: 'standard', deployerMode: 'managers', contentArtifactId: environmentArtifactId,
                    contentHeaderVersion: environmentContent.headerVersion, contentBodyVersion: environmentContent.bodyVersion,
                } });
                const beforeRefusal = await db.artifact.count();
                await expect(cli.execute(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, {
                    ...scope, environmentId: teamEnvironment.id, expectedRevision: null, serving, draft: draft('Team draft'),
                }, { ...cliContext, bypassApprovals: false })).resolves.toMatchObject({ ok: false, errorCode: 'deployment_access_denied' });
                expect(await db.artifact.count()).toBe(beforeRefusal);
                expect(await db.deploymentVersion.count({ where: { environmentId: teamEnvironment.id } })).toBe(0);

                {
                    if (!machine.installationId) throw new Error('Missing Session installation');
                    const target = { kind: 'machine' as const, machineId: machine.id };
                    const sessionKey = 'session-copy';
                    const input = { ...scope, key: sessionKey, expectedRevision: null, serving, draft: draft('Session welcome') };
                    const authentication = { kind: 'account', tokenEpoch: account.tokenEpoch } as const;
                    const requestId = randomUUID();
                    const keys = projectInstalledAccountEncryption({ token, encryption });
                    const envelope = keys ? sealExternalActionRequestV2({
                        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                        projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
                        binding: { serverIdentityId: serverId, accountId: account.id, authentication,
                            actionId: DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, requestId, target },
                        material: keys.material, randomBytes: tweetnacl.randomBytes, input,
                    }) : { v: 1 as const, requestId, target, input };
                    const caller = { kind: 'session' as const, sessionId: session.id, starterDepth: 0, turnDepth: 0 };
                    const origin = { v: 1 as const, caller, sourceTurnId: 'draft-turn', callerPermissionMode: 'default' as const,
                        requestId: envelope.requestId };
                    const installationId = machine.installationId;
                    const minted = await auth.mintExternalActionExecutionAuthorization({
                        serverIdentityId: serverId, accountId: account.id, authentication,
                        actionId: DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, machineId: machine.id, target, requestId: envelope.requestId,
                        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                        sessionActionOrigin: origin, sessionActionSource: { machineId: machine.id, installationId },
                        ...(envelope.v === 2 && envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}),
                    }, { input, resolveCurrentSessionMachine: async () => machine.id });
                    expect(minted.binding).toMatchObject({ accountId: account.id, custodianAccountId: installed.id, environmentId: environment.id });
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
                    const invoke = (value: typeof input) => localExecutor({ token, encryption }, session.id)
                        .execute(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, value, {
                            ...projectSessionActionOriginContextV1(origin), surface: 'agent', authority: 'account_automation',
                            actionCaller: caller, actionRequestId: envelope.requestId, runtimeAccountId: account.id,
                            defaultSessionMachineId: machine.id, approvalProfileId: null,
                            externalActionExecutionAuthorization: signed, externalActionTarget: target, originalActionEnvelope: envelope,
                        });
                    const another = await db.deploymentEnvironment.create({ data: { projectSourceId: source.source.id,
                        createdByAccountId: account.id, protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
                        contentArtifactId: environmentArtifactId, contentHeaderVersion: environmentContent.headerVersion,
                        contentBodyVersion: environmentContent.bodyVersion,
                    } });
                    const beforeSigned = await db.artifact.count();
                    await expect(invoke({ ...input, environmentId: another.id })).resolves.toMatchObject({ ok: false });
                    expect(await db.artifact.count()).toBe(beforeSigned);
                    const result = await invoke(input);
                    const candidate = createDeploymentEnvironmentContentArtifactIdV1({ ...minted.binding, environmentId: environment.id });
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
                    expect(await db.artifact.findUnique({ where: { id: candidate }, select: { accountId: true } }))
                        .toEqual({ accountId: account.id });
                    expect(await db.deploymentVersion.findUnique({ where: { environmentId_key: {
                        environmentId: environment.id, key: sessionKey,
                    } } })).toBeNull();

                    if (mode === 'e2ee') {
                        const proof = approval.executionOriginV1.proposalKeyEvidence;
                        if (guest) {
                            expect(proof).toBeUndefined();
                        } else {
                            if (!proof || !keys) throw new Error('Expected the installed Account proof of the prepared reference');
                            expect(openExternalActionRequestV2({ envelope: proof, material: keys.material,
                                binding: projectExternalActionEncryptionBindingV2(minted.binding),
                                projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
                            })?.input).toEqual({ requestEnvelopeDigest: minted.binding.requestEnvelopeDigest, environmentId: environment.id, content: revision });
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
                            ok: true, result: { status: 'executed', execution: { ok: true } },
                        });
                        expect(await db.artifact.count()).toBe(countBeforeReplay);
                        expect(requests.filter(request => request.path.endsWith('/versions/save')).slice(beforeWrites)
                            .map(request => request.body)).toEqual([expect.objectContaining({ key: sessionKey, content: revision })]);
                        expect(await db.deploymentVersion.findUniqueOrThrow({ where: { environmentId_key: {
                            environmentId: environment.id, key: sessionKey,
                        } } })).toMatchObject({ revision: 1, contentArtifactId: candidate });
                        expect(await artifacts.read(candidate, { expectedOwner: owner, prepareRecipients: false }))
                            .toMatchObject({ body: JSON.stringify(input.draft) });
                        installationBoundary.current = null;
                    }
                }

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
                const saveRequests = () => requests.filter(request => request.path.endsWith('/versions/save'));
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
                    owner, header: { environmentId: environment.id, kind: DEPLOYMENT_VERSION_ARTIFACT_KIND_V1, title: appDraft.title ?? '' },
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
            });
        } finally {
            await app.close();
        }
    });
});
