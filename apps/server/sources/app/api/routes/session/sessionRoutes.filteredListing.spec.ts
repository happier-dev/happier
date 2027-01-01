import { installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_LIST_ACTION_ID_V1, SESSION_TRANSCRIPT_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import {
    EXTERNAL_ACTION_EFFECT_ACTION_HEADER, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
    EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER, EXTERNAL_ACTION_RESOLVED_TARGET_HEADER,
} from '@happier-dev/protocol/actions/externalActionApi';
import {
  computeExternalActionRequestEnvelopeDigestV1,
  encodeExternalActionResolvedTargetV1,
} from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { SessionListQueryV1Schema } from '@happier-dev/protocol/sessions/listing/query';
import { SessionEmbedFilteredListResponseV1Schema } from '@happier-dev/protocol/sessions/listing/response';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { preparePlainAccountApiTokenLabel } from '@/testkit/privateLabelFixture';

import { createDbMocks, inTxPostgresControlStatementMock } from '@/app/api/testkit/dbMocks';
import { getRouteEntry } from '@/app/api/testkit/routeHarness';
import { createRouteTestBuilder } from '@/app/api/testkit/routeTestBuilder';
import { registerSessionFilteredListingRoute } from './registerSessionFilteredListingRoute';
import { homeConfigSnapshotPostgresQueryMock } from '@/app/home/settings/homeConfigSnapshot.testkit';

const boundary = vi.hoisted(() => ({ db: undefined as unknown }));
// The activation fixtures replace persistence. Admission runs against a real SQLite Home.
vi.mock('@/storage/db', async importOriginal => {
    const actual = await importOriginal<typeof import('@/storage/db')>();
    return { ...actual, get db() { return boundary.db ?? actual.db; } };
});

describe('POST /v2/sessions/query activation', () => {
    beforeEach(() => {
        vi.stubEnv('HAPPIER_DB_PROVIDER', 'postgres');
        const mocks = createDbMocks({ homeSettings: ['findUnique'], homeGovernancePolicy: ['findUnique'],
            simpleCache: ['findUnique'] });
        mocks.db.homeSettings.findUnique.mockResolvedValue(null);
        mocks.db.homeGovernancePolicy.findUnique.mockResolvedValue(null);
        mocks.db.simpleCache.findUnique.mockResolvedValue({ value: 'srv_test_home' });
        const reader = { ...mocks.db, ...inTxPostgresControlStatementMock, ...homeConfigSnapshotPostgresQueryMock };
        boundary.db = { ...reader, $transaction: async (read: (tx: typeof reader) => Promise<unknown>) => read(reader) };
    });
    afterEach(() => {
        boundary.db = undefined;
        vi.unstubAllEnvs();
    });

    it('declares only the reachable strict response contracts', () => {
        const route = createRouteTestBuilder({
            method: 'POST',
            path: '/v2/sessions/query',
            registerRoutes: (app) => registerSessionFilteredListingRoute(app as never),
        });
        const response = (getRouteEntry(route.app, 'POST', '/v2/sessions/query').opts.schema as {
            response: Record<number, unknown>;
        }).response;

        expect(Object.keys(response).sort()).toEqual(['200', '400', '403', '404', '409']);
    });

    it('registers the endpoint and refuses before authentication only under the operator opt-out', async () => {
        vi.stubEnv('HAPPIER_FEATURE_SESSIONS_FILTERED_LISTING__ENABLED', '0');
        const route = createRouteTestBuilder({
            method: 'POST',
            path: '/v2/sessions/query',
            registerRoutes: (app) => registerSessionFilteredListingRoute(app as never),
        });
        expect(route.routeExists).toBe(true);

        const { reply } = await route.invoke({
            body: {
                v: 1,
                storage: 'active',
                includeInactive: false,
                scope: 'my_work',
                attention: 'any',
                audiences: { include: [], exclude: [] },
                tagIds: { include: [], exclude: [] },
            },
        });

        expect(reply.statusCode).toBe(404);
        expect(reply.send).toHaveBeenCalledWith({ error: 'not_found' });
        expect(route.app.authenticate).not.toHaveBeenCalled();
    });

    it.each([
        {
            name: 'following',
            env: { HAPPIER_FEATURE_SESSIONS_FOLLOWING__ENABLED: '0' },
            body: {
                v: 1,
                storage: 'active',
                includeInactive: false,
                scope: 'following',
                attention: 'any',
                audiences: { include: [], exclude: [] },
                tagIds: { include: [], exclude: [] },
            },
            reason: 'following',
        },
        {
            name: 'audience',
            env: { HAPPIER_BUILD_FEATURES_DENY: 'sharing.session' },
            body: {
                v: 1,
                storage: 'active',
                includeInactive: false,
                scope: 'my_work',
                attention: 'any',
                audiences: { include: [{ kind: 'team', teamId: 'team-1' }], exclude: [] },
                tagIds: { include: [], exclude: [] },
            },
            reason: 'audience',
        },
    ] as const)('returns the Protocol unavailable response only for a missing $name producer', async ({ env, body, reason }) => {
        for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
        const route = createRouteTestBuilder({
            method: 'POST',
            path: '/v2/sessions/query',
            registerRoutes: (app) => registerSessionFilteredListingRoute(app as never),
        });

        const request = route.createAuthenticatedRequest({
            body,
            authAuthority: 'present_user',
        });
        const reply = route.createReply();
        await getRouteEntry(route.app, 'POST', '/v2/sessions/query').handler(request, reply);

        expect(reply.statusCode).toBe(404);
        expect(reply.send).toHaveBeenCalledWith({
            error: 'not_found',
            code: 'filtered_session_listing_unavailable',
            reason,
        });
        expect(route.app.authenticate).not.toHaveBeenCalled();
    });
});

it('admits an Embed parent, a signed-in person and a signed list Action, and refuses other direct tokens', async () => {
    const harness = await createLightSqliteHarness({ tempDirPrefix: 'filtered-listing-admission-', initAuth: true,
        env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '' } });
    try {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const session = await db.session.create({ data: { accountId: account.id, tag: crypto.randomUUID(),
            metadata: '{}', encryptionMode: 'plain' } });
        const label = await preparePlainAccountApiTokenLabel(account.id, 'Listing credential');
        const limitedGrant = { ...API_TOKEN_FULL_GRANT_V1, actions: {
            families: [], ids: [SESSION_LIST_ACTION_ID_V1, SESSION_TRANSCRIPT_GET_ACTION_ID_V1],
        } };
        const issue = (options?: Partial<Omit<Parameters<typeof auth.createApiToken>[0], 'label' | 'oauthDefaultLabel'>>) => auth.createApiToken({
            accountId: account.id, tokenId: crypto.randomUUID(), label, grant: limitedGrant, ...options,
        });
        const embed = await issue({ embedConfig: { v: 1, ui: { attachments: true }, newChat: { enabled: false },
            organization: { folderId: 'leads', tagIds: [] }, style: null } });
        const visitor = await issue({ parentTokenId: embed.tokenId, expiresAt: new Date(Date.now() + 60_000),
            grant: { ...limitedGrant, actions: { families: [], ids: [SESSION_TRANSCRIPT_GET_ACTION_ID_V1] },
                targets: { sessions: [session.id], machines: [] } } });
        const limited = await issue();
        const oauth = await issue({ grant: { ...limitedGrant, oauth: { resource: 'https://home.example/mcp', scope: 'mcp:tools' } } });
        const signIn = await auth.createToken(account.id, undefined,
            { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });

        const keys = installationKeyPairFixture();
        const machineId = crypto.randomUUID();
        const installationId = crypto.randomUUID();
        await db.machine.create({ data: { id: machineId, accountId: account.id, installationId, installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
            metadata: encodePlainMachineStoredContent({ host: 'list', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/fixture', happyHomeDir: '/fixture/.happier' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
        } });
        const path = '/v2/sessions/query';
        const method = 'POST';
        const query = SessionListQueryV1Schema.parse({ v: 1, storage: 'active', includeInactive: true,
            scope: 'all_accessible', attention: 'any', audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] } });
        const actionId = SESSION_LIST_ACTION_ID_V1;
        const principal = await auth.verifyPat(limited.token);
        if (!principal.ok) throw new Error('Expected the limited API token to verify');
        const target = { kind: 'machine', machineId } as const;
        const requestId = crypto.randomUUID();
        const input = { query };
        const proof = await auth.mintExternalActionExecutionAuthorization({
            serverIdentityId: await getOrCreateServerIdentityId(), accountId: account.id,
            principalId: principal.principalId, credentialId: principal.credentialId, grant: principal.grant,
            machineId, target, requestId, actionId,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, requestId, target, input }),
        }, { input });
        const signedAction = {
            [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: proof.token,
            [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: actionId,
            [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
            [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                authorizationToken: proof.token, effectActionId: actionId, target, installationId, requestId,
                method, path, body: query, privateKey: keys.secretKey,
            }),
        };
        await withAuthenticatedTestApp(registerSessionFilteredListingRoute, async app => {
            const post = (headers: Record<string, string>, payload = query) => app.inject({ method, url: path, headers, payload });
            const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
            const embedPage = await post(bearer(embed.token), { ...query, folderIds: ['leads'] });
            expect.soft(embedPage.statusCode, embedPage.body).toBe(200);
            expect.soft(embedPage.json()).toMatchObject({ sessionIds: [] });
            const inFolder = await Promise.all([1_000, 2_000, 3_000].map(at => db.session.create({ data: {
                accountId: account.id, tag: crypto.randomUUID(), metadata: '{}', encryptionMode: 'e2ee', metadataLayoutVersion: 1,
                createdAt: new Date(at), meaningfulActivityAt: new Date(at),
                dataKeyEnvelopes: { create: { recipientAccountId: account.id, encryptedDataKey: new Uint8Array([1]) } },
                embedDataKeyEnvelopes: { create: { embedTokenId: embed.tokenId, encryptedDataKey: new Uint8Array([1]) } },
                sessionFolderAssignments: { create: { accountId: account.id, folderId: 'leads' } },
            } })));
            await db.sessionPin.create({ data: { accountId: account.id, sessionId: inFolder[0]!.id, sortKey: '0001' } });
            const pages: string[][] = [];
            for (let cursor: string | undefined; pages.length < 5;) {
                const response = await post({ ...bearer(embed.token), 'x-happier-account-stored-content-protocol': '4' },
                    { ...query, folderIds: ['leads'], limit: 1, ...(cursor ? { cursor } : {}) });
                const page = SessionEmbedFilteredListResponseV1Schema.parse(response.json());
                pages.push(page.sessionIds);
                if (!page.hasNext || !page.nextCursor) break;
                cursor = page.nextCursor;
            }
            expect.soft(pages, 'a pinned Session keeps its own place').toEqual([[inFolder[2]!.id], [inFolder[1]!.id], [inFolder[0]!.id]]);
            for (const [caller, headers] of [['person', bearer(signIn)], ['signed Action', signedAction]] as const) {
                const response = await post(headers);
                expect.soft(response.statusCode, caller).toBe(200);
                expect.soft(response.json(), caller).toMatchObject({ sessions: [{ id: session.id }] });
            }
            for (const [caller, bearerToken] of [['visitor', visitor.token], ['limited', limited.token], ['OAuth', oauth.token]] as const) {
                const response = await post(bearer(bearerToken), { ...query, folderIds: ['leads'] });
                expect.soft(response.statusCode, caller).toBe(403);
                expect.soft(response.json(), caller).not.toHaveProperty('sessions');
                expect.soft(response.json(), caller).not.toHaveProperty('sessionIds');
            }
        }, { authentication: 'real' });
    } finally { await harness.close(); }
}, 120_000);
