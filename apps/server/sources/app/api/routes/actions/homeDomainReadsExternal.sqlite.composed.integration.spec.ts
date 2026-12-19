import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ACCOUNT_PLAN_GET_ACTION_ID, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { bindHomeDomainActionHttpRequestV1, type HomeDomainActionIdV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { SESSION_CAPABILITIES_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/sessionCapabilitiesActionIdsV1';
import { EPHEMERAL_RUNNER_UNMATERIALIZED_MACHINE_ID_V1 } from '@happier-dev/protocol/ephemeralRunner/runnerMcpMaterial';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { DEPLOYMENT_ENVIRONMENT_ANALYTICS_EXPORT_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_ANALYTICS_QUERY_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { HOME_BILLING_QUEUE_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/home/governance';
import { MANAGED_GITHUB_APP_CLONE_SOURCES_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/identity/githubApps';
import { USAGE_NATIVE_IMPORT_COVERAGE_ACTION_ID_V1 } from '@happier-dev/protocol/usage/usageActionIdsV1';
import { UsageNativeImportCoverageResultSchema } from '@happier-dev/protocol/usage/usageNativeImportCoverage';
import type { Server } from 'socket.io';

import type { Fastify as AppFastify } from '@/app/api/types';
import { registerAccountUsageRoutes } from '@/app/api/routes/account/registerAccountUsageRoutes';
import { registerHostedAnalyticsRoutes } from '@/app/api/routes/deployments/hostedAnalyticsRoutes';
import { registerHomeBillingRoutes } from '@/app/api/routes/home/homeBillingRoutes';
import { registerRemoteMcpRoutes } from '@/app/api/routes/mcp/registerRemoteMcpRoutes';
import { readRemoteMcpTestResponse, remoteMcpTestRequest } from '@/app/api/routes/mcp/remoteMcpTestWire';
import { createExternalActionDaemonDispatcher } from '@/app/api/socket/externalActionDispatcher';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { auth } from '@/app/auth/auth';
import { registerGitHubAppCloneSourcesRoute } from '@/app/integrations/github/githubManagedAppRoutes';
import { registerAccountPlanRoute } from '@/app/plans/registerAccountPlanRoute';
import { registerHomePlanEditorRoutes } from '@/app/plans/registerHomePlanEditorRoutes';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { prepareCurrentE2eeAccountApiTokenLabel } from '@/testkit/privateLabelFixture';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';

import { registerExternalActionRoutes } from './registerExternalActionRoutes';

const planCase = { actionId: ACCOUNT_PLAN_GET_ACTION_ID, input: {} } as const;
const casesWithStrictRefusals = [
    { actionId: 'home.billing.people.list', input: { filter: {} } },
    { actionId: HOME_BILLING_QUEUE_LIST_ACTION_ID_V1, input: { issue: 'near_limit', includeCounts: true, limit: 10 } },
    { actionId: MANAGED_GITHUB_APP_CLONE_SOURCES_LIST_ACTION_ID_V1, input: { kind: 'installations' } },
] as const;
const otherReads = [
    { actionId: 'home.plans.editor.read', input: {} },
] as const;
const analyticsCase = { actionId: DEPLOYMENT_ENVIRONMENT_ANALYTICS_QUERY_ACTION_ID_V1, input: {
    operation: 'funnel', input: { serverId: 'srv_test', environmentId: 'env_test', since: 1000, until: 2000,
        steps: [{ event: '$pageview' }, { event: 'signup' }] },
} } as const;

// Real route registration and Zod serialization reproduce the live transport boundary.
describe('External Home-domain reads on an encrypted Account', () => {
    let harness: LightSqliteHarness;
    let app: AppFastify;
    let accountId: string;
    let bearer: Readonly<{ authorization: string }>;

    const issue = async (ids: ActionId[]) => {
        const tokenId = randomUUID();
        const token = await auth.createApiToken({
            accountId, tokenId, label: await prepareCurrentE2eeAccountApiTokenLabel(accountId, tokenId, 'Scoped Home reads'),
            grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids } },
        });
        return { authorization: `Bearer ${token.token}` };
    };
    const invoke = (actionId: ActionId, input: object, headers = bearer) => app.inject({
        method: 'POST', url: `/v1/actions/${actionId}`, headers,
        payload: { v: 1, requestId: randomUUID(), input },
    });
    const direct = (actionId: HomeDomainActionIdV1, input: Record<string, unknown>) => {
        const request = bindHomeDomainActionHttpRequestV1(actionId, input);
        return app.inject({ url: request.path, method: request.method as 'GET' | 'POST', payload: request.body, headers: bearer });
    };
    const mcp = async (actionId: ActionId, input: object, headers = bearer) => {
        const name = getActionSpec(actionId).bindings?.mcpToolName;
        if (!name) throw new Error(`No MCP tool for ${actionId}`);
        const response = await app.inject(remoteMcpTestRequest({ method: 'POST', url: '/mcp', headers, payload: {
            jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
                name, arguments: input,
            },
        } }));
        expect(response.statusCode, response.body).toBe(200);
        const frame = readRemoteMcpTestResponse(response) as { result: { content: { text: string }[] } };
        return JSON.parse(frame.result.content[0].text);
    };

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-home-domain-reads-', initAuth: true, initEncrypt: true,
            env: { HAPPIER_PLANS__CONFIG: 'cloud', HAPPIER_FEATURE_PLANS__ENABLED: '1' } });
        ({ accountId } = await createRotatedE2eeAccount({ seed: 56 }));
        bearer = await issue([planCase, analyticsCase, ...casesWithStrictRefusals, ...otherReads].map(({ actionId }) => actionId));
        const server = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
        server.setSerializerCompiler(serializerCompiler);
        server.setValidatorCompiler(validatorCompiler);
        app = server as unknown as AppFastify;
        enableAuthentication(app);
        const dispatch = createExternalActionDaemonDispatcher({ io: {} as Server });
        registerExternalActionRoutes(app, { dispatch });
        registerRemoteMcpRoutes(app, { dispatch });
        registerAccountPlanRoute(app);
        registerHomeBillingRoutes(app);
        registerGitHubAppCloneSourcesRoute(app);
        registerHomePlanEditorRoutes(app);
        registerHostedAnalyticsRoutes(app, {});
        registerAccountUsageRoutes(app);
        await app.ready();
    }, 120_000);

    afterAll(async () => {
        await app?.close();
        await harness?.close();
    });

    it.each(casesWithStrictRefusals)('preserves the typed credential refusal for $actionId', async ({ actionId, input }) => {
        const response = await direct(actionId, input);
        expect(response.statusCode, response.body).toBe(403);
        expect(response.json()).toEqual({ error: 'present_user_required' });
        await expect(mcp(actionId, input)).resolves.toMatchObject({ errorCode: 'present_user_required' });
    });

    it.each(['plain', 'e2ee'] as const)('returns a typed Account custody refusal for a %s Temporary Computer preview', async mode => {
        const [actionId] = SESSION_CAPABILITIES_ACTION_IDS_V1;
        const plainAccount = mode === 'plain' ? await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } }) : null;
        const token = await auth.createToken(plainAccount?.id ?? accountId, undefined, {
            signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
        });
        const headers = { authorization: `Bearer ${token}` };
        const input = { machineId: EPHEMERAL_RUNNER_UNMATERIALIZED_MACHINE_ID_V1, agentId: 'codex' };
        const errorCode = 'client_required';
        const response = await invoke(actionId, input, headers);
        expect(response.statusCode, response.body).toBe(200);
        expect(response.json()).toMatchObject({ execution: { ok: false, errorCode } });
        await expect(mcp(actionId, input, headers)).resolves.toMatchObject({ errorCode });
    });

    it('serves Account Plan without a Machine through both external Action surfaces', async () => {
        const response = await direct(planCase.actionId, planCase.input);
        expect(response.statusCode, response.body).toBe(200);
        await expect(mcp(planCase.actionId, planCase.input)).resolves.toEqual(response.json());
        const external = await invoke(planCase.actionId, planCase.input);
        expect(external.statusCode, external.body).toBe(200);
        expect(external.json()).toMatchObject({ execution: { ok: true, result: response.json() } });
    });

    it.each([...casesWithStrictRefusals, ...otherReads])('returns the native Home refusal through external HTTP for $actionId', async ({ actionId, input }) => {
        const external = await invoke(actionId, input);
        expect(external.statusCode, external.body).toBe(200);
        expect(external.json()).toMatchObject({ execution: { ok: false, errorCode: 'present_user_required' } });
    });

    it('passes the admitted Hosted Analytics query to Home over Action HTTP and MCP while refusing direct PAT access', async () => {
        const { actionId, input } = analyticsCase;
        const native = await direct(actionId, input);
        expect(native.statusCode, native.body).toBe(403);
        expect(native.json()).toEqual({ error: 'present_user_required' });

        const external = await invoke(actionId, input);
        expect(external.statusCode, external.body).toBe(200);
        const failure = { errorCode: 'hosted_analytics_not_configured' };
        expect(external.json()).toMatchObject({ execution: { ok: false, ...failure } });
        await expect(mcp(actionId, input)).resolves.toMatchObject(failure);
    });

    it('serves retained native import counts to an exact bearer-only grant through Action HTTP and remote MCP', async () => {
        const actionId = USAGE_NATIVE_IMPORT_COVERAGE_ACTION_ID_V1;
        const other = await db.account.create({ data: { publicKey: 'coverage-other-account' } });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId, metadata: 'ciphertext' } });
        const otherMachine = await db.machine.create({ data: { id: randomUUID(), accountId: other.id, metadata: 'ciphertext' } });
        await db.usageEvent.createMany({ data: [machine, otherMachine].map(row => ({
            accountId: row.accountId, machineId: row.id, observedAt: new Date(100),
            agentId: 'codex', source: 'codex-native', scope: 'turn_delta', isCumulative: false,
            externalKey: randomUUID(), metadata: { captureOrigin: 'native' },
        })) });
        const grant = await issue([actionId]);
        const native = bindHomeDomainActionHttpRequestV1(actionId, {});
        const request = { method: 'POST' as const, url: native.path, payload: native.body };
        const person = await auth.createToken(accountId, undefined, {
            signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
        });
        const owner = await app.inject({ ...request, headers: { authorization: `Bearer ${person}` } });
        expect(owner.statusCode, owner.body).toBe(200);
        const result = UsageNativeImportCoverageResultSchema.parse(owner.json());
        expect(result.imports).toEqual([expect.objectContaining({ machineId: machine.id, recordCount: 1 })]);

        const raw = await app.inject({ ...request, headers: grant });
        expect(raw.statusCode).toBe(403);
        expect(raw.json()).toEqual({ error: 'present_user_required' });
        const wrongAction = await invoke(actionId, {});
        expect(wrongAction.statusCode, wrongAction.body).toBe(403);
        expect(wrongAction.json()).toMatchObject({ error: 'credential_scope_denied' });

        const external = await invoke(actionId, {}, grant);
        expect(external.statusCode, external.body).toBe(200);
        expect(external.json()).toMatchObject({ execution: { ok: true, result } });
        await expect(mcp(actionId, {}, grant)).resolves.toEqual(result);
    });

    it('does not admit a PAT raw event export through the same native endpoint', async () => {
        const actionId = DEPLOYMENT_ENVIRONMENT_ANALYTICS_EXPORT_ACTION_ID_V1;
        const grant = await issue([actionId]);
        const { serverId, environmentId, since, until } = analyticsCase.input.input;
        const input = { operation: 'export', input: {
            serverId, environmentId, since, until, limit: 1,
        } };
        const response = await invoke(actionId, input, grant);
        expect(response.statusCode, response.body).toBe(200);
        expect(response.json()).toMatchObject({ execution: {
            ok: false, errorCode: 'present_user_required',
            error: expect.stringMatching(/API token can’t complete this request.*signed-in Happier app/u),
        } });
        await expect(mcp(actionId, input, grant)).resolves.toMatchObject({
            errorCode: 'e2ee_machine_required',
            message: expect.stringContaining('signed-in Happier app'),
        });
    });

    it('requests approval by default for raw event export on external MCP', async () => {
        const actionId = DEPLOYMENT_ENVIRONMENT_ANALYTICS_EXPORT_ACTION_ID_V1;
        const { id } = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const token = await auth.createToken(id, undefined, {
            signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
        });
        const { serverId, environmentId, since, until } = analyticsCase.input.input;
        const result = await mcp(actionId, { operation: 'export', input: {
            serverId, environmentId, since, until, limit: 1,
        } }, { authorization: `Bearer ${token}` });
        expect(result).toMatchObject({
            errorCode: 'approval_required', details: { artifactId: expect.any(String), status: 'open' },
        });
        expect(result).not.toHaveProperty('result');
        expect(await db.artifact.findUnique({ where: { id: result.details.artifactId }, select: { accountId: true } }))
            .toEqual({ accountId: id });
    });

    it('refuses another Action on the same origin when the scoped credential only grants Account Plan', async () => {
        const grant = await issue([planCase.actionId]);
        const { actionId, input } = casesWithStrictRefusals[0];
        const response = await invoke(actionId, input, grant);
        expect(response.statusCode, response.body).toBe(403);
        expect(response.json()).toMatchObject({ error: 'credential_scope_denied' });
    });
});
