import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { HOSTED_TERMS_OPT_IN_CONTEXTS_HEADER } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { registerAutomationV3Routes } from '../../../../../server/sources/app/api/routes/automations/registerAutomationV3Routes';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { Modal } from '@/modal';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { createLightSqliteHarness } from '../../../../../server/sources/testkit/lightSqliteHarness';
import { createAuthenticatedTestApp } from '../../../../../server/sources/app/api/testkit/sqliteFastify';
import { machinesRoutes } from '../../../../../server/sources/app/api/routes/machines/machinesRoutes';
import { auth } from '../../../../../server/sources/app/auth/auth';
import { provisionFreshAccountInTx } from '../../../../../server/sources/app/auth/provisionFreshAccountInTx';
import { registerTermsAcceptanceRoutes } from '../../../../../server/sources/app/legal/termsAcceptanceRoutes';
import { createCloudRunPreset } from '../../../../../server/sources/app/workers/hostedServerProviders.testkit';
import { db } from '../../../../../server/sources/storage/db';
import { inTx } from '../../../../../server/sources/storage/inTx';

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock().module;
});

it.each(['cloud', 'self-hosted', 'account switch', 'concurrent', 'status unavailable', 'only computer consent missing'] as const)('scopes consent for a fresh Account (%s)', async mode => {
    const homeId = `srv_${'c'.repeat(32)}`;
    const database = await createLightSqliteHarness({ tempDirPrefix: 'happier-managed-terms-', initAuth: true, initEncrypt: true,
        env: { HAPPIER_SERVER_IDENTITY_ID: homeId, HAPPIER_CANONICAL_SERVER_URL: mode === 'self-hosted' ? 'https://account-terms.test' : 'https://api.happier.dev',
            AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: 'true' } });
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    try {
        const signup = async () => {
            const id = randomUUID();
            await inTx(tx => provisionFreshAccountInTx(tx, {
                insertSemantics: { kind: 'must_create', accountId: id }, encryptionMode: 'plain',
                termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION },
            }));
            return id;
        };
        const accountId = await signup();
        const otherAccountId = mode === 'account switch' ? await signup() : undefined;
        const { presetId } = await createCloudRunPreset(homeId, 'hetzner', {
            accountId, token: 'fixture-provider-key', retention: { kind: 'until-delete' },
        });
        const { revision } = await db.managedMachinePreset.findUniqueOrThrow({ where: { id: presetId } });
        const token = await auth.createToken(accountId, undefined, { signIn: 'new', kind: 'account', authority: 'present_user' });
        const otherToken = otherAccountId && await auth.createToken(otherAccountId, undefined, {
            signIn: 'new', kind: 'account', authority: 'present_user',
        });
        registerTermsAcceptanceRoutes(app);
        machinesRoutes(app);
        await app.ready();
        const admissions: unknown[] = [];
        const connect = (signedInAccountId: string, credential: string) => serveActionHomes({ homes: [{ key: 'home', serverUrl: 'https://account-terms.test',
            serverIdentityId: homeId, accountId: signedInAccountId, credentials: { token: credential }, accountMode: 'plain', currentAccount: true }],
            route: async request => {
                if (request.url.pathname === '/v1/machines/managed/controller/admit') admissions.push(request.body);
                if (mode === 'status unavailable' && request.method === 'GET'
                    && request.url.pathname === '/v1/account/legal/terms-acceptance') {
                    return new Response('{}', { status: 503 });
                }
                const response = await app.inject({ method: request.method as 'GET', url: request.url.pathname + request.url.search,
                    headers: Object.fromEntries(request.headers), ...(request.body === undefined ? {} : { payload: request.body as object }) });
                return new Response(response.body, { status: response.statusCode, headers: response.headers as Record<string, string> });
            } });
        let homes = await connect(accountId, token);
        try {
            const decisions = [false, true];
            vi.mocked(Modal.show).mockReset();
            vi.mocked(Modal.show).mockImplementation(config => {
                const decision = decisions.shift();
                if (decision === undefined) throw new Error('Unexpected Terms prompt');
                queueMicrotask(() => (config.props as { onDecision(accepted: boolean): void }).onDecision(decision));
                return 'hosted-terms-modal';
            });
            const contexts = async (id = accountId) => (await db.accountLegalAcceptance.findMany({ where: { accountId: id }, orderBy: { context: 'asc' } }))
                .map(row => row.context);
            const signupContexts = mode === 'self-hosted' ? [] : ['signup'];
            expect(await contexts()).toEqual(signupContexts);
            if (mode === 'only computer consent missing') {
                const recorded = await app.inject({ method: 'POST', url: '/v1/account/legal/terms-acceptance',
                    headers: { authorization: `Bearer ${token}` },
                    payload: { context: 'provider_key_attachment', termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION } } });
                expect(recorded.statusCode, recorded.body).toBe(200);
            }
            const draft = { selection: { kind: 'preset', homeId, id: presetId, revision }, agentStart: {
                creationKey: 'manual:cloud-terms', directory: { kind: 'managed' }, initialInput: { text: 'Keep my first message' },
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            } };
            const requestId = randomUUID();
            const recovery = { withAccount: async () => { throw new Error('Unexpected recovery'); } };
            const press = (actionRequestId = requestId) => createFrontDoorActionExecute().confirmed('machines.managed.acquire', draft, {
                surface: 'ui', authority: 'present_user', serverId: homes.homes.home!.id, expectedAccountId: accountId, actionRequestId,
                ...(mode === 'status unavailable' ? { managedAcquireResponseRecovery: recovery } : {}),
            });
            if (mode === 'status unavailable') {
                const failed = await press();
                expect(Modal.show).not.toHaveBeenCalled();
                expect(await contexts()).toEqual(['signup']);
                expect(await db.managedMachine.count({ where: { custodianAccountId: accountId } })).toBe(0);
                expect(failed).toMatchObject({ ok: false, errorCode: 'terms_acceptance_required' });
                expect(recovery).not.toHaveProperty('resume');
                expect(admissions).toHaveLength(1);
                return;
            }
            if (mode === 'concurrent') {
                decisions.splice(0, decisions.length, true, true);
                const pair = await Promise.all([press(), press()]);
                expect(pair).toEqual([expect.objectContaining({ ok: true }), expect.objectContaining({ ok: true })]);
                expect(await db.managedMachine.count({ where: { custodianAccountId: accountId } })).toBe(1);
                expect(await contexts()).toEqual(['cloud_machine', 'provider_key_attachment', 'signup']);
                expect(Modal.show).toHaveBeenCalledTimes(1);
                return;
            }
            if (mode === 'self-hosted') {
                expect(await press()).toMatchObject({ ok: true });
                expect(Modal.show).not.toHaveBeenCalled();
                expect(await contexts()).toEqual(signupContexts);
                expect(admissions).toHaveLength(1);
                return;
            }
            if (otherAccountId && otherToken) {
                let answer!: (accepted: boolean) => void;
                const shown = new Promise<void>(resolve => {
                    vi.mocked(Modal.show).mockImplementationOnce(config => {
                        answer = (config.props as { onDecision(accepted: boolean): void }).onDecision;
                        resolve();
                        return 'hosted-terms-modal';
                    });
                });
                const pending = press();
                await Promise.race([shown, pending.then(result => { throw new Error(JSON.stringify(result)); })]);
                await homes.switchAccount('home', otherAccountId);
                answer(true);
                expect(await pending).toMatchObject({ ok: false });
                expect(await contexts()).toEqual(['signup']);
                expect(await contexts(otherAccountId)).toEqual(['signup']);
                expect(admissions).toHaveLength(1);

                // The harness's synthetic switch retires the first lifetime. Sign in with the second Account's real bearer.
                await homes.dispose();
                homes = await connect(otherAccountId, otherToken);
                const other = await createCloudRunPreset(homeId, 'hetzner', {
                    accountId: otherAccountId, token: 'other-fixture-key', retention: { kind: 'until-delete' },
                });
                const otherPreset = await db.managedMachinePreset.findUniqueOrThrow({ where: { id: other.presetId } });
                decisions.splice(0, decisions.length, true);
                const switched = await createFrontDoorActionExecute().confirmed('machines.managed.acquire', {
                    ...draft, selection: { ...draft.selection, id: other.presetId, revision: otherPreset.revision },
                }, { surface: 'ui', authority: 'present_user', serverId: homes.homes.home!.id, expectedAccountId: otherAccountId,
                    actionRequestId: randomUUID() });
                expect(switched, JSON.stringify(switched)).toMatchObject({ ok: true });
                expect(decisions).toEqual([]);
                expect(await contexts()).toEqual(['signup']);
                expect(await contexts(otherAccountId)).toEqual(['cloud_machine', 'provider_key_attachment', 'signup']);
                return;
            }
            const declined = await press();
            expect(decisions, JSON.stringify(declined)).toEqual([true]);
            expect(declined).toMatchObject({ ok: false, errorCode: 'approval_rejected' });
            expect(await contexts()).toEqual(mode === 'only computer consent missing' ? ['provider_key_attachment', 'signup'] : ['signup']);
            expect(Modal.show).toHaveBeenLastCalledWith(expect.objectContaining({ props: expect.objectContaining({
                consentLabel: mode === 'only computer consent missing'
                    ? 'I agree to the Happier Cloud Terms before starting my first cloud computer.'
                    : 'I agree to the Happier Cloud Terms before letting Happier Cloud start computers with my provider key.',
            }) }));
            expect(await db.managedMachine.count({ where: { custodianAccountId: accountId } })).toBe(0);

            const accepted = await press();
            expect(accepted, JSON.stringify(accepted)).toMatchObject({ ok: true });
            expect(decisions).toEqual([]);
            expect(admissions).toHaveLength(3);
            expect(admissions[0]).toMatchObject({ requestId,
                originalActionEnvelope: { input: { agentStart: { initialInput: { text: 'Keep my first message' } } } } });
            expect(admissions[1]).toEqual(admissions[0]);
            expect(admissions[2]).toEqual(admissions[0]);
            expect(await contexts()).toEqual(['cloud_machine', 'provider_key_attachment', 'signup']);
            expect(await db.managedMachine.count({ where: { custodianAccountId: accountId } })).toBe(1);

            const replay = await press();
            expect(replay).toEqual(accepted);
            expect(await db.managedMachine.count({ where: { custodianAccountId: accountId } })).toBe(1);
            const later = await press(randomUUID());
            expect(later, JSON.stringify(later)).toMatchObject({ ok: true });
            expect(vi.mocked(Modal.show)).toHaveBeenCalledTimes(2);
        } finally {
            await homes.dispose();
        }
    } finally {
        await app.close();
        await database.close();
    }
}, 180_000);

it('requires Cloud Terms for Workflow setup and activation', async () => {
    const homeId = `srv_${'s'.repeat(32)}`;
    const database = await createLightSqliteHarness({ tempDirPrefix: 'happier-workflow-terms-', initAuth: true, initEncrypt: true,
        env: { HAPPIER_SERVER_IDENTITY_ID: homeId, HAPPIER_CANONICAL_SERVER_URL: 'https://api.happier.dev',
            HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1', AUTH_REQUIRED_LOGIN_PROVIDERS: '' } });
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    try {
        database.resetEnv({ HAPPIER_CANONICAL_SERVER_URL: 'https://workflow-terms.test' });
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const { presetId } = await createCloudRunPreset(homeId, 'hetzner', { accountId: account.id, token: 'fixture-provider-key',
            retention: { kind: 'until-delete' } });
        const present = await auth.createToken(account.id, undefined, { signIn: 'new', kind: 'account', authority: 'present_user' });
        const headers = { authorization: `Bearer ${present}` };
        registerTermsAcceptanceRoutes(app);
        registerAutomationV3Routes(app);
        const automationId = randomUUID();
        const triggerId = randomUUID();
        const schedule = { kind: 'schedule', enabled: true, schedule: { kind: 'interval', everyMs: 900_000, scheduleExpr: null, timezone: null } };
        const definition = { automationId, name: 'Cloud schedule', enabled: false, assignments: [],
            triggers: [{ triggerId, trigger: schedule }], executionRecipe: { v: 2, templateVersion: 1, triggerEvidence: null,
                workflow: { t: 'plain', v: { workspace: { directory: '/repo' }, executionTarget: { kind: 'session' },
                    inlineDefinition: { version: 1, blocks: [{ kind: 'action', id: 'notice',
                        actionId: 'notifications.notify_me', input: { message: { kind: 'literal', value: 'Workflow message' } } }] } } },
                presetTarget: { homeId, presetId } } };
        const create = (authHeaders = headers, payload = definition) =>
            app.inject({ method: 'POST', url: '/v3/automations', headers: authHeaders, payload });
        const { presetTarget: _cloudPlacement, ...deviceRecipe } = definition.executionRecipe;
        const draftId = randomUUID();
        const draftTriggerId = randomUUID();
        const draft = await create(headers, { ...definition, automationId: draftId, triggers: [{ triggerId: draftTriggerId, trigger: schedule }],
            executionRecipe: deviceRecipe });
        expect(draft.statusCode, draft.body).toBe(200);
        const historical = await create();
        expect(historical.statusCode, historical.body).toBe(200);
        const triggerUrl = `/v3/automations/${automationId}/triggers`;
        database.resetEnv({ HAPPIER_CANONICAL_SERVER_URL: 'https://api.happier.dev' });
        const refusedId = randomUUID();
        const refused = await create({ ...headers, [AUTHORITY_CEILING_HEADER_V1]: 'account_automation' }, { ...definition, automationId: refusedId, triggers: [{ triggerId: randomUUID(), trigger: schedule }] });
        expect(refused.statusCode, refused.body).toBe(409);
        expect(refused.json()).toMatchObject({ error: 'terms_acceptance_required' });
        expect(refused.headers[HOSTED_TERMS_OPT_IN_CONTEXTS_HEADER]?.toString().split(',')).toEqual(expect.arrayContaining(['cloud_machine', 'provider_key_attachment']));
        expect(await db.automation.findUnique({ where: { id: refusedId } })).toBeNull();

        const placement = await app.inject({ method: 'PATCH', url: `/v3/automations/${draftId}`, headers,
            payload: { expectedTemplateVersion: 1, executionRecipe: { ...definition.executionRecipe, templateVersion: 2 } } });
        expect(placement.statusCode, placement.body).toBe(409);
        expect(placement.json()).toMatchObject({ error: 'terms_acceptance_required' });
        expect((await db.automation.findUniqueOrThrow({ where: { id: draftId } })).templateVersion).toBe(1);

        const enable = () => app.inject({ method: 'POST', url: `/v3/automations/${automationId}/resume`, headers });
        const enabledBeforeConsent = await enable();
        expect(enabledBeforeConsent.statusCode, enabledBeforeConsent.body).toBe(409);
        expect((await db.automation.findUniqueOrThrow({ where: { id: automationId } })).enabled).toBe(false);

        await db.automation.update({ where: { id: automationId }, data: { enabled: true } });
        const { templateVersion } = await db.automation.findUniqueOrThrow({ where: { id: automationId } });
        const renamed = await app.inject({ method: 'PATCH', url: `/v3/automations/${automationId}`, headers,
            payload: { expectedTemplateVersion: templateVersion, name: 'Renamed schedule', enabled: true } });
        expect(renamed.statusCode, renamed.body).toBe(200);
        expect((await db.automation.findUniqueOrThrow({ where: { id: automationId } })).name).toBe('Renamed schedule');

        const disabledId = randomUUID();
        const disabled = await app.inject({ method: 'POST', url: triggerUrl, headers,
            payload: { triggerId: disabledId, trigger: { ...schedule, enabled: false } } });
        expect(disabled.statusCode, disabled.body).toBe(200);
        expect(await db.automationTrigger.findUnique({ where: { id: disabledId } })).toMatchObject({ enabled: false });
        const newTriggerId = randomUUID();
        const triggerCreate = await app.inject({ method: 'POST', url: triggerUrl, headers,
            payload: { triggerId: newTriggerId, trigger: schedule } });
        expect(triggerCreate.statusCode, triggerCreate.body).toBe(409);
        expect(triggerCreate.json()).toMatchObject({ error: 'terms_acceptance_required' });
        expect(await db.automationTrigger.findUnique({ where: { id: newTriggerId } })).toBeNull();
        const triggerEnable = await app.inject({ method: 'PATCH', url: triggerUrl, headers,
            payload: { triggerId: disabledId, expectedRevision: 0, enabled: true } });
        expect(triggerEnable.statusCode, triggerEnable.body).toBe(409);
        expect(triggerEnable.json()).toMatchObject({ error: 'terms_acceptance_required' });
        expect((await db.automationTrigger.findUniqueOrThrow({ where: { id: disabledId } })).enabled).toBe(false);
        const run = () => app.inject({ method: 'POST', url: `/v3/automations/${automationId}/run-now`, headers });
        for (const context of ['cloud_machine', 'provider_key_attachment']) {
            const recorded = await app.inject({ method: 'POST', url: '/v1/account/legal/terms-acceptance', headers,
                payload: { context, termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION } } });
            expect(recorded.statusCode, recorded.body).toBe(200);
        }
        const enabled = await enable();
        expect(enabled.statusCode, enabled.body).toBe(200);
        const started = await run();
        expect(started.statusCode, started.body).toBe(200);
    } finally {
        await app.close();
        await database.close();
    }
}, 180_000);
