import { randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { expect, vi } from 'vitest';
import nacl from 'tweetnacl';

import { DeploymentEnvironmentCreateResultV1Schema } from '@happier-dev/protocol';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { HOSTED_DEPLOYMENT_SAVED_SECRET_CONSENT_V1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { DEPLOYMENT_TARGET_LINK_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import type { ProjectSourceV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { createDeploymentReadControllerV1 } from '@happier-dev/deployments';
import { auth } from '@/app/auth/auth';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { startDeploymentWorker } from '@/app/workers/deploymentWorker';
import { readHostedDeploymentReceipt } from './deploymentHostedOperation';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createSignedAccountContentBinding, enrollE2eeFixtureAccount } from '@/testkit/accountEncryption';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '../../../../ui/sources/dev/testkit/harness/homeGovernanceHarness';
import { configureConnectedServerSocketBoundary, restoreServerAccountForTest } from '../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness';
import type { AuthCredentials } from '../../../../ui/sources/auth/storage/tokenStorage';

export async function runTeamSavedKeyDeploymentJourney(input: Readonly<{
    mode: 'plain' | 'e2ee';
    laterMember: boolean;
    homeId: string;
    brokerId: string;
    proofLifetimeMs: number;
    wrappingKey: { keyId: string; publicKey: string };
    brokerOrigin: string;
    provider: { mock: { calls: Parameters<typeof fetch>[] } };
    home: Pick<FastifyInstance, 'inject'>;
    owner: { accountId: string; credentials: AuthCredentials };
    repository: ProjectSourceV1['repository'];
    credential: { resourceId: string; resourceRevision: number };
    renameKey: () => Promise<void>;
    pluginId: string;
    sha: string;
}>) {
    const { owner, homeId, home, credential, pluginId, sha } = input;
    const homeOrigin = 'https://deployment-home.test';
    const memberSecret = randomBytes(32);
    const memberContentKey = nacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(memberSecret));
    const member = await db.account.create({ data: {
        encryptionMode: 'e2ee',
        ...createSignedAccountContentBinding(memberContentKey.publicKey, nacl.sign.keyPair.fromSeed(memberSecret)),
    } });
    await enrollE2eeFixtureAccount(member.id, memberSecret);
    const memberToken = await inTx(tx => auth.createKeyChallengeTokenInTx(tx, member.id, undefined, {
        kind: 'account', authority: 'present_user', signIn: 'new',
    }));
    const recipient = { accountId: member.id, credentials: { token: memberToken, secret: encodeBase64(memberSecret, 'base64url') } };
    const team = await db.team.create({ data: { name: 'Deployment key recipients' } });
    await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.accountId, role: 'owner' } });
    const join = () => db.teamMembership.create({ data: { teamId: team.id, accountId: member.id, role: 'member' } });
    if (!input.laterMember) await join();

    const project = await inTx(tx => createProjectSourceInTx(tx, owner.accountId, {
        serverId: homeId, requestKey: randomUUID(), name: 'Team deployment project',
        owner: { kind: 'team', teamId: team.id }, audience: [], repository: input.repository,
    }));
    if (!project.ok) throw new Error(project.error);
    const send = (method: 'GET' | 'POST', url: string, token: string, payload?: object) => home.inject({
        method, url, headers: { authorization: `Bearer ${token}` }, payload,
    });
    const env = DeploymentEnvironmentCreateResultV1Schema.parse((await send('POST', '/v1/deployments/environments', owner.credentials.token, {
        serverId: homeId, projectSourceId: project.source.id, requestKey: randomUUID(), controllerMachineId: null,
        name: 'Team runtime', purpose: 'standard', protection: 'nonProduction', deployerMode: 'members',
        definition: { from: 'repository', ref: 'main' },
    })).json());
    if (!env.ok) throw new Error(env.error);
    const environmentId = env.environmentId;
    const homes = createHomeGovernanceHarness();
    installHomeGovernanceBoundaries(homes);
    const [accountModule, config, appActions, appUiActions, presentation, readTransport, catalog, teams, offer, editor, React, testkit] =
        await Promise.all([
            import('../../../../ui/sources/sync/ops/actions/actionAccountContext'),
            import('../../../../ui/sources/sync/runtime/appConfig'),
            import('../../../../ui/sources/sync/api/deployments/deploymentActions'),
            import('../../../../ui/sources/components/projects/deployments/deploymentActions'),
            import('../../../../ui/sources/components/projects/deployments/deploymentPresentation'),
            import('../../../../ui/sources/components/projects/deployments/deploymentReadTransport'),
            import('../../../../ui/sources/sync/api/account/apiSavedSecretCatalog'),
            import('../../../../ui/sources/sync/ops/teams/teamCredentialOperations'),
            import('../../../../ui/sources/components/settings/teams/credentials/teamCredentialOfferSubmit'),
            import('../../../../ui/sources/components/settings/teams/credentials/TeamCredentialEditScreen'),
            import('react'),
            import('../../../../ui/sources/dev/testkit'),
        ]);
    const appConfig = vi.spyOn(config, 'loadAppConfig').mockReturnValue({ happierCloudBrokerPin: {
        v: 1, homeOrigin, homeId, brokerId: input.brokerId, proofLifetimeMs: input.proofLifetimeMs,
        wrappingKey: input.wrappingKey, callbackUrl: input.brokerOrigin + '/v1/broker/oauth/callback',
        appCallbackUrl: 'https://app.test/oauth/connected-account/callback',
    } });
    // Reproduce a Home left by the old first-save conflict at the permission write boundary.
    let conflictNextPreparation = false;
    const requestHome = async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const address = new URL(String(url));
        const method = (init?.method ?? 'GET') as 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
        if (conflictNextPreparation && method === 'PUT' && address.pathname.endsWith('/direct-material')) {
            conflictNextPreparation = false;
            return Response.json({ error: 'resource_changed' }, { status: 409 });
        }
        if (address.pathname !== ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1
            && !['/v1/deployments/', '/v1/account/saved-secrets/', '/v1/teams/', '/v2/teams/', '/v1/kv',
                '/v1/account/private-labels/', '/v1/broker/', '/v1/artifacts', '/v1/projects/'].some(prefix => address.pathname.startsWith(prefix))) {
            return homes.request(url, init);
        }
        const answer = await home.inject({
            method, url: address.pathname + address.search, headers: Object.fromEntries(new Headers(init?.headers)),
            payload: init?.body == null ? undefined : String(init.body),
        });
        return new Response(answer.statusCode === 304 ? null : answer.body, { status: answer.statusCode, headers: {
            ...(answer.headers.etag ? { etag: String(answer.headers.etag) } : {}),
        } });
    };
    type AppAccount = Awaited<ReturnType<typeof accountModule.captureLazyActionAccountContext>>;
    const inApp = async <T>(person: typeof owner, mode: 'plain' | 'e2ee', action: (account: AppAccount) => Promise<T>) => {
        const appServerId = await homes.addHome({
            name: 'Deployment Home', serverUrl: homeOrigin, serverIdentityId: homeId,
            accountId: person.accountId, credentials: person.credentials, accountEncryptionMode: mode,
            teamsEnabled: true, credentialResourcesEnabled: true,
        });
        const currentness = await send('GET', ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, person.credentials.token);
        expect(currentness.statusCode).toBe(200);
        homes.answer(appServerId, ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, { body: currentness.json() });
        const connection = await restoreServerAccountForTest({
            serverUrl: homeOrigin, serverIdentityId: homeId, accountId: person.accountId, credentials: person.credentials,
            configureSocket: configureConnectedServerSocketBoundary, request: requestHome,
        });
        try {
            const account = await accountModule.captureLazyActionAccountContext(connection.serverId);
            try { return await action(account); } finally { account.dispose(); }
        } finally { await connection.dispose(); }
    };
    const fromOwner = <T>(action: (account: AppAccount) => Promise<T>) => inApp(owner, input.mode, action);
    const uiContext = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } as const;
    const resourceId = randomUUID();
    let targetLinkId: string | undefined;
    const link = async (account: AppAccount, teamCredentialResourceId?: string) => {
        const choices = await catalog.readHostedWorkerSecretChoices(account.accountLifetime.scope, HOSTED_DEPLOYMENT_SAVED_SECRET_CONSENT_V1,
            undefined, team.id);
        const choice = choices.ok && choices.choices.find(row => row.resourceId === credential.resourceId);
        if (!choice) throw new Error('Expected the saved key choice');
        expect(choice.revision).toBe(credential.resourceRevision);
        expect(choice.teamCredentialResourceId).toBe(teamCredentialResourceId);
        const environment = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: environmentId } });
        const previous = targetLinkId && await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: targetLinkId } });
        const result = await appActions.createUiDeploymentActionDeps(account).deploymentAction!(DEPLOYMENT_TARGET_LINK_ACTION_ID_V1, {
            serverId: account.serverId, environmentId, expectedRevision: environment.revision,
            requestKey: randomUUID(), role: 'runtime', targetId: 'runtime', targetKind: 'vercel', machines: [],
            ...(previous ? { replacesLinkId: previous.id, expectedTargetLinkRevision: previous.revision } : {}),
            source: { kind: 'plugin', contribution: { pluginId, localId: 'runtime' } },
            hostedProvider: { t: 'plain', v: {
                sourceMethod: 'gitIntegration', credentialPrincipal: {
                    kind: 'account', accountId: owner.accountId,
                    purpose: { consumer: { pluginId, localId: 'targets-inspect-v1' }, purpose: 'deploy.manage' },
                    target: { kind: 'hosted', hostedCredential: {
                        resourceId: choice.resourceId, resourceRevision: choice.revision,
                        ...(choice.teamCredentialResourceId ? { teamCredentialResourceId: choice.teamCredentialResourceId } : {}),
                    } },
                },
                providerIdentity: { providerAccountId: 'team_exact', providerResourceId: 'prj_exact', providerEnvironment: 'production' },
                providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
                repositoryAccess: { status: 'ready', repository: { kind: 'github', deployment: 'https://github.com', repository: 'example/backend' } },
                preparedNative: { projectName: 'fixture', gitSource: { type: 'github', repoId: '123' } },
            } },
        }, uiContext);
        if (!('ok' in result) || !result.ok || !('targetLinkId' in result) || typeof result.targetLinkId !== 'string') {
            throw new Error(`Link failed: ${JSON.stringify(result)}`);
        }
        targetLinkId = result.targetLinkId;
    };
    const creates = () => input.provider.mock.calls.filter(([url, init]) =>
        new URL(String(url)).pathname === '/v13/deployments' && init?.method === 'POST').length;
    const deploy = (expected: 'succeeded' | 'access_removed' | 'share_again_required', total: number) => inApp(recipient, 'e2ee', async account => {
        const controller = createDeploymentReadControllerV1({
            scope: { serverId: homeId, accountId: member.id, projectSourceId: project.source.id },
            transport: readTransport.createDeploymentReadTransport(account.accountLifetime),
        });
        try {
            const page = controller.acquireEnvironment(environmentId, { mounted: true, visible: true, focused: true });
            await page.refresh();
            const selection = presentation.readHostedDeploymentTarget(page.getSnapshot().value, targetLinkId,
                { operation: 'vercel.deploy', commitSha: sha }, { source: project.source });
            if (!selection?.hostedReview) throw new Error('Expected the member’s linked deploy target');
            const actions = appUiActions.createDeploymentActions(account.accountLifetime, project.source.id);
            const result = await actions.deploy({ ...selection, environmentId, commitSha: sha }, { confirmed: true })
                .catch((error: { code?: string }) => ({ ok: false as const, error: error.code }));
            if (expected !== 'succeeded') {
                expect(result.ok ? 'admitted' : result.error).toBe(expected);
                expect(creates()).toBe(total);
                return;
            }
            if (!result.ok || !('deploymentId' in result)) throw new Error(`Deploy failed: ${JSON.stringify(result)}`);
            const worker = startDeploymentWorker();
            try { await worker.settled(); } finally { await worker.stop(); }
            const receipt = await send('GET', `/v1/deployments/receipts/${result.deploymentId}?serverId=${homeId}`, memberToken);
            expect(receipt.statusCode).toBe(200);
            const { state, acceptedHostedOperation } = await db.deployment.findUniqueOrThrow({ where: { id: result.deploymentId } });
            const outcome = readHostedDeploymentReceipt(acceptedHostedOperation)?.outcome;
            const error = outcome && 'error' in outcome ? outcome.error : undefined;
            expect({ state, error, creates: creates() }).toEqual({ state: 'succeeded', error: undefined, creates: total });
            expect(receipt.json()).toMatchObject({ deployment: { state: 'succeeded' } });
            expect(creates()).toBe(total);
        } finally { controller.retire(); }
    });
    const row = () => db.teamCredentialResource.findUniqueOrThrow({ where: { id: resourceId } });
    const expectAvailable = (account: AppAccount) => vi.waitFor(async () => {
        const detail = await teams.getTeamCredentialResource({ scope: account.accountLifetime.scope, resourceId });
        expect(detail).toMatchObject({
            kind: 'succeeded', value: { readiness: { kind: 'available' } },
        });
    }, { timeout: 10_000 });
    const withEditor = async (account: AppAccount, section: 'access' | undefined, edit: (screen: Awaited<ReturnType<typeof testkit.renderScreen>>) => Promise<void>) => {
        const screen = await testkit.renderScreen(React.createElement(editor.TeamCredentialEditScreen, {
            serverId: account.serverId, teamId: team.id, resourceId, section,
        }));
        try { await edit(screen); } finally { await screen.unmount(); }
    };
    const save = async (account: AppAccount, mode: 'remove' | 'brokered', preparation: 'available' | 'conflict' = 'available') => {
        const previous = await row();
        await withEditor(account, 'access', async screen => {
            await vi.waitFor(() => expect(screen.findByTestId('team-credential-audience-everyone')).not.toBeNull());
            await screen.pressByTestIdAsync('team-credential-audience-everyone');
            await screen.pressByTestIdAsync(`team-credential-audience-mode:everyone:${mode}`);
            conflictNextPreparation = preparation === 'conflict';
            await screen.pressByTestIdAsync('team-credential-edit-save');
            await vi.waitFor(async () => expect((await row()).revision).toBeGreaterThan(previous.revision));
            if (preparation === 'conflict') {
                await vi.waitFor(() => expect(screen.findByTestId('team-credential-edit-share-again')?.props.disabled).toBe(false));
                expect(conflictNextPreparation).toBe(false);
            } else if (mode === 'brokered') await expectAvailable(account);
        });
    };
    const shareAgain = (account: AppAccount) => withEditor(account, 'access', async screen => {
        await vi.waitFor(() => expect(screen.findByTestId('team-credential-edit-share-again')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('team-credential-edit-share-again');
        await expectAvailable(account);
    });
    try {
        await fromOwner(async account => {
            await link(account);
            await input.renameKey();
            const scope = account.accountLifetime.scope;
            const address = { serverId: account.serverId, teamId: team.id };
            const candidates = await teams.listTeamCredentialSourceCandidates({ scope, address });
            const choice = candidates.kind === 'succeeded' && candidates.value.candidates.find(({ source }) =>
                source.kind === 'saved_secret' && source.resourceId === credential.resourceId);
            if (!choice || choice.secretLocation !== 'broker') throw new Error('Expected the Team share picker’s renamed key');
            expect(choice.source).toMatchObject(credential);
            conflictNextPreparation = input.mode === 'plain';
            const shared = await offer.submitTeamCredentialOffer({
                scope, address, name: 'Renamed deploy key', attempt: { resourceId },
                source: choice.source, secretLocation: choice.secretLocation, confirmedByPresentUser: true,
                share: {}, deliveryPolicy: { preferredAllowedModes: ['brokered'] },
                sessionUsePolicy: 'personal_allowed', brokerPlacement: null, requestPolicy: null,
                allMembersAllowedRoutes: ['brokered'], groupGrants: [], memberGrants: [], usageLimits: [],
            });
            if (input.mode === 'plain') {
                expect(shared).toMatchObject({ kind: 'failed', failure: { code: 'resource_changed' } });
                expect(await teams.getTeamCredentialResource({ scope, resourceId })).toMatchObject({ kind: 'succeeded', value: {
                    id: resourceId, readiness: { kind: 'source_unavailable', reason: 'share_again_required' },
                } });
            } else {
                expect(shared).toMatchObject({ kind: 'succeeded', value: { id: resourceId } });
            }
            await link(account, resourceId);
        });
        if (input.mode === 'plain') {
            await deploy('share_again_required', 0);
            await fromOwner(async account => {
                expect(await teams.getTeamCredentialResource({ scope: account.accountLifetime.scope, resourceId })).toMatchObject({
                    kind: 'succeeded', value: { readiness: { kind: 'source_unavailable', reason: 'share_again_required' } },
                });
            });
            await deploy('share_again_required', 0);
            await fromOwner(shareAgain);
        }
        if (input.laterMember) {
            await join();
            await deploy('share_again_required', 0);
            await fromOwner(expectAvailable);
        }
        await deploy('succeeded', 1);
        await fromOwner(account => save(account, 'remove'));
        await deploy('access_removed', 1);
        await fromOwner(account => save(account, 'brokered'));
        await deploy('succeeded', 2);
        await fromOwner(account => save(account, 'remove'));
        await deploy('access_removed', 2);
        await fromOwner(async account => {
            await save(account, 'brokered');
            await link(account, resourceId);
        });
        await deploy('succeeded', 3);
        if (input.mode === 'plain') {
            await fromOwner(account => save(account, 'remove'));
            await fromOwner(account => save(account, 'brokered', 'conflict'));
            await deploy('share_again_required', 3);
            await fromOwner(shareAgain);
            await deploy('succeeded', 4);
        }
    } finally { appConfig.mockRestore(); }
}
