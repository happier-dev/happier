import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { beforeEach, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { ManagedMachineFullV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { MachineProvisionerContributionV1Schema } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { withTempDir } from '@/testkit/fs/tempDir';
import { reloadConfiguration } from '@/configuration';
import axios from '@/api/client/credentialAxios';
import { logoutManagedDeleteGuest } from './deleteGuestTailnet';
import { prepareManagedSessionSshTrust } from './enrollmentSshTrust';
const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }));
// SSH is the OS boundary. Keep real stream behavior beneath the spawn fixture.
vi.mock('node:child_process', async original => ({ ...await original<typeof import('node:child_process')>(), spawn }));
import { createManagedSshSessionTransport } from './sessionSshTransport';

beforeEach(() => spawn.mockReset());
function child() {
    return Object.assign(new EventEmitter(), {
        stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn(() => true),
    });
}
function transport(lifetime = new AbortController().signal) {
    return createManagedSshSessionTransport({ carrier: { kind: 'ssh', address: '192.0.2.7', user: 'guest', port: 2222,
        credentialRef: { kind: 'shared_resource', resourceId: 'retained' } }, credentialPath: '/private/key',
        knownHostsPath: '/private/known_hosts', lifetime });
}

it('keeps Session command content in stdin and preserves the guest exit result', async () => {
    const process = child(); spawn.mockReturnValue(process);
    const sent: Buffer[] = []; process.stdin.on('data', bytes => sent.push(bytes));
    const pending = transport().io.exec({ command: 'exec sh -s', input: 'agent TOKEN=private-value', timeoutMs: null });
    process.stdout.end('guest-result'); process.stderr.end('guest-error'); process.emit('close', 7, null);
    await expect(pending).resolves.toEqual({ status: 7, stdout: 'guest-result', stderr: 'guest-error' });
    expect(Buffer.concat(sent).toString()).toBe('agent TOKEN=private-value');
    expect(JSON.stringify(spawn.mock.calls[0]?.[1])).not.toContain('private-value');
});

it('delivers binary files through the stream without the finite-command stdin ceiling', async () => {
    const process = child(); spawn.mockReturnValue(process);
    const sent: Buffer[] = []; process.stdin.on('data', bytes => sent.push(bytes));
    const bytes = Buffer.alloc(128 * 1024, 255); bytes[0] = 0;
    const pending = transport().io.putFile({ path: "/home/guest/a'b", bytes });
    process.stdout.end(); process.stderr.end(); process.emit('close', 0, null);
    await pending;
    expect(Buffer.concat(sent)).toEqual(bytes);
    expect(spawn.mock.calls[0]?.[1]).toEqual(expect.arrayContaining(['-T', 'StrictHostKeyChecking=yes', 'UserKnownHostsFile=/private/known_hosts']));
});

it('ends an open holder carrier with the admitted Session lifetime', async () => {
    const process = child(); spawn.mockReturnValue(process);
    const lifetime = new AbortController();
    const channel = transport(lifetime.signal).openChannel(['/home/guest/holder', 'attach']);
    channel.resume(); lifetime.abort();
    await new Promise<void>(resolve => channel.once('close', resolve));
    expect(process.kill).toHaveBeenCalledWith('SIGTERM');
    process.emit('close', null, 'SIGTERM');
    await expect(channel.completion).resolves.toEqual({ status: null, signal: 'SIGTERM' });
});

it.each([
    { channel: 'stable', stateDir: '.happier' },
    { channel: 'alpha', stateDir: '.happier-alpha' },
] as const)('logs the enrolled $channel guest out using retained SSH trust and daemon state', async ({ channel, stateDir }) => {
    await withTempDir('delete-guest-trust-', async root => {
        vi.stubEnv('HAPPIER_HOME_DIR', root);
        reloadConfiguration();
        const network = vi.spyOn(axios, 'get').mockRejectedValue(new Error('Home unavailable'));
        try {
            const provider = { pluginId: 'fixture.compute', localId: 'vm' };
            const credentialRef = { kind: 'shared_resource', resourceId: 'retained' } as const;
            const machine = ManagedMachineFullV1Schema.parse({
                id: 'guest-allocation', homeId: 'home', custodianAccountId: 'owner', allocation: 'bound',
                creationState: 'active', desired: 'delete', desiredWhen: 'now', intentRevision: 3,
                launch: { provider, schemaVersion: 1, name: 'Guest', choices: {} },
                resource: { contributionRef: provider, schemaVersion: 1, value: {} },
                retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
                enrolledMachineId: 'enrolled-guest', bootstrapCredentialRef: credentialRef,
                guestCli: { source: 'public-release', line: '0.3', channel },
                enrollmentIdentity: { kind: 'dedicatedDaemonUser', username: 'happier', serviceMode: 'user',
                    role: 'server', adminAccessAtCreation: 'none' },
            });
            const carrier = { kind: 'ssh', address: 'guest.example.test', user: 'guest', credentialRef } as const;
            const { knownHostsPath } = await prepareManagedSessionSshTrust({
                correlation: { homeId: machine.homeId, managedId: machine.id },
                carrier: { ...carrier, hostKeySource: 'retained-credential' },
                guestHostPublicKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB',
            });
            const definition = MachineProvisionerContributionV1Schema.parse({
                id: 'vm', title: 'Guest', icon: 'server', resourceKind: 'vm', schemaVersion: 1,
                launchSchema: { type: 'object', additionalProperties: false },
                resourceSchema: { type: 'object', additionalProperties: false }, platforms: ['linux'],
                browserReachable: true, prerequisites: [], billing: { location: 'cloud', stoppedBilling: 'not-billed' },
                retention: { supportedIntents: ['delete'] },
                actions: { check: 'check', acquire: 'acquire', bootstrap: 'bootstrap', inspect: 'inspect', destroy: 'destroy' },
            });
            const logout = vi.fn();
            spawn.mockImplementation((_command: string, args?: string[]) => {
                const process = child();
                queueMicrotask(() => {
                    if (args?.includes(`UserKnownHostsFile=${knownHostsPath}`) && args.at(-1)?.includes("logout")) logout(args.at(-1));
                    process.stdout.end(JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'guest.example.test.' } }));
                    process.stderr.end();
                    process.emit('close', 0, null);
                });
                return process;
            });
            await logoutManagedDeleteGuest(machine, {
                contribution: { definition },
                readBootstrapInput: async () => ({ resource: {} }),
                materializeBootstrapCredential: async () => ({ path: join(root, 'key'), guestHostPublicKey: undefined, dispose: async () => {} }),
            }, async () => carrier, { credentials: { token: 'fixture', encryption: null }, serverUrl: 'https://home.test' });
            expect(logout).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(`HAPPIER_HOME_DIR="$happier_home/${stateDir}"`));
        } finally {
            network.mockRestore();
            vi.unstubAllEnvs();
            reloadConfiguration();
        }
    });
});
