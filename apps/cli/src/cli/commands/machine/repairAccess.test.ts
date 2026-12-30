import { afterEach, expect, it, vi } from 'vitest';

import {
    spawnSleepyDaemonProcess, withConfiguredDaemonTestHome, writeDaemonSettingsFixture, writeDaemonStateFixture,
} from '@/daemon/testkit/fakeDaemonLifecycle.testkit';

// The installer writes accounts, sudo rules and keys as root. Like the real one it refuses a first install without a service.
const installer = vi.hoisted(() => ({ installed: false, services: [] as Array<number | undefined> }));
vi.mock('@happier-dev/plugins-machine-recipes', () => ({
    applyManagedSshRepairAccess: async (_request: unknown, context: { manualBrokerInstall: { daemonPid?: number } }) => {
        const { daemonPid } = context.manualBrokerInstall;
        installer.services.push(daemonPid);
        return daemonPid === undefined && !installer.installed
            ? { status: 'refused', reason: 'unsupported_repair_service' }
            : { status: 'installed', hostPublicKey: 'ssh-ed25519 HOSTKEY' };
    },
}));

import { runMachineRepairAccessCommand } from './repairAccess';

const KEY = `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIA${'A'.repeat(42)}`;

/** Runs the command as root on a Linux server whose given Homes each have a running daemon. */
async function install(homes: readonly string[], args: readonly string[] = []) {
    const output = { stdout: '', stderr: '' };
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux');
    vi.spyOn(process, 'getuid').mockReturnValue(0);
    return withConfiguredDaemonTestHome({ prefix: 'happier-repair-access-' }, async ({ homeDir }) => {
        await writeDaemonSettingsFixture(homeDir);
        const daemons = homes.map(() => spawnSleepyDaemonProcess());
        try {
            for (const [index, home] of homes.entries()) {
                await writeDaemonStateFixture(homeDir, home, { pid: daemons[index]!.pid, httpPort: 12345 + index });
            }
            vi.spyOn(process.stdout, 'write').mockImplementation(text => { output.stdout += String(text); return true; });
            vi.spyOn(process.stderr, 'write').mockImplementation(text => { output.stderr += String(text); return true; });
            const code = await runMachineRepairAccessCommand(['install', KEY, ...args]);
            return { code, ...output, pids: daemons.map(daemon => daemon.pid) };
        } finally {
            await Promise.all(daemons.map(daemon => daemon.kill()));
        }
    });
}

afterEach(() => {
    vi.restoreAllMocks();
    installer.installed = false;
    installer.services = [];
});

it('finds the running service itself on a first install and ends with the host key', async () => {
    const result = await install(['company']);
    expect(result).toMatchObject({ code: 0, stdout: 'ssh-ed25519 HOSTKEY\n' });
    expect(installer.services.at(-1)).toBe(result.pids[0]);
});

it('keeps the installed service when repair is set up again while Happier is down', async () => {
    installer.installed = true;
    expect(await install([])).toMatchObject({ code: 0, stdout: 'ssh-ed25519 HOSTKEY\n' });
});

it('refuses to guess between the services of two Homes, and takes the one that is named', async () => {
    expect(await install(['cloud', 'company'])).toMatchObject({ code: 1, stdout: '', stderr: expect.stringContaining('unsupported_repair_service') });
    vi.restoreAllMocks();
    expect(await install(['cloud', 'company'], ['4711'])).toMatchObject({ code: 0 });
    expect(installer.services.at(-1)).toBe(4711);
});
