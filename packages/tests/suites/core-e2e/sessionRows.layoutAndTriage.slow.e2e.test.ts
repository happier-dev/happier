import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { connectUiSignedInActionClient } from '@happier-tests/ui-action-client';
import { SESSION_ATTENTION_CHANGED } from '@happier-dev/protocol/sessions/organization/standings';

import { runWithServerHttpBaseUrl } from '../../../../apps/cli/src/api/client/serverHttpBaseUrl';
import { getOrCreateSessionByTag } from '../../../../apps/cli/src/session/transport/http/sessionCreation';
import { executeSessionTriage } from '../../../../apps/ui/sources/components/sessions/actions/sessionTriage';
import { startFinJourneyFixture } from '../../src/testkit/finJourney';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'session-row-layout' });

it('keeps the UI and CLI layout in sync and applies only the selected triage effects', async () => {
    const postgres = await startDatabaseWorkbenchPostgres({ preloadStatistics: false });
    const fixture = await startFinJourneyFixture({
        testDir: run.testDir('layout-and-triage'),
        dbProvider: 'postgres',
        serverEnv: { DATABASE_URL: postgres.homeDatabaseUrl },
        requestObservation: {},
    }).catch(async error => { await postgres.stop(); throw error; });
    let ui: Awaited<ReturnType<typeof connectUiSignedInActionClient>> | undefined;
    try {
        const account = await fixture.createAccount('session-row-layout-owner');
        const machine = await fixture.enrollDaemon(account, { recoverMachineContentRoot: true });
        const { session } = await runWithServerHttpBaseUrl(fixture.server.baseUrl, () => getOrCreateSessionByTag({
            credentials: account.credentials,
            tag: randomUUID(),
            launchMachineId: machine.target.machineId,
            metadata: { path: machine.workspaceDir, host: 'session-row-layout', machineId: machine.target.machineId },
            agentState: null,
        }));
        const sessionId = session.id;
        const anchor = 'appearance.collectionDisplay';
        const query = { query: 'collection display' };
        const discovered = { ok: true, result: { items: expect.arrayContaining([expect.objectContaining({ anchor, readable: true, writable: true })]) } };
        expect(await account.execute('settings.list', query)).toMatchObject(discovered);
        const connect = () => connectUiSignedInActionClient({
            serverUrl: fixture.actionServerApiUrl,
            accountSecret: account.auth.accountSigningSeed,
        });
        const context = (serverId: string) => ({
            surface: 'ui' as const,
            authority: 'present_user' as const,
            actionCaller: { kind: 'host' as const },
            serverId,
        });
        ui = await connect();
        await waitFor(() => ui!.isMachineActive(machine.target.machineId), { context: 'Session layout Home daemon is visible' });
        expect(await ui.execute('settings.list', query, context(ui.serverId))).toMatchObject(discovered);
        expect(await ui.execute('settings.set', { anchor, value: { kind: 'sessionWork', rowLayout: { preset: 'compact' } } }, context(ui.serverId)))
            .toMatchObject({ ok: true });
        expect(await account.execute('settings.get', { anchor })).toMatchObject({
            ok: true, result: { value: { sessionWork: { rowLayout: { preset: 'compact' } } } },
        });
        const layout = { top: ['title', 'status'], middle: ['progress'], bottom: ['branch'], hidden: ['tags'], keepLines: true };
        expect(await account.execute('settings.set', { anchor, value: { kind: 'sessionWork', rowLayout: { preset: 'custom', custom: layout } } }))
            .toMatchObject({ ok: true });
        await ui.close();
        ui = undefined;
        ui = await connect();
        expect(await ui.execute('settings.get', { anchor }, context(ui.serverId))).toMatchObject({
            ok: true, result: { value: { sessionWork: { rowLayout: { preset: 'custom', custom: layout } } } },
        });

        const client = ui;
        const target = { sessionId, serverId: client.serverId, agentStateVersion: 0 };
        const execute: Parameters<typeof executeSessionTriage>[0]['execute'] =
            (id, value) => client.execute(id, value, context(client.serverId));
        const effects = () => fixture.requestProxy!.entries().filter(request =>
            (request.method === 'POST' && request.path === '/v2/session-organization/batch')
            || (request.method === 'POST' && request.path === `/v2/sessions/${sessionId}/read-state`));
        const remindAt = Date.now() + 60 * 60 * 1000;
        expect(await executeSessionTriage({ verb: 'snooze', remindAt, targets: [target], execute })).toMatchObject([
            { result: { ok: true, result: { standing: { remindAt } } } },
        ]);
        expect(effects().map(request => request.method)).toEqual(['POST']);
        expect(await executeSessionTriage({ verb: 'snooze', remindAt, targets: [{ ...target, agentStateVersion: 1 }], execute }))
            .toMatchObject([{ result: { ok: false, errorCode: SESSION_ATTENTION_CHANGED } }]);
        // A refused Session is its own batch entry; the batch call itself succeeds.
        expect(effects().map(request => request.statusCode)).toEqual([200, 200]);
        expect(await executeSessionTriage({ verb: 'settle', targets: [target], execute }))
            .toMatchObject([{ result: { ok: true } }]);
        expect(effects().map(request => [request.method, request.statusCode])).toEqual([
            ['POST', 200], ['POST', 200], ['POST', 200], ['POST', 200],
        ]);
    } finally {
        try { await ui?.close(); } finally {
            try { await fixture.stop(); } finally { await postgres.stop(); }
        }
    }
});
