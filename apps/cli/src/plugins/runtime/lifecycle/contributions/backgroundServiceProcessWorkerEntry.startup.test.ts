import { expect, it } from 'vitest';

import { readEagerSourceModules } from '@/testkit/sourceModuleGraph';
import { createBackgroundServiceProcessServiceHost } from './backgroundServiceProcessBridge';
import {
    createBackgroundServiceProcessFrameDecoder,
    encodeBackgroundServiceProcessFrame,
    parseBackgroundServiceProcessMessage,
    type BackgroundServiceProcessMessage,
} from './backgroundServiceProcessProtocol';
import { runBackgroundServiceProcessWorker } from './backgroundServiceProcessWorkerEntry';

it('initializes a host entry without eagerly loading the plugin registration owner', async () => {
    const root = 'src/plugins/runtime/lifecycle/contributions/backgroundServiceProcessBootstrap.ts';
    const modules = await readEagerSourceModules([root], {
        plugins: [{
            name: 'eager-startup-only',
            setup(build) {
                build.onResolve({ filter: /.*/ }, args => args.kind === 'dynamic-import'
                    ? { path: args.path, external: true }
                    : undefined);
            },
        }],
    });
    expect(modules.get(root)).not.toContain('src/plugins/runtime/lifecycle/activation/admittedProcessPlugins.ts');
});

it('runs a host entry with the services supplied over its bridge', async () => {
    const decoder = createBackgroundServiceProcessFrameDecoder();
    let onData!: (chunk: Buffer) => void;
    const send = (message: BackgroundServiceProcessMessage) => onData(encodeBackgroundServiceProcessFrame(message));
    const host = createBackgroundServiceProcessServiceHost({
        services: { memory: { read: () => 'from parent' } },
        signal: new AbortController().signal,
        send: message => send({ kind: 'services', message }),
    });
    let outcome: unknown;
    let observed: unknown;
    const worker = runBackgroundServiceProcessWorker({
        onData(listener) { onData = listener; },
        onClose() {},
        write(chunk) {
            for (const value of decoder.push(chunk)) {
                const message = parseBackgroundServiceProcessMessage(value);
                if (message.kind === 'ready') {
                    send({ kind: 'run', id: 'memory', context: {}, services: host.description });
                } else if (message.kind === 'services') {
                    host.receive(message.message);
                } else if (message.kind === 'settled' || message.kind === 'failed') {
                    outcome = message.kind;
                    send({ kind: 'stop' });
                }
            }
        },
    }, {
        loadHostEntry: async () => ({
            async run(context) {
                const memory = context.services.memory as { read(): Promise<string> };
                observed = { value: await memory.read(), roots: Object.keys(context.services) };
            },
        }),
    });
    send({ kind: 'initialize', bootstrap: { entry: 'host', entryId: 'memory-indexer', payload: null } });
    await worker.finally(() => host.dispose());
    expect(outcome).toBe('settled');
    expect(observed).toEqual({ value: 'from parent', roots: ['memory'] });
});
