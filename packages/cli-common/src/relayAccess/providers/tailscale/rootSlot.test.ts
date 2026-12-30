import { describe, expect, it } from 'vitest';
import { createBuiltinRelayAccessSelection } from '../../registry.js';
import type { RelayAccessCommandRunner, RelayAccessExecutionContext } from '../../types.js';
import { tailscaleFunnelRelayAccessProvider } from '../tailscaleFunnel/index.js';
import { tailscaleServeRelayAccessProvider } from '../tailscaleServe/index.js';

const route = {
    ownerId: 'fixture-home', hostname: 'box.tailnet.ts.net', httpsPort: 443,
    path: '/', upstream: 'http://127.0.0.1:3005',
};

const RUNNING = JSON.stringify({ BackendState: 'Running', Self: { DNSName: `${route.hostname}.` } });

type NativeHandler = Readonly<{ Proxy?: string; Path?: string }>;
/** What `tailscale serve status --json` prints (ipn.ServeConfig). */
function serveConfig(handlers: Readonly<Record<string, NativeHandler>>, options: Readonly<{ isPublic?: boolean; more?: object }> = {}) {
    return JSON.stringify({ TCP: { 443: { HTTPS: true } }, Web: { [`${route.hostname}:443`]: { Handlers: handlers } },
        ...(options.isPublic ? { AllowFunnel: { [`${route.hostname}:443`]: true } } : {}), ...options.more });
}

function nativeRoot(upstream: string) {
    const changes: string[][] = [];
    const runCommand: RelayAccessCommandRunner = async ({ command, args }) => {
        const isStatus = args.includes('status');
        if (!isStatus) changes.push([...args]);
        return { command, args, exitCode: 0, stderr: '',
            stdout: args[0] === 'status' ? RUNNING : args.includes('--json') ? serveConfig({ '/': { Proxy: upstream } }) : isStatus ? `https://${route.hostname}\n|-- / proxy ${upstream}\n` : '' };
    };
    const ctx: RelayAccessExecutionContext = { env: {}, upstreamUrl: route.upstream, route,
        runCommand, resolveCommandOnPath: () => '/fixture/tailscale' };
    return { ctx, changes };
}

describe('admitted Home Relay Tailscale root mount', () => {
    it('leaves a different root upstream in place when enabling Funnel', async () => {
        const { ctx, changes } = nativeRoot('http://127.0.0.1:9999');
        const config = createBuiltinRelayAccessSelection('tailscaleFunnel');
        await expect(tailscaleFunnelRelayAccessProvider.configure?.({ config, ctx }))
            .resolves.toMatchObject({ state: 'error', details: { reason: 'tailscale_root_slot_conflict' } });
        expect(changes).toEqual([]);
    });

    const home = { '/': { Proxy: route.upstream } };
    const other = { Proxy: 'http://127.0.0.1:9999' };
    it.each([
        ['another private service', serveConfig({ ...home, '/files': other }), false],
        ['a private path with a space', serveConfig({ ...home, '/private files': other }), false],
        ['a private folder whose name contains the Home', serveConfig({ ...home, '/docs': { Path: '/srv/proxy http:/127.0.0.1:3005' } }), false],
        ['somebody else below Happier\'s name', serveConfig({ ...home, '/__happier/payroll': other }), false],
        ['a session in the foreground', JSON.stringify({ Foreground: { one: { TCP: { 443: { HTTPS: true } } } } }), false],
        ['a TCP forward', JSON.stringify({ TCP: { 443: { TCPForward: '127.0.0.1:22' } } }), false],
        ['another service at the root, public already', serveConfig({ '/': other }, { isPublic: true }), false],
        ['nothing', 'null', true],
        ['another service, public already', serveConfig({ ...home, '/files': other }, { isPublic: true }), true],
        ['only Happier\'s own path', serveConfig({ ...home, '/__happier/transfer': { Proxy: 'http://127.0.0.1:46001' } }), true],
        ['the same Home at a second path', serveConfig({ ...home, '/home': { Proxy: 'http://localhost:3005' } }), true],
        ['a private service at a name this computer had before', serveConfig(home, { isPublic: true, more: { Web: {
            [`${route.hostname}:443`]: { Handlers: home }, 'old.tailnet.ts.net:443': { Handlers: { '/docs': other } } } } }), true],
        ['private services at other ports and names', serveConfig(home, { more: { Services: { 'svc:files': {
            Web: { 'files.tailnet.ts.net:443': { Handlers: { '/': other } } } } }, Foreground: { one: { TCP: { 8443: { HTTPS: true } } } } } }), true],
    ])('makes the address public only when nothing private shares it (%s)', async (_name, config, allowed) => {
        const changes: string[][] = [];
        const runCommand: RelayAccessCommandRunner = async ({ command, args }) => {
            const isStatus = args.includes('status');
            if (!isStatus) changes.push([...args]);
            return { command, args, exitCode: 0, stderr: '', stdout: args[0] === 'status' ? RUNNING : args.includes('--json') ? config
                : isStatus ? `https://${route.hostname} (Funnel on)\n|-- / proxy ${route.upstream}` : '' };
        };
        const result = await tailscaleFunnelRelayAccessProvider.configure?.({ config: createBuiltinRelayAccessSelection('tailscaleFunnel'),
            ctx: { env: {}, upstreamUrl: route.upstream, route, runCommand, resolveCommandOnPath: () => '/fixture/tailscale' } });
        expect(result).toMatchObject(allowed ? { state: 'enabled', shareUrl: `https://${route.hostname}` }
            : { state: 'error', details: { reason: 'tailscale_root_slot_conflict' } });
        expect(changes).toEqual(allowed ? [['funnel', '--bg', route.upstream]] : []);
    });

    it('does not call an address private while the internet reaches it, and leaves closing it to the person', async () => {
        const changes: string[][] = [];
        const runCommand: RelayAccessCommandRunner = async ({ command, args }) => {
            const isStatus = args.includes('status');
            if (!isStatus) changes.push([...args]);
            return { command, args, exitCode: 0, stderr: '', stdout: args[0] === 'status' ? RUNNING
                : isStatus ? `# Funnel on:\n#     - https://${route.hostname}\n\nhttps://${route.hostname} (Funnel on)\n|-- / proxy ${route.upstream}\n` : '' };
        };
        const input = (upstreamUrl: string | null) => ({ config: createBuiltinRelayAccessSelection('tailscaleServe'),
            ctx: { env: {}, upstreamUrl, runCommand, resolveCommandOnPath: () => '/fixture/tailscale' } });
        const open = { state: 'error', details: { reason: 'tailscale_root_slot_conflict', code: 'tailscale_funnel_open',
            exposure: 'funnel', shareUrl: `https://${route.hostname}`,
            message: expect.stringContaining('tailscale funnel --https=443 --set-path=/ off') } };
        expect(await tailscaleServeRelayAccessProvider.configure?.(input(route.upstream)))
            .toMatchObject({ ...open, details: { ...open.details, effectAttempted: false } });
        // A choice saved by the command line has no route, so its status knows no upstream.
        expect(await tailscaleServeRelayAccessProvider.status(input(route.upstream))).toMatchObject(open);
        expect(await tailscaleServeRelayAccessProvider.status(input(null))).toMatchObject(open);
        expect(changes).toEqual([]);
    });

    it('reads a choice saved without its route from the address the command sets up, not from another public service', async () => {
        const status = (listener: string) => `https://${route.hostname}:8443 (Funnel on)\n|-- / proxy http://127.0.0.1:9000\n\n${listener}`;
        const read = (listener: string) => tailscaleServeRelayAccessProvider.status({ config: createBuiltinRelayAccessSelection('tailscaleServe'),
            ctx: { env: {}, upstreamUrl: null, resolveCommandOnPath: () => '/fixture/tailscale', runCommand: async ({ command, args }) =>
                ({ command, args, exitCode: 0, stderr: '', stdout: args[0] === 'status' ? RUNNING : status(listener) }) } });
        expect(await read(`https://${route.hostname} (tailnet only)\n|-- / proxy ${route.upstream}\n`))
            .toEqual({ state: 'enabled', shareUrl: `https://${route.hostname}` });
        expect(await read(`https://${route.hostname} (Funnel on)\n|-- / proxy ${route.upstream}\n`))
            .toMatchObject({ state: 'error', details: { code: 'tailscale_funnel_open', shareUrl: `https://${route.hostname}` } });
        expect(await read('')).toEqual({ state: 'disabled' });
    });

    it.each([
        ['tailscaleServe', tailscaleServeRelayAccessProvider, 'serve'],
        ['tailscaleFunnel', tailscaleFunnelRelayAccessProvider, 'funnel'],
    ] as const)('removes only the root mount for the reviewed upstream (%s)', async (id, provider, nativeKind) => {
        const config = createBuiltinRelayAccessSelection(id);
        const foreign = nativeRoot('http://127.0.0.1:9999');
        await expect(provider.disable?.({ config, ctx: foreign.ctx }))
            .rejects.toMatchObject({ code: 'tailscale_root_slot_conflict' });
        expect(foreign.changes).toEqual([]);

        const current = nativeRoot(route.upstream);
        await provider.disable?.({ config, ctx: current.ctx });
        expect(current.changes).toEqual([[nativeKind, '--https=443', '--set-path=/', 'off']]);
    });
});
