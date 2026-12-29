import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import type { Server } from 'socket.io';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { bindHomeDomainActionHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { type Fastify as AppFastify } from '@/app/api/types';
import { createSavedSecretResourceInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { registerSavedSecretResourceRoutes } from '@/app/api/routes/account/registerSavedSecretResourceRoutes';
import { createExternalActionDaemonDispatcher } from '@/app/api/socket/externalActionDispatcher';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { registerRemoteMcpRoutes } from '@/app/api/routes/mcp/registerRemoteMcpRoutes';
import { remoteMcpTestRequest } from '@/app/api/routes/mcp/remoteMcpTestWire';
import { auth } from '@/app/auth/auth';
import { registerTeamCredentialResourceRoutes } from '@/app/teams/credentials/registerTeamCredentialResourceRoutes';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { preparePlainAccountApiTokenLabel, storedPlainPrivateLabel } from '@/testkit/privateLabelFixture';

import { registerExternalActionRoutes } from './registerExternalActionRoutes';

const actionId = 'teams.credentials.entitled.list';
const toolName = 'teams_credentials_entitled_list';
const usageActionId = 'teams.credentials.usage.query';
const savedSecretId = 'metadata-list-saved-secret';
const savedSecretValue = 'fixture-value-for-material-refusal';

describe('External Team credential entitlement read', () => {
    let harness: LightSqliteHarness;
    let app: AppFastify;
    let teamId: string;
    let resourceId: string;
    let memberPat: string;
    let outsiderPat: string;
    let memberToken: string;
    let machineScopedPat: string;
    let ownerMetadataPat: string;
    let outsiderMetadataPat: string;
    let memberUsagePat: string;
    let outsiderUsagePat: string;
    let usageSessionId: string;
    let ownerUsageSessionId: string;
    let observedAt: Date;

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
            disclosureCeiling: 'brokered_only', quotaVisible: true,
            sessionUsePolicy: 'personal_allowed', allMembersDeliveryMode: 'brokered',
        } });
        resourceId = resource.id;
        const saved = await inTx(tx => createSavedSecretResourceInTx(tx, {
            accountId: owner.id, resourceId: savedSecretId, displayName: 'Metadata-only Saved Secret',
            kind: 'token', encryptionMode: 'plain',
            storedContent: { t: 'plain', v: { v: 1, name: 'Metadata-only Saved Secret', kind: 'token', value: savedSecretValue } },
        }));
        expect(saved).toMatchObject({ ok: true });
        const issuePat = async (accountId: string, targets: typeof API_TOKEN_FULL_GRANT_V1.targets = null) => (await auth.createApiToken({
            accountId, tokenId: randomUUID(),
            label: await preparePlainAccountApiTokenLabel(accountId, 'Entitlement read'),
            grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [actionId] }, targets },
        })).token;
        memberPat = await issuePat(member.id);
        const issueUsagePat = async (accountId: string) => (await auth.createApiToken({
            accountId, tokenId: randomUUID(),
            label: await preparePlainAccountApiTokenLabel(accountId, 'Recipient usage read'),
            grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [usageActionId] } },
        })).token;
        memberUsagePat = await issueUsagePat(member.id);
        outsiderUsagePat = await issueUsagePat(outsider.id);
        observedAt = new Date();
        const recordUsage = async (accountId: string, requestCount: number) => {
            const session = await db.session.create({ data: {
                accountId, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain',
            } });
            await db.usageEvent.create({ data: {
                accountId, sessionId: session.id, observedAt, agentId: 'team_credential_broker',
                source: 'team_credential_admission', scope: 'turn_delta', requestCount,
                teamCredentialResourceId: resourceId, teamCredentialActorAccountId: accountId, credentialDeliveryMode: 'brokered',
            } });
            return session.id;
        };
        usageSessionId = await recordUsage(member.id, 1);
        ownerUsageSessionId = await recordUsage(owner.id, 3);
        outsiderPat = await issuePat(outsider.id);
        machineScopedPat = await issuePat(member.id, { machines: [randomUUID()], sessions: [] });
        const issueMetadataPat = async (accountId: string) => (await auth.createApiToken({
            accountId, tokenId: randomUUID(), label: await preparePlainAccountApiTokenLabel(accountId, 'Metadata read'),
            grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['secrets.shared.list', 'teams.credentials.list'] },
                approve: false, targets: null },
        })).token;
        ownerMetadataPat = await issueMetadataPat(owner.id);
        outsiderMetadataPat = await issueMetadataPat(outsider.id);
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
        registerSavedSecretResourceRoutes(app);
    }, 120_000);

    afterAll(async () => {
        await app?.close();
        await harness?.close();
    });

    const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
    const readMetadata = (token: string, id: 'secrets.shared.list' | 'teams.credentials.list', input: object) => app.inject({
        method: 'POST', url: `/v1/actions/${id}`, headers: bearer(token),
        payload: { v: 1, requestId: randomUUID(), input },
    });

    it('serves Saved Secret metadata from an untargeted Action envelope under the admitted token', async () => {
        const owned = await readMetadata(ownerMetadataPat, 'secrets.shared.list', {});
        expect(owned.statusCode, owned.body).toBe(200);
        expect(owned.json()).toMatchObject({ execution: { ok: true, result: { resources: [
            { ref: formatSharedSavedSecretRefV1(savedSecretId) },
        ] } } });
        expect(owned.body).not.toContain(savedSecretValue);
        const outsider = await readMetadata(outsiderMetadataPat, 'secrets.shared.list', {});
        expect(outsider.json()).toMatchObject({ execution: { ok: true, result: { resources: [] } } });
        const materials = await app.inject({ method: 'GET', headers: bearer(ownerMetadataPat),
            url: `/v1/account/saved-secrets/resources/materials?resourceId=${savedSecretId}` });
        expect(materials.statusCode, materials.body).toBe(403);
        expect(materials.body).not.toContain(savedSecretValue);
    });

    it('preserves Team credential visibility from an untargeted Action envelope without granting native HTTP access', async () => {
        const owned = await readMetadata(ownerMetadataPat, 'teams.credentials.list', { teamId });
        expect(owned.statusCode, owned.body).toBe(200);
        expect(owned.json()).toMatchObject({ execution: { ok: true, result: { resources: [{ id: resourceId }] } } });
        const outsider = await readMetadata(outsiderMetadataPat, 'teams.credentials.list', { teamId });
        expect(outsider.json()).toMatchObject({ execution: { ok: false, errorCode: 'not_found_or_not_visible' } });
        expect(outsider.body).not.toContain(resourceId);
        const native = bindHomeDomainActionHttpRequestV1('teams.credentials.list', { teamId });
        const direct = await app.inject({ method: 'POST', url: native.path, payload: native.body, headers: bearer(ownerMetadataPat) });
        expect(direct.statusCode, direct.body).toBe(403);
        const denied = await readMetadata(memberPat, 'teams.credentials.list', { teamId });
        expect(denied.statusCode, denied.body).toBe(403);
        expect(denied.json()).toMatchObject({ error: 'credential_scope_denied' });
    });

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

    it('returns only the admitted PAT recipient’s exact Session usage from the public Action', async () => {
        const input = {
            resourceId, startMs: observedAt.getTime() - 1_000, endMs: observedAt.getTime() + 1_000,
            breakdown: 'session' as const,
        };
        const native = bindHomeDomainActionHttpRequestV1(usageActionId, input);
        const signed = await app.inject({
            method: 'POST', url: native.path, payload: native.body, headers: bearer(memberToken),
        });
        expect(signed.statusCode, signed.body).toBe(200);
        expect(signed.json()).toMatchObject({
            totals: { requestCount: 1 },
            breakdown: [{ key: usageSessionId, totals: { requestCount: 1 } }],
        });
        expect(signed.body).not.toContain(ownerUsageSessionId);

        const direct = await app.inject({
            method: 'POST', url: native.path, payload: native.body, headers: bearer(memberUsagePat),
        });
        expect(direct.statusCode, direct.body).toBe(403);
        expect(direct.json()).toMatchObject({ error: 'present_user_required' });

        const invoke = (token: string) => app.inject({
            method: 'POST', url: `/v1/actions/${usageActionId}`, headers: bearer(token),
            payload: { v: 1, requestId: randomUUID(), input },
        });
        const missingScope = await invoke(memberPat);
        expect(missingScope.statusCode, missingScope.body).toBe(403);
        expect(missingScope.json()).toMatchObject({ error: 'credential_scope_denied' });

        const member = await invoke(memberUsagePat);
        expect(member.statusCode, member.body).toBe(200);
        expect(member.json()).toMatchObject({ execution: { ok: true, result: signed.json() } });

        const outsider = await invoke(outsiderUsagePat);
        expect(outsider.statusCode, outsider.body).toBe(200);
        expect(outsider.json()).toMatchObject({ execution: { ok: false, errorCode: 'not_found_or_not_visible' } });
        expect(outsider.body).not.toContain(usageSessionId);
    });

    it('publishes the Account read as a named MCP tool and uses the caller’s entitlement', async () => {
        const mcp = (token: string, method: string, params: Record<string, unknown>) => app.inject(remoteMcpTestRequest({
            method: 'POST', url: '/mcp', headers: bearer(token),
            payload: { jsonrpc: '2.0', id: 1, method, params },
        }));
        const catalog = await mcp(memberPat, 'tools/list', { query: toolName });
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
