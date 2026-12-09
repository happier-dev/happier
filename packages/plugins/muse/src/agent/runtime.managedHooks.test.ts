import { expect, it } from 'vitest';

import { createManagedSessionHookControl } from '@/session/actions/externalSessions/pluginSessionHookManagementHost';
import { readMuseRecord } from './events.js';
import { createAdmittedMuseSessionFixture } from './testkit/admittedSession.test-support.js';
import { readMuseLoginRecording } from './testkit/mspProcess.js';

it('lists Muse hooks from the opened Session and publishes a read-only control', async () => {
    const startup = readMuseRecord(await readMuseLoginRecording());
    if (!Array.isArray(startup.rows)) throw new Error('Missing native Session capture');
    const hookKey = '/workspace/.muse/hooks.json:session_start:def-30d6555abc2e594a';
    const fixture = await createAdmittedMuseSessionFixture({ native: { recording: {
        rows: [...startup.rows, {
            direction: 'send', message: { id: 100, jsonrpc: '2.0', method: 'hook/list', params: {} },
        }, {
            // Muse 1.4.28 echo-provider capture with the disposable workspace path normalized.
            direction: 'recv', message: { id: 100, jsonrpc: '2.0', result: { hooks: [
                { key: hookKey, event: 'sessionStart', handlerKind: 'project', enabled: true },
            ] } },
        }],
    } } });
    try {
        const sessionId = 'host-admitted-muse';
        const session = await fixture.open({ kind: 'create', sessionId, cwd: process.cwd() });
        if (!session.managedSessionHooks) throw new Error('Managed Muse hooks are unavailable');
        const control = createManagedSessionHookControl({ sessionId, operations: session.managedSessionHooks });
        await expect(control({ operation: 'list' })).resolves.toMatchObject({
            ok: true, sessionId, hooks: [{ id: hookKey, name: 'sessionStart', event: 'sessionStart',
                scope: 'workspace', enabled: true, policyReadOnly: true, restartRequired: false }],
        });
        await expect(control({ operation: 'set_enabled', hookId: hookKey, enabled: false }))
            .resolves.toMatchObject({ ok: false, diagnostic: { code: 'unsupported', retryable: false } });
        expect((await fixture.readAudit()).methods.filter(method => method.startsWith('hook/'))).toEqual(['hook/list']);
    } finally { await fixture.dispose(); }
});
