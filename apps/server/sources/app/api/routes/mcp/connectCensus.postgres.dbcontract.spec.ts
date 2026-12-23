import { createHash, randomBytes, randomUUID } from 'node:crypto';
import Fastify, { type InjectOptions } from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import { expect, test } from 'vitest';
import { ACTION_EXECUTE_TOOL_NAME } from '@happier-dev/protocol/actions/actionInvokeInput';
import { SESSION_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { listActionSpecMcpToolBindings } from '@happier-dev/protocol/actions/actionSpecs';
import {
    APPROVAL_PROFILE_ARTIFACT_KIND_V1, executeApprovalProfileArtifactChangeV1, type ApprovalProfileArtifactStoreV1,
} from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { encodeArtifactKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import {
    ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1, ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1, AccountApiTokensListActionOutputV1Schema,
} from '@happier-dev/protocol/auth/accountApiTokens';
import { API_TOKEN_FULL_GRANT_V1, materializeApiTokenApprovalProfileGrantV1, type ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { buildAccountStoredContentCompatibilityHttpHeadersV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, decodePlainArtifactStoredContent, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { USAGE_PRICE_ACTION_IDS } from '@happier-dev/protocol/usage/usageActionIdsV1';
import { auth } from '@/app/auth/auth';
import { db } from '@/storage/db';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { registerAccountUsageRoutes } from '../account/registerAccountUsageRoutes';
import { artifactsRoutes } from '../artifacts/artifactsRoutes';
import { registerAccountApiTokenManagementRoutes } from '../auth/registerAccountApiTokenManagementRoutes';
import { enableAuthentication } from '../../utils/enableAuthentication';
import type { Fastify as AppFastify } from '../../types';
import { registerRemoteMcpRoutes } from './registerRemoteMcpRoutes';
import { readRemoteMcpTestResponse, remoteMcpTestRequest } from './remoteMcpTestWire';

test('observes Connect bearer, profile save, retry, rename and no-op on disposable PostgreSQL', async () => {
    expect(process.env.HAPPIER_DB_PROVIDER).toBe('postgres');
    const home = 'https://home.happier.example';
    const identity = 'srv_qa_connect_census_postgres';
    const callback = 'https://assistant.example/callback';
    const clientId = 'https://assistant.example/client.json';
    const resource = `${home}/mcp`;
    let statements: string[] | undefined;
    const harness = await createDatabaseIntegrationHarness({
        tempDirPrefix: 'connect-census-pg-', initAuth: true, initEncrypt: true,
        onPostgresStatement: ({query}) => statements?.push(query),
        env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_PUBLIC_SERVER_URL: home, HAPPIER_SERVER_IDENTITY_ID: identity },
    });
    const fastify = Fastify({ logger: false });
    fastify.setValidatorCompiler(validatorCompiler);
    fastify.setSerializerCompiler(serializerCompiler);
    const app = fastify.withTypeProvider<ZodTypeProvider>() as unknown as AppFastify;
    enableAuthentication(app);
    registerAccountApiTokenManagementRoutes(app);
    registerAccountUsageRoutes(app);
    artifactsRoutes(app);
    registerRemoteMcpRoutes(app, { oauth: { fetchClientMetadata: async () => ({ client_id: clientId, redirect_uris: [callback] }) } });
    try {
        for (const rootCount of [2, 20]) {
            const account = await db.account.create({ data: { encryptionMode: 'plain' } });
            console.info('CONNECT_CENSUS_ACCOUNT', { accountId: account.id, homeId: identity, rootCount });
            const bearer = await auth.createToken(account.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
            const headers = { authorization: `Bearer ${bearer}`, ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) };
            const request = (method: NonNullable<InjectOptions['method']>, url: string, payload?: object) =>
                app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
            const kind = encodeArtifactKindV1({ kind: 'other', kindHint: APPROVAL_PROFILE_ARTIFACT_KIND_V1 });
            const encode = encodePlainArtifactStoredContent;
            const store: ApprovalProfileArtifactStoreV1 = {
                async read(id) {
                    const response = await request('GET', `/v1/artifacts/${id}`);
                    if (response.statusCode !== 200) return null;
                    const row = response.json();
                    return { artifactId: id, header: decodePlainArtifactStoredContent(row.header) as Record<string, unknown>,
                        body: (decodePlainArtifactStoredContent(row.body) as { body: string }).body, access: row.access,
                        revision: { headerVersion: row.headerVersion, bodyVersion: row.bodyVersion } };
                },
                async create({header, body}) {
                    const id = randomUUID();
                    const response = await request('POST', '/v1/artifacts', { id, kind, header: encode(header),
                        body: encode({ body }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER });
                    expect(response.statusCode).toBe(200);
                    const row = response.json();
                    return { artifactId: id, revision: { headerVersion: row.headerVersion, bodyVersion: row.bodyVersion } };
                },
                async update({artifactId, expectedRevision, header, body, approvalProfileRulesUnchanged}) {
                    const response = await request('POST', `/v1/artifacts/${artifactId}${approvalProfileRulesUnchanged ? '?approvalProfileRulesUnchanged=true' : ''}`, {
                        kind, header: encode(header), body: encode({ body }), expectedHeaderVersion: expectedRevision.headerVersion, expectedBodyVersion: expectedRevision.bodyVersion });
                    expect(response.statusCode).toBe(200);
                    const row = response.json();
                    expect(row.success).toBe(true);
                    return { ok: true, revision: { headerVersion: row.headerVersion, bodyVersion: row.bodyVersion } };
                },
                async delete() { throw new Error('This probe exercises profile create and edit'); },
            };
            const saved = await executeApprovalProfileArtifactChangeV1(store, { kind: 'create', profile: {
                name: 'Connect census', unlistedDefault: 'off', actions: {
                    [SESSION_LIST_ACTION_ID_V1]: { enabled: true }, [USAGE_PRICE_ACTION_IDS.get]: { enabled: true },
                },
            } });
            if (!saved.ok || !saved.profile) throw new Error('Could not create fixture profile');
            const original = saved.profile;
            const mint = async (grant: ApiTokenGrantV1) => {
                const codeVerifier = randomBytes(32).toString('base64url');
                const approved = await request('POST', '/oauth/mcp/authorize', { decision: 'approve', response_type: 'code',
                    client_id: clientId, redirect_uri: callback, resource, scope: 'mcp:tools', code_challenge_method: 'S256',
                    code_challenge: createHash('sha256').update(codeVerifier).digest('base64url'), grant });
                expect(approved.statusCode).toBe(200);
                const exchanged = await app.inject({ method: 'POST', url: '/oauth/mcp/token', headers: { 'content-type': 'application/x-www-form-urlencoded' },
                    payload: new URLSearchParams({ grant_type: 'authorization_code', code: approved.json().code, client_id: clientId,
                        redirect_uri: callback, resource, code_verifier: codeVerifier }).toString() });
                expect(exchanged.statusCode).toBe(200);
                return exchanged.json<{ access_token: string; token_id: string }>();
            };
            const initialGrant = materializeApiTokenApprovalProfileGrantV1(API_TOKEN_FULL_GRANT_V1, original);
            const left = await mint(initialGrant);
            const right = await mint(initialGrant);
            const inline = { ...API_TOKEN_FULL_GRANT_V1, actions: initialGrant.actions };
            for (let count = 2; count < rootCount; count++) await mint(inline);
            const call = async (token: string, action: string, generic = false) => {
                const name = generic ? ACTION_EXECUTE_TOOL_NAME : listActionSpecMcpToolBindings().find(([, id]) => id === action)?.[0];
                expect(name).toBeTruthy();
                const response = await app.inject(remoteMcpTestRequest({ method: 'POST', url: '/mcp',
                    headers: { authorization: `Bearer ${token}` }, payload: { jsonrpc: '2.0', id: 1, method: 'tools/call',
                        params: { name, arguments: generic ? { actionId: action, input: {} } : {} } } }));
                expect(response.statusCode).toBe(200);
                const { result } = readRemoteMcpTestResponse(response) as { result: { isError?: boolean; content: Array<{text: string}> } };
                return result.isError ? JSON.parse(result.content[0]!.text).errorCode as string : 'ok';
            };
            const capture = async <T>(phase: string, perform: () => Promise<T>) => {
                const sql: string[] = [];
                statements = sql;
                try {
                    const value = await perform();
                    const count = (verb: string, table: string) => sql.filter(statement =>
                        new RegExp(`^\\s*${verb}\\b[\\s\\S]*?"${table}"(?:\\s|[)(,]|$)`, 'i').test(statement)).length;
                    const counts = { total: sql.length, artifactReads: count('SELECT', 'Artifact'),
                        artifactWrites: count('UPDATE', 'Artifact'), accountReads: count('SELECT', 'Account'),
                        tokenReads: count('SELECT', 'AccountApiToken'), tokenWrites: count('UPDATE', 'AccountApiToken'),
                        tokenDeletes: count('DELETE', 'AccountApiToken') };
                    console.info('CONNECT_CENSUS_SQL', { rootCount, phase, ...counts });
                    return { value, counts };
                } finally { statements = undefined; }
            };
            for (const generic of [false, true]) {
                const checked = await capture(generic ? 'F2 generic' : 'F2 named', () => call(left.access_token, SESSION_LIST_ACTION_ID_V1, generic));
                expect(checked.value).toBe('ok');
                expect(checked.counts.artifactReads).toBe(0);
                expect(checked.counts.tokenReads).toBe(1);
            }
            const pub = () => db.accountChange.findUniqueOrThrow({ where: {
                accountId_kind_entityId: { accountId: account.id, kind: 'artifact', entityId: original.id },
            }, select: { cursor: true } });
            const before = await pub();
            const { id: _id, ...originalContent } = original.profile;
            const narrowed = { ...originalContent, actions: { [SESSION_LIST_ACTION_ID_V1]: { enabled: true } } };
            const edit = (profile: typeof originalContent, expectedRevision: typeof original.revision) =>
                executeApprovalProfileArtifactChangeV1(store, { kind: 'update', id: original.id, expectedRevision, profile });
            const rules = await capture('F3/F4 rules save', () => edit(narrowed, original.revision));
            if (!rules.value.ok || !rules.value.profile) throw new Error('Could not narrow the fixture profile');
            const revised = rules.value.profile;
            const after = await pub();
            expect(after.cursor).toBe(before.cursor + 1);
            expect(revised.revision.bodyVersion).toBe(original.revision.bodyVersion + 1);
            expect(rules.counts.artifactWrites).toBe(1);
            expect(rules.counts.tokenWrites).toBe(1);
            const readback = await capture('F3 profile-scoped readback', () => request('POST', ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1, { updatingApprovalProfileId: original.id }));
            expect(readback.value.statusCode).toBe(200);
            const pending = AccountApiTokensListActionOutputV1Schema.parse(readback.value.json()).tokens;
            expect(pending.map(row => row.tokenId).sort()).toEqual([left.token_id, right.token_id].sort());
            const apply = async (tokenId: string, grant: ApiTokenGrantV1) =>
                request('POST', ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1, { tokenId, grant: materializeApiTokenApprovalProfileGrantV1(grant, revised) });
            const leftGrant = pending.find(row => row.tokenId === left.token_id)!.grant;
            expect((await capture('F3 apply first root', () => apply(left.token_id, leftGrant))).value.statusCode).toBe(200);
            expect(await call(right.access_token, SESSION_LIST_ACTION_ID_V1)).toBe('credential_grant_updating');
            const single = await capture('F3 retry scoped read', () => request('POST', ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1, { tokenId: right.token_id }));
            const rightGrant = AccountApiTokensListActionOutputV1Schema.parse(single.value.json()).tokens[0]!.grant;
            expect((await capture('F3 retry apply', () => apply(right.token_id, rightGrant))).value.statusCode).toBe(200);
            expect(await call(right.access_token, SESSION_LIST_ACTION_ID_V1)).toBe('ok');
            expect(await call(right.access_token, USAGE_PRICE_ACTION_IDS.get)).toBe('credential_scope_denied');
            expect(await pub()).toEqual(after);
            const renamedContent = { ...narrowed, name: 'Renamed fixture profile' };
            const renamed = await capture('F4 rename only', () => edit(renamedContent, revised.revision));
            if (!renamed.value.ok || !renamed.value.profile) throw new Error('Could not rename the fixture profile');
            expect(renamed.counts.artifactWrites).toBe(1);
            expect(renamed.counts.tokenWrites).toBe(0);
            const renamedPublication = await pub();
            expect(renamedPublication.cursor).toBe(after.cursor + 1);
            const renamedRevision = renamed.value.profile.revision;
            const unchanged = await capture('F4 unchanged replay', () => edit(renamedContent, renamedRevision));
            expect(unchanged.counts.artifactWrites).toBe(0);
            expect(unchanged.counts.tokenWrites).toBe(0);
            expect(await pub()).toEqual(renamedPublication);
            console.info('CONNECT_CENSUS_PUBLICATIONS', { rootCount, rules: 1, rootApplyAndRetry: 0, rename: 1, unchanged: 0 });
        }
    } finally {
        try { await app.close(); } finally { await harness.close(); }
    }
}, 120_000);
