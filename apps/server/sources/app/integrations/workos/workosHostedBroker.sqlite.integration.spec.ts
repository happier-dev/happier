import { randomBytes, randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { z } from 'zod/mini';

import { TEAM_IDENTITY_ACTION_PATHS_V1 } from '@happier-dev/protocol/actions';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/actionInputApprovalDigestV1';
import {
    BROKER_ENTRIES_PATH_V1, BROKER_JOBS_PATH_V1, HOME_BROKER_ENTRIES_PATH_V1, HOME_BROKER_JOBS_PATH_V1, HOME_BROKER_WITHDRAW_ENTRY_PATH_V1,
    computeBrokerSealedSecretDigestV1, createBrokerEntrySealContextV1, createBrokerEntrySigningInputV1, createBrokerEntryPinSigningInputV1,
    createBrokerPressSigningInputV1, type BrokerPressV1, type BrokerScopedEntryHeaderV1, type BrokerScopedOwnerV1,
} from '@happier-dev/protocol/broker/brokerJobV1';
import {
    HOME_BROKER_PERMISSIONS_PATH_V1, createBrokerPermissionSigningInputV1, type BrokerScopedPermissionV1,
} from '@happier-dev/protocol/broker/brokerPermissionV1';
import { openBrokerAnswerV1 } from '@happier-dev/protocol/broker/brokerOAuthV1';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';

import { readHomeConfigEnv } from '@/app/home/settings/homeSettings';
import { resolveWorkosPlatformRuntimeMetadata } from './workosPlatform';
import { createDirectorySourceForActor } from '@/app/teams/directory/directorySourceAdministration';
import { catchUpDirectorySource, scanDirectorySource } from '@/app/teams/directory/directorySourceScanner';
import { claimDirectorySourceFullReconcile } from '@/app/teams/directory/directorySourceService';
import { createTeamWorkosAdminPortalLink, createTeamWorkosConnection } from '@/app/teams/identity/teamWorkosAdministration';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { TeamMembershipStatus, TeamRole } from '@/storage/enums.generated';
import { registerTeamDirectoryRoutes } from '@/app/teams/directory/registerTeamDirectoryRoutes';
import { registerTeamIdentityRoutes } from '@/app/teams/identity/registerTeamIdentityRoutes';
import { registerHomeBrokerRoutes } from '@/app/api/routes/deployments/registerHomeBrokerRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createBrokerTestDatabase } from '@/app/deployments/privateBroker/privateBroker.testFixture';
import { sealBrokerEntrySecret } from '@/app/deployments/privateBroker/privateBrokerEntrySecret';
import { closeDeploymentBrokerAccount } from '@/app/deployments/privateBroker/deploymentBrokerGrantClose';
import { createPrivateDeploymentBroker } from '@/app/deployments/privateBroker/privateDeploymentBroker';
import {
    createWorkosPortalOperandContext, WORKOS_PORTAL_ANSWER, WORKOS_BROKER_ACTIONS, WORKOS_BROKER_PLUGIN_ID,
    TEAM_DIRECTORY_ACTION_PATHS_V1, WORKOS_BROKER_HOME_PERMISSION_ACTIONS, WORKOS_BROKER_KEY_MODE, WORKOS_BROKER_TEAM_PERMISSION_ACTIONS,
} from '@happier-dev/protocol/teams';

let homeDatabase: LightSqliteHarness;
beforeEach(async () => {
    homeDatabase = await createLightSqliteHarness({
        tempDirPrefix: 'happier-workos-broker-home-', env: { HAPPIER_FEATURE_TEAMS__ENABLED: '1' },
    });
    await db.homeGovernancePolicy.create({ data: {
        id: 'home', teamProviderPolicy: {
            v: 1, allowedTeamProviderKinds: ['workos_sso'], teamJitAllowed: false, approvedGitHubEnterpriseOrigins: [],
        },
    } });
}, 120_000);
afterEach(async () => {
    await homeDatabase.close();
});

it.each(['ordinary setup', 'recovery after a lost create response', 'replace key'])(
    'authorizes WorkOS Home organization %s from the pinned key and seals the portal answer to the press',
    async scenario => {
        const storage = await createBrokerTestDatabase();
        const recipient = await createXWingDraft11Recipient(randomBytes(32));
        const key = { keyId: 'entry-wrap', publicKey: recipient.publicKey, privateKey: recipient.secretKey };
        const scope = { v: 1 as const, homeId: 'srv_workos-home', brokerId: 'workos-broker' };
        const teamId = (await db.team.create({ data: { name: 'Broker WorkOS' } })).id;
        const adminAccountId = (await db.account.create({ data: { encryptionMode: 'plain', homeRole: 'owner' } })).id;
        const teamAdminId = (await db.account.create({ data: { encryptionMode: 'plain' } })).id;
        const formerAdminId = (await db.account.create({ data: { encryptionMode: 'plain' } })).id;
        await db.teamMembership.createMany({ data: [teamAdminId, formerAdminId].map(accountId => ({
            teamId, accountId, role: TeamRole.owner, status: TeamMembershipStatus.active,
        })) });
        const homeExternalId = 'happier:' + scope.homeId + ':home';
        const teamExternalId = 'happier:' + scope.homeId + ':team:' + teamId;
        const token = randomBytes(32).toString('base64url');
        const apiKey = 'sk_test_workos_fixture';
        const portalUrl = 'https://setup.workos.example/setup/private-capability';
        const calls: string[] = [];
        type Organization = { external_id: string; metadata: Record<string, string>; id: string; name: string; domains: readonly unknown[] };
        const organizations = new Map<string, Organization>();
        let teamConnectionPresent = true;
        let directoryUsersFailure: 429 | 503 | undefined;
        const newKey = 'sk_test_workos_hosted_replacement';
        let expectedKey = apiKey;
        const broker = await createPrivateDeploymentBroker({
            databaseUrl: storage.url, key, brokerId: scope.brokerId, proofLifetimeMs: 55_000,
            submissionTokens: [{ homeId: scope.homeId, token }],
            oauthCallbackUrl: 'https://broker.workos.example/v1/broker/oauth/callback',
            oauthAppCallbackUrl: 'https://home.workos.example/oauth/connected-account/callback',
            resolveProviderAddresses: async () => ['1.1.1.1'],
            fetchProvider: async (target, init) => {
                const requestUrl = new URL(String(target));
                const path = decodeURIComponent(requestUrl.pathname);
                const method = init?.method ?? 'GET';
                calls.push(method + ' ' + path);
                const authorization = new Headers(init?.headers).get('authorization');
                if (path === '/organizations' && method === 'GET') {
                    expect(authorization).toBe('Bearer ' + newKey);
                    return Response.json({ object: 'list', data: [], list_metadata: { before: null, after: null } });
                }
                expect(authorization).toBe('Bearer ' + expectedKey);
                const externalPath = '/organizations/external_id/';
                if (path.startsWith(externalPath)) {
                    const organization = organizations.get(path.slice(externalPath.length));
                    return organization ? Response.json(organization) : Response.json({ message: 'not found' }, { status: 404 });
                }
                if (path === '/organizations' && method === 'POST') {
                    const body = JSON.parse(new TextDecoder().decode(init?.body as Uint8Array));
                    const isHome = body.external_id === homeExternalId;
                    expect(body.external_id).toBe(isHome ? homeExternalId : teamExternalId);
                    const organization = { ...body, id: isHome ? 'org_linked' : 'org_team', domains: [] };
                    organizations.set(body.external_id, organization);
                    if (isHome && scenario === 'recovery after a lost create response') throw new TypeError('peer closed before its response');
                    return Response.json(organization, { status: 201 });
                }
                if (path === '/portal/generate_link') {
                    const body = JSON.parse(new TextDecoder().decode(init?.body as Uint8Array));
                    expect(body.organization).toBe(body.return_url.endsWith('/team') ? 'org_team' : 'org_linked');
                    return Response.json({ link: portalUrl });
                }
                if (path === '/organizations/org_linked') return Response.json({
                    id: 'org_linked', domains: [{ domain: 'workos.example', state: 'verified', organization_id: 'org_linked' }],
                });
                if (path === '/connections' && method === 'GET') {
                    expect(requestUrl.searchParams.get('organization_id')).toBe('org_team');
                    return Response.json({ object: 'list', data: [
                        ...(teamConnectionPresent ? [{ object: 'connection', id: 'conn_team', organization_id: 'org_team',
                            name: 'Team SSO', connection_type: 'GenericSAML', state: 'active' }] : []),
                        { object: 'connection', id: 'conn_foreign', organization_id: 'org_other',
                            name: 'Another org', connection_type: 'GenericSAML', state: 'active' },
                    ], list_metadata: { before: null, after: null } });
                }
                if (path === '/connections/conn_team' && method === 'DELETE') {
                    expect(teamConnectionPresent).toBe(true);
                    teamConnectionPresent = false;
                    return new Response(null, { status: 204 });
                }
                if (path === '/directories') {
                    const organizationId = requestUrl.searchParams.get('organization_id');
                    expect(['org_linked', 'org_team']).toContain(organizationId);
                    const directoryId = organizationId === 'org_team' ? 'directory_team' : 'directory_linked';
                    return Response.json({ object: 'list', data: [
                        { object: 'directory', id: directoryId, organization_id: organizationId, name: 'WorkOS directory', state: 'active' },
                    ], list_metadata: { before: null, after: null } });
                }
                const directoryUser = (id: string, directory: string, organization: string) => ({
                    object: 'directory_user', id, directory_id: directory, organization_id: organization, groups: [],
                    idp_id: 'idp_person', first_name: 'Ada', email: 'ada@example.test', last_name: 'Lee',
                    state: 'active', updated_at: '2026-12-29T12:00:00Z', created_at: '2026-12-29T12:00:00Z',
                    raw_attributes: { internal: 'raw-private-attribute' }, custom_attributes: { internal: 'custom-private-attribute' },
                });
                if (path === '/directory_users' || path === '/directory_groups' || path === '/events') {
                    const isEvent = path === '/events';
                    const group = requestUrl.searchParams.get('group');
                    if (group) {
                        expect(path).toBe('/directory_users');
                        expect(group).toBe('group_linked');
                        expect(requestUrl.searchParams.has('directory')).toBe(false);
                    }
                    const targetId = group ? 'directory_linked' : requestUrl.searchParams.get(isEvent ? 'organization_id' : 'directory');
                    expect(isEvent ? ['org_linked', 'org_team'] : ['directory_linked', 'directory_team']).toContain(targetId);
                    if (isEvent) expect(requestUrl.searchParams.toString()).toContain('dsync.user.created');
                    const isTeam = targetId === 'org_team' || targetId === 'directory_team';
                    const organization = isTeam ? 'org_team' : 'org_linked';
                    const directory = isTeam ? 'directory_team' : 'directory_linked';
                    const user = directoryUser(isTeam ? 'team_dir_user' : 'dir_user', directory, organization);
                    if (path === '/directory_users' && directoryUsersFailure) {
                        return Response.json({ message: 'provider detail' }, {
                            status: directoryUsersFailure, headers: { 'Retry-After': '1' },
                        });
                    }
                    const data = path === '/directory_users'
                        ? [user]
                        : isEvent && !requestUrl.searchParams.has('after') ? [
                            { id: 'event_linked', event: 'dsync.user.created', data: user },
                            { id: 'event_other_directory', event: 'dsync.user.created',
                                data: directoryUser('other_private_user', 'other_directory', organization) },
                        ] : [];
                    return Response.json({ object: 'list', data, list_metadata: { before: null, after: null } });
                }
                throw new Error('Unexpected WorkOS request ' + method + ' ' + path);
            },
        });
        const home = createAuthenticatedTestApp();
        const relayOrigin = 'https://workos-broker.internal.example.test';
        vi.stubEnv('HAPPIER_SERVER_IDENTITY_ID', scope.homeId);
        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', relayOrigin);
        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', token);
        const relay = vi.spyOn(globalThis, 'fetch').mockImplementation(async (target, init) => {
            const url = new URL(String(target));
            expect(url.origin).toBe(relayOrigin);
            const response = await broker.app.inject({
                method: 'POST', url: url.pathname, payload: String(init?.body),
                headers: Object.fromEntries(new Headers(init?.headers)),
            });
            return new Response(response.body, { status: response.statusCode });
        });
        try {
            registerHomeBrokerRoutes(home);
            registerTeamDirectoryRoutes(home);
            registerTeamIdentityRoutes(home);
            const send = (url: string, payload: object) => broker.app.inject({
                method: 'POST', url, payload, headers: { authorization: 'Bearer ' + token },
            });
            const admin = randomBytes(32);
            const foreign = randomBytes(32);
            const sign = async (seed: Uint8Array, value: Uint8Array) =>
                Buffer.from(await signAccountMlDsa65(value, seed, randomBytes)).toString('base64url');
            const header = {
                ...scope, owner: { kind: 'home' as const }, entryId: randomUUID(), entryVersion: 1,
                ref: { service: { pluginId: WORKOS_BROKER_PLUGIN_ID, localId: 'workos' }, accountId: 'platform' },
                authenticationModeId: 'token', destination: null, settings: { clientId: 'client_workos' },
                ownerSigningPublicKey: Buffer.from(await deriveAccountMlDsa65PublicKey(admin)).toString('base64url'),
            };
            async function submitEntry(seed: Uint8Array, entryHeader: BrokerScopedEntryHeaderV1, credentialValues: Record<string, string>) {
                const sealedSecret = await sealBrokerEntrySecret(key, createBrokerEntrySealContextV1(entryHeader, key.keyId), {
                    credentialValues, configurationValues: {},
                });
                const entry = { ...entryHeader, sealedSecretDigest: computeBrokerSealedSecretDigestV1(sealedSecret) };
                const actorAccountId = entry.owner.kind === 'home' ? adminAccountId : teamAdminId;
                return home.inject({
                    method: 'POST', url: HOME_BROKER_ENTRIES_PATH_V1, headers: { 'x-test-user-id': actorAccountId },
                    payload: { entry, sealedSecret, signature: await sign(seed, createBrokerEntrySigningInputV1(entry)) },
                });
            }
            async function enroll(...args: Parameters<typeof submitEntry>) {
                const enrolled = await submitEntry(...args);
                expect(enrolled.statusCode, enrolled.body).toBe(201);
                return z.strictObject({ ok: z.literal(true), entryDigest: z.string() }).parse(enrolled.json()).entryDigest;
            }
            const entryDigest = await enroll(admin, header, { apiKey });
            const signPress = async (seed: Uint8Array, actionId: BrokerPressV1['actionId'], input: JsonValue,
                operationId = randomUUID(), credentialDigest = entryDigest, actorAccountId = adminAccountId) => {
                const issuedAt = Date.now();
                const request: BrokerPressV1 = {
                    ...scope, issuedAt, expiresAt: issuedAt + 55_000, operationId,
                    requester: { accountId: actorAccountId, sessionId: null }, entries: [{ entryDigest: credentialDigest }], actionId,
                    inputDigest: computeActionInputApprovalDigestV1(actionId, input),
                };
                const signature = await sign(seed, createBrokerPressSigningInputV1(request));
                return { input, press: { request, signature } };
            };
            const preparePress = async (...args: Parameters<typeof signPress>) => {
                const payload = await signPress(...args);
                return () => home.inject({
                    method: 'POST', url: HOME_BROKER_JOBS_PATH_V1,
                    headers: { 'x-test-user-id': payload.press.request.requester.accountId },
                    payload,
                });
            };

            const press = async (...args: Parameters<typeof preparePress>) => (await preparePress(...args))();
            const operationId = randomUUID();
            const answerKey = randomBytes(32);
            const operand = await sealBrokerEntrySecret(key, createWorkosPortalOperandContext(operationId, key.keyId), {
                answerKey: answerKey.toString('base64url'), returnUrl: 'https://home.workos.example/settings',
            });
            const setup = { owner: { kind: 'home' }, name: 'WorkOS Home', intent: 'sso', operand };
            expect((await press(foreign, WORKOS_BROKER_ACTIONS.setupHome, setup, operationId)).json())
                .toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
            expect((await press(admin, WORKOS_BROKER_ACTIONS.readHomeDomains, {
                owner: { kind: 'home' }, setupOperationId: randomUUID(), organizationId: 'org_other',
            })).json()).toMatchObject({ ok: false, errorCode: 'workos_organization_link_required' });
            expect(calls).toEqual([]);

            const homeSetupJob = await signPress(admin, WORKOS_BROKER_ACTIONS.setupHome, setup, operationId);
            const sendSetup = () => home.inject({
                method: 'POST', url: HOME_BROKER_JOBS_PATH_V1,
                headers: { 'x-test-user-id': adminAccountId }, payload: homeSetupJob,
            });
            if (scenario === 'recovery after a lost create response') {
                expect((await sendSetup()).json()).toMatchObject({ ok: false, errorCode: 'broker_operation_outcome_uncertain' });
                const beforeWrongDigest = calls.length;
                expect((await press(admin, WORKOS_BROKER_ACTIONS.setupHome, { ...setup, name: 'another operation' }, operationId))
                    .json()).toMatchObject({ ok: false });
                expect(calls).toHaveLength(beforeWrongDigest);
            }
            const authorized = await sendSetup();
            expect(authorized.statusCode, authorized.body).toBe(200);
            expect(calls.filter(call => call === 'POST /organizations')).toHaveLength(1);
            expect(calls.filter(call => call === 'POST /portal/generate_link')).toHaveLength(1);
            const afterSetup = calls.length;
            expect((await sendSetup()).json()).toEqual(authorized.json());
            expect(calls).toHaveLength(afterSetup);
            expect(authorized.body).not.toContain(portalUrl);
            expect(authorized.body).not.toContain(apiKey);
            const { result } = authorized.json();
            expect(result.organizationId).toBe('org_linked');
            const answer = z.strictObject({ url: z.string() });
            expect(openBrokerAnswerV1(answerKey, operationId, WORKOS_PORTAL_ANSWER, result.portal, answer)).toEqual({ url: portalUrl });
            expect(openBrokerAnswerV1(randomBytes(32), operationId, WORKOS_PORTAL_ANSWER, result.portal, answer)).toBeNull();

            const beforeRead = calls.length;
            expect((await press(admin, WORKOS_BROKER_ACTIONS.readHomeDomains, {
                owner: { kind: 'home' }, setupOperationId: operationId, organizationId: 'org_other',
            })).json()).toMatchObject({ ok: false, errorCode: 'workos_organization_link_required' });
            expect(calls).toHaveLength(beforeRead);
            expect((await press(admin, WORKOS_BROKER_ACTIONS.readHomeDomains, {
                owner: { kind: 'home' }, setupOperationId: operationId, organizationId: 'org_linked',
            })).json()).toEqual({ ok: true, result: { domains: ['workos.example'] } });
            expect(calls.at(-1)).toBe('GET /organizations/org_linked');

            const bindOperationId = randomUUID();
            const directory = {
                owner: { kind: 'home' }, setupOperationId: operationId, organizationId: 'org_linked',
                directoryId: 'directory_linked',
            };
            const beforeDirectory = calls.length;
            expect((await press(admin, WORKOS_BROKER_ACTIONS.bindDirectory, {
                ...directory, organizationId: 'org_unlinked',
            })).json()).toMatchObject({ ok: false, errorCode: 'workos_organization_link_required' });
            expect(calls).toHaveLength(beforeDirectory);
            expect((await press(admin, WORKOS_BROKER_ACTIONS.bindDirectory, directory, bindOperationId)).json())
                .toMatchObject({ ok: true, result: { organizationId: 'org_linked', directoryId: 'directory_linked' } });
            expect(calls.slice(beforeDirectory)).toEqual(['GET /directories']);

            const operatorPermission: BrokerScopedPermissionV1 = {
                ...scope, owner: header.owner, permissionId: randomUUID(), entryDigest,
                signingPublicKey: header.ownerSigningPublicKey, actions: [...WORKOS_BROKER_HOME_PERMISSION_ACTIONS],
            };
            const granted = await home.inject({
                method: 'POST', url: HOME_BROKER_PERMISSIONS_PATH_V1, headers: { 'x-test-user-id': adminAccountId },
                payload: {
                    scopedPermission: operatorPermission,
                    signature: await sign(admin, createBrokerPermissionSigningInputV1(operatorPermission)),
                },
            });
            expect(granted.statusCode, granted.body).toBe(201);
            const { permissionId, permissionDigest } = z.object({ permissionId: z.uuid(), permissionDigest: z.string() }).parse(granted.json());
            const connected = await press(admin, WORKOS_BROKER_ACTIONS.connectPlatform, {
                owner: header.owner, permissionId, permissionDigest,
            });
            expect(connected.statusCode, connected.body).toBe(200);
            expect(resolveWorkosPlatformRuntimeMetadata(await readHomeConfigEnv())).toMatchObject({
                available: true, clientId: 'client_workos',
            });
            expect((await db.homeSettings.findUnique({ where: { id: 'home' } }))?.values).toMatchObject({
                workosBroker: { homeId: scope.homeId, brokerId: scope.brokerId, entryDigest, permissionId, permissionDigest },
            });
            expect((await readHomeConfigEnv()).WORKOS_API_KEY).toBeUndefined();
            const standing = { ...scope, owner: header.owner, permissionId, permissionDigest, entryDigest,
                actionId: WORKOS_BROKER_ACTIONS.readDirectory,
            };
            const readDirectory = (input: JsonValue, scopedRead = standing) =>
                send(BROKER_JOBS_PATH_V1, { scopedRead, input });
            const beforeStanding = calls.length;
            const read = {
                link: { bindOperationId, organizationId: 'org_linked', directoryId: 'directory_linked' },
                page: { kind: 'users' },
            };
            expect((await readDirectory({ ...read, link: { ...read.link, organizationId: 'org_unlinked' } })).json())
                .toMatchObject({ ok: false, errorCode: 'workos_organization_link_required' });
            expect((await readDirectory({ ...read, link: { ...read.link, directoryId: 'directory_foreign' } })).json())
                .toMatchObject({ ok: false, errorCode: 'workos_organization_link_required' });
            expect((await readDirectory(read, { ...standing, actionId: WORKOS_BROKER_ACTIONS.createOrganizationPortal })).json())
                .toMatchObject({ ok: false });
            expect((await press(admin, WORKOS_BROKER_ACTIONS.readDirectory, { ...read, owner: header.owner })).json())
                .toMatchObject({ ok: false });
            expect(calls).toHaveLength(beforeStanding);
            const users = await readDirectory(read);
            expect(users.body).not.toContain('raw-private-attribute');
            expect(users.body).not.toContain('custom-private-attribute');
            expect(users.json()).toMatchObject({ ok: true, result: { data: [{ id: 'dir_user', email: 'ada@example.test' }] } });
            expect((await readDirectory({ ...read, page: { kind: 'groups' } })).json()).toMatchObject({ ok: true, result: { data: [] } });
            const events = await readDirectory({ ...read, page: { kind: 'events' } });
            expect(events.body).not.toContain('raw-private-attribute');
            expect(events.body).not.toContain('other_private_user');
            expect(events.json()).toMatchObject({ ok: true, result: { data: [
                { id: 'event_linked', event: 'dsync.user.created', data: { id: 'dir_user' } },
                { id: 'event_other_directory', event: 'directory.cursor', data: null },
            ] } });
            expect(calls.slice(beforeStanding)).toEqual(['GET /directory_users', 'GET /directory_groups', 'GET /events']);

            if (scenario === 'replace key') {
                const laterAdmin = randomBytes(32);
                const laterKey = Buffer.from(await deriveAccountMlDsa65PublicKey(laterAdmin)).toString('base64url');
                const unpinnedKey = Buffer.from(await deriveAccountMlDsa65PublicKey(foreign)).toString('base64url');
                const rotate = (seed: Uint8Array, signer: string, replaces = entryDigest) => submitEntry(seed, {
                    ...header, entryId: randomUUID(), replaces, ownerSigningPublicKey: signer,
                }, { apiKey: newKey });
                const beforeReplacement = calls.length;
                expect((await rotate(foreign, unpinnedKey)).json()).toMatchObject({
                    ok: false, errorCode: 'broker_signer_unavailable',
                });
                const pin = { ...scope, owner: header.owner, entryDigest, signingPublicKey: header.ownerSigningPublicKey,
                    addedSigningPublicKey: laterKey, replacesSigningKey: true as const };
                expect((await send(BROKER_ENTRIES_PATH_V1, {
                    pin, signature: await sign(admin, createBrokerEntryPinSigningInputV1(pin)),
                })).statusCode).toBe(201);
                expect((await rotate(admin, header.ownerSigningPublicKey)).json()).toMatchObject({
                    ok: false, errorCode: 'broker_signer_unavailable',
                });
                expect(calls).toHaveLength(beforeReplacement);
                const competitors = await Promise.all([rotate(laterAdmin, laterKey), rotate(laterAdmin, laterKey)]);
                expect(competitors.map(answer => answer.statusCode).sort()).toEqual([201, 409]);
                const winner = competitors.find(answer => answer.statusCode === 201)?.json<{ entryDigest: string }>();
                if (!winner) throw new Error('Expected one replacement');
                expect(competitors.find(answer => answer.statusCode === 409)?.json()).toMatchObject({ errorCode: 'revision_conflict' });
                const stored = await storage.database.query<{ entry_digest: string; sealed: boolean }>(
                    "SELECT entry_digest, envelope IS NOT NULL AS sealed FROM broker_credential_binding WHERE scope->>'authenticationModeId' = $1",
                    [WORKOS_BROKER_KEY_MODE],
                );
                expect(stored.rows).toHaveLength(2);
                expect(stored.rows).toEqual(expect.arrayContaining([
                    { entry_digest: entryDigest, sealed: false }, { entry_digest: winner.entryDigest, sealed: true },
                ]));
                expectedKey = newKey;
                const members = await readDirectory({ ...read, page: { kind: 'users', groupId: 'group_linked' } });
                expect(members.json()).toMatchObject({ ok: true, result: { data: [{ id: 'dir_user' }] } });
                expect(calls.at(-1)).toBe('GET /directory_users');
                const nextPin = { ...scope, owner: header.owner, entryDigest, signingPublicKey: laterKey, addedSigningPublicKey: unpinnedKey };
                expect((await send(BROKER_ENTRIES_PATH_V1, {
                    pin: nextPin, signature: await sign(laterAdmin, createBrokerEntryPinSigningInputV1(nextPin)),
                })).statusCode).toBe(201);
                return;
            }

            const env = await readHomeConfigEnv();
            if (scenario === 'ordinary setup') {
                const homeOwner = { v: 1 as const, teamId: null, actorAccountId: adminAccountId, env };
                const homeConnection = await createTeamWorkosConnection({ ...homeOwner, displayName: 'WorkOS Home' });
                if (!homeConnection.ok) throw new Error(homeConnection.error);
                const linkedHome = await createTeamWorkosAdminPortalLink({
                    ...homeOwner, connectionId: homeConnection.value.id, intent: 'sso', brokerJob: homeSetupJob,
                });
                expect(linkedHome, linkedHome.ok ? undefined : linkedHome.error)
                    .toMatchObject({ ok: true, value: { sealedAnswer: expect.any(String) } });
                const carrierTeam = await db.team.create({ data: { name: 'Home directory Team' } });
                await db.teamMembership.createMany({ data: [adminAccountId, teamAdminId].map(accountId => ({
                    teamId: carrierTeam.id, accountId, role: TeamRole.owner, status: TeamMembershipStatus.active,
                })) });
                const carrierProvider = await db.identityProviderInstance.create({ data: {
                    ownerTeamId: carrierTeam.id, kind: 'workos_sso', enabled: true, displayName: 'Home directory carrier',
                    config: { v: 1, kind: 'workos_sso' },
                } });
                const carrier = await home.inject({
                    method: 'POST', url: TEAM_IDENTITY_ACTION_PATHS_V1['teams.identity.connections.create'],
                    headers: { 'x-test-user-id': adminAccountId }, payload: {
                        v: 1, teamId: carrierTeam.id, providerInstanceId: carrierProvider.id,
                        externalReference: { v: 1, kind: 'workos_sso', organizationId: 'org_linked', connectionId: null },
                        settings: { v: 1, kind: 'workos_sso' },
                    },
                });
                expect(carrier.statusCode, carrier.body).toBe(200);
                const carrierConnectionId = z.object({ connection: z.object({ id: z.string() }) }).parse(carrier.json()).connection.id;
                const directorySetupPath = TEAM_DIRECTORY_ACTION_PATHS_V1['teams.directory.sourceSetup.list'].replace(':teamId', carrierTeam.id);
                const setupOptions = async (accountId: string) => await home.inject({
                    method: 'GET', url: directorySetupPath, headers: { 'x-test-user-id': accountId },
                });
                const teamOptions = await setupOptions(teamAdminId);
                expect(teamOptions.statusCode, teamOptions.body).toBe(200);
                expect(teamOptions.json()).toMatchObject({ items: [] });
                const homeOptions = await setupOptions(adminAccountId);
                expect(homeOptions.statusCode, homeOptions.body).toBe(200);
                expect(homeOptions.json()).toMatchObject({ items: [expect.objectContaining({
                    workosDirectoryId: 'directory_linked', teamIdentityConnectionId: carrierConnectionId,
                    workosBroker: expect.objectContaining({ owner: { kind: 'home' }, entryDigest,
                        organization: { organizationId: 'org_linked', setupOperationId: operationId } }),
                })] });

                const createDirectoryPath = TEAM_DIRECTORY_ACTION_PATHS_V1['teams.directory.sources.create'].replace(':teamId', carrierTeam.id);
                const bindHomeDirectory = async (accountId: string) => home.inject({
                    method: 'POST', url: createDirectoryPath, headers: { 'x-test-user-id': accountId }, payload: {
                        v: 1, kind: 'workos_directory', teamIdentityConnectionId: carrierConnectionId,
                        workosDirectoryId: 'directory_linked', displayName: 'Home directory',
                        brokerJob: await signPress(admin, WORKOS_BROKER_ACTIONS.bindDirectory, directory,
                            randomUUID(), entryDigest, accountId),
                    },
                });
                const beforeDeniedBind = calls.length;
                const deniedHomeBind = await bindHomeDirectory(teamAdminId);
                expect(deniedHomeBind.statusCode, deniedHomeBind.body).toBe(403);
                expect(deniedHomeBind.json()).toEqual({ error: 'home_forbidden' });
                expect(calls).toHaveLength(beforeDeniedBind);
                const homeSource = await bindHomeDirectory(adminAccountId);
                expect(homeSource.statusCode, homeSource.body).toBe(200);
                expect(homeSource.json()).toMatchObject({ kind: 'workos_directory', workosAdminPortalConnectionId: null });
                const homeClaim = await claimDirectorySourceFullReconcile({ sourceId: homeSource.json().id });
                if (!homeClaim.ok) throw new Error(homeClaim.code);
                const writeHomePeople = vi.fn(async () => true);
                expect(await scanDirectorySource({
                    source: homeClaim.source, env, writePeoplePage: writeHomePeople,
                    writeGroupsPage: async () => true, writeGroupMembersPage: async () => true,
                })).toMatchObject({ ok: true });
                expect(writeHomePeople).toHaveBeenCalledWith([expect.objectContaining({ externalUserId: 'dir_user' })]);
            }

            const team = randomBytes(32);
            const teamHeader: BrokerScopedEntryHeaderV1 = {
                ...header, owner: { kind: 'team', teamId }, entryId: randomUUID(), authenticationModeId: 'organization-link',
                settings: { operator: { permissionId, permissionDigest, entryDigest } },
                ownerSigningPublicKey: Buffer.from(await deriveAccountMlDsa65PublicKey(team)).toString('base64url'),
            };
            const teamEntry = await enroll(team, teamHeader, {});
            const linkOperationId = randomUUID();
            const portalOperationId = randomUUID();
            const teamOperand = await sealBrokerEntrySecret(key, createWorkosPortalOperandContext(portalOperationId, key.keyId), {
                answerKey: answerKey.toString('base64url'), returnUrl: 'https://home.workos.example/settings/team',
            });
            const portal = {
                owner: { kind: 'team', teamId } as BrokerScopedOwnerV1, setupOperationId: linkOperationId,
                organizationId: 'org_team', intent: 'sso', operand: teamOperand,
            };
            const beforeLink = calls.length;
            expect((await press(team, WORKOS_BROKER_ACTIONS.createOrganizationPortal, portal, portalOperationId, teamEntry, teamAdminId)).json())
                .toMatchObject({ ok: false, errorCode: 'workos_organization_link_required' });
            expect(calls).toHaveLength(beforeLink);
            const teamPermit: BrokerScopedPermissionV1 = {
                ...scope, owner: teamHeader.owner, permissionId: randomUUID(), entryDigest: teamEntry,
                signingPublicKey: teamHeader.ownerSigningPublicKey, actions: [...WORKOS_BROKER_TEAM_PERMISSION_ACTIONS].sort(),
            };
            const grantTeamPermit = await home.inject({
                method: 'POST', url: HOME_BROKER_PERMISSIONS_PATH_V1, headers: { 'x-test-user-id': teamAdminId },
                payload: {
                    scopedPermission: teamPermit,
                    signature: await sign(team, createBrokerPermissionSigningInputV1(teamPermit)),
                },
            });
            expect(grantTeamPermit.statusCode, grantTeamPermit.body).toBe(201);
            const teamPermission = z.object({ permissionId: z.uuid(), permissionDigest: z.string() }).parse(grantTeamPermit.json());
            const teamOwner = { v: 1 as const, teamId, actorAccountId: teamAdminId, env };
            const connection = await createTeamWorkosConnection(teamOwner);
            expect(connection).toMatchObject({ ok: true });
            if (!connection.ok) throw new Error(connection.error);
            const teamSetupOperand = await sealBrokerEntrySecret(key, createWorkosPortalOperandContext(linkOperationId, key.keyId), {
                answerKey: answerKey.toString('base64url'), returnUrl: 'https://home.workos.example/settings/team',
            });
            const teamSetup = await createTeamWorkosAdminPortalLink({
                ...teamOwner, connectionId: connection.value.id, intent: 'sso',
                brokerJob: await signPress(team, WORKOS_BROKER_ACTIONS.createTeamOrganization, {
                    owner: teamHeader.owner, name: 'WorkOS Team', intent: 'sso', operand: teamSetupOperand, ...teamPermission,
                }, linkOperationId, teamEntry, teamAdminId),
            });
            expect(teamSetup).toMatchObject({ ok: true, value: { sealedAnswer: expect.any(String) } });
            expect(calls.slice(beforeLink)).toEqual([
                'GET /organizations/external_id/' + teamExternalId, 'POST /organizations', 'POST /portal/generate_link',
            ]);
            const afterLink = calls.length;
            expect((await press(foreign, WORKOS_BROKER_ACTIONS.createOrganizationPortal, portal, portalOperationId, teamEntry, teamAdminId)).json())
                .toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
            const foreignEntry = await enroll(foreign, {
                ...teamHeader, entryId: randomUUID(),
                ownerSigningPublicKey: Buffer.from(await deriveAccountMlDsa65PublicKey(foreign)).toString('base64url'),
            }, {});
            const pressPortal = async (seed: Uint8Array, changes: Partial<typeof portal>,
                credentialDigest = teamEntry, actorAccountId = teamAdminId) => {
                const operationId = randomUUID();
                const operand = await sealBrokerEntrySecret(key, createWorkosPortalOperandContext(operationId, key.keyId), {
                    answerKey: answerKey.toString('base64url'), returnUrl: 'https://home.workos.example/settings/team',
                });
                return {
                    operationId,
                    response: await press(seed, WORKOS_BROKER_ACTIONS.createOrganizationPortal,
                        { ...portal, ...changes, operand }, operationId, credentialDigest, actorAccountId),
                };
            };
            expect((await pressPortal(foreign, {}, foreignEntry)).response.json())
                .toMatchObject({ ok: false, errorCode: 'workos_organization_link_required' });
            expect((await pressPortal(team, { organizationId: 'org_linked' })).response.json())
                .toMatchObject({ ok: false, errorCode: 'workos_organization_link_required' });
            expect((await pressPortal(team, { owner: { kind: 'home' } }, teamEntry, adminAccountId)).response.json())
                .toMatchObject({ ok: false, errorCode: 'workos_organization_link_required' });
            expect(calls).toHaveLength(afterLink);

            await db.teamMembership.deleteMany({ where: { teamId, accountId: formerAdminId } });
            const { response: denied } = await pressPortal(team, {}, teamEntry, formerAdminId);
            expect(denied.statusCode, denied.body).toBe(403);
            expect(denied.json()).toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
            expect(calls).toHaveLength(afterLink);

            const { operationId: teamPortalId, response: opened } = await pressPortal(team, {});
            expect(opened.statusCode, opened.body).toBe(200);
            expect(opened.body).not.toContain(portalUrl);
            expect(openBrokerAnswerV1(answerKey, teamPortalId, WORKOS_PORTAL_ANSWER, opened.json().result.portal, answer)).toEqual({ url: portalUrl });
            expect(calls.slice(afterLink)).toEqual(['POST /portal/generate_link']);

            const connectionLink = { owner: portal.owner, setupOperationId: linkOperationId, organizationId: 'org_team' };
            const listConnections = WORKOS_BROKER_ACTIONS.listConnections;
            const deleteConnection = WORKOS_BROKER_ACTIONS.deleteConnection;
            const beforeConnections = calls.length;
            expect((await press(foreign, deleteConnection, { ...connectionLink, connectionId: 'conn_team' },
                randomUUID(), teamEntry, teamAdminId)).json()).toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
            expect((await press(team, listConnections, { ...connectionLink, organizationId: 'org_other' },
                randomUUID(), teamEntry, teamAdminId)).json()).toMatchObject({ ok: false, errorCode: 'workos_organization_link_required' });
            expect(calls).toHaveLength(beforeConnections);
            expect((await press(team, listConnections, connectionLink, randomUUID(), teamEntry, teamAdminId)).json())
                .toEqual({ ok: true, result: { connections: [
                    { connectionId: 'conn_team', displayName: 'Team SSO', strategy: 'GenericSAML', status: 'active' },
                ] } });
            const bindConnection = WORKOS_BROKER_ACTIONS.bindConnection;
            const beforeWrongSignInBinding = calls.length;
            const wrongSignInBinding = {
                ...connectionLink, connectionId: 'conn_team',
                signIn: {
                    ...teamPermission, entryDigest: teamEntry,
                    binding: {
                        setupOperationId: linkOperationId, bindOperationId: randomUUID(),
                        operatorEntryDigest: entryDigest, organizationId: 'org_team', connectionId: 'conn_team',
                    },
                },
            };
            expect((await press(team, bindConnection, wrongSignInBinding, randomUUID(), teamEntry, teamAdminId)).json())
                .toMatchObject({ ok: false, errorCode: 'workos_organization_link_required' });
            expect(calls).toHaveLength(beforeWrongSignInBinding);
            expect((await press(team, bindConnection, { ...connectionLink, connectionId: 'conn_foreign' },
                randomUUID(), teamEntry, teamAdminId)).json()).toMatchObject({ ok: false, errorCode: 'workos_connection_link_required' });
            expect((await press(team, bindConnection, { ...connectionLink, connectionId: 'conn_team' },
                randomUUID(), teamEntry, teamAdminId)).json()).toEqual({ ok: true, result: {
                    kind: 'workos-sso-connection', entryDigest: teamEntry, organizationId: 'org_team', connectionId: 'conn_team',
                    candidate: { connectionId: 'conn_team', displayName: 'Team SSO', strategy: 'GenericSAML', status: 'active' },
                } });
            expect((await press(team, deleteConnection, { ...connectionLink, connectionId: 'conn_foreign' },
                randomUUID(), teamEntry, teamAdminId)).json()).toEqual({ ok: true, result: { status: 'already_absent' } });
            expect((await press(team, deleteConnection, { ...connectionLink, connectionId: 'conn_team' },
                randomUUID(), teamEntry, teamAdminId)).json()).toEqual({ ok: true, result: { status: 'deleted' } });
            expect((await press(team, listConnections, connectionLink, randomUUID(), teamEntry, teamAdminId)).json())
                .toEqual({ ok: true, result: { connections: [] } });
            expect(calls.slice(beforeConnections)).toEqual([
                'GET /connections', 'GET /connections', 'GET /connections',
                'GET /connections', 'GET /connections', 'DELETE /connections/conn_team', 'GET /connections',
            ]);

            const source = await createDirectorySourceForActor({
                ...teamOwner, kind: 'workos_directory', teamIdentityConnectionId: connection.value.id,
                workosDirectoryId: 'directory_team', displayName: 'WorkOS directory',
                brokerJob: await signPress(team, WORKOS_BROKER_ACTIONS.bindDirectory, {
                    ...connectionLink, directoryId: 'directory_team',
                }, randomUUID(), teamEntry, teamAdminId),
            });
            if (!source.ok) throw new Error(source.error);
            const claimed = await claimDirectorySourceFullReconcile({ sourceId: source.value.id });
            if (!claimed.ok) throw new Error(claimed.code);
            const writePeoplePage = vi.fn(async () => true);
            const scan = () => scanDirectorySource({
                source: claimed.source, env, writePeoplePage,
                writeGroupsPage: async () => true, writeGroupMembersPage: async () => true,
            });
            directoryUsersFailure = 429;
            expect(await scan()).toEqual({ ok: false, code: 'directory_sync_rate_limited', retryAfterMs: 1_000 });
            directoryUsersFailure = 503;
            expect(await scan()).toEqual({ ok: false, code: 'directory_sync_unavailable' });
            expect(writePeoplePage).not.toHaveBeenCalled();
            directoryUsersFailure = undefined;
            expect(await scan()).toMatchObject({ ok: true });
            expect(writePeoplePage).toHaveBeenCalledWith([expect.objectContaining({ externalUserId: 'team_dir_user' })]);

            const writeWorkosEvent = vi.fn(async () => true);
            expect(await catchUpDirectorySource({
                source: claimed.source, env, writeWorkosEvent, stageWorkosGroupMembersEventPage: async () => true,
            })).toMatchObject({ ok: true });
            expect(writeWorkosEvent).toHaveBeenCalledWith(expect.objectContaining({
                eventId: 'event_linked', people: [expect.objectContaining({ externalUserId: 'team_dir_user' })],
            }), expect.objectContaining({ workosDirectoryId: 'directory_team' }));
            expect(writeWorkosEvent).toHaveBeenLastCalledWith({
                eventId: 'event_other_directory',
                expectedPosition: { eventCursor: 'event_linked' },
            }, expect.objectContaining({ workosDirectoryId: 'directory_team' }));

            const revoked = await home.inject({
                method: 'POST', url: HOME_BROKER_WITHDRAW_ENTRY_PATH_V1, headers: { 'x-test-user-id': teamAdminId },
                payload: { ...scope, owner: teamHeader.owner, entryDigest: teamEntry },
            });
            expect(revoked.statusCode, revoked.body).toBe(200);
            const beforeRevokedScan = calls.length;
            expect(await scan()).toEqual({ ok: false, code: 'directory_sync_unavailable' });
            expect(calls).toHaveLength(beforeRevokedScan);

            const beforeAccountClose = calls.length;
            expect(await closeDeploymentBrokerAccount(adminAccountId, process.env)).toBe(true);
            expect(calls).toHaveLength(beforeAccountClose);
            const afterAccountClose = await readDirectory(read);
            expect(afterAccountClose.json()).toMatchObject({
                ok: true, result: { data: [{ id: 'dir_user', email: 'ada@example.test' }] },
            });
            const domainRead = { ...standing, actionId: WORKOS_BROKER_ACTIONS.readHomeDomains };
            const wrong = await send(BROKER_JOBS_PATH_V1, { scopedRead: domainRead, input: {
                setupOperationId: operationId, organizationId: 'org_other',
            } });
            expect(wrong.json()).toMatchObject({ ok: false, errorCode: 'workos_organization_link_required' });
            expect(calls.slice(beforeAccountClose)).toEqual(['GET /directory_users']);
            const verified = await send(BROKER_JOBS_PATH_V1, { scopedRead: domainRead, input: {
                setupOperationId: operationId, organizationId: 'org_linked',
            } });
            expect(verified.json()).toEqual({ ok: true, result: { domains: ['workos.example'] } });
            expect(calls.slice(beforeAccountClose)).toEqual(['GET /directory_users', 'GET /organizations/org_linked']);
        } finally {
            relay.mockRestore();
            vi.unstubAllEnvs();
            await home.close();
            await broker.close();
            await storage.close();
        }
    },
);
