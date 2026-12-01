// Cross-owner CLI/HTTP composition uses the DB-contract harness's per-importer aliases.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';

import { auth } from '@/app/auth/auth';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { registerSessionDeleteRoute } from '@/app/api/routes/session/registerSessionDeleteRoute';
import { observePostgresSessionRows } from '@/app/api/routes/session/sessionDetailSql.postgres.testkit';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { initEncrypt } from '@/modules/encrypt';
import { db, getDbProviderFromEnv, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createAccountServerActionDeps } from '../../../../cli/src/api/accountServerActionDeps';
import { runWithServerHttpBaseUrl } from '../../../../cli/src/api/client/serverHttpBaseUrl';
import { createCliApprovalsArtifactStore } from '../../../../cli/src/session/actions/approvals/artifactStore';
import { createUnavailableActionTransportDeps } from '../../../../cli/src/testkit/actionTransportDeps';

describe.skipIf(getDbProviderFromEnv(process.env, 'postgres') !== 'postgres')('Approval decision PostgreSQL cost', () => {
    let wire: Awaited<ReturnType<typeof observePostgresSessionRows>>;
    beforeAll(async () => {
        const url = process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL;
        if (!url || url !== process.env.DATABASE_URL || !process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID) {
            throw new Error('Run with the disposable PostgreSQL DB-contract runner');
        }
        wire = await observePostgresSessionRows(url);
        vi.stubEnv('DATABASE_URL', wire.databaseUrl);
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST', 'none');
        vi.stubEnv('HANDY_MASTER_SECRET', 'approval-cost-disposable-postgres-test-secret');
        initDbPostgres();
        await db.$connect();
        await auth.init();
        await initEncrypt();
    });
    afterAll(async () => {
        await shutdownDbClient();
        await wire?.close();
        vi.unstubAllEnvs();
    });

    it('settles one approval with a bounded SQL cost and never repeats the effect', async () => {
        const account = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: 'plain' } });
        const token = await auth.createToken(account.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        const requestStarts = new Map<string, number>();
        const requests: Array<{ route: string; statements: typeof wire.statements }> = [];
        app.addHook('onRequest', async request => { requestStarts.set(request.id, wire.statements.length); });
        app.addHook('onSend', async request => {
            requests.push({ route: `${request.method} ${request.routeOptions.url}`,
                statements: wire.statements.slice(requestStarts.get(request.id)) });
            requestStarts.delete(request.id);
        });
        artifactsRoutes(app);
        registerSessionDeleteRoute(app);
        const origin = await app.listen({ host: '127.0.0.1', port: 0 });
        try {
            await runWithServerHttpBaseUrl(origin, async () => {
                const store = createCliApprovalsArtifactStore({ credentials: { token, encryption: null },
                    serverId: 'home', serverHttpBaseUrl: origin, getAccountEncryptionMode: async () => 'plain' });
                const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...store,
                    isApprovalExecutionOriginCurrent: async () => true,
                    homeDomainAction: createAccountServerActionDeps({ token, serverId: 'home', serverHttpBaseUrl: origin }).homeDomainAction,
                });
                const context = { surface: 'cli', authority: 'present_user', serverId: 'home', serverIdentityId: `srv_${'a'.repeat(32)}`,
                    runtimeAccountId: account.id, defaultSessionId: session.id,
                    actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: {
                        'session.delete': { approvalRequiredSurfaces: ['cli'] },
                    } }),
                    actionRequestId: randomUUID(), actionCaller: { kind: 'host' } } as const;
                const ask = await executor.execute('session.delete', { sessionId: session.id }, context);
                expect(ask).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
                if (!ask.ok || !ask.result || typeof ask.result !== 'object'
                    || !('artifactId' in ask.result) || typeof ask.result.artifactId !== 'string') throw new Error('Missing approval');
                const { artifactId } = ask.result;

                const decide = () => executor.execute('approval.request.decide', { artifactId, decision: 'approve' }, context);
                const start = wire.statements.length;
                requests.length = 0;
                expect(await decide()).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
                const statements = wire.statements.slice(start);
                wire.assertHealthy();
                const census = requests.map(({ route, statements }) => ({
                    route, calls: statements.length, shapes: statements.reduce<Record<string, number>>((shapes, { query }) => {
                        const command = query.match(/^\s*(\w+)/u)?.[1] ?? 'other';
                        const table = query.match(/\b(?:FROM|UPDATE|INTO) (?:"public"\.)?"(\w+)"/u)?.[1];
                        const shape = table ? `${command} ${table}` : command;
                        shapes[shape] = (shapes[shape] ?? 0) + 1;
                        return shapes;
                    }, {}),
                }));
                console.info('Approval decision PostgreSQL census', JSON.stringify(census));
                expect(statements.filter(({ query }) =>
                    /^SELECT .*"bodyVersion" FROM "public"\."ArtifactRevision"/u.test(query))).toHaveLength(0);
                expect(statements.length).toBeLessThanOrEqual(113);

                expect(await db.session.findUnique({ where: { id: session.id } })).toBeNull();
                expect(await db.artifactRevision.count({ where: { artifactId } })).toBe(0);
                expect(await decide()).toMatchObject({ ok: true, result: { status: 'executed' } });
                expect(requests.filter(({ route }) => route.startsWith('DELETE /v1/sessions/'))).toHaveLength(1);
            });
        } finally {
            await app.close();
        }
    });
});
