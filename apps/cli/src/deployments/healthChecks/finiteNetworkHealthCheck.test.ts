import { Resolver } from 'node:dns/promises';
import { createServer } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HealthCheckResultV1Schema } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { readDnsAnswerHealthCheckV1, readDnsHealthCheckV1, readTcpHealthCheckV1 } from './finiteNetworkHealthCheck';
import { logger } from '@/ui/logger';

const basis = { observer: { machineId: 'observer', installationId: 'installation' }, vantage: 'sameMachine' as const };
const context = () => ({ signal: new AbortController().signal, now: () => 1000 });

describe('finite TCP and DNS saved checks', () => {
    afterEach(() => vi.restoreAllMocks());

    it.each([['ECONNRESET', 'ECONNRESET'], ['private-raw-code', null]] as const)(
        'records a closed cause for an unavailable resolver (%s)', async (code, expectedCode) => {
            vi.spyOn(Resolver.prototype, 'resolve').mockRejectedValue(Object.assign(new TypeError('private-resolver-message'), { code }));
            const warn = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
            const result = await readDnsHealthCheckV1({ ...basis, hostname: 'private.example.test', recordType: 'A' }, context());
            expect(result).toMatchObject({ status: 'unknown', cause: { reason: 'resolver_unavailable' } });
            expect(warn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
                phase: 'deployment.health.dns', errorClass: 'TypeError', errorCode: expectedCode,
            }));
            expect(JSON.stringify([result, warn.mock.calls])).not.toContain('private-');
        });

    it('connects only the selected TCP endpoint and reports a refused connection without exposing the endpoint', async () => {
        const server = createServer(socket => socket.end());
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('TCP listener required');
        const check = { ...basis, host: '127.0.0.1', port: address.port };
        try {
            const result = HealthCheckResultV1Schema.parse(await readTcpHealthCheckV1(check, context()));
            expect(result.status).toBe('up');
            expect(JSON.stringify(result)).not.toContain(check.host);
            expect(result.cause?.disclosure).toContain('not from outside');
        } finally {
            await new Promise<void>(resolve => server.close(() => resolve()));
        }
        expect((await readTcpHealthCheckV1(check, context())).status).toBe('down');
    });

    it('resolves the exact DNS record and distinguishes expected-answer mismatch, absence and unavailable resolver', async () => {
        const resolve = vi.spyOn(Resolver.prototype, 'resolve');
        resolve.mockResolvedValue(['192.0.2.1']);
        const check = { ...basis, hostname: 'private.example.test', recordType: 'A' as const, expectedAnswer: '192.0.2.1' };
        const result = HealthCheckResultV1Schema.parse(await readDnsHealthCheckV1(check, context()));
        expect(result.status).toBe('up');
        expect(resolve).toHaveBeenCalledWith(check.hostname, 'A');
        expect(JSON.stringify(result)).not.toContain(check.hostname);
        expect(JSON.stringify(result)).not.toContain(check.expectedAnswer);
        resolve.mockResolvedValue(['192.0.2.2']);
        expect((await readDnsHealthCheckV1(check, context())).status).toBe('down');
        resolve.mockRejectedValue(Object.assign(new Error('private native error'), { code: 'ENODATA' }));
        expect((await readDnsHealthCheckV1(check, context())).status).toBe('down');
        resolve.mockRejectedValue(Object.assign(new Error('private native error'), { code: 'ESERVFAIL' }));
        expect((await readDnsHealthCheckV1(check, context())).status).toBe('unknown');
    });

    it('matches equivalent CNAME spellings and preserves the resolver answers', async () => {
        const resolve = vi.spyOn(Resolver.prototype, 'resolve').mockResolvedValue(['Target.Example.TEST']);
        const check = { ...basis, hostname: 'alias.example.test', recordType: 'CNAME' as const, expectedAnswer: 'target.example.test.' };
        expect(await readDnsAnswerHealthCheckV1(check, context())).toMatchObject({
            health: { status: 'up' }, answers: ['Target.Example.TEST'],
        });
        expect((await readDnsHealthCheckV1({ ...check, expectedAnswer: 'other.example.test.' }, context())).status).toBe('down');

        resolve.mockResolvedValue([['Target.', 'Example.TEST']]);
        expect((await readDnsHealthCheckV1({ ...check, recordType: 'TXT' }, context())).status).toBe('down');
    });

    it('cancels the native resolver and keeps cancellation unavailable rather than opening an outage', async () => {
        const abort = new AbortController();
        const cancel = vi.spyOn(Resolver.prototype, 'cancel');
        vi.spyOn(Resolver.prototype, 'resolve').mockImplementation(() => new Promise((_resolve, reject) => {
            abort.signal.addEventListener('abort', () => reject(Object.assign(new Error('cancelled'), { code: 'ECANCELLED' })), { once: true });
        }));
        const pending = readDnsHealthCheckV1({ ...basis, hostname: 'private.example.test', recordType: 'A' },
            { ...context(), signal: abort.signal });
        abort.abort();
        await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
        expect(cancel).toHaveBeenCalledOnce();
    });
});
