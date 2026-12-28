import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { ACTION_EXECUTE_TOOL_NAME } from '@happier-dev/protocol/actions/actionInvokeInput';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { UiActionDispatchRequestV1Schema } from '@happier-dev/protocol/actions/clientDispatchV1';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';

import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { registerAccountProfileRoute } from '@/app/api/routes/account/registerAccountProfileRoute';
import { registerAccountSettingsRoutes } from '@/app/api/routes/account/registerAccountSettingsRoutes';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { featuresRoutes } from '@/app/api/routes/features/featuresRoutes';
import { registerSessionListingRoutes } from '@/app/api/routes/session/registerSessionListingRoutes';

import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { billingRoutes } from '@/app/billing/registerBillingRoutes';
import { db } from '@/storage/db';
import { createAccountTokenForTests, createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { findCompiledActionCliCommandAsync } from '../../../../cli/src/cli/actions/compiledCommands';
import { runCompiledActionCliCommand } from '../../../../cli/src/cli/actions/executeCommand';
import { captureStdout } from '../../../../cli/src/testkit/logger/captureOutput';
import { createActionToolExecutorBridge } from '../../../../cli/src/agent/tools/happierTools/createActionToolExecutorBridge';
import { runWithServerHttpBaseUrl } from '../../../../cli/src/api/client/serverHttpBaseUrl';
import { createDaemonApprovalExecutionOriginCurrentnessFromCredentials } from '../../../../cli/src/daemon/externalActions/daemonExternalActionTargetResolver';
import { createAccountServerActionDeps } from '../../../../cli/src/api/accountServerActionDeps';
import { createCliActionExecutor } from '../../../../cli/src/session/actions/createCliActionExecutor';
import { createClientActionReverseDispatcher } from '../../../../cli/src/session/actions/clientActionReverseDispatch';

it('runs supporter reads and a person’s update on the Home and keeps the Agent approval', async () => {
    const home = await createLightSqliteHarness({
        tempDirPrefix: 'supporter-actions-', initAuth: true, initEncrypt: true,
        env: { HAPPIER_FEATURE_SUPPORTER__ENABLED: 'true', HAPPIER_SERVER_IDENTITY_ID: 'srv_' + 'a'.repeat(32),
            POLAR_ACCESS_TOKEN: 'supporter-action-test' },
    });
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    const publicWall = { schemaVersion: 1, generatedAt: '2026-12-26', total: 2,
        entries: [{ number: 31, name: 'Published', since: 2026 }, { number: 32, name: null }] };
    const originalFetch = globalThis.fetch;
    const externalFetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (resource, init) => {
        if (String(resource).startsWith('http://127.0.0.1:')) return originalFetch(resource, init);
        expect(String(resource)).toBe('https://stats.happier.dev/supporters.json');
        expect(new Headers(init?.headers).has('authorization')).toBe(false);
        return Response.json({ ...publicWall, entries: [{ ...publicWall.entries[0], accountId: 'private' }, publicWall.entries[1]] });
    });
    try {
        registerAccountProfileRoute(app);
        registerAccountEncryptionRoutes(app);
        registerAccountSettingsRoutes(app);
        artifactsRoutes(app);
        featuresRoutes(app);
        registerSessionListingRoutes(app);
        billingRoutes(app);
        const baseUrl = await app.listen({ host: '127.0.0.1', port: 0 });
        const { id } = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const other = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        await db.supporterRecord.createMany({ data: [
            { accountId: id, code: randomUUID().replaceAll('-', ''), number: 31, kind: 'supporter_once',
                grantedAt: new Date('2026-01-01'), publicName: 'First', publicLink: 'https://example.test/first', githubLogin: 'first' },
            { accountId: other.id, code: randomUUID().replaceAll('-', ''), number: 32, kind: 'supporter_once',
                grantedAt: new Date('2026-01-01'), publicName: 'Other' },
        ] });
        const token = await createAccountTokenForTests(id, { kind: 'account', authority: 'present_user' });
        const serverId = process.env.HAPPIER_SERVER_IDENTITY_ID!;
        const sessionId = randomUUID();
        const machineId = randomUUID();
        await db.machine.create({ data: { id: machineId, accountId: id, metadata: '{}' } });
        await db.session.create({ data: { id: sessionId, tag: sessionId, accountId: id, encryptionMode: 'plain',
            metadata: JSON.stringify({ machineId }) } });
        const target = { token, credentials: { token, encryption: null, credentialProvenance: 'stored_session' as const }, serverId, serverIdentityId: serverId, serverHttpBaseUrl: baseUrl };
        const actions = createCliActionExecutor({
            ...target, mode: 'plain', ctx: null, sessionId,
            accountServerActionDeps: createAccountServerActionDeps(target),
            actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1(), getAccountSettings: () => ({}) },
            isApprovalExecutionOriginCurrent: createDaemonApprovalExecutionOriginCurrentnessFromCredentials({
                credentials: target.credentials, machineId, serverId, serverApiUrl: baseUrl,
                resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: serverId, machineId }),
                resolveCurrentPermissionMode: async () => 'default',
                // The live Session turn is the process boundary. Its owner is recorded in SQLite.
                isSessionCallerCurrent: async ({ caller }) => (await db.session.findUnique({
                    where: { id: caller.sessionId }, select: { accountId: true },
                }))?.accountId === id,
            }),
            clientActionExecute: createClientActionReverseDispatcher(() => null),
        });
        const context = { serverId, serverIdentityId: serverId, runtimeAccountId: id } as const;
        const cli = { ...context, surface: 'cli', authority: 'present_user' } as const;
        const executeCli: typeof actions.execute = (actionId, input) =>
            runWithServerHttpBaseUrl(baseUrl, () => actions.execute(actionId, input, cli));
        const bridge = createActionToolExecutorBridge({
            surface: 'agent', defaultSessionMachineId: machineId, resolveCallerPermissionMode: () => 'default',
            executor: { execute: (actionId, input, overrides) => runWithServerHttpBaseUrl(baseUrl,
                () => actions.execute(actionId, input, { ...context, ...overrides })) },
        });
        const executeAgent = (actionId: string, input: unknown) =>
            bridge.executeActionByToolName(ACTION_EXECUTE_TOOL_NAME, { actionId, input }, sessionId, { actionRequestId: randomUUID() });
        await expect(executeCli('supporter.ring.set', { visible: false }))
            .resolves.toMatchObject({ ok: true, result: { visible: false } });
        const argv = ['supporter', 'credits', 'list', '--json'];
        const command = await findCompiledActionCliCommandAsync(argv);
        if (!command) throw new Error('Supporter credits command is missing');
        const stdout = captureStdout();
        const exitCode = process.exitCode;
        let cliEnvelope: { ok: boolean; data?: unknown; error?: { code: string } };
        try {
            await runWithServerHttpBaseUrl(baseUrl, () => runCompiledActionCliCommand({
                argv, command,
                deps: {
                    hasSessionMcpContextFn: () => false,
                    readCredentialsFn: async () => target.credentials,
                    createExecutorFn: () => ({ ...actions,
                        execute: (actionId, input, overrides) => actions.execute(actionId, input, { ...cli, ...overrides }),
                    }),
                },
            }));
            const envelope = stdout.text().split('\n').find((line) => line.startsWith('{') && line.includes('"ok":'));
            if (!envelope) throw new Error('Supporter credits command returned no JSON result');
            cliEnvelope = JSON.parse(envelope);
        } finally {
            stdout.restore();
            process.exitCode = exitCode;
        }
        expect.soft(cliEnvelope.ok ? 'listed' : cliEnvelope.error?.code, 'CLI command').toBe('listed');

        const credits = await executeAgent('supporter.credits.list', {});
        expect.soft(credits.ok ? 'listed' : credits.errorCode, 'Agent tool').toBe('listed');
        if (credits.ok) {
            expect(credits.result).toEqual({ ...publicWall, supporters: [{ name: 'Published', number: 31 }] });
            if (cliEnvelope.ok) expect(cliEnvelope.data).toEqual(credits.result);
        }
        const read = await executeAgent('supporter.profile.get', {});
        expect.soft(read.ok ? 'read' : read.errorCode).toBe('read');
        if (read.ok) expect(read.result).toEqual({ publicName: 'First', publicLink: 'https://example.test/first', label: true });
        // An older CLI sends its App selector with the already-admitted domain input.
        const oldCliDispatch = UiActionDispatchRequestV1Schema.safeParse({
            v: 1, actionId: 'supporter.profile.get', input: { clientId: 'selected-app' },
            context: { surface: 'cli', authority: 'present_user' },
        });
        expect.soft(oldCliDispatch.success, 'older CLI reverse request').toBe(true);
        if (oldCliDispatch.success) {
            const request = oldCliDispatch.data;
            const result = await runWithServerHttpBaseUrl(baseUrl, () => createActionExecutor(createAccountServerActionDeps(target)).executeAdmittedClientAction(
                request.actionId, request.input, { ...context, surface: request.context.surface, authority: request.context.authority },
            ));
            expect.soft(result, 'older CLI continuation').toMatchObject({ ok: true, result: { publicName: 'First' } });
        }
        const pending = await executeAgent('supporter.profile.update', { publicName: 'Needs approval' });
        expect.soft(await db.artifact.findMany({
            where: { accountId: id, approvalSessionId: sessionId },
            select: { approvalState: true },
        }), pending.ok ? 'Agent approval' : pending.errorCode).toEqual([{ approvalState: 'open' }]);
        expect((await db.supporterRecord.findUnique({ where: { accountId: id }, select: { publicName: true } }))?.publicName)
            .toBe('First');
        const update = await executeCli('supporter.profile.update', { publicName: 'Renamed', publicLink: null, label: false });
        expect.soft(update.ok ? 'updated' : update.errorCode).toBe('updated');
        if (update.ok) {
            expect(await executeCli('supporter.profile.get', {}))
                .toMatchObject({ ok: true, result: { publicName: 'Renamed', publicLink: null, label: false } });
            expect((await db.supporterRecord.findUnique({ where: { accountId: other.id }, select: { publicName: true } }))?.publicName)
                .toBe('Other');
        }
    } finally {
        externalFetch.mockRestore();
        await app.close();
        await home.close();
    }
}, 120_000);
