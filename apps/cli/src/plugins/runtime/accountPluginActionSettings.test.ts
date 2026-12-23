import fastify from 'fastify';
import { resolve } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { registerAccountHomeHttp } from '@/session/actions/widgetApproval.testkit';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { registerAuthoredAccountActionRelease } from './accountPluginActions.testkit';
import { PLUGIN_MANIFEST as triage } from '../../../../../packages/plugins/triage/src/manifest';
import { TESTKIT_SOURCE_INSTANCE_ID, testkitEntryRef } from '../../../../../packages/plugins/triage/src/corpus/testkit/observations.test-support';
import { TriageRunConfiguredActionInputV1Schema } from '../../../../../packages/plugins/triage/src/actions/configuredActionRunProtocol';

afterEach(() => vi.restoreAllMocks());

it.each([
    { surface: 'cli', retirement: 'none' }, { surface: 'agent', retirement: 'none' },
    { surface: 'mcp', retirement: 'none' }, { surface: 'ui', retirement: 'none' },
    { surface: 'voice', retirement: 'none' }, { surface: 'agent', retirement: 'workflow' },
    { surface: 'cli', retirement: 'rotate' }, { surface: 'cli', retirement: 'revoke' },
] as const)(
    'reads declared Account Settings through a public authored Action: $surface / $retirement', async ({ surface, retirement }) => {
        const app = fastify();
        const endpoint = 'http://account-settings.test';
        const accountId = `settings-owner-${surface}`;
        const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`,
            encryption: null, credentialProvenance: 'stored_session' as const };
        let currentCredentials: typeof credentials | null = credentials;
        const { pluginId } = await registerAuthoredAccountActionRelease(app, accountId);
        const features = registerAccountHomeHttp(app, { accountId, serverId: 'srv_settings' });
        let recordReads = 0;
        let writes = 0;
        app.get(`/v1/account/plugin-settings/${pluginId}`, async request => {
            expect(request.headers.authorization).toBe(`Bearer ${credentials.token}`);
            recordReads++;
            if (retirement === 'rotate') currentCredentials = { ...credentials, token: `${credentials.token}-rotated` };
            if (retirement === 'revoke') currentCredentials = null;
            return { status: 'present', revision: 7,
                content: { t: 'plain', v: { v: 1, values: { endpoint: 'https://configured.example' } } } };
        });
        app.addHook('onRequest', async request => { if (request.method === 'POST'
            && request.url.startsWith('/v1/account/plugin-settings/')) writes++; });
        await app.ready();
        const restore = installAxiosFastifyAdapter({ app, origin: endpoint });
        vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(features));
        const executor = createCliActionExecutorFromCredentials({ credentials, serverId: 'settings',
            serverIdentityId: 'srv_settings', serverApiUrl: endpoint, readCredentials: async () => currentCredentials });
        try {
            const result = await executor.execute('action.invoke', {
                action: { pluginId, localId: 'read-settings' }, input: { key: 'endpoint' },
            }, { surface, runtimeAccountId: accountId, serverId: 'settings', serverIdentityId: 'srv_settings',
                ...(retirement === 'workflow' ? { executionRunWorkflowRunId: 'settings-run',
                    actionCaller: { kind: 'workflowRun' as const, runId: 'settings-run', authorization: {
                        principal: { kind: 'host' as const }, admittedPermissionCeiling: 'read-only' as const,
                    } } } : {}),
            });
            // An admitted Action keeps the sign-in it started with; changing the stored one stops the next request.
            expect(result, result.ok ? 'ok' : result.errorCode).toMatchObject({ ok: true, result: {
                value: 'https://configured.example', readerMethods: ['describe', 'get', 'snapshot', 'watch'],
            } });
            expect(recordReads).toBe(1);
            expect(writes).toBe(0);
        } finally { restore(); await app.close(); }
    },
);

it('lists the real Channels PR Watch through the finite Account Action host', async () => {
    const app = fastify();
    const endpoint = 'http://channels-settings.test';
    const accountId = 'channels-settings-owner';
    const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`,
        encryption: null, credentialProvenance: 'stored_session' as const };
    await registerAuthoredAccountActionRelease(app, accountId, { includeBundledPluginIds: ['happier.channels'] });
    const features = registerAccountHomeHttp(app, { accountId, serverId: 'srv_channels_settings' });
    let recordReads = 0;
    app.get('/v1/account/plugin-settings/happier.channels', async () => {
        recordReads++;
        return { status: 'absent' };
    });
    app.post('/v1/plugins/data/query', async () => ({ rows: [], changeCursor: 0 }));
    await app.ready();
    const restore = installAxiosFastifyAdapter({ app, origin: endpoint });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(features));
    const executor = createCliActionExecutorFromCredentials({ credentials, serverId: 'channels-settings',
        serverIdentityId: 'srv_channels_settings', serverApiUrl: endpoint, readCredentials: async () => credentials });
    try {
        const result = await executor.execute('action.invoke', {
            action: { pluginId: 'happier.channels', localId: 'session-pull-request-watch-v1' }, input: { kind: 'list' },
        }, { surface: 'cli', runtimeAccountId: accountId, serverId: 'channels-settings', serverIdentityId: 'srv_channels_settings' });
        expect(result, result.ok ? 'ok' : result.errorCode).toMatchObject({ ok: true, result: { sessions: [] } });
        // Without a watched pull request there is nothing the Settings would change.
        expect(recordReads).toBe(0);
    } finally { restore(); await app.close(); }
});

it('lets a configured Triage run resolve selected entries through its nested Account reads', async () => {
    const app = fastify();
    const endpoint = 'http://triage-configured.test';
    const accountId = 'triage-configured-owner';
    const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`,
        encryption: null, credentialProvenance: 'stored_session' as const };
    const triageRoot = resolve(import.meta.dirname, '../../../../../packages/plugins/triage');
    const { pluginId } = await registerAuthoredAccountActionRelease(app, accountId, { additional: [{
        manifest: triage, projectRoot: triageRoot, entryPath: resolve(triageRoot, 'src/accountRuntime.ts'),
        artifactId: 'triage-account-runtime', manifestExport: null, activateExport: 'activate',
    }] });
    const features = registerAccountHomeHttp(app, { accountId, serverId: 'srv_triage_configured' });
    app.post('/v1/plugins/data/query', async () => ({ rows: [], changeCursor: 0 }));
    await app.ready();
    const restore = installAxiosFastifyAdapter({ app, origin: endpoint });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(features));
    const executor = createCliActionExecutorFromCredentials({ credentials, serverId: 'triage-configured',
        serverIdentityId: 'srv_triage_configured', serverApiUrl: endpoint, readCredentials: async () => credentials });
    const entry = { entryRef: testkitEntryRef(), sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID };
    try {
        const result = await executor.execute('action.invoke', {
            // A run from the CLI itself asks the person first; another plugin's Action starts it without that question.
            action: { pluginId, localId: 'invoke-contributed' }, input: {
            action: { pluginId: 'happier.triage', localId: 'sessions/run-configured-v1' }, input: TriageRunConfiguredActionInputV1Schema.parse({ v: 1, handoff: {
                task: 'fix', configuredActionId: 'fix', context: { kind: 'entries', entries: [entry], destination: 'oneSessionPerEntry' },
                evidence: [{ kind: 'entry', entry }], sessionChoice: { kind: 'configured' },
                agentChoice: { kind: 'configured' }, delivery: 'configured',
            } }) },
        }, { surface: 'cli', runtimeAccountId: accountId, serverId: 'triage-configured', serverIdentityId: 'srv_triage_configured' });
        // The real reobserve handler resolves an absent configured instance.
        // A plugin-surface refusal would instead fail the containing Action.
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { status: 'unavailable', reason: 'noEntriesAvailable' } });
        const detail = await executor.execute('action.invoke', {
            action: { pluginId, localId: 'invoke-contributed' }, input: {
                action: { pluginId: 'happier.triage', localId: 'entries/read-detail-v1' }, input: { v: 1, ...entry },
            },
        }, { surface: 'cli', runtimeAccountId: accountId, serverId: 'triage-configured', serverIdentityId: 'srv_triage_configured' });
        expect(detail, JSON.stringify(detail)).toMatchObject({ ok: true, result: { kind: 'unavailable' } });
    } finally { restore(); await app.close(); }
});
