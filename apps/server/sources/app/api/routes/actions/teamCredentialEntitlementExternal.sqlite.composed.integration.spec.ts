import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import type { Server } from 'socket.io';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol';
import { bindHomeDomainActionHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { type Fastify as AppFastify } from '@/app/api/types';
import { createExternalActionDaemonDispatcher } from '@/app/api/socket/externalActionDispatcher';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { registerRemoteMcpRoutes } from '@/app/api/routes/mcp/registerRemoteMcpRoutes';
import { auth } from '@/app/auth/auth';
import { registerTeamCredentialResourceRoutes } from '@/app/teams/credentials/registerTeamCredentialResourceRoutes';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { preparePlainAccountApiTokenLabel, storedPlainPrivateLabel } from '@/testkit/privateLabelFixture';

import { registerExternalActionRoutes } from './registerExternalActionRoutes';

const actionId = 'teams.credentials.entitled.list';
const toolName = 'teams_credentials_entitled_list';

describe('External Team credential entitlement read', () => {
    let harness: LightSqliteHarness;
    let app: AppFastify;
    let teamId: string;
    let resourceId: string;
    let memberPat: string;
    let outsiderPat: string;
    let memberToken: string;
    let machineScopedPat: string;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-team-credential-entitlement-',
            initAuth: true,
            initEncrypt: true,
            env: {
                AUTH_REQUIRED_LOGIN_PROVIDERS: '',
                HAPPIER_SERVER_IDENTITY_ID: 'srv_team_credential_entitlement',
                HAPPIER_FEATURE_TEAMS__ENABLED: '1',
                HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: '1',
            },
        });
        const [owner, member, outsider] = await Promise.all(
            Array.from({ length: 3 }, () => db.account.create({ data: { encryptionMode: 'plain' } })),
        );
        const team = await db.team.create({ data: { name: 'External credential entitlement' } });
        teamId = team.id;
        await db.teamMembership.createMany({ data: [
            { teamId, accountId: owner.id, role: 'owner' },
            { teamId, accountId: member.id, role: 'member' },
        ] });
        const resource = await db.teamCredentialResource.create({ data: {
            teamId, custodianAccountId: owner.id, displayName: storedPlainPrivateLabel('Synthetic brokered credential'),
            sourceBindingJson: JSON.stringify({ v: 1, kind: 'provider_connection', connectionId: 'missing-source',
                connectionSecurityFingerprint: 'connection-security:v1:missing', credentialSlotId: 'apiKey' }),
            disclosureCeiling: 'brokered_only',
            sessionUsePolicy: 'personal_allowed', allMembersDeliveryMode: 'brokered',
        } });
        resourceId = resource.id;
        const issuePat = async (accountId: string, targets: typeof API_TOKEN_FULL_GRANT_V1.targets = null) => (await auth.createApiToken({
            accountId, tokenId: randomUUID(),
            label: await preparePlainAccountApiTokenLabel(accountId, 'Entitlement read'),
            grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [actionId] }, targets },
        })).token;
        memberPat = await issuePat(member.id);
        outsiderPat = await issuePat(outsider.id);
        machineScopedPat = await issuePat(member.id, { machines: [randomUUID()], sessions: [] });
        memberToken = await auth.createToken(member.id, undefined, {
            signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
        });
        const instance = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
        instance.setValidatorCompiler(validatorCompiler);
        instance.setSerializerCompiler(serializerCompiler);
        app = instance as unknown as AppFastify;
        enableAuthentication(app);
        const dispatch = createExternalActionDaemonDispatcher({ io: {} as Server });
        registerExternalActionRoutes(app, { dispatch });
        registerRemoteMcpRoutes(app, { dispatch });
        registerTeamCredentialResourceRoutes(app);
    }, 120_000);

    afterAll(async () => {
        await app?.close();
        await harness?.close();
    });

    const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

    it('serves a scoped PAT on the generic HTTP read without a Machine and preserves non-member refusal', async () => {
        const request = bindHomeDomainActionHttpRequestV1(actionId, { teamId, resourceId });
        const native = await app.inject({
            method: 'POST', url: request.path, payload: request.body, headers: bearer(memberToken),
        });
        expect(native.statusCode, native.body).toBe(200);
        expect(native.json().resources).toEqual([expect.objectContaining({ id: resourceId })]);
        const invoke = (token: string, input: object = { teamId, resourceId }) => app.inject({
            method: 'POST', url: `/v1/actions/${actionId}`, headers: bearer(token),
            payload: { v: 1, requestId: randomUUID(), input },
        });
        const member = await invoke(memberPat);
        expect(member.statusCode, member.body).toBe(200);
        expect(member.json()).toMatchObject({ execution: { ok: true, result: native.json() } });
        const outsider = await invoke(outsiderPat);
        expect(outsider.statusCode, outsider.body).toBe(200);
        expect(outsider.json()).toMatchObject({ execution: { ok: false, errorCode: 'not_found_or_not_visible' } });
        expect(outsider.body).not.toContain(resourceId);
        const restricted = await invoke(machineScopedPat);
        expect(restricted.statusCode, restricted.body).toBe(403);
        expect(restricted.json()).toMatchObject({ error: 'credential_scope_denied' });
        const nativeWithPat = await app.inject({
            method: 'POST', url: request.path, payload: request.body, headers: bearer(memberPat),
        });
        expect(nativeWithPat.statusCode, nativeWithPat.body).toBe(403);
        expect(nativeWithPat.json()).toMatchObject({ error: 'present_user_required' });
        const discovered = await invoke(memberPat, { teamIds: [teamId], resourceIds: [resourceId] });
        expect(discovered.statusCode, discovered.body).toBe(200);
        expect(discovered.json()).toMatchObject({ execution: { ok: true, result: {
            resources: [{ id: resourceId }], failures: [],
        } } });
    });

    it('publishes the Account read as a named MCP tool and uses the caller’s entitlement', async () => {
        const mcp = (token: string, method: string, params: object) => app.inject({
            method: 'POST', url: '/mcp', headers: bearer(token),
            payload: { jsonrpc: '2.0', id: 1, method, params },
        });
        const catalog = await mcp(memberPat, 'tools/list', {});
        expect(catalog.statusCode, catalog.body).toBe(200);
        expect(catalog.json().result.tools.some((tool: { name: string }) => tool.name === toolName)).toBe(true);
        const params = { name: toolName, arguments: { teamId, resourceId } };
        const allowed = await mcp(memberPat, 'tools/call', params);
        expect(JSON.parse(allowed.json().result.content[0].text)).toMatchObject({
            resources: [{ id: resourceId }],
        });
        const refused = await mcp(outsiderPat, 'tools/call', params);
        expect(refused.json().result.isError).toBe(true);
        expect(refused.body).toContain('not_found_or_not_visible');
        expect(refused.body).not.toContain(resourceId);
    });
});
