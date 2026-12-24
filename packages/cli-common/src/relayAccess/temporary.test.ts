import { createServer } from 'node:net';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

import * as relayAccess from './index.js';

const quick = { kind: 'builtin', id: 'cloudflareQuick' } as const;
const serve = { kind: 'builtin', id: 'tailscaleServe' } as const;
const cleanup: Array<() => void | Promise<unknown>> = [];
afterEach(async () => {
    for (const close of cleanup.splice(0).reverse()) await close();
});

async function localOrigin() {
    const server = createServer(socket => socket.destroy());
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP listener');
    const lifecycle = new AbortController();
    cleanup.push(() => { server.close(); }, () => lifecycle.abort());
    return { url: `http://127.0.0.1:${address.port}`, signal: lifecycle.signal, end: () => lifecycle.abort(), server };
}

async function executable(script: string) {
    const dir = await mkdtemp(join(tmpdir(), 'happier-temp-address-'));
    cleanup.push(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, 'connector');
    await writeFile(path, `#!/bin/sh\nset -eu\n${script}\n`, { mode: 0o700 });
    return path;
}

it('offers the explicitly selected temporary audiences and keeps the named tunnel separate', () => {
    expect(relayAccess.getTemporaryRelayAccessOffer?.(quick)).toMatchObject({ audience: 'public', testOnly: true, tls: 'provider' });
    expect(relayAccess.getTemporaryRelayAccessOffer?.(serve)).toMatchObject({ audience: 'tailnet', testOnly: false, tls: 'provider' });
    expect(relayAccess.getTemporaryRelayAccessOffer?.({ kind: 'builtin', id: 'tailscaleFunnel' })).toBeNull();
    expect(relayAccess.getTemporaryRelayAccessOffer?.({ kind: 'builtin', id: 'cloudflareNamed' })).toBeNull();
});

it.skipIf(process.platform === 'win32').each(['origin', 'connector', 'stop'])(
    'keeps the assigned URL live only until %s stops',
    async end => {
        const origin = await localOrigin();
        const request = new AbortController();
        const command = await executable(`
            [ "$1" = tunnel ] && [ "$2" = --no-autoupdate ] && [ "$3" = --url ] && [ "$4" = "${origin.url}/" ]
            ! printenv TUNNEL_TOKEN
            printf '%s\n' '2026-11-23T13:13:10Z INF |  https://unit-test.trycloudflare.com  |' >&2
            printf '%s\n' '2026-11-23T13:13:11Z INF Registered tunnel connection connIndex=0 protocol=quic' >&2
            ${end === 'connector' ? 'exit 1' : 'exec sleep 30'}
        `);
        const result = await relayAccess.openTemporaryRelayAccess?.({
            provider: quick, origin, ctx: { env: { ...process.env, TUNNEL_TOKEN: 'test-credential' }, resolveCloudflared: async () => ({ ok: true, executablePath: command }) },
            signal: request.signal,
        });
        expect(result).toMatchObject({ kind: 'ready', handle: { route: { audience: 'public', url: 'https://unit-test.trycloudflare.com' } } });
        if (result?.kind !== 'ready') throw new Error('Expected a temporary route');
        const { handle } = result;
        request.abort();
        if (end === 'origin') origin.end();
        if (end === 'stop') await handle.stop();
        await expect(handle.settled).resolves.toMatchObject({
            kind: 'stopped',
            reason: end === 'origin' ? 'origin_stopped' : end === 'connector' ? 'connector_exited' : 'stopped_by_request',
        });
    },
);

it.skipIf(process.platform === 'win32')('starts a quick tunnel to a Unix socket through a one-rule config beside it', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-temp-socket-'));
    cleanup.push(() => rm(dir, { recursive: true, force: true }));
    const socketPath = join(dir, 'relay.sock');
    const server = createServer(socket => socket.destroy());
    await new Promise<void>(resolve => server.listen(socketPath, resolve));
    const lifecycle = new AbortController();
    cleanup.push(() => { server.close(); }, () => lifecycle.abort());
    const configPath = join(dir, 'cloudflared.json');
    // cloudflared runs a quick tunnel only for --url; the config's ingress replaces that origin.
    const command = await executable(`
        [ "$1" = tunnel ] && [ "$2" = --no-autoupdate ] && [ "$3" = --url ] && [ "$4" = http://quick-tunnel-origin.invalid ] && [ "$5" = --config ] && [ "$6" = "${configPath}" ] || exit 3
        grep -qF '"service":"unix:${socketPath}"' "$6"
        printf '%s\n' '2026-11-23T13:13:10Z INF |  https://unit-socket.trycloudflare.com  |' >&2
        printf '%s\n' '2026-11-23T13:13:11Z INF Registered tunnel connection connIndex=0 protocol=quic' >&2
        exec sleep 30
    `);
    const result = await relayAccess.openTemporaryRelayAccess?.({
        provider: quick, origin: { url: `unix:${socketPath}`, signal: lifecycle.signal },
        ctx: { env: {}, resolveCloudflared: async () => ({ ok: true, executablePath: command }) },
    });
    expect(result).toMatchObject({ kind: 'ready', handle: { route: { url: 'https://unit-socket.trycloudflare.com' } } });
    if (result?.kind !== 'ready') throw new Error('Expected a temporary route');
    await result.handle.stop();
});

it('refuses invalid and unreachable origins before a provider can expose them', async () => {
    const origin = await localOrigin();
    await new Promise<void>(resolve => origin.server.close(() => resolve()));
    const resolveCloudflared = vi.fn(async () => ({ ok: true, executablePath: '/unused' }) as const);
    const ctx = { env: {}, resolveCloudflared };
    for (const [url, reason] of [
        ['https://outside.example.test:8443', 'invalid_origin'],
        ['http://outside.example.test:8080', 'invalid_origin'],
        ['unix://outside.example.test/relay.sock', 'invalid_origin'],
        [origin.url, 'origin_unreachable'],
    ] as const) {
        await expect(relayAccess.openTemporaryRelayAccess?.({
            provider: quick, origin: { ...origin, url }, ctx,
        })).resolves.toEqual({ kind: 'unavailable', reason });
    }
    expect(resolveCloudflared).not.toHaveBeenCalled();
});

it('refuses an occupied Serve root while leaving the Home mount in place', async () => {
    const origin = await localOrigin();
    const runCommand = vi.fn(async (request: relayAccess.RelayAccessCommandRequest) => ({
        ...request, exitCode: 0, stderr: '', stdout: request.args.includes('--json')
            ? JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'home.tailnet.ts.net.' } })
            : 'https://home.tailnet.ts.net (tailnet only)\n|-- / proxy http://127.0.0.1:4125\n',
    }));
    const result = await relayAccess.openTemporaryRelayAccess?.({
        provider: serve, origin, ctx: { env: {}, runCommand, resolveCommandOnPath: () => '/tailscale' },
    });
    expect(result).toMatchObject({ kind: 'unavailable', reason: 'tailscale_root_slot_conflict' });
    expect(runCommand.mock.calls.map(([request]) => request.args)).toEqual([['serve', 'status']]);
});

it.each(['Funnel on', 'tailnet only'])('refuses a foreground listener when a %s sibling path occupies it', async exposure => {
    const origin = await localOrigin();
    const runCommand = vi.fn(async (request: relayAccess.RelayAccessCommandRequest) => ({
        ...request, exitCode: 0, stderr: '', stdout:
            `https://home.tailnet.ts.net (${exposure})\n|-- /sibling proxy http://127.0.0.1:4125\n`,
    }));
    await expect(relayAccess.inspectTemporaryRelayAccess({ provider: serve, originUrl: origin.url,
        ctx: { env: {}, runCommand, resolveCommandOnPath: () => '/tailscale' },
    })).resolves.toMatchObject({ kind: 'unavailable', reason: 'tailscale_root_slot_conflict' });
    expect(runCommand.mock.calls.map(([request]) => request.args)).toEqual([['serve', 'status']]);
});

it.skipIf(process.platform === 'win32')('uses the foreground Serve child for a vacant tailnet route and closes it on origin exit', async () => {
    const origin = await localOrigin();
    const command = await executable(`
        [ "$#" = 2 ] && [ "$1" = serve ] && [ "$2" = "${origin.url}/" ]
        printf '%s\n' 'Available within your tailnet:' '' 'https://machine.tailnet.ts.net/' '|-- proxy ${origin.url}' '' 'Press Ctrl+C to exit.'
        exec sleep 30
    `);
    const runCommand = vi.fn(async (request: relayAccess.RelayAccessCommandRequest) => ({
        ...request, exitCode: 0, stderr: '', stdout: request.args.includes('--json')
            ? JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'machine.tailnet.ts.net.' } }) : '',
    }));
    const result = await relayAccess.openTemporaryRelayAccess({ provider: serve, origin,
        ctx: { env: process.env, runCommand, resolveCommandOnPath: () => command },
    });
    expect(result).toMatchObject({ kind: 'ready', handle: { route: { audience: 'tailnet', url: 'https://machine.tailnet.ts.net' } } });
    if (result.kind !== 'ready') throw new Error('Expected foreground Serve');
    origin.end();
    await expect(result.handle.settled).resolves.toEqual({ kind: 'stopped', reason: 'origin_stopped' });
    expect(runCommand.mock.calls.map(([request]) => request.args)).toEqual([['serve', 'status'], ['status', '--json']]);
});

it.each([
    ['http://172.28.0.2:80', { kind: 'available', offer: { audience: 'tailnet' } }],
    ['http://[::1]:4125', { kind: 'unavailable', reason: 'invalid_origin' }],
])('offers Serve for %s, the address of a container that publishes no port, but not for IPv6', async (originUrl, expected) => {
    const runCommand = vi.fn(async (request: relayAccess.RelayAccessCommandRequest) => ({
        ...request, exitCode: 0, stderr: '', stdout: request.args.includes('--json')
            ? JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'machine.tailnet.ts.net.' } }) : '',
    }));
    await expect(relayAccess.inspectTemporaryRelayAccess({ provider: serve, originUrl,
        ctx: { env: {}, runCommand, resolveCommandOnPath: () => '/tailscale' },
    })).resolves.toMatchObject(expected);
});

it.skipIf(process.platform !== 'linux')('opens a quick tunnel to an address of this machine that is not 127.0.0.1', async () => {
    const server = createServer(socket => socket.destroy());
    await new Promise<void>(resolve => server.listen(0, '127.0.0.2', resolve));
    const lifecycle = new AbortController();
    cleanup.push(() => { server.close(); }, () => lifecycle.abort());
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP listener');
    const url = `http://127.0.0.2:${address.port}`;
    const command = await executable(`
        [ "$4" = "${url}/" ]
        printf '%s\n' '2026-11-23T13:13:10Z INF |  https://unit-container.trycloudflare.com  |' >&2
        printf '%s\n' '2026-11-23T13:13:11Z INF Registered tunnel connection connIndex=0 protocol=quic' >&2
        exec sleep 30
    `);
    const result = await relayAccess.openTemporaryRelayAccess({ provider: quick, origin: { url, signal: lifecycle.signal },
        ctx: { env: {}, resolveCloudflared: async () => ({ ok: true, executablePath: command }) } });
    expect(result).toMatchObject({ kind: 'ready', handle: { route: { url: 'https://unit-container.trycloudflare.com' } } });
    if (result.kind === 'ready') await result.handle.stop();
});
