import { expect, it } from 'vitest';
import { dockerLogFrame, dockerLogHeaders } from '@/daemon/local/services/launch/dockerLogBoundary.testkit';
import { openNativeDockerStream } from '@/daemon/local/services/launch/nativeDockerStream';
import { machineNativeEffectAdmission } from '@/daemon/local/services/launch/machineNativeEffectAdmission';
import { watchNativeComposeLogsForHost } from '@/daemon/local/services/launch/nativeComposeLogs';
import { createProviderRedactionLease } from '@/providers/spawn/redaction';
import type { ManagedServiceNativeLogResultV1 } from '@happier-dev/protocol';
import { createOwnServerNativeRuntime } from './nativeRuntime';

// A Docker Engine response that leaves the follow connection open.
const logResponse = Buffer.concat([Buffer.from(dockerLogHeaders), dockerLogFrame('stdout', 'following\n')]);
const client = `
    if (process.argv.includes('dial-stdio')) {
        process.stdin.once('data', request => {
            if (!request.toString().startsWith('GET /containers/web/logs?stdout=1&stderr=1&tail=0&follow=1 ')) {
                process.exitCode = 1;
                return;
            }
            process.stdout.write(Buffer.from('${logResponse.toString('base64')}', 'base64'));
        });
    }
`;

it('settles a finished service command while the service log stays open', async () => {
    const lifetime = new AbortController();
    const runtime = createOwnServerNativeRuntime({ cwd: process.cwd(), signal: lifetime.signal, isCurrent: () => true });
    const run = (args: readonly string[], signal?: AbortSignal) => runtime.nativeIo.run({
        command: process.execPath, args: ['-e', client, '--', ...args], cwd: process.cwd(), env: {}, ...(signal ? { signal } : {}) });
    const pages: ManagedServiceNativeLogResultV1[] = [];
    let opened!: () => void;
    const following = new Promise<void>(resolve => { opened = resolve; });
    const redactionLease = createProviderRedactionLease({ values: [] });
    const open = (signal?: AbortSignal) => openNativeDockerStream({
        command: process.execPath, args: [], cwd: process.cwd(), env: {}, release() {},
    }, ['-e', client, '--'], ['system', 'dial-stdio'], signal);
    const watch = watchNativeComposeLogsForHost({ containerIds: ['web'], environment: true, redactionLease, run, open }, {
        kind: 'watch', maxBytes: 4096, emit(result) { pages.push(result); opened(); } });
    try {
        await following;
        const result = await machineNativeEffectAdmission.run({ operation: { operationId: 'command', kind: 'serviceCommand' },
            keys: [{ kind: 'composeProject', dockerEndpoint: 'engine', projectName: 'native-runtime-log-follow' }],
            settleNative: runtime.settleNative }, () => run(['exec', 'web', 'true']));
        expect(result.exitCode).toBe(0);
        // The command didn't end the log to get there.
        expect(pages).toEqual([expect.objectContaining({ kind: 'page', page: expect.objectContaining({ text: 'following\n' }) })]);
    } finally {
        await watch.dispose();
        lifetime.abort();
        await runtime.settleNative();
        redactionLease.close();
    }
}, 20_000);
