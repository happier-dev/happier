import { describe, expect, it } from 'vitest';
import { dockerLogFrame, fakeDockerLogResponse, fakeDockerLogTransport, unexpectedDockerLogInspect } from './dockerLogBoundary.testkit';
import { readNativeComposeLogsForHost } from './nativeComposeLogs';

describe('nativeComposeLogs performance (Providers #5)', () => {
    it('preserves the tail of maxBytes lines on container 0 and short-circuits remaining containers once the byte budget is filled', async () => {
        const calls: string[][] = [];
        const maxBytes = 8192;

        const result = await readNativeComposeLogsForHost({
            containerIds: ['c1', 'c2', 'c3'],
            run: unexpectedDockerLogInspect,
            open: fakeDockerLogResponse((id, query) => {
                calls.push([id, query.get('tail')!]);
                return [['stdout', Buffer.alloc(maxBytes + 128, 'x')]];
            }),
        }, { kind: 'read', maxBytes });

        expect(result.kind).toBe('page');
        if (result.kind !== 'page') return;
        expect(result.page.truncated).toBe(true);
        expect(Buffer.byteLength(result.page.text, 'utf8')).toBe(maxBytes);
        // Remaining containers c2 and c3 must be short-circuited!
        expect(calls).toHaveLength(1);
        expect(calls[0]).toEqual(['c1', String(maxBytes)]);
    });

    it('keeps the newest lines of each container when its log is longer than the page', async () => {
        const open = (size: number) => fakeDockerLogResponse(id =>
            Array.from({ length: size }, (_, line) => [line % 2 ? 'stderr' : 'stdout', `${id} line ${line}\n`] as const));
        const long = await readNativeComposeLogsForHost({ containerIds: ['web'], run: unexpectedDockerLogInspect, open: open(500) }, { kind: 'read', maxBytes: 1024 });
        expect(long).toMatchObject({ kind: 'page', page: { truncated: true, text: expect.stringMatching(/web line 498\nweb line 499\n$/u) } });
        const two = await readNativeComposeLogsForHost({ containerIds: ['a', 'b'], run: unexpectedDockerLogInspect, open: open(60) }, { kind: 'read', maxBytes: 1024 });
        if (two.kind !== 'page') throw new Error('Expected a page');
        expect(two.page.text).toContain('a line 0\n');
        expect(two.page.text).toContain('a line 59\n\n');
        expect(two.page.text).toMatch(/b line 59\n$/u);
        expect(Buffer.byteLength(two.page.text)).toBeLessThanOrEqual(1024);
    });

    it.each([false, true])('reads legacy Engine logs with TTY %s', async tty => {
        const text = 'out\nerr\n';
        const result = await readNativeComposeLogsForHost({
            containerIds: ['web'],
            async run(args) {
                expect(args).toEqual(['inspect', '--type', 'container', '--format', '{{.Config.Tty}}', 'web']);
                return { exitCode: 0, stdout: String(tty) };
            },
            open: fakeDockerLogTransport((_url, stream) => {
                stream.push(Buffer.from('HTTP/1.1 200 OK\r\nApi-Version: 1.41\r\n'
                    + 'Content-Type: application/vnd.docker.raw-stream\r\nConnection: close\r\n\r\n'));
                if (tty) stream.push(Buffer.from(text));
                else {
                    stream.push(dockerLogFrame('stdout', 'out\n'));
                    stream.push(dockerLogFrame('stderr', 'err\n'));
                }
                stream.push(null);
            }),
        }, { kind: 'read', maxBytes: 1024 });

        expect(result).toMatchObject({ kind: 'page', page: { text } });
    });

    it('shrinks the Engine tail by the remaining byte budget across subsequent containers', async () => {
        const calls: string[][] = [];
        const maxBytes = 8192;

        const result = await readNativeComposeLogsForHost({
            containerIds: ['c1', 'c2', 'c3'],
            run: unexpectedDockerLogInspect,
            open: fakeDockerLogResponse((id, query) => {
                calls.push([id, query.get('tail')!]);
                return [['stdout', id === 'c1' ? Buffer.alloc(5000, 'a') : Buffer.alloc(4000, 'b')]];
            }),
        }, { kind: 'read', maxBytes });

        expect(result.kind).toBe('page');
        if (result.kind !== 'page') return;
        expect(result.page.truncated).toBe(true);
        // c1 gets full 8192; c2 gets 8192 - 5000 - 1 ('\n') = 3191; c3 is short-circuited
        expect(calls).toEqual([
            ['c1', '8192'],
            ['c2', '3191'],
        ]);
    });
});
