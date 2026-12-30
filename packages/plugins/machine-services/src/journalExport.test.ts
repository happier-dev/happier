import { expect, it } from 'vitest';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { systemdRuntime } from './systemd.js';
import { createJournalExportPage } from './journalExport.js';

it('decodes binary journal messages across native stream chunks without disclosing other fields', () => {
    const message = Buffer.from('ready\n心拍');
    const size = Buffer.alloc(8);
    size.writeBigUInt64LE(BigInt(message.length));
    const bytes = Buffer.concat([
        Buffer.from('__CURSOR=cursor-1\nPRIVATE=not-a-message\nMESSAGE\n'), size, message, Buffer.from('\n\n'),
    ]);
    const page = createJournalExportPage(128);
    for (const byte of bytes) page.push(Uint8Array.of(byte));
    expect(page.result()).toEqual({ text: 'ready\n心拍\n', next: { cursor: 'cursor-1', offset: 0, after: true }, truncated: false });
});

it('resumes a bounded message at its Unicode byte boundary and rejects incomplete framing', () => {
    const bytes = Buffer.from('__CURSOR=cursor-1\nMESSAGE=心拍ready\n\n');
    const first = createJournalExportPage(6);
    first.push(bytes);
    expect(first.result()).toEqual({ text: '心拍', next: { cursor: 'cursor-1', offset: 6, after: false }, truncated: true });
    const resumed = createJournalExportPage(128, { cursor: 'cursor-1', offset: 6, after: false });
    resumed.push(bytes);
    expect(resumed.result()).toEqual({ text: 'ready\n', next: { cursor: 'cursor-1', offset: 0, after: true }, truncated: false });
    const incomplete = createJournalExportPage(128);
    incomplete.push(bytes.subarray(0, bytes.length - 1));
    expect(incomplete.result()).toBeNull();
});

it.skipIf(process.platform !== 'linux')('reads recent diagnostics and preserves normal forward continuation', async () => {
    const bytes = new TextEncoder();
    const records = ['x'.repeat(8191), 'late failure'].map((message, index) => ({
        cursor: `record-${index}`, content: bytes.encode(`__CURSOR=record-${index}\nMESSAGE=${message}\n\n`),
    }));
    const result = (text = '', disposed = false) => ({
        stdout: bytes.encode(text), stderr: new Uint8Array(), stdoutTruncated: false, stderrTruncated: false,
        termination: { requestedBy: { kind: disposed ? 'dispose' : 'none' }, observed: { kind: 'exit', exitCode: 0 } },
    });
    const context = { services: { exec: {
        async run() {
            return result(`File path: /fixture.journal\nFile ID: ${'a'.repeat(32)}\nBoot ID: ${'b'.repeat(32)}\n`);
        },
        async spawn({ args }: { args: readonly string[] }) {
            const after = args.find(arg => arg.startsWith('--after-cursor='))?.split('=')[1];
            const selected = args.includes('--reverse') ? [...records].reverse()
                : records.slice(after ? records.findIndex(entry => entry.cursor === after) + 1 : 0);
            let listener: ((chunk: { stream: 'stdout'; data: Uint8Array }) => void) | undefined;
            let disposed = false;
            return { async wait() {
                for (const { content } of selected) {
                    if (disposed) break;
                    listener?.({ stream: 'stdout', data: content });
                }
                return result('', disposed);
            }, async dispose() { disposed = true; }, onOutput(next: typeof listener) {
                listener = next;
                return { dispose() { listener = undefined; } };
            } };
        },
    } } } as unknown as PluginInvocationContext;
    const instance = { adapter: { pluginId: 'happier.machine.services', localId: 'systemd' },
        nativeResourceId: 'system/fixture.service' };
    const logs = systemdRuntime.nativeServiceLifecycle!.logs!;
    const forward = await logs(instance, { kind: 'read', maxBytes: 8192 }, context);
    expect(forward).toMatchObject({ kind: 'page', page: { text: `${'x'.repeat(8191)}\n` } });
    if (forward.kind !== 'page' || !forward.page.nextCursor) throw new Error('Expected forward continuation');
    const continued = await logs(instance, { kind: 'read', maxBytes: 8192, cursor: forward.page.nextCursor }, context);
    expect(continued).toMatchObject({ kind: 'page', page: { text: 'late failure\n' } });
    const diagnostics = { kind: 'read', maxBytes: 8192, latest: true } as const;
    expect(await logs(instance, diagnostics, context)).toMatchObject({
        kind: 'page', page: { text: 'late failure\n', nextCursor: null, truncated: true },
    });
    records.splice(0, 1, ...['starting', 'error detail'].map((message, index) => ({
        cursor: `early-${index}`, content: bytes.encode(`__CURSOR=early-${index}\nMESSAGE=${message}\n\n`),
    })));
    expect(await logs(instance, diagnostics, context)).toMatchObject({
        kind: 'page', page: { text: 'starting\nerror detail\nlate failure\n', truncated: false },
    });
});
