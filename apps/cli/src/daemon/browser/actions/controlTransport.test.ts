import { expect, it, vi } from 'vitest';
import { FeaturesResponseSchema } from '@happier-dev/protocol';

import { closeDaemonControlHttpDispatcher } from '@/daemon/controlHttp';
import { createDaemonControlApp } from '@/daemon/controlServer';
import { createDaemonAdmissionDrain } from '@/daemon/lifecycle/admissionDrain';
import { createDaemonRuntimeActionExecutor } from '@/daemon/runtimeActionExecutor';
import * as persistence from '@/persistence';
import { createBrowserDaemonControlBroker } from '../control/broker';
import { createBrowserDaemonControlRoutes } from '../control/routes';
import { createCliBrowserRuntimeActionExecutor } from './controlTransport';

it('relays daemon drain and shutdown refusals and reports an unreachable daemon', async () => {
    const admissionDrain = createDaemonAdmissionDrain();
    const browserControl = createBrowserDaemonControlRoutes({ broker: createBrowserDaemonControlBroker() });
    const controlToken = 'browser-action-test';
    const app = createDaemonControlApp({
        admissionDrain, controlToken, machineId: 'machine', getChildren: () => [],
        stopSession: async () => ({ status: 'not_found' }),
        spawnSession: async () => ({ type: 'success', sessionId: 'unused' }),
        requestShutdown: () => {}, onHappySessionWebhook: () => {},
        runtimeActionExecute: createDaemonRuntimeActionExecutor({
            env: {}, resolveRouteOwners: () => ({ browserControl }),
            resolveServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({ features: {
                browser: { enabled: true, viewTargets: { enabled: true }, internal: { enabled: true }, sidecar: { enabled: true } },
            } }) }),
        }),
    });
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    const readDaemonState = vi.spyOn(persistence, 'readDaemonState').mockResolvedValue({
        pid: process.pid, httpPort: Number(new URL(address).port), controlToken,
        startedAt: Date.now(), startedWithCliVersion: '0.3.0',
    });
    const execute = createCliBrowserRuntimeActionExecutor({ sessionId: 'session' });
    const listViews = () => execute({
        actionId: 'browser.view.list', input: { machineId: 'machine', browserSessionId: 'session' }, context: {},
    });
    try {
        expect(await listViews()).toEqual({ protocolVersion: 1, views: [] });
        admissionDrain.beginTemporaryDrain();
        expect.soft(await listViews()).toEqual({ ok: false, errorCode: 'daemon_draining', error: 'daemon_draining' });
        admissionDrain.beginShutdown();
        expect.soft(await listViews()).toEqual({ ok: false, errorCode: 'daemon_shutting_down', error: 'daemon_shutting_down' });
        await app.close();
        expect(await listViews()).toMatchObject({ ok: false, errorCode: 'runtime_action_disabled' });
    } finally {
        readDaemonState.mockRestore();
        await app.close();
        await closeDaemonControlHttpDispatcher();
    }
});
