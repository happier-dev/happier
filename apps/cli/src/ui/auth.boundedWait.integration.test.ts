import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { captureConsoleLogAndMuteStdout, captureConsoleText } from '@/testkit/logger/captureOutput';
import { setStdioTtyForTest } from '@/testkit/process/stdio';

function pendingRelay({
    expiresAt,
    onStatusPoll,
}: Readonly<{ expiresAt?: number; onStatusPoll?: () => void }> = {}) {
    const app = fastify({ logger: false });
    app.get('/v1/features', async (_req, reply) => reply.send({
        features: {},
        capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: 'srv_auth_bounded_wait' } },
    }));
    app.post('/v1/auth/request', async (_req, reply) => reply.send({
        state: 'requested',
        ...(expiresAt === undefined ? {} : { expiresAt }),
    }));
    app.get('/v1/auth/request/status', async (_req, reply) => {
        onStatusPoll?.();
        return reply.send({ status: 'pending', supportsV2: true });
    });
    return app;
}

function setStderrTtyForTest(isTTY: boolean): () => void {
    const descriptor = Object.getOwnPropertyDescriptor(process.stderr, 'isTTY');
    Object.defineProperty(process.stderr, 'isTTY', { value: isTTY, configurable: true });
    return () => {
        if (descriptor) Object.defineProperty(process.stderr, 'isTTY', descriptor);
        else delete (process.stderr as { isTTY?: boolean }).isTTY;
    };
}

describe('terminal auth wait bound', () => {
    const envKeys = [
        'HAPPIER_HOME_DIR',
        'HAPPIER_NO_BROWSER_OPEN',
        'HAPPIER_AUTH_METHOD',
        'HAPPIER_AUTH_POLL_INTERVAL_MS',
        'HAPPIER_AUTH_WAIT_TIMEOUT_MS',
        'HAPPIER_NO_ANIMATION',
        'HAPPIER_SERVER_URL',
        'HAPPIER_WEBAPP_URL',
        'NO_COLOR',
        'TERM',
    ] as const;

    let restoreTty: (() => void) | null = null;
    let restoreStderrTty: (() => void) | null = null;
    let homeDir = '';
    let envScope = createEnvKeyScope(envKeys);

    beforeEach(async () => {
        vi.useRealTimers();
        envScope = createEnvKeyScope(envKeys);
        homeDir = await createTempDir('happier-cli-auth-bounded-wait-');
        envScope.patch({
            HAPPIER_HOME_DIR: homeDir,
            HAPPIER_NO_BROWSER_OPEN: '1',
            HAPPIER_AUTH_METHOD: 'web',
            HAPPIER_AUTH_POLL_INTERVAL_MS: '1',
            HAPPIER_SERVER_URL: 'http://happier-auth-bounded.test',
            HAPPIER_WEBAPP_URL: 'http://example.test',
        });
        restoreTty = setStdioTtyForTest({ stdin: false, stdout: false });
    });

    afterEach(async () => {
        restoreTty?.();
        restoreTty = null;
        restoreStderrTty?.();
        restoreStderrTty = null;
        envScope.restore();
        vi.resetModules();
        vi.unstubAllGlobals();
        await removeTempDir(homeDir);
    });

    it('shows the terminal wait and the relay expiry and offers recovery when the wait ends', async () => {
        envScope.patch({ HAPPIER_AUTH_WAIT_TIMEOUT_MS: '200' });

        const expiresAt = Date.now() + 120_000;
        const app = pendingRelay({ expiresAt });
        const origin = await app.listen({ host: '127.0.0.1', port: 0 });
        envScope.patch({ HAPPIER_SERVER_URL: origin });
        vi.resetModules();
        const { doAuth } = await import('./auth');

        const output = captureConsoleText();
        try {
            const startedAt = performance.now();
            const result = await doAuth();
            const elapsedMs = performance.now() - startedAt;

            expect(result).toBeNull();
            expect(elapsedMs).toBeLessThan(2_000);
            const logs = output.text().toLowerCase();
            expect(logs).not.toContain('\r');
            expect(logs).toContain('this link works for 1 minute.');
            expect(logs).toContain('happier auth login');
            expect(logs).toContain('create a new sign-in request');
            expect(logs).not.toContain('approve it on your phone');
        } finally {
            output.restore();
            await app.close().catch(() => {});
        }
    }, 60_000);

    it('keeps QR approval on compact progress so the code stays visible', async () => {
        envScope.patch({
            HAPPIER_AUTH_METHOD: undefined,
            HAPPIER_AUTH_WAIT_TIMEOUT_MS: '200',
            HAPPIER_NO_ANIMATION: '',
            NO_COLOR: '1',
            TERM: 'xterm-256color',
        });
        restoreTty?.();
        restoreTty = setStdioTtyForTest({ stdin: false, stdout: true });
        restoreStderrTty = setStderrTtyForTest(true);

        const app = pendingRelay();
        const origin = await app.listen({ host: '127.0.0.1', port: 0 });
        envScope.patch({ HAPPIER_SERVER_URL: origin });
        vi.resetModules();
        const { doAuth } = await import('./auth');

        const output = captureConsoleText();
        const clear = vi.spyOn(console, 'clear');
        try {
            await expect(doAuth()).resolves.toBeNull();
            const text = output.text();
            expect(text).toMatch(/https:\/\/happier\.dev\/appstore[^]*https:\/\/happier\.dev\/playstore[^]*Scan this QR code/u);
            expect(text).toContain('Waiting for authentication');
            expect(text).not.toMatch(/\x1b\[\d*A|\x1b\[(?:[023])?J/u);
            expect(clear).not.toHaveBeenCalled();
        } finally {
            clear.mockRestore();
            output.restore();
            await app.close().catch(() => {});
        }
    }, 60_000);

    it('stops an in-flight terminal wait when the caller cancels', async () => {
        const controller = new AbortController();
        const app = pendingRelay({ onStatusPoll: () => controller.abort() });
        const origin = await app.listen({ host: '127.0.0.1', port: 0 });
        envScope.patch({ HAPPIER_SERVER_URL: origin });
        vi.resetModules();
        const { AuthenticationCancelledError, doAuth } = await import('./auth');

        const output = captureConsoleLogAndMuteStdout();
        try {
            await expect(doAuth({ callerIntent: 'setup-managed', signal: controller.signal }))
                .rejects.toBeInstanceOf(AuthenticationCancelledError);
        } finally {
            output.restore();
            await app.close().catch(() => {});
        }
    }, 60_000);

    it.each(['reachable', 'offline', 'interrupted'] as const)('withdraws the exact terminal request on Ctrl-C (%s)', async (scenario) => {
        envScope.patch({ HAPPIER_AUTH_WAIT_TIMEOUT_MS: '5000' });
        let interrupt!: () => void;
        const polling = new Promise<void>(resolve => { interrupt = resolve; });
        const app = pendingRelay({ onStatusPoll: interrupt });
        const requests: string[] = [];
        const withdrawals: string[] = [];
        const withdrawalStarted = Promise.withResolvers<() => void>();
        let closeWithdrawal: (() => void) | undefined;
        app.addHook('preHandler', async request => {
            if (request.url === '/v1/auth/request') requests.push((request.body as { publicKey: string }).publicKey);
        });
        app.post('/v1/auth/request/decline', async (request, reply) => {
            withdrawals.push((request.body as { publicKey: string }).publicKey);
            if (scenario === 'interrupted') {
                reply.hijack();
                withdrawalStarted.resolve(() => request.raw.socket.destroy());
                return;
            }
            return reply.send({ declined: true });
        });
        const origin = await app.listen({ host: '127.0.0.1', port: 0 });
        envScope.patch({ HAPPIER_SERVER_URL: origin });
        vi.resetModules();
        const { AuthenticationCancelledError, doAuth } = await import('./auth');
        const output = captureConsoleText();
        try {
            const auth = doAuth({ callerIntent: 'setup-managed' });
            const outcome = auth.catch((error: unknown) => error);
            const first = await Promise.race([polling.then(() => 'polling'), outcome]);
            expect(first, output.text()).toBe('polling');
            if (scenario === 'offline') await app.close();
            process.emit('SIGINT');
            if (scenario === 'interrupted') {
                const next = await Promise.race([withdrawalStarted.promise, outcome]);
                expect(next).toBeTypeOf('function');
                if (typeof next !== 'function') throw new Error('The withdrawal did not reach the Home');
                closeWithdrawal = next;
                process.emit('SIGINT');
            }
            expect(await outcome).toBeInstanceOf(AuthenticationCancelledError);
            expect(requests).toEqual([expect.any(String)]);
            expect(withdrawals).toEqual(scenario === 'offline' ? [] : requests);
        } finally {
            closeWithdrawal?.();
            output.restore();
            await app.close();
        }
    }, 60_000);

    it.each([
        ['web', 'use your phone', 'happier://terminal'],
        ['mobile', 'use a browser', 'http://example.test/terminal/connect'],
    ] as const)('changes from %s to the other way on Enter without a new request', async (method, offer, shown) => {
        envScope.patch({ HAPPIER_AUTH_METHOD: method, HAPPIER_AUTH_WAIT_TIMEOUT_MS: '1500', HAPPIER_AUTH_POLL_INTERVAL_MS: '20' });
        restoreTty?.();
        restoreTty = setStdioTtyForTest({ stdin: true, stdout: false });
        let requests = 0;
        const app = pendingRelay();
        app.addHook('onRequest', async request => { if (request.method === 'POST') requests += 1; });
        const origin = await app.listen({ host: '127.0.0.1', port: 0 });
        envScope.patch({ HAPPIER_SERVER_URL: origin });
        vi.resetModules();
        const { doAuth } = await import('./auth');
        const listenersBefore = process.stdin.listenerCount('data');
        const output = captureConsoleText();
        try {
            const waiting = doAuth();
            await vi.waitFor(() => expect(output.text()).toContain(`Press Enter to ${offer} instead`), { timeout: 10_000 });
            const before = output.text();
            expect(before).not.toContain(shown);
            await vi.waitFor(() => expect(process.stdin.listenerCount('data')).toBe(listenersBefore + 1));
            process.stdin.emit('data', Buffer.from('\n'));
            await vi.waitFor(() => expect(output.text()).toContain(shown), { timeout: 10_000 });
            await expect(waiting).resolves.toBeNull();
            expect(requests).toBe(1);
            // The next setup step reads the same terminal.
            expect(process.stdin.listenerCount('data')).toBe(listenersBefore);
        } finally {
            output.restore();
            await app.close().catch(() => {});
        }
    }, 60_000);

    it('tells a declined request from an expired one', async () => {
        let declined = true;
        const app = fastify({ logger: false });
        app.get('/v1/features', async (_req, reply) => reply.send({
            features: {},
            capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: 'srv_auth_bounded_wait' } },
        }));
        app.post('/v1/auth/request', async (_req, reply) => reply.send({ state: 'requested' }));
        app.get('/v1/auth/request/status', async (_req, reply) => reply.send({
            status: 'not_found', supportsV2: false, ...(declined ? { declined } : {}),
        }));
        const origin = await app.listen({ host: '127.0.0.1', port: 0 });
        envScope.patch({ HAPPIER_SERVER_URL: origin });
        vi.resetModules();
        const { doAuth } = await import('./auth');
        const output = captureConsoleText();
        try {
            await expect(doAuth()).rejects.toMatchObject({ code: 'authentication_declined' });
            expect(output.text()).not.toMatch(/expired/iu);
            declined = false;
            await expect(doAuth()).resolves.toBeNull();
            expect(output.text()).toMatch(/expired/iu);
        } finally {
            output.restore();
            await app.close().catch(() => {});
        }
    }, 60_000);

    it('keeps waiting when the Home cannot be reached for a moment', async () => {
        const app = fastify({ logger: false });
        let polls = 0;
        app.get('/v1/features', async (_req, reply) => reply.send({
            features: {},
            capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: 'srv_auth_bounded_wait' } },
        }));
        app.post('/v1/auth/request', async (_req, reply) => reply.send({ state: 'requested' }));
        app.get('/v1/auth/request/status', async (req, reply) => {
            polls += 1;
            if (polls === 1) {
                req.raw.socket.destroy();
                return reply;
            }
            if (polls === 2) return reply.code(502).send({ error: 'bad_gateway' });
            return reply.send({ status: 'not_found' });
        });
        const origin = await app.listen({ host: '127.0.0.1', port: 0 });
        envScope.patch({ HAPPIER_SERVER_URL: origin });
        vi.resetModules();
        const { doAuth } = await import('./auth');

        const output = captureConsoleText();
        try {
            expect(await doAuth()).toBeNull();
            // Only the Home's own answer ends the wait.
            expect(polls).toBe(3);
        } finally {
            output.restore();
            await app.close().catch(() => {});
        }
    });

    it('keeps waiting when no bound was asked for', async () => {
        const app = pendingRelay();
        const origin = await app.listen({ host: '127.0.0.1', port: 0 });
        envScope.patch({ HAPPIER_SERVER_URL: origin });
        vi.resetModules();
        const { doAuth } = await import('./auth');

        const output = captureConsoleLogAndMuteStdout();
        try {
            const settled = await Promise.race([
                doAuth().then(() => 'settled' as const),
                new Promise<'still-waiting'>((resolve) => setTimeout(() => resolve('still-waiting'), 750)),
            ]);

            expect(settled).toBe('still-waiting');
        } finally {
            output.restore();
            await app.close().catch(() => {});
        }
    }, 30_000);
});
