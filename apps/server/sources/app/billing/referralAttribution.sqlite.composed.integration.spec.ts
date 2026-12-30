import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import {
    APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, APPROVAL_REQUEST_GET_ACTION_ID_V1, CUSTOMER_REFERRAL_CLAIM_ACTION_ID, CUSTOMER_REFERRAL_LINK_ACTION_ID,
} from '@happier-dev/protocol/actions/actionIds';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ACTION_EXECUTE_TOOL_NAME } from '@happier-dev/protocol/actions/actionInvokeInput';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { normalizeActionsSettingsV1, setActionApprovalOverride } from '@happier-dev/protocol/actions/actionSettings';
import { ApprovalRequestGetResultV1Schema } from '@happier-dev/protocol/approvals/approvalRequestPublicRead';
import { CUSTOMER_REFERRAL_LINK_PATH, CustomerReferralLinkV1Schema } from '@happier-dev/protocol/plans/accountPlanV1';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { registerAccountProfileRoute } from '@/app/api/routes/account/registerAccountProfileRoute';
import { registerAccountSettingsRoutes } from '@/app/api/routes/account/registerAccountSettingsRoutes';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { featuresRoutes } from '@/app/api/routes/features/featuresRoutes';
import { registerRemoteMcpRoutes } from '@/app/api/routes/mcp/registerRemoteMcpRoutes';
import { readRemoteMcpTestResponse, remoteMcpTestRequest } from '@/app/api/routes/mcp/remoteMcpTestWire';
import { registerSessionListingRoutes } from '@/app/api/routes/session/registerSessionListingRoutes';
import type { Fastify as AppFastify } from '@/app/api/types';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { auth } from '@/app/auth/auth';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { createActionToolExecutorBridge } from '../../../../cli/src/agent/tools/happierTools/createActionToolExecutorBridge';
import { runWithServerHttpBaseUrl } from '../../../../cli/src/api/client/serverHttpBaseUrl';
import { createAccountServerActionDeps } from '../../../../cli/src/api/accountServerActionDeps';
import { createDaemonApprovalExecutionOriginCurrentnessFromCredentials } from '../../../../cli/src/daemon/externalActions/daemonExternalActionTargetResolver';
import { createCliActionExecutor } from '../../../../cli/src/session/actions/createCliActionExecutor';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { preparePlainAccountApiTokenLabel } from '@/testkit/privateLabelFixture';

import { billingRoutes } from './registerBillingRoutes';

const productId = '11111111-1111-4111-8111-111111111101';
const yearlyProductId = '11111111-1111-4111-8111-111111111102';
const plusProductId = '11111111-1111-4111-8111-111111111103';
const env = {
    POLAR_ACCESS_TOKEN: 'polar_oat_referral_test',
    POLAR_WEBHOOK_SECRET: 'whsec_referral_test',
    HAPPIER_PLANS__CONFIG: JSON.stringify({
        v: 1, graceDays: 0, teams: null,
        supporter: { suggestedMonthlyMinor: 500, minimumMinor: 300, currency: 'usd',
            presets: { monthly: [500], once: [500] }, polarProductIds: { once: productId } },
        plans: [{ id: 'pro', name: 'Pro', limits: { sessionRetentionDays: 90, subagentRetentionDays: 30,
            toolOutputRetentionDays: 30, pinnedSessions: 100, artifactStorageBytes: 1_000_000_000 },
        prices: [{ interval: 'month', amountMinor: 1900, currency: 'usd', polarProductId: productId }] },
        { id: 'plus', name: 'Plus', limits: { sessionRetentionDays: 90, subagentRetentionDays: 30,
            toolOutputRetentionDays: 30, pinnedSessions: 100, artifactStorageBytes: 1_000_000_000 },
        prices: [{ interval: 'month', amountMinor: 699, currency: 'usd', polarProductId: plusProductId },
            { interval: 'year', amountMinor: 6900, currency: 'usd', polarProductId: yearlyProductId }] }],
    }),
};

describe('first-touch web subscription referral attribution', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-referral-', initAuth: true, initEncrypt: true,
            env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
    }, 120_000);
    beforeEach(() => harness.resetEnv());
    afterAll(async () => harness?.close());

    it('keeps one verified code and sends it only on a web plan subscription within 90 days', async () => {
        const checkouts: Array<Record<string, unknown>> = [];
        const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (path === '/v1/subscriptions/' || path === '/v1/orders/') {
                return Response.json({ items: [], pagination: { total_count: 0, max_page: 1 } });
            }
            if (path !== '/v1/checkouts/') return new Response('{}', { status: 404 });
            checkouts.push(JSON.parse(String(init?.body)));
                return Response.json({ url: 'https://buy.polar.sh/referral-session' });
        });
        const app = createAuthenticatedTestApp();
        billingRoutes(app, { env, fetchImpl });
        const account = await db.account.create({ data: { id: randomUUID(), encryptionMode: 'plain' } });
        const other = await db.account.create({ data: { id: randomUUID(), encryptionMode: 'plain' } });
        try {
            const address = await app.listen({ host: '127.0.0.1', port: 0 });
            const post = (accountId: string, path: string, payload: unknown, cookie?: string) => fetch(`${address}${path}`, {
                method: 'POST',
                headers: { 'x-test-user-id': accountId, 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
                body: JSON.stringify(payload),
            });
            expect((await post(other.id, '/v1/account/referral-attribution', { referralCode: randomUUID() })).status).toBe(404);
            await expect(db.accountReferralAttribution.findUnique({ where: { accountId: other.id } })).resolves.toBeNull();

            expect((await post(other.id, '/v1/billing/checkout', {
                product: 'plan:pro:month', returnUrl: 'https://app.happier.dev/settings/plan',
            }, 'affonso_referral=unverified-click')).status).toBe(200);
            expect(checkouts.shift()?.metadata).toEqual({ reference_id: other.id });
            await expect(db.accountReferralAttribution.findUnique({ where: { accountId: other.id } })).resolves.toBeNull();

            const checkout = (product: string, returnUrl = 'https://app.happier.dev/settings/plan', cookie?: string) =>
                post(account.id, '/v1/billing/checkout', { product, returnUrl }, cookie);
            await db.accountReferralAttribution.create({
                data: { accountId: account.id, source: 'affiliate', referralCode: 'verified-first-touch-id' },
            });

            expect((await checkout('plan:pro:month', undefined, 'affonso_referral=later-cookie-id')).status).toBe(200);
            expect(checkouts[0]?.metadata).toEqual({ reference_id: account.id, affonso_referral: 'verified-first-touch-id' });
            expect((await checkout('plan:pro:month', 'happier://settings/plan')).status).toBe(200);
            expect(checkouts[1]?.metadata).toEqual({ reference_id: account.id });
            expect((await post(account.id, '/v1/billing/checkout', { product: 'supporter:once', amountCents: 500,
                returnUrl: 'https://app.happier.dev/settings/plan' })).status).toBe(200);
            expect(checkouts[2]?.metadata).toEqual({ reference_id: account.id });

            const dayMs = 24 * 60 * 60 * 1000;
            const setClaimAge = (days: number) => db.accountReferralAttribution.update({
                where: { accountId: account.id },
                data: { createdAt: new Date(Date.now() - days * dayMs) },
            });
            await setClaimAge(89);
            expect((await checkout('plan:pro:month')).status).toBe(200);
            expect(checkouts[3]?.metadata).toEqual({ reference_id: account.id, affonso_referral: 'verified-first-touch-id' });
            await setClaimAge(91);
            expect((await checkout('plan:pro:month')).status).toBe(200);
            expect(checkouts[4]?.metadata).toEqual({ reference_id: account.id });

            await setClaimAge(1);
            expect((await checkout('plan:plus:month')).status).toBe(200);
            expect((await checkout('plan:plus:year')).status).toBe(200);
            const verifiedAttribution = { reference_id: account.id, affonso_referral: 'verified-first-touch-id' };
            expect(checkouts.slice(5)).toEqual([plusProductId, yearlyProductId].map(id => ({
                products: [id], external_customer_id: account.id, success_url: 'https://app.happier.dev/settings/plan',
                metadata: verifiedAttribution, allow_discount_codes: false,
            })));
        } finally {
            await app.close();
        }
    });

    it('issues the own link without a question and claims through approval or saved Allow for the Session requester on a differently owned Machine', async () => {
        const installed = await db.account.create({ data: { encryptionMode: 'plain' } });
        const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machineId = randomUUID();
        const sessionId = randomUUID();
        const serverId = await getOrCreateServerIdentityId();
        await db.machine.create({ data: { id: machineId, accountId: installed.id, metadata: '{}' } });
        await db.session.create({ data: { id: sessionId, tag: sessionId, accountId: requester.id, encryptionMode: 'plain',
            metadata: JSON.stringify({ machineId }) } });
        const providerAccounts: string[] = [];
        const fetchImpl = vi.fn<typeof fetch>(async input => {
            const url = new URL(String(input));
            if (url.pathname !== '/v1/subscriptions/' && url.pathname !== '/v1/orders/') {
                throw new Error('Unexpected referral provider operation');
            }
            providerAccounts.push(url.searchParams.get('metadata[reference_id]') ?? '');
            return Response.json({ items: [], pagination: { total_count: 0, max_page: 1 } });
        });
        const app = Fastify({ logger: false }) as unknown as AppFastify;
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        enableAuthentication(app);
        registerAccountProfileRoute(app);
        registerAccountEncryptionRoutes(app);
        registerAccountSettingsRoutes(app);
        artifactsRoutes(app);
        featuresRoutes(app);
        registerRemoteMcpRoutes(app);
        registerSessionListingRoutes(app);
        billingRoutes(app, { env, fetchImpl });
        try {
            const endpoint = await app.listen({ host: '127.0.0.1', port: 0 });
            let settings = normalizeActionsSettingsV1();
            const host = async (accountId: string) => {
                const token = await auth.createToken(accountId, undefined, { kind: 'account', authority: 'present_user', signIn: { none: 'readiness' } });
                const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
                const target = { serverId, serverIdentityId: serverId, serverHttpBaseUrl: endpoint };
                const executor = createCliActionExecutor({ token, credentials, sessionId: '', mode: 'plain', ctx: null, ...target,
                    accountServerActionDeps: createAccountServerActionDeps({ token, credentials, ...target }),
                    actionsSettingsProvider: { getActionsSettings: () => settings, getAccountSettings: () => ({}) },
                    isApprovalExecutionOriginCurrent: createDaemonApprovalExecutionOriginCurrentnessFromCredentials({
                        credentials, machineId, serverId, serverApiUrl: endpoint,
                        resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: serverId, machineId }),
                        resolveCurrentPermissionMode: async () => 'default',
                        // The running Session turn and its connection are the transport boundary of this test.
                        isSessionCallerCurrent: async ({ caller }) => (await db.session.findUnique({
                            where: { id: caller.sessionId }, select: { accountId: true },
                        }))?.accountId === accountId,
                    }),
                });
                const context = { surface: 'cli' as const, authority: 'present_user' as const, runtimeAccountId: accountId,
                    serverId, serverIdentityId: serverId, actionCaller: { kind: 'host' as const } };
                const execute: typeof executor.execute = (actionId, input, overrides) => runWithServerHttpBaseUrl(endpoint,
                    () => executor.execute(actionId, input, { ...context, ...overrides }));
                return { execute, context, decide: (artifactId: string) => execute(APPROVAL_REQUEST_DECIDE_ACTION_ID_V1,
                    { artifactId, decision: 'approve' }) };
            };
            const issuer = await host(installed.id);
            const claimant = await host(requester.id);
            const ownSessionId = randomUUID();
            await db.session.create({ data: { id: ownSessionId, tag: ownSessionId, accountId: installed.id, encryptionMode: 'plain',
                metadata: JSON.stringify({ machineId }) } });
            const ownAgent = { surface: 'agent' as const, authority: 'account_automation' as const, callerPermissionMode: 'default' as const,
                defaultSessionId: ownSessionId, defaultSessionMachineId: machineId,
                actionCaller: { kind: 'session' as const, sessionId: ownSessionId, starterDepth: 0, turnDepth: 0 } };
            // A guest's turn in the owner's Session never reads the owner's link.
            expect(await issuer.execute(CUSTOMER_REFERRAL_LINK_ACTION_ID, {}, { ...ownAgent,
                actionRequestAttributionV1: { requestRef: 'guest-message', requester: { serverId, accountId: requester.id },
                    persona: { serverId, sessionId: ownSessionId }, origin: null },
            })).toMatchObject({ ok: false, errorCode: 'permission_denied' });
            expect((await db.account.findUniqueOrThrow({ where: { id: installed.id } })).customerReferralCode).toBeNull();
            const issued = await issuer.execute(CUSTOMER_REFERRAL_LINK_ACTION_ID, {}, ownAgent);
            expect(issued, JSON.stringify(issued)).toMatchObject({ ok: true, result: { code: expect.any(String), url: expect.any(String) } });
            const { code } = CustomerReferralLinkV1Schema.parse(issued.ok && issued.result);
            expect((await db.account.findUniqueOrThrow({ where: { id: installed.id } })).customerReferralCode).toBe(code);

            const mcpToken = await auth.createToken(requester.id, undefined, { kind: 'terminal',
                authority: 'account_automation', signIn: { none: 'readiness' } });
            const pat = await auth.createApiToken({
                accountId: requester.id, tokenId: randomUUID(),
                label: await preparePlainAccountApiTokenLabel(requester.id, 'Referral MCP catalog'),
            });
            const tokenLink = await app.inject({ method: 'POST', url: CUSTOMER_REFERRAL_LINK_PATH,
                headers: { authorization: `Bearer ${pat.token}` }, payload: {},
            });
            expect(tokenLink.statusCode).toBe(200);
            const tokenCode = CustomerReferralLinkV1Schema.parse(tokenLink.json()).code;
            expect(tokenCode).not.toBe(code);
            expect((await db.account.findUniqueOrThrow({ where: { id: requester.id } })).customerReferralCode).toBe(tokenCode);
            expect(await issuer.execute(CUSTOMER_REFERRAL_CLAIM_ACTION_ID, { referralCode: tokenCode }, { ...ownAgent,
                actionRequestAttributionV1: { requestRef: 'guest-claim', requester: { serverId, accountId: requester.id },
                    persona: { serverId, sessionId: ownSessionId }, origin: null },
            })).toMatchObject({ ok: false, errorCode: 'permission_denied' });
            const referralTool = getActionSpec(CUSTOMER_REFERRAL_CLAIM_ACTION_ID).bindings?.mcpToolName;
            const listTools = async (token: string) => {
                const reply = await app.inject(remoteMcpTestRequest({ method: 'POST', url: '/mcp',
                    headers: { authorization: `Bearer ${token}` },
                    payload: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: { query: referralTool } },
                }));
                expect(reply.statusCode).toBe(200);
                return (readRemoteMcpTestResponse(reply) as { result: { tools: { name: string }[] } }).result.tools;
            };
            expect(await listTools(mcpToken)).toContainEqual(expect.objectContaining({ name: referralTool }));
            expect(await listTools(pat.token)).not.toContainEqual(expect.objectContaining({ name: referralTool }));
            const mcp = await app.inject(remoteMcpTestRequest({ method: 'POST', url: '/mcp',
                headers: { authorization: `Bearer ${mcpToken}` }, payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
                    name: referralTool,
                    arguments: { referralCode: code },
                } } }));
            expect(mcp.statusCode, mcp.body).toBe(200);
            const frame = readRemoteMcpTestResponse(mcp) as { result: { content: { text: string }[] } };
            const mcpApproval = JSON.parse(frame.result.content[0]!.text);
            expect(mcpApproval).toMatchObject({ errorCode: 'approval_required', details: { artifactId: expect.any(String) } });
            const readClaim = async (artifactId: string) => {
                const result = await claimant.execute(APPROVAL_REQUEST_GET_ACTION_ID_V1, { artifactId });
                return ApprovalRequestGetResultV1Schema.parse(result.ok && result.result).request;
            };
            expect(await readClaim(mcpApproval.details.artifactId)).toMatchObject({ status: 'open' });

            const agent = { ...claimant.context, surface: 'agent' as const, authority: 'account_automation' as const,
                defaultSessionId: sessionId, defaultSessionMachineId: machineId,
                actionCaller: { kind: 'session' as const, sessionId, starterDepth: 0, turnDepth: 0 } };
            const bridge = createActionToolExecutorBridge({ surface: 'agent', defaultSessionMachineId: machineId,
                resolveCallerPermissionMode: () => 'default',
                executor: { execute: (actionId, input, context) => claimant.execute(actionId, input, {
                    ...agent, ...context, actionCaller: agent.actionCaller,
                }) } });
            const agentAsk = await bridge.executeActionByToolName(ACTION_EXECUTE_TOOL_NAME, {
                actionId: CUSTOMER_REFERRAL_CLAIM_ACTION_ID, input: { referralCode: code },
            }, sessionId, { actionRequestId: randomUUID() });
            expect(agentAsk).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
            const claim = ActionApprovalRequestCreatedResultSchema.parse(agentAsk.ok && agentAsk.result);
            expect(await readClaim(claim.artifactId)).toMatchObject({ status: 'open',
                executionOriginV1: { accountId: requester.id, caller: { kind: 'session', sessionId } },
            });
            expect(await issuer.decide(claim.artifactId)).toMatchObject({ ok: false, errorCode: 'approval_not_found' });
            expect(await db.accountReferralAttribution.findUnique({ where: { accountId: requester.id } })).toBeNull();
            expect(providerAccounts).toEqual([]);
            settings = setActionApprovalOverride({ settings, actionId: CUSTOMER_REFERRAL_CLAIM_ACTION_ID,
                surface: 'agent', approvalRequired: false });
            expect(await bridge.executeActionByToolName(ACTION_EXECUTE_TOOL_NAME, {
                actionId: CUSTOMER_REFERRAL_CLAIM_ACTION_ID, input: { referralCode: code },
            }, sessionId, { actionRequestId: randomUUID() })).toMatchObject({ ok: true, result: { ok: true } });
            expect(await claimant.execute(CUSTOMER_REFERRAL_CLAIM_ACTION_ID, { referralCode: code }))
                .toMatchObject({ ok: true, result: { ok: true } });
            const approvedClaim = await claimant.decide(claim.artifactId);
            const claimRefusal = approvedClaim.ok ? null : {
                errorCode: approvedClaim.errorCode,
                reason: approvedClaim.details && typeof approvedClaim.details === 'object' && 'reason' in approvedClaim.details ? approvedClaim.details.reason : null,
            };
            expect(approvedClaim, JSON.stringify(claimRefusal)).toMatchObject({
                ok: true, result: { status: 'executed', execution: { ok: true, result: { ok: true } } },
            });
            expect(await readClaim(claim.artifactId)).toMatchObject({ status: 'executed', execution: { result: { ok: true } } });
            expect(await claimant.decide(mcpApproval.details.artifactId)).toMatchObject({
                ok: true, result: { status: 'executed', execution: { ok: true, result: { ok: true } } },
            });
            expect(await db.accountReferralAttribution.findUnique({ where: { accountId: requester.id } }))
                .toMatchObject({ source: 'customer', referralCode: code });
            expect(await db.accountReferralAttribution.findUnique({ where: { accountId: installed.id } })).toBeNull();
            expect(providerAccounts.length).toBeGreaterThan(0);
            expect(new Set(providerAccounts)).toEqual(new Set([requester.id]));
        } finally {
            await app.close();
        }
    });
});
