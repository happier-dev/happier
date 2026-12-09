import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ACCOUNT_PLAN_GET_ACTION_ID, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { bindHomeDomainActionHttpRequestV1, type HomeDomainActionIdV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { DEPLOYMENT_ENVIRONMENT_ANALYTICS_QUERY_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { MANAGED_GITHUB_APP_CLONE_SOURCES_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/identity/githubApps';
import type { Server } from 'socket.io';

import type { Fastify as AppFastify } from '@/app/api/types';
import { registerHostedAnalyticsRoutes } from '@/app/api/routes/deployments/hostedAnalyticsRoutes';
import { registerHomeBillingRoutes } from '@/app/api/routes/home/homeBillingRoutes';
import { registerRemoteMcpRoutes } from '@/app/api/routes/mcp/registerRemoteMcpRoutes';
import { createExternalActionDaemonDispatcher } from '@/app/api/socket/externalActionDispatcher';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { auth } from '@/app/auth/auth';
import { registerGitHubAppCloneSourcesRoute } from '@/app/integrations/github/githubManagedAppRoutes';
import { registerAccountPlanRoute } from '@/app/plans/registerAccountPlanRoute';
import { registerHomePlanEditorRoutes } from '@/app/plans/registerHomePlanEditorRoutes';
import { db } from '@/storage/db';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { prepareE2eeAccountApiTokenLabel } from '@/testkit/privateLabelFixture';

import { registerExternalActionRoutes } from './registerExternalActionRoutes';

const planCase = { actionId: ACCOUNT_PLAN_GET_ACTION_ID, input: {} } as const;
const casesWithStrictRefusals = [
    { actionId: 'home.billing.people.list', input: { filter: {} } },
    { actionId: 'home.billing.queue.list', input: { issuesOnly: false, limit: 10 } },
    { actionId: MANAGED_GITHUB_APP_CLONE_SOURCES_LIST_ACTION_ID_V1, input: { kind: 'installations' } },
] as const;
const otherReads = [
    { actionId: 'home.plans.editor.read', input: {} },
    { actionId: DEPLOYMENT_ENVIRONMENT_ANALYTICS_QUERY_ACTION_ID_V1, input: {
        operation: 'funnel', input: { serverId: 'srv_test', environmentId: 'env_test', since: 1000, until: 2000,
            steps: [{ event: '$pageview' }, { event: 'signup' }] },
    } },
] as const;

// Real route registration and Zod serialization reproduce the live transport boundary.
describe('External Home-domain reads on an encrypted Account', () => {
    let harness: LightSqliteHarness;
    let app: AppFastify;
    let accountId: string;
    let bearer: Readonly<{ authorization: string }>;

    const issue = async (ids: ActionId[]) => {
        const tokenId = randomUUID();
        const token = await auth.createApiToken({
            accountId, tokenId, label: await prepareE2eeAccountApiTokenLabel(accountId, tokenId, 'Scoped Home reads'),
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
    const mcp = async (actionId: ActionId, input: object) => {
        const response = await app.inject({ method: 'POST', url: '/mcp', headers: bearer, payload: {
            jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
                name: getActionSpec(actionId).bindings?.mcpToolName, arguments: input,
            },
        } });
        expect(response.statusCode, response.body).toBe(200);
        return JSON.parse(response.json().result.content[0].text);
    };

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-home-domain-reads-', initAuth: true, initEncrypt: true,
            env: { HAPPIER_PLANS__CONFIG: 'cloud', HAPPIER_FEATURE_PLANS__ENABLED: '1' } });
        accountId = (await db.account.create({ data: {
            encryptionMode: 'e2ee', homeRole: 'member', ...createSignedAccountContentBinding(),
        } })).id;
        bearer = await issue([planCase, ...casesWithStrictRefusals, ...otherReads].map(({ actionId }) => actionId));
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
        registerHostedAnalyticsRoutes(app);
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

    it('refuses another Action on the same origin when the scoped credential only grants Account Plan', async () => {
        const grant = await issue([planCase.actionId]);
        const { actionId, input } = casesWithStrictRefusals[0];
        const response = await invoke(actionId, input, grant);
        expect(response.statusCode, response.body).toBe(403);
        expect(response.json()).toMatchObject({ error: 'credential_scope_denied' });
    });
});
