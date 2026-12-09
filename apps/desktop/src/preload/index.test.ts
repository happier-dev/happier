import assert from 'node:assert/strict';
import Module from 'node:module';
import { test } from 'node:test';
import { BRIDGE_CHANNELS, type BridgeInvokeRequest } from '../shared/bridge';

test('preload sends raw frames only to the HTTP fetch command', async (t) => {
    let invoke: ((command: string, args?: unknown) => Promise<unknown>) | undefined;
    const calls: BridgeInvokeRequest[] = [];
    const id = require.resolve('electron');
    const previous = require.cache[id];
    const boundary = new Module(id);
    boundary.exports = {
        contextBridge: {
            exposeInMainWorld(name: string, api: { invoke?: typeof invoke }) {
                if (name === '__TAURI_INTERNALS__') invoke = api.invoke;
            },
        },
        ipcRenderer: {
            on() {},
            async invoke(channel: string, request: BridgeInvokeRequest) {
                assert.equal(channel, BRIDGE_CHANNELS.invoke);
                calls.push(request);
            },
        },
    };
    require.cache[id] = boundary;
    t.after(() => {
        if (previous) require.cache[id] = previous;
        else delete require.cache[id];
    });
    require('./index');
    assert.ok(invoke);

    const storage = Uint8Array.of(99, 0, 255, 88);
    const frame = new DataView(storage.buffer, 1, 2);
    await invoke('desktop_http_fetch', frame);
    await assert.rejects(invoke('iroh_start_machine_tunnel', frame), TypeError);
    await invoke('iroh_start_machine_tunnel', { request: { endpointId: 'owner' } });
    assert.deepEqual(calls, [
        { command: 'desktop_http_fetch', args: { rawBody: Uint8Array.of(0, 255) } },
        { command: 'iroh_start_machine_tunnel', args: { request: { endpointId: 'owner' } } },
    ]);
});
