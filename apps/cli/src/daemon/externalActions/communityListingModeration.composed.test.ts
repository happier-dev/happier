import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { encodeBase64 } from '@happier-dev/protocol';
import { APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, COMMUNITY_INDEX_ACTION_IDS_V1 as action } from '@happier-dev/protocol/actions/actionIds';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { CommunityIndexPublishInputV1Schema, CommunityIndexReportsV1Schema, RegistryAssetPackPayloadV1Schema } from '@happier-dev/protocol/registries';
import { registerAutomationActionIndexRoutes } from '../../../../server/sources/app/api/routes/automations/registerAutomationActionIndexRoutes';
import { registerCommunityIndexRoutes } from '../../../../server/sources/app/api/routes/communityIndex/registerCommunityIndexRoutes';
import { registerRemoteMcpRoutes } from '../../../../server/sources/app/api/routes/mcp/registerRemoteMcpRoutes';
import { readRemoteMcpTestResponse, remoteMcpTestRequest } from '../../../../server/sources/app/api/routes/mcp/remoteMcpTestWire';
import { auth } from '../../../../server/sources/app/auth/auth';
import { db } from '../../../../server/sources/storage/db';
import { plainPrivateLabel } from '../../../../server/sources/testkit/privateLabelFixture';
import type { Fastify } from '../../../../server/sources/app/api/types';
import { createDeploymentSocketHome } from '../../../../server/sources/testkit/deploymentSocketHome.testkit.mjs';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { createS0DeploymentDaemonIngress, readS0ControllerCredentials } from '@/deployments/deploymentDaemonIngress.composed.testkit';
import { adoptServerProfileHomeConnectionDescriptor } from '@/server/serverProfiles';
import { configuration } from '@/configuration';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createCliApprovalsArtifactStore } from '@/session/actions/approvals/artifactStore';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import * as installationStore from '@/daemon/identity/store';
import { resetInMemoryAccountSettingsContextForTests } from '@/settings/accountSettings/bootstrapAccountSettingsContext';

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
afterEach(() => { vi.restoreAllMocks(); resetInMemoryAccountSettingsContextForTests(); });

it('carries out what an operator approves for the reports queue through MCP, and nothing for anybody else', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'community-moderation-', env: {
        HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED: 'true',
        HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: 'true',
        HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_SETTINGS_AT_REST: 'none',
    } }, async () => {
        let app!: Fastify;
        const home = await createDeploymentSocketHome({ configureApp: indexApp => {
            app = indexApp;
            registerAutomationActionIndexRoutes(app);
            registerCommunityIndexRoutes(app);
            registerRemoteMcpRoutes(app);
        } });
        let ingress: Awaited<ReturnType<typeof createS0DeploymentDaemonIngress>> | undefined;
        try {
            await adoptServerProfileHomeConnectionDescriptor({ descriptor: { v: 1, homeServerIdentityId: home.serverId,
                canonicalServerUrl: home.baseUrl, revision: 1, endpoints: [{ kind: 'https', url: home.baseUrl }] },
                expectedProfileId: configuration.activeServerId, createIfMissing: true, observation: 'exact' });
            // The installation's key file is the operating system's; admission, signing and execution stay real.
            vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({ version: 1, createdAt: 1,
                installationId: home.installationId, publicKey: encodeBase64(home.keys.publicKey, 'base64url'),
                privateKey: encodeBase64(home.keys.secretKey, 'base64url') });
            // No Agent Session runs here; every caller below is an API token or a person.
            ingress = await createS0DeploymentDaemonIngress({ home, isSessionCallerCurrent: async () => false });
            const publisher = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
            const publisherToken = await auth.createToken(publisher.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
            const operatorToken = await auth.createToken(home.accountId, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
            const moderation = [action.reports, action.restrict, action.restore, action.dismiss, action.purge] as const;
            const apiToken = (await auth.createApiToken({ accountId: home.accountId, tokenId: randomUUID(), label: plainPrivateLabel('Moderation'),
                // Naming the Action answers its approval question; the token's own Ask first still asks.
                grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [...moderation] },
                    actionPolicy: Object.fromEntries(moderation.filter(id => id !== action.reports)
                        .map(id => [id, { approvalRequiredSurfaces: ['mcp' as const] }])) } })).token;
            const slug = 'reported-asset';
            const payload = RegistryAssetPackPayloadV1Schema.parse({ kind: 'asset', version: '1', itemType: 'icon',
                items: [{ id: 'notes', label: 'Notes', mediaType: 'image/png', contentBase64: 'AAAA' }] });
            const published = await app.inject({ method: 'POST', url: '/v1/community-index/listings', headers: bearer(publisherToken),
                payload: CommunityIndexPublishInputV1Schema.parse({ slug, kind: 'asset', version: '1', payload, title: 'Reported', summary: '',
                    markdownDescription: '', galleryKeys: [], tags: [], cover: null, category: null, license: 'CC0-1.0', publisherByline: 'Author' }) });
            expect(published.statusCode, published.body).toBe(201);
            const reported = await app.inject({ method: 'POST', url: `/v1/community-index/listings/${slug}/report`,
                payload: { kind: 'abuse', details: 'Looks copied' } });
            expect(reported.statusCode, reported.body).toBe(201);
            const reportId = reported.json().id as string;
            const listing = () => db.communityIndexListing.findUniqueOrThrow({ where: { slug }, select: { status: true, versions: { select: { byteSize: true } } } });
            const report = () => db.communityIndexReport.findUniqueOrThrow({ where: { id: reportId }, select: { status: true } });

            const credentials = readS0ControllerCredentials({ ...home, token: operatorToken });
            const approvals = createCliApprovalsArtifactStore({ credentials, serverIdentityId: home.serverId, serverHttpBaseUrl: home.baseUrl });
            const executor = createCliActionExecutorFromCredentials({ credentials, readCredentials: async () => credentials, externalActionClient: true,
                serverId: home.serverId, serverIdentityId: home.serverId, serverApiUrl: home.baseUrl });
            const askThroughMcp = async (actionId: (typeof moderation)[number], input: object) => {
                const response = await app.inject(remoteMcpTestRequest({ method: 'POST', url: '/mcp', headers: bearer(apiToken),
                    payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'action_execute', arguments: { actionId, input } } } }));
                expect(response.statusCode, response.body).toBe(200);
                const { result } = readRemoteMcpTestResponse(response) as { result: { isError?: boolean; content: { text: string }[] } };
                return { isError: result.isError === true, value: JSON.parse(result.content[0]!.text) as { errorCode?: string; details?: { artifactId?: string } } };
            };
            /** Asks through MCP, checks that nothing happened yet, then approves as the person. */
            const askAndApprove = async (actionId: (typeof moderation)[number], input: object) => {
                const before = JSON.stringify([(await listing()).status, await report()]);
                const asked = await askThroughMcp(actionId, input);
                expect(asked, actionId).toMatchObject({ isError: true, value: { errorCode: 'approval_required', details: { artifactId: expect.any(String) } } });
                expect(JSON.stringify([(await listing()).status, await report()]), actionId).toBe(before);
                const artifactId = asked.value.details!.artifactId!;
                const decision = await executor.execute(APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, { artifactId, decision: 'approve' }, {
                    surface: 'cli', authority: 'present_user', actionRequestId: randomUUID(), runtimeAccountId: home.accountId,
                    serverId: home.serverId, serverIdentityId: home.serverId, presentUserConfirmation: { actionId: APPROVAL_REQUEST_DECIDE_ACTION_ID_V1 },
                });
                expect(decision, `${actionId}: ${JSON.stringify(decision)}`).toMatchObject({ ok: true });
                return ApprovalRequestV2Schema.parse(await runWithServerHttpBaseUrl(home.baseUrl, () => approvals.approvalsGet({ artifactId })));
            };
            const reason = 'Reviewed report';

            // A member who approves their own request still has no say over somebody else's listing.
            expect(await askAndApprove(action.restrict, { slug, reason })).toMatchObject({
                status: 'failed', execution: { ok: false, errorCode: 'home_governance_forbidden' } });
            expect((await listing()).status).toBe('live');

            await db.account.update({ where: { id: home.accountId }, data: { homeRole: 'owner' } });
            // The routes keep refusing the token itself: only the admitted Action reaches them.
            for (const request of [
                { method: 'GET' as const, url: '/v1/community-index/operator/reports' },
                { method: 'POST' as const, url: `/v1/community-index/operator/listings/${slug}/purge`, payload: { reason } },
            ]) {
                const raw = await app.inject({ ...request, headers: bearer(apiToken) });
                expect(raw.statusCode, raw.body).toBe(403);
            }

            const read = await askThroughMcp(action.reports, {});
            expect(read.isError, JSON.stringify(read.value)).toBe(false);
            expect(CommunityIndexReportsV1Schema.parse(read.value).reports).toMatchObject([{ id: reportId, slug, details: 'Looks copied' }]);

            const executed = { status: 'executed', execution: { ok: true, result: { ok: true } } };
            expect(await askAndApprove(action.restrict, { slug, reason })).toMatchObject(executed);
            expect((await listing()).status).toBe('restricted');
            expect(await askAndApprove(action.restore, { slug, reason })).toMatchObject(executed);
            expect((await listing()).status).toBe('live');
            expect(await askAndApprove(action.dismiss, { reportId, reason })).toMatchObject(executed);
            expect(await report()).toEqual({ status: 'dismissed' });
            expect(await askAndApprove(action.purge, { slug, reason })).toMatchObject(executed);
            expect(await listing()).toEqual({ status: 'purged', versions: [{ byteSize: 0n }] });

            const events = await db.homeAdministrationEvent.findMany({ where: { actorAccountId: home.accountId }, orderBy: [{ at: 'asc' }, { id: 'asc' }], select: { action: true } });
            expect(events.map(event => event.action)).toEqual(['community_index.listing.restricted', 'community_index.listing.restored',
                'community_index.report.dismissed', 'community_index.listing.purged']);
        } finally { await ingress?.close(); await home.close(); }
    });
}, 180_000);
