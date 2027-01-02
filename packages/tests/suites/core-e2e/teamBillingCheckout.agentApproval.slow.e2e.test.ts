import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it, vi } from 'vitest';

import { APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { HAPPIER_CLOUD_PLANS_CATALOG_V1 } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import { TEAM_BILLING_CHECKOUT_OPEN_ACTION_ID_V1 } from '@happier-dev/protocol/teams';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';
import { connectUiPersonActionClient } from '@happier-tests/ui-action-client';

import { projectAgentRuntimeDaemonServiceTurnWitnessV1 } from '../../../../apps/cli/src/agent/runtime/session/process/agentRuntimeDaemonServiceTurnWitness';
import { ApiClient } from '../../../../apps/cli/src/api/api';
import { readAccountEncryptionCurrentnessForRead } from '../../../../apps/cli/src/api/client/accountEncryptionCurrentnessObservation';
import { runWithServerHttpBaseUrl } from '../../../../apps/cli/src/api/client/serverHttpBaseUrl';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { createDaemonSessionAccountActionExecutor } from '../../../../apps/cli/src/daemon/agentRuntime/createDaemonSessionAccountActionExecutor';
import { createCliActionExecutorFromCredentials } from '../../../../apps/cli/src/session/actions/createCliActionExecutorFromCredentials';
import { ensureCliActionPolicySettings } from '../../../../apps/cli/src/session/actions/ensureCliActionPolicySettings';
import { Platform } from '../../../../apps/ui/sources/dev/reactNativeStub';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';

it('opens a Team checkout once in the App that approves the Agent Session request', async () => {
    const testDir = await mkdtemp(join(tmpdir(), 'team-checkout-approval-'));
    const productId = randomUUID();
    const checkoutId = randomUUID();
    const checkoutUrl = 'https://billing.example.test/checkout';
    const receiptEmail = 'team-owner@example.test';
    const checkouts: unknown[] = [];
    const opened: string[] = [];
    const provider = createServer(async (request, response) => {
        const path = new URL(request.url ?? '/', 'http://localhost').pathname;
        const send = (body: object, status = 200) =>
            response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
        if (request.method === 'POST' && path === '/v1/checkouts/') {
            const chunks: Buffer[] = [];
            for await (const chunk of request) chunks.push(chunk);
            checkouts.push(JSON.parse(Buffer.concat(chunks).toString()));
            return send({ id: checkoutId, url: checkoutUrl });
        }
        if (request.method === 'GET' && path === '/v1/subscriptions/') {
            return send({ items: [], pagination: { total_count: 0, max_page: 1 } });
        }
        if (request.method === 'GET' && path.startsWith('/v1/customers/external/')) return send({}, 404);
        if (request.method === 'POST' && path === '/v1/customers/') return send({});
        return send({ error: 'unexpected_provider_request' }, 501);
    });
    provider.listen(0, '127.0.0.1');
    await once(provider, 'listening');
    let home: Awaited<ReturnType<typeof startProjectDaemonFixture>> | undefined;
    let ui: Awaited<ReturnType<typeof connectUiPersonActionClient>> | undefined;
    const turn = new AbortController();
    const platform = Object.getOwnPropertyDescriptor(Platform, 'OS');
    try {
        const address = provider.address();
        if (!address || typeof address === 'string') throw new Error('Missing local payment fixture address');
        const { plans } = HAPPIER_CLOUD_PLANS_CATALOG_V1.config;
        const fixture = home = await startProjectDaemonFixture({
            testDir, dbProvider: 'postgres', advertiseRequestObservationEndpoint: true,
            serverPreloadModules: [fileURLToPath(new URL('./cloudSubscriberCapacity.polar.preload.mjs', import.meta.url))],
            serverEnv: {
                HAPPIER_E2E_PROVIDER_SKIP_SERVER_GENERATE: '1',
                HAPPIER_HOME_IROH_MODE: 'disabled',
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'plaintext_only',
                HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
                HAPPIER_FEATURE_TEAMS__ENABLED: 'true',
                HAPPIER_FEATURE_PLANS__ENABLED: 'true',
                HAPPIER_PLANS__CONFIG: JSON.stringify({
                    v: 1, graceDays: 90, plans, supporter: null,
                    teams: {
                        freeSeats: 3, limitsFromPlanId: 'plus', polarProductId: productId,
                        seatPrices: [{ interval: 'month', amountMinor: 2400, currency: 'usd' }],
                    },
                }),
                POLAR_ACCESS_TOKEN: 'team-checkout-fixture',
                POLAR_WEBHOOK_SECRET: 'whsec_' + Buffer.from(randomUUID()).toString('base64'),
                POLAR_SERVER: 'sandbox',
                HAPPIER_TEST_POLAR_FIXTURE_ORIGIN: 'http://127.0.0.1:' + address.port,
            },
        });
        const owner = await home.createAccount('Team checkout owner', { encryptionMode: 'plain' });
        const ownerId = readAccountIdFromToken(owner.auth.token);
        if (!ownerId) throw new Error('Missing fixture Account ID');
        expect((await home.claimHomeOwner(owner)).result.status).toBe('claimed');
        Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
        const app = ui = await connectUiPersonActionClient({
            ...home.personActionConnection, accountSecret: owner.auth.accountSigningSeed,
            accountEncryptionMode: 'plain', withAppShellActions: false,
        });
        const serverId = home.serverId;
        const decideInApp = async (actionId: ActionId, input: unknown) => {
            const result = await app.executeConfirmed(actionId, input, {
                surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                serverId: app.serverId, serverIdentityId: serverId, actionRequestId: randomUUID(),
            });
            if (!result.ok) throw new Error(actionId + ' refused in the App (' + result.errorCode + ')');
            return result.result;
        };
        const teamId = TeamCreationResultV1Schema.parse(await decideInApp('teams.create', {
            v: 1, name: 'Checkout Team', requestKey: randomUUID(), initialOwnerAccountId: ownerId,
        })).id;

        const serverHttpBaseUrl = home.actionServerApiUrl;
        const { credentials } = owner;
        const session = await runWithServerHttpBaseUrl(serverHttpBaseUrl, async () => {
            const api = await ApiClient.create(credentials);
            return await api.getOrCreateSession({
                tag: randomUUID(), state: null, metadata: { path: testDir, host: 'checkout-test' },
            });
        });
        if (!session) throw new Error('Missing fixture Session');
        const sessionId = session.id;
        await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => ensureCliActionPolicySettings(credentials, serverHttpBaseUrl));
        const execute = createDaemonSessionAccountActionExecutor({
            serverId, serverHttpBaseUrl, token: credentials.token, credentials,
            readAccountEncryptionMode: async signal => (await readAccountEncryptionCurrentnessForRead({
                credentials, token: credentials.token, serverBaseUrl: serverHttpBaseUrl, signal,
            })).mode,
            createExecutor: () => createCliActionExecutorFromCredentials({
                credentials, serverId, serverIdentityId: serverId, serverApiUrl: serverHttpBaseUrl,
            }),
        });
        const actionId = TEAM_BILLING_CHECKOUT_OPEN_ACTION_ID_V1;
        const ask = async () => {
            // Drive the real daemon Action admission as an Agent Session with a live turn.
            const witness = projectAgentRuntimeDaemonServiceTurnWitnessV1({
                turnId: randomUUID(), inputId: randomUUID(), userMessageSeq: 1, userMessageSeqs: [1],
                callerPermissionMode: 'default',
                agentStartCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
            });
            const result = await execute({
                kind: 'action.execute', surface: 'agent', actionId, input: { v: 1, teamId, receiptEmail },
                requestId: randomUUID(), witness,
            }, { sessionId, isCurrent: async () => !turn.signal.aborted, signal: turn.signal });
            if (!result.ok) throw new Error('Agent request refused (' + result.errorCode + ')');
            const { artifactId } = ActionApprovalRequestCreatedResultSchema.parse(result.result);
            expect(await app.readStoredApproval(artifactId)).toMatchObject({
                actionId, status: 'open',
                executionOriginV1: { serverIdentityId: serverId, surface: 'agent', caller: { kind: 'session', sessionId } },
            });
            return artifactId;
        };

        // Observe the actual external-open effect at the browser's host boundary.
        vi.stubGlobal('open', (url: string) => { opened.push(url); });
        const checkoutPath = '/v1/teams/' + teamId + '/billing/checkout';
        const takeCheckoutRequests = () => fixture.takeRequestObservations().filter(({ path }) => path === checkoutPath);
        const rejected = await ask();
        await decideInApp(APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, { artifactId: rejected, decision: 'reject' });
        expect(await app.readStoredApproval(rejected)).toMatchObject({ status: 'rejected' });
        expect(takeCheckoutRequests()).toEqual([]);
        expect(checkouts).toEqual([]);
        expect(opened).toEqual([]);

        const approved = await ask();
        expect(takeCheckoutRequests()).toEqual([]);
        expect(checkouts).toEqual([]);
        expect(opened).toEqual([]);
        await decideInApp(APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, { artifactId: approved, decision: 'approve' });
        const settled = await app.readStoredApproval(approved);
        if (settled?.execution?.ok === false) {
            throw new Error('Approved checkout failed (' + settled.execution.errorCode + ')');
        }
        expect(settled).toMatchObject({
            status: 'executed', execution: { ok: true, result: { opened: true, checkoutId } },
        });
        expect(takeCheckoutRequests()).toEqual([{ method: 'POST', path: checkoutPath, statusCode: 200 }]);
        expect(checkouts).toEqual([expect.objectContaining({
            products: [productId], external_customer_id: 'team:' + teamId,
            metadata: { team_id: teamId, billing_account_id: ownerId },
        })]);
        expect(opened).toEqual([checkoutUrl]);
    } finally {
        turn.abort();
        vi.unstubAllGlobals();
        try { await ui?.close(); }
        finally {
            if (platform) Object.defineProperty(Platform, 'OS', platform);
            try { await home?.stop(); }
            finally { await new Promise<void>((resolve, reject) => provider.close(error => error ? reject(error) : resolve())); }
        }
    }
}, 180_000);
