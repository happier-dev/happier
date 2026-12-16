import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createLocalServicePublicQuickTunnelOpener } from './quickTunnel';

/**
 * Cloudflare at the process boundary: a stand-in executable that announces a quick tunnel the way
 * cloudflared does on stderr, records the origin it was asked to forward to, and runs until stopped.
 */
async function standInCloudflared(behaviour: 'serve' | 'exit') {
    const dir = await mkdtemp(join(tmpdir(), 'quick-tunnel-'));
    const argsFile = join(dir, 'args');
    const script = join(dir, 'cloudflared');
    await writeFile(script, behaviour === 'serve'
        ? `#!/bin/sh\nprintf '%s\\n' "$@" > '${argsFile}'\n`
          + `echo '2026-12-14T00:00:00Z INF |  https://stand-in.trycloudflare.com                    |' >&2\n`
          + `echo '2026-12-14T00:00:01Z INF Registered tunnel connection connIndex=0' >&2\nexec sleep 600\n`
        : `#!/bin/sh\necho 'failed to request quick Tunnel' >&2\nexit 1\n`);
    await chmod(script, 0o755);
    return { dir, script, args: async () => (await readFile(argsFile, 'utf8')).trim().split('\n') };
}

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });

const target = { emit: () => false };

describe.skipIf(process.platform === 'win32')("the Home's quick tunnel for one share", () => {
    it('forwards to a Unix socket of its own through a private one-rule config and ends when the share closes it', async () => {
        const cloudflared = await standInCloudflared('serve');
        cleanups.push(() => rm(cloudflared.dir, { recursive: true, force: true }));
        const tunnels = createLocalServicePublicQuickTunnelOpener({ target, env: {},
            resolveCloudflared: async () => ({ ok: true, executablePath: cloudflared.script }) });
        const opened = await tunnels.open(undefined);
        if (!opened.ok) throw new Error(opened.reasonCode);
        cleanups.push(() => tunnels.closeAll());
        expect(opened.relay.origin).toBe('https://stand-in.trycloudflare.com');
        // cloudflared starts a quick tunnel only for --url; the config's ingress rule replaces that origin.
        const args = await cloudflared.args();
        expect(args).toContain('--url');
        expect(args).not.toContain('--unix-socket');
        const configPath = args[args.indexOf('--config') + 1];
        const config = JSON.parse(await readFile(configPath, 'utf8')) as { ingress: Array<{ service: string }> };
        expect(config.ingress).toHaveLength(1);
        const socketPath = config.ingress[0].service.replace(/^unix:/u, '');
        expect(dirname(socketPath)).toBe(dirname(configPath));
        expect((await stat(dirname(socketPath))).mode & 0o777).toBe(0o700);
        expect((await stat(configPath)).mode & 0o777).toBe(0o600);

        opened.relay.close();
        await opened.relay.ended;
        // The connector's origin is gone with its directory: an orphan would reach nothing.
        await expect(stat(dirname(socketPath))).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it('retires the share even when removing the socket directory fails', async () => {
        const cloudflared = await standInCloudflared('serve');
        cleanups.push(() => rm(cloudflared.dir, { recursive: true, force: true }));
        const tunnels = createLocalServicePublicQuickTunnelOpener({ target, env: {},
            resolveCloudflared: async () => ({ ok: true, executablePath: cloudflared.script }) });
        const opened = await tunnels.open(undefined);
        if (!opened.ok) throw new Error(opened.reasonCode);
        const args = await cloudflared.args();
        const dir = dirname(args[args.indexOf('--config') + 1]);
        await chmod(dir, 0o500);
        cleanups.push(async () => { await chmod(dir, 0o700); await rm(dir, { recursive: true, force: true }); });
        opened.relay.close();
        await expect(opened.relay.ended).resolves.toBeUndefined();
    });

    it('refuses with a typed reason when the share listener cannot open', async () => {
        vi.stubEnv('TMPDIR', join(tmpdir(), 'no-such-dir-for-quick-tunnel'));
        cleanups.push(async () => { vi.unstubAllEnvs(); });
        const tunnels = createLocalServicePublicQuickTunnelOpener({ target, env: {},
            resolveCloudflared: async () => ({ ok: true, executablePath: '/unused' }) });
        expect(await tunnels.open(undefined)).toEqual({ ok: false, reasonCode: 'quick_tunnel_start_failed' });
    });

    it('ends every running tunnel when the Home shuts down', async () => {
        const cloudflared = await standInCloudflared('serve');
        cleanups.push(() => rm(cloudflared.dir, { recursive: true, force: true }));
        const tunnels = createLocalServicePublicQuickTunnelOpener({ target, env: {},
            resolveCloudflared: async () => ({ ok: true, executablePath: cloudflared.script }) });
        const first = await tunnels.open(undefined);
        const second = await tunnels.open(undefined);
        if (!first.ok || !second.ok) throw new Error('open failed');
        await tunnels.closeAll();
        await Promise.all([first.relay.ended, second.relay.ended]);
    });

    it('gives a typed reason when cloudflared is missing or the tunnel does not start', async () => {
        const missing = createLocalServicePublicQuickTunnelOpener({ target, env: {},
            resolveCloudflared: async () => ({ ok: false, errorCode: 'cloudflared_setup_required' }) });
        expect(await missing.open(undefined)).toEqual({ ok: false, reasonCode: 'cloudflared_setup_required' });

        const cloudflared = await standInCloudflared('exit');
        cleanups.push(() => rm(cloudflared.dir, { recursive: true, force: true }));
        const failing = createLocalServicePublicQuickTunnelOpener({ target, env: {},
            resolveCloudflared: async () => ({ ok: true, executablePath: cloudflared.script }) });
        expect(await failing.open(undefined)).toEqual({ ok: false, reasonCode: 'quick_tunnel_start_failed' });
    });

    it('stops starting when the person cancels the share', async () => {
        const cloudflared = await standInCloudflared('serve');
        cleanups.push(() => rm(cloudflared.dir, { recursive: true, force: true }));
        const tunnels = createLocalServicePublicQuickTunnelOpener({ target, env: {},
            resolveCloudflared: async () => ({ ok: true, executablePath: cloudflared.script }) });
        const cancelled = new AbortController();
        cancelled.abort();
        expect(await tunnels.open(cancelled.signal)).toEqual({ ok: false, reasonCode: 'quick_tunnel_start_failed' });
    });
});
