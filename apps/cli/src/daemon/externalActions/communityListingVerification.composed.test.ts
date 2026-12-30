import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { buildAccountStoredContentCompatibilityHttpHeadersV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION, encodeBase64 } from '@happier-dev/protocol';
import { AccountSettingsV2UpdateResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { parseExternalActionResponseEnvelopeV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, COMMUNITY_INDEX_ACTION_IDS_V1 as action } from '@happier-dev/protocol/actions/actionIds';
import { normalizeActionsSettingsV1, setActionApprovalOverride } from '@happier-dev/protocol/actions/actionSettings';
import { getActionSpec, listActionSpecMcpToolBindings } from '@happier-dev/protocol/actions/actionSpecs';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { CommunityIndexPublishInputV1Schema, CommunityIndexReviewedPublicationV1Schema, RegistryAssetPackPayloadV1Schema } from '@happier-dev/protocol/registries';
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
import { configuration, reloadConfiguration } from '@/configuration';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createCliApprovalsArtifactStore } from '@/session/actions/approvals/artifactStore';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import * as installationStore from '@/daemon/identity/store';
import { resetInMemoryAccountSettingsContextForTests } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { refreshAccountSettingsForMinimumVersion } from '@/settings/accountSettings/refreshAccountSettingsForMinimumVersion';

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
afterEach(() => { vi.restoreAllMocks(); resetInMemoryAccountSettingsContextForTests(); });

it('projects only operator-granted verification through fresh public reads and revokes through admitted MCP', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'community-verification-', env: {
        HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED: 'true',
        HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: 'true',
        HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_SETTINGS_AT_REST: 'none',
    } }, async () => {
        let app!: Fastify;
        // Reuse the real Home dispatcher, paired Machine, Socket and daemon
        // receiver. Danger Actions retain their incumbent approval carrier.
        const home = await createDeploymentSocketHome({ configureApp: indexApp => {
            app = indexApp;
            registerAutomationActionIndexRoutes(app);
            registerCommunityIndexRoutes(app);
            registerRemoteMcpRoutes(app);
        } });
        let ingress: Awaited<ReturnType<typeof createS0DeploymentDaemonIngress>> | undefined;
        try {
            // This paired Machine fixture uses the Home identity as its local profile id.
            // Select that saved profile so the settings refresh reaches the receiving daemon's scope.
            const { profile } = await adoptServerProfileHomeConnectionDescriptor({
                descriptor: { v: 1, homeServerIdentityId: home.serverId,
                    canonicalServerUrl: home.baseUrl, revision: 1, endpoints: [{ kind: 'https', url: home.baseUrl }] },
                expectedProfileId: home.serverId, createIfMissing: true, observation: 'exact', use: true,
            });
            reloadConfiguration();
            expect(configuration.activeServerId).toBe(profile.id);
            // Installation keys live at the OS boundary; all admission,
            // requester projection, signing and execution remain real.
            vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({ version: 1, createdAt: 1,
                installationId: home.installationId, publicKey: encodeBase64(home.keys.publicKey, 'base64url'),
                privateKey: encodeBase64(home.keys.secretKey, 'base64url') });
            // No Agent Session runs here; every caller below is an API token or a person.
            ingress = await createS0DeploymentDaemonIngress({ home, isSessionCallerCurrent: async () => false });
            const publisher = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
            const operator = await db.account.findUniqueOrThrow({ where: { id: home.accountId } });
            expect(operator.homeRole).toBe('member');
            const native = await auth.createToken(publisher.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
            const operatorToken = await auth.createToken(operator.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
            const directory = await auth.createToken(operator.id, undefined, { kind: 'account_directory', authority: 'present_user', signIn: 'new' });
            const mint = await app.inject({ method: 'POST', url: '/v1/account-directory/community-index/publisher-credential', headers: bearer(directory) });
            expect(mint.statusCode, mint.body).toBe(200);
            const slug = 'verified-asset';
            const payload = RegistryAssetPackPayloadV1Schema.parse({ kind: 'asset', version: '1', itemType: 'icon',
                items: [{ id: 'notes', label: 'Notes', mediaType: 'image/png', contentBase64: 'AAAA' }] });
            const publish = await app.inject({ method: 'POST', url: '/v1/community-index/listings', headers: bearer(native),
                payload: CommunityIndexPublishInputV1Schema.parse({ slug, kind: payload.kind, version: payload.version, payload,
                    title: 'Release notes', summary: '', markdownDescription: '', galleryKeys: [], tags: [], cover: null,
                    category: null, license: 'CC0-1.0', publisherByline: 'Release author' }) });
            expect(publish.statusCode, publish.body).toBe(201);
            const paths = ['/v1/community-index/catalog.json', `/v1/community-index/listings/${slug}`, `/v1/community-index/listings/${slug}/versions/1`];
            const read = async (tags?: readonly string[]) => Promise.all(paths.map(async (url, index) => {
                const response = await app.inject({ url, ...(tags ? { headers: { 'if-none-match': tags[index] } } : {}) });
                expect(response.statusCode, response.body).toBe(200);
                const body = response.json();
                const summary = url.endsWith('catalog.json') ? body.items[0].summary : body.summary;
                return { publisher: summary.publisher, etag: String(response.headers.etag) };
            }));
            const initial = await read();
            for (const row of initial) expect(row.publisher).toEqual({ name: 'Release author', accountId: publisher.id });
            const reviewedVersionOne = { version: '1', publisherByline: 'Release author' };
            const grantPath = `/v1/community-index/operator/listings/${slug}/verification/grant`;
            const revokePath = `/v1/community-index/operator/listings/${slug}/verification/revoke`;
            const publisherRefusal = await app.inject({ method: 'POST', url: grantPath, headers: bearer(native), payload: { reason: 'Self verification', reviewedPublication: reviewedVersionOne } });
            expect(publisherRefusal.statusCode, publisherRefusal.body).toBe(403);
            expect(publisherRefusal.json()).toEqual({ error: 'home_governance_forbidden' });
            const apiToken = (await auth.createApiToken({ accountId: operator.id, tokenId: randomUUID(), label: plainPrivateLabel('Verification'),
                // A full token follows the approval settings, which this journey changes.
                grant: API_TOKEN_FULL_GRANT_V1 })).token;
            const grantInput = { slug, reason: 'Reviewed source', reviewedPublication: reviewedVersionOne };
            const invokeGrant = async (input = grantInput) => {
                const response = await app.inject({ method: 'POST', url: `/v1/actions/${action.verificationGrant}`, headers: bearer(apiToken),
                    payload: { v: 1, requestId: randomUUID(), target: { kind: 'machine', machineId: home.machineId }, input } });
                expect(response.statusCode, response.body).toBe(200);
                const envelope = parseExternalActionResponseEnvelopeV1(response.json());
                expect(envelope, response.body).not.toBeNull();
                if (!envelope) throw new Error('Expected the canonical Action response');
                return envelope.execution;
            };
            // The default danger policy publishes a real approval Artifact through the
            // receiver. Admission has not yet granted the operator effect.
            const pending = await invokeGrant();
            if (!pending.ok) {
                throw new Error(`Verify approval declined: ${JSON.stringify(pending)}`);
            }
            expect(pending.result).toMatchObject({ kind: 'approval_request_created', actionId: action.verificationGrant });
            const approval = ActionApprovalRequestCreatedResultSchema.parse(pending.result);
            expect(await db.artifact.findUniqueOrThrow({
                where: { id: approval.artifactId }, select: { accountId: true },
            })).toEqual({ accountId: operator.id });
            const credentials = readS0ControllerCredentials({ ...home, token: operatorToken });
            const approvals = createCliApprovalsArtifactStore({
                credentials,
                serverIdentityId: home.serverId, serverHttpBaseUrl: home.baseUrl,
            });
            const readApproval = (artifactId: string) => runWithServerHttpBaseUrl(home.baseUrl, () => approvals.approvalsGet({
                artifactId,
            }));
            const executor = createCliActionExecutorFromCredentials({
                credentials, readCredentials: async () => credentials, externalActionClient: true,
                serverId: home.serverId, serverIdentityId: home.serverId, serverApiUrl: home.baseUrl,
            });
            const approve = async (artifactId: string) => {
                const decision = await executor.execute(APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, { artifactId, decision: 'approve' }, {
                    surface: 'cli', authority: 'present_user', actionRequestId: randomUUID(),
                    runtimeAccountId: operator.id, serverId: home.serverId, serverIdentityId: home.serverId,
                    presentUserConfirmation: { actionId: APPROVAL_REQUEST_DECIDE_ACTION_ID_V1 },
                });
                if (!decision.ok) throw new Error(`Verify approval decision refused: ${decision.errorCode}`);
                return ApprovalRequestV2Schema.parse(await readApproval(artifactId));
            };
            const reopened = await readApproval(approval.artifactId);
            expect(ApprovalRequestV2Schema.parse(reopened)).toMatchObject({
                status: 'open', actionId: action.verificationGrant, actionArgs: grantInput,
                executionOriginV1: { accountId: operator.id, machineId: home.machineId, surface: 'api', authority: 'account_automation' },
            });
            expect(await db.communityIndexListing.findUniqueOrThrow({ where: { slug }, select: { verified: true } })).toEqual({ verified: false });
            expect(await db.homeAdministrationEvent.count({ where: { actorAccountId: operator.id } })).toBe(0);
            for (const row of await read()) expect(row.publisher).toEqual({ name: 'Release author', accountId: publisher.id });
            // This nonoperator owns the receiving Machine, so Machine access cannot
            // conceal the real cross-person governance refusal on another publisher.
            expect(await approve(approval.artifactId)).toMatchObject({
                status: 'failed', execution: { ok: false, errorCode: 'home_governance_forbidden' },
            });
            const setGrantApproval = async (approvalRequired: boolean, expectedVersion: number) => {
                const settings = setActionApprovalOverride({
                    settings: normalizeActionsSettingsV1({ v: 1 }),
                    actionId: action.verificationGrant, surface: 'api', approvalRequired,
                });
                const preference = await app.inject({ method: 'POST', url: '/v2/account/settings', headers: {
                    ...bearer(operatorToken),
                    ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
                }, payload: { expectedVersion, content: { t: 'plain', v: { actionsSettingsV1: settings } } } });
                expect(preference.statusCode, preference.body).toBe(200);
                const saved = AccountSettingsV2UpdateResponseSchema.parse(preference.json());
                if (!saved.success) throw new Error('Verification Settings write did not settle');
                // This socket fixture starts the Action receiver without the daemon's
                // version-hint listener. Use the same refresh owner with Home's version.
                const observed = await runWithServerHttpBaseUrl(home.baseUrl, () => refreshAccountSettingsForMinimumVersion({
                    credentials: readS0ControllerCredentials({ ...home, token: home.daemonToken ?? home.token }),
                    minSettingsVersion: saved.version, mode: 'blocking',
                }));
                expect(observed).toMatchObject({
                    source: 'network', settingsVersion: saved.version, settings: { actionsSettingsV1: settings },
                });
                return saved.version;
            };
            const settingsVersion = await setGrantApproval(false, operator.settingsVersion);
            expect(await invokeGrant()).toMatchObject({ ok: false, errorCode: 'home_governance_forbidden' });
            expect(await db.communityIndexListing.findUniqueOrThrow({ where: { slug }, select: { verified: true } })).toEqual({ verified: false });
            await db.account.update({ where: { id: operator.id }, data: { homeRole: 'owner' } });
            // Directory and publisher credentials stay refused even when their
            // Account is now an operator; these are not native operator sign-ins.
            for (const token of [directory, mint.json().token]) {
                const refused = await app.inject({ method: 'POST', url: grantPath, headers: bearer(token), payload: { reason: 'Wrong credential purpose', reviewedPublication: reviewedVersionOne } });
                expect(refused.statusCode, refused.body).toBe(403);
            }
            const raw = await app.inject({ method: 'POST', url: grantPath, headers: bearer(apiToken), payload: { reason: 'Not admitted', reviewedPublication: reviewedVersionOne } });
            expect(raw.statusCode).toBe(403);
            expect(raw.json()).toEqual({ error: 'present_user_required' });
            expect(await invokeGrant()).toMatchObject({ ok: true, result: { ok: true } });
            const repeated = await app.inject({ method: 'POST', url: grantPath, headers: bearer(operatorToken), payload: { reason: grantInput.reason, reviewedPublication: grantInput.reviewedPublication } });
            expect(repeated.statusCode, repeated.body).toBe(200);
            const verified = await read(initial.map(row => row.etag));
            for (const row of verified) expect(row.publisher).toEqual({ name: 'Release author', accountId: publisher.id, verification: 'happier-reviewed' });
            const peer = await app.inject({ method: 'POST', url: revokePath, headers: bearer(native), payload: { reason: 'Foreign change' } });
            expect(peer.statusCode).toBe(403);
            expect(peer.json()).toEqual({ error: 'home_governance_forbidden' });
            const revokeInput = { slug, reason: 'Review withdrawn' };
            const toolName = getActionSpec(action.verificationRevoke).bindings?.mcpToolName;
            if (!toolName) throw new Error('Expected the Verify revoke MCP tool');
            expect(listActionSpecMcpToolBindings()).toContainEqual([toolName, action.verificationRevoke]);
            const mcp = await app.inject(remoteMcpTestRequest({ method: 'POST', url: '/mcp', headers: bearer(apiToken),
                payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
                    name: toolName, arguments: revokeInput,
                } } }));
            expect(mcp.statusCode).toBe(200);
            const frame = readRemoteMcpTestResponse(mcp) as {
                error?: { code: number; message: string };
                result?: { isError?: boolean; content: { type: string; text: string }[] };
            };
            if (!frame.result) throw new Error(`Verify revoke MCP response: ${frame.error?.code}: ${frame.error?.message.slice(0, 180)}`);
            expect(frame.result.isError).toBe(true);
            expect(frame.result.content[0]).toMatchObject({ type: 'text' });
            const revocation = JSON.parse(frame.result.content[0].text) as {
                errorCode: string; details?: { artifactId: string; status: string };
            };
            expect(revocation).toMatchObject({
                errorCode: 'approval_required', details: { artifactId: expect.any(String), status: 'open' },
            });
            if (!revocation.details) throw new Error('Verify revoke MCP approval did not include its Artifact ID');
            const artifactId = revocation.details.artifactId;
            expect(ApprovalRequestV2Schema.parse(await readApproval(artifactId))).toMatchObject({
                status: 'open', actionId: action.verificationRevoke, actionArgs: revokeInput,
                executionOriginV1: { accountId: operator.id, surface: 'mcp', authority: 'account_automation' },
            });
            expect(await db.communityIndexListing.findUniqueOrThrow({ where: { slug }, select: { verified: true } })).toEqual({ verified: true });
            expect(await approve(artifactId)).toMatchObject({
                status: 'executed', execution: { ok: true, result: { ok: true } },
            });
            for (const row of await read(verified.map(row => row.etag))) expect(row.publisher).toEqual({ name: 'Release author', accountId: publisher.id });
            const events = await db.homeAdministrationEvent.findMany({ where: { actorAccountId: operator.id }, orderBy: [{ at: 'asc' }, { id: 'asc' }],
                select: { action: true, targetId: true, summary: true } });
            const listing = await db.communityIndexListing.findUniqueOrThrow({ where: { slug }, select: { id: true } });
            expect(events).toEqual([
                { action: 'community_index.listing.verification.granted', targetId: listing.id, summary: { slug, reason: 'Reviewed source' } },
                { action: 'community_index.listing.verification.revoked', targetId: listing.id, summary: { slug, reason: 'Review withdrawn' } },
            ]);
            // A native operator route remains the same authority as the admitted surfaces.
            expect((await app.inject({ method: 'POST', url: grantPath, headers: bearer(operatorToken), payload: { reason: 'Re-reviewed', reviewedPublication: reviewedVersionOne } })).statusCode).toBe(200);
            // The mark covers the content and publisher name the operator reviewed, and nothing the publisher changes afterwards.
            const isVerified = async () => (await db.communityIndexListing.findUniqueOrThrow({ where: { slug }, select: { verified: true } })).verified;
            const publishVersion = async (version: string) => {
                const response = await app.inject({ method: 'POST', url: `/v1/community-index/listings/${slug}/versions`, headers: bearer(native),
                    payload: { version, payload: { ...payload, version } } });
                expect(response.statusCode, response.body).toBe(201);
            };
            const updateListing = async (patch: object) => {
                const response = await app.inject({ method: 'PATCH', url: `/v1/community-index/listings/${slug}`, headers: bearer(native), payload: patch });
                expect(response.statusCode, response.body).toBe(200);
            };
            await publishVersion('1');
            await updateListing({ summary: 'Icons for notes', publisherByline: 'Release author' });
            expect(await isVerified()).toBe(true);
            await publishVersion('2');
            expect(await isVerified()).toBe(false);
            expect((await app.inject({ method: 'POST', url: grantPath, headers: bearer(operatorToken), payload: { reason: 'Reviewed version 2', reviewedPublication: { ...reviewedVersionOne, version: '2' } } })).statusCode).toBe(200);
            await updateListing({ publisherByline: 'Another name', expectedGalleryKeys: [], galleryKeys: [] });
            expect(await isVerified()).toBe(false);
            const review = async () => {
                const response = await app.inject({ url: `/v1/community-index/operator/reports?slug=${slug}`,
                    headers: bearer(operatorToken) });
                expect(response.statusCode, response.body).toBe(200);
                return CommunityIndexReviewedPublicationV1Schema.parse(response.json().reviewedPublication);
            };
            const requestGrant = (reason: string, reviewedPublication: Awaited<ReturnType<typeof review>>) => ({ slug, reason, reviewedPublication });
            const grantFromReview = ({ slug: _slug, ...body }: typeof grantInput) =>
                app.inject({ method: 'POST', url: grantPath, headers: bearer(operatorToken), payload: body });
            const expectUngrant = async (reason: string, publisherByline: string) => {
                expect.soft(await isVerified(), reason).toBe(false);
                const grants = await db.homeAdministrationEvent.findMany({
                    where: { actorAccountId: operator.id, action: 'community_index.listing.verification.granted' },
                    select: { summary: true },
                });
                expect.soft(grants, reason).not.toContainEqual({ summary: { slug, reason } });
                for (const row of await read()) {
                    expect.soft(row.publisher, reason).toEqual({ name: publisherByline, accountId: publisher.id });
                }
            };
            const cases = [
                { reason: 'Version review', before: { version: '2', publisherByline: 'Another name' },
                    edit: () => publishVersion('3'), after: { version: '3', publisherByline: 'Another name' } },
                { reason: 'Byline review', before: { version: '3', publisherByline: 'Another name' },
                    edit: () => updateListing({ publisherByline: 'Release author' }), after: { version: '3', publisherByline: 'Release author' } },
                { reason: 'Version approval', before: { version: '3', publisherByline: 'Release author' },
                    edit: () => publishVersion('4'), after: { version: '4', publisherByline: 'Release author' }, pending: true },
                { reason: 'Byline approval', before: { version: '4', publisherByline: 'Release author' },
                    edit: () => updateListing({ publisherByline: 'Another name' }), after: { version: '4', publisherByline: 'Another name' }, pending: true },
            ];
            await setGrantApproval(true, settingsVersion);
            for (const scenario of cases) {
                const reviewed = await review();
                expect(reviewed).toEqual(scenario.before);
                const input = requestGrant(scenario.reason, reviewed);
                let approvalId: string | undefined;
                if (scenario.pending) {
                    const execution = await invokeGrant(input);
                    if (!execution.ok) throw new Error(`Approval admission failed: ${execution.errorCode}`);
                    approvalId = ActionApprovalRequestCreatedResultSchema.parse(execution.result).artifactId;
                    expect(ApprovalRequestV2Schema.parse(await readApproval(approvalId))).toMatchObject({ status: 'open', actionArgs: input });
                }
                await scenario.edit();
                if (approvalId) {
                    expect.soft(await approve(approvalId), scenario.reason).toMatchObject({
                        status: 'failed', execution: { ok: false, errorCode: 'community_index_publication_changed' },
                    });
                } else {
                    const refused = await grantFromReview(input);
                    expect.soft({ status: refused.statusCode, body: refused.json() }, scenario.reason)
                        .toEqual({ status: 409, body: { error: 'community_index_publication_changed' } });
                }
                await expectUngrant(scenario.reason, scenario.after.publisherByline);
                const fresh = await review();
                expect(fresh).toEqual(scenario.after);
                await updateListing({ markdownDescription: 'Updated notes' });
                const accepted = await grantFromReview(requestGrant('Fresh review', fresh));
                expect(accepted.statusCode, accepted.body).toBe(200);
                expect(await isVerified()).toBe(true);
            }
        } finally { await ingress?.close(); await home.close(); }
    });
}, 180_000);
