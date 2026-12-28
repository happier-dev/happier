import { expect, it } from 'vitest';
import { machineNativeEffectAdmission } from '@/daemon/local/services/launch/machineNativeEffectAdmission';
import { watchNativeComposeLogsForHost } from '@/daemon/local/services/launch/nativeComposeLogs';
import { createProviderRedactionLease } from '@/providers/spawn/redaction';
import type { ManagedServiceNativeLogResultV1 } from '@happier-dev/protocol';
import { createOwnServerNativeRuntime } from './nativeRuntime';

/** Stands in for the Docker client: `logs --follow` stays open, anything else ends. */
const client = `if (process.argv.includes('--follow')) { console.log('following'); setInterval(() => {}, 1000); }`;

it('settles a finished service command while the service log stays open', async () => {
    const lifetime = new AbortController();
    const runtime = createOwnServerNativeRuntime({ cwd: process.cwd(), signal: lifetime.signal, isCurrent: () => true });
    const run = (args: readonly string[], signal?: AbortSignal, capture?: object) => runtime.nativeIo.run({
        command: process.execPath, args: ['-e', client, '--', ...args], cwd: process.cwd(), env: {}, ...(signal ? { signal } : {}), ...capture });
    const pages: ManagedServiceNativeLogResultV1[] = [];
    let opened!: () => void;
    const following = new Promise<void>(resolve => { opened = resolve; });
    const redactionLease = createProviderRedactionLease({ values: [] });
    const watch = watchNativeComposeLogsForHost({ containerIds: ['web'], environment: true, redactionLease, run }, {
        kind: 'watch', maxBytes: 4096, emit(result) { pages.push(result); opened(); } });
    try {
        await following;
        const result = await machineNativeEffectAdmission.run({ operation: { operationId: 'command', kind: 'serviceCommand' },
            keys: [{ kind: 'composeProject', dockerEndpoint: 'engine', projectName: 'native-runtime-log-follow' }],
            settleNative: runtime.settleNative }, () => run(['exec', 'web', 'true']));
        expect(result.exitCode).toBe(0);
        // The command didn't end the log to get there.
        expect(pages.every(page => page.kind === 'page')).toBe(true);
    } finally {
        await watch.dispose();
        lifetime.abort();
        await runtime.settleNative();
        redactionLease.close();
    }
}, 20_000);
