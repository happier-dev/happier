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
            [ "$HAPPIER_PROCESS_OWNER" = 'its-owner' ]
            printf '%s\n' '2026-11-23T13:13:10Z INF |  https://unit-test.trycloudflare.com  |' >&2
            printf '%s\n' '2026-11-23T13:13:11Z INF Registered tunnel connection connIndex=0 protocol=quic' >&2
            ${end === 'connector' ? 'exit 1' : 'exec sleep 30'}
        `);
        const result = await relayAccess.openTemporaryRelayAccess?.({
            provider: quick, origin, ctx: { env: { ...process.env, TUNNEL_TOKEN: 'test-credential', HAPPIER_PROCESS_OWNER: 'its-owner' }, resolveCloudflared: async () => ({ ok: true, executablePath: command }) },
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

const running = JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'home.tailnet.ts.net.' } });
/** Reads answer from here; only the foreground child below ever serves. */
function tailscaleReads(status: string) {
    return vi.fn(async (request: relayAccess.RelayAccessCommandRequest) => ({
        ...request, exitCode: 0, stderr: '', stdout: request.args.includes('--json') ? running : status,
    }));
}
/** Prints what `tailscale serve --https=<port>` prints, after `refuse` had its say about the port. */
const foregroundServe = (originUrl: string, refuse = '') => executable(`
    [ "$1" = serve ] || exit 3
    case "$2" in --https=*) port="\${2#--https=}"; upstream="$3"; suffix=":$port" ;; *) port=443; upstream="$2"; suffix='' ;; esac
    [ "$upstream" = "${originUrl}/" ] || exit 4
    ${refuse}
    printf '%s\n' 'Available within your tailnet:' '' "https://home.tailnet.ts.net$suffix/" '|-- proxy ${originUrl}' '' 'Press Ctrl+C to exit.'
    exec sleep 30
`);
const highPorts = Array.from({ length: 20 }, (_, index) => 24_430 + index);
async function openServe(origin: Awaited<ReturnType<typeof localOrigin>>, command: string, status: string, address?: string) {
    const runCommand = tailscaleReads(status);
    const result = await relayAccess.openTemporaryRelayAccess({ provider: serve, origin, ...(address ? { address } : {}),
        ctx: { env: process.env, runCommand, resolveCommandOnPath: () => command } });
    if (result.kind === 'ready') cleanup.push(() => result.handle.stop());
    // Nothing but reads outside the foreground child, so no existing entry can change.
    for (const [request] of runCommand.mock.calls) expect([['serve', 'status'], ['status', '--json']]).toContainEqual(request.args);
    return result;
}
const servedPort = (result: relayAccess.TemporaryRelayAccessOpenResult) => {
    if (result.kind !== 'ready') throw new Error(`Expected an address, got ${result.reason}`);
    expect(result.handle.route.url).toMatch(/^https:\/\/home\.tailnet\.ts\.net:\d+$/u);
    return Number(new URL(result.handle.route.url).port);
};

it.skipIf(process.platform === 'win32').each([
    'https://home.tailnet.ts.net (tailnet only)\n|-- / proxy http://127.0.0.1:4125\n',
    'https://home.tailnet.ts.net (Funnel on)\n|-- /sibling proxy http://127.0.0.1:4125\n',
])('gives an app its own HTTPS port when 443 of the tailnet name is taken: %j', async status => {
    const origin = await localOrigin();
    // A port the serve status names and a port a program listens on both stay with their owner.
    const listener = createServer();
    await new Promise<void>(resolve => { listener.once('error', () => resolve()); listener.listen(highPorts[1], '127.0.0.1', resolve); });
    cleanup.push(() => { listener.close(); });
    const taken = `${status}\nhttps://home.tailnet.ts.net:${highPorts[0]} (tailnet only)\n|-- / proxy http://127.0.0.1:4126\n`;
    const port = servedPort(await openServe(origin, await foregroundServe(origin.url), taken));
    expect(highPorts.slice(2)).toContain(port);
    await expect(relayAccess.inspectTemporaryRelayAccess({ provider: serve, originUrl: origin.url,
        ctx: { env: {}, runCommand: tailscaleReads(taken), resolveCommandOnPath: () => '/tailscale' },
    })).resolves.toMatchObject({ kind: 'available', offer: { audience: 'tailnet' } });
});

// `tailscale serve status` leaves out foreground entries, so only the refusal names a port another app took.
it.skipIf(process.platform === 'win32').each([
    'updating config: listener already exists for port $port',
    'sending serve config: foreground listener already exists for port $port',
    'error: foreground already exists under this port',
    'error: background configuration already exists, use `tailscale serve --https=$port off` to remove the existing configuration',
    'sending serve config: want to serve "https", but port $port is already serving "tcp"',
    'error: want to serve "https" but port is already serving "tcp" for "443"',
])('moves to the next port when Tailscale says: %s', async refusal => {
    const origin = await localOrigin();
    const refused = refusal.replaceAll('"', '\\"').replaceAll('`', '\\`');
    const command = await foregroundServe(origin.url, `[ "$port" != 443 ] || { printf '%s\\n' "${refused}" >&2; exit 1; }`);
    expect(highPorts).toContain(servedPort(await openServe(origin, command, '')));
});

it.skipIf(process.platform === 'win32')('refuses only when no port of the tailnet name is left, and leaves the Home mount in place', async () => {
    const origin = await localOrigin();
    const row = (port: number) => `https://home.tailnet.ts.net${port === 443 ? '' : `:${port}`} (tailnet only)\n|-- / proxy http://127.0.0.1:4125\n`;
    const conflict = { kind: 'unavailable', reason: 'tailscale_root_slot_conflict' };
    await expect(openServe(origin, await foregroundServe(origin.url), [443, ...highPorts].map(row).join('\n'))).resolves.toMatchObject(conflict);
    const everyPortTaken = await foregroundServe(origin.url, 'echo "listener already exists for port $port" >&2; exit 1');
    await expect(openServe(origin, everyPortTaken, '')).resolves.toMatchObject(conflict);
});

it.skipIf(process.platform === 'win32')('serves an address again on its own port, also while its app still starts, and never on another port', async () => {
    const origin = await localOrigin();
    await new Promise(resolve => origin.server.close(resolve));
    const address = `https://home.tailnet.ts.net:${highPorts[7]}`;
    expect(servedPort(await openServe(origin, await foregroundServe(origin.url), '', address))).toBe(highPorts[7]);
    const taken = await foregroundServe(origin.url, 'echo "listener already exists for port $port" >&2; exit 1');
    await expect(openServe(origin, taken, '', address)).resolves.toMatchObject({ kind: 'unavailable', reason: 'tailscale_root_slot_conflict' });
});

it.skipIf(process.platform === 'win32').each(['home.tailnet.ts.net.', undefined])(
    'does not start Serve for a saved address with a different or unknown DNS name (%s)',
    async dnsName => {
        const origin = await localOrigin();
        const startMarker = vi.fn();
        const command = await foregroundServe(origin.url);
        const result = await relayAccess.openTemporaryRelayAccess({
            provider: serve, origin, address: 'https://home.other-tailnet.ts.net',
            ctx: {
                env: process.env, resolveCommandOnPath: () => command,
                runCommand: async request => ({
                    ...request, exitCode: 0, stderr: '', stdout: request.args.includes('--json')
                        ? JSON.stringify({ BackendState: 'Running', Self: { DNSName: dnsName } }) : '',
                }),
            },
        });
        if (result.kind === 'ready') {
            startMarker();
            await result.handle.stop();
        }
        expect(startMarker).not.toHaveBeenCalled();
        expect(result).toMatchObject({ kind: 'unavailable' });
    },
);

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
