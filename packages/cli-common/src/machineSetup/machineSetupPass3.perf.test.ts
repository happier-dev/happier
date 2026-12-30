import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { MachineSetupApplyResultV1 } from './index.js';
import { createMachineSetupNativeBackend, type MachineSetupNativeCommand, type MachineSetupNativeCommandResult } from './nativeBackend.js';
import { ensureNativeCloudflareConnector, observeNativeCloudflareConnector, removeNativeCloudflareConnector,
    type NativeCloudflareConnectorInput } from './nativeCloudflare.js';
import { observeNativeFileProbe } from './nativeFileFormats.js';
import { readNativeSecurityTargetFacts } from './nativeSecurityTargetFacts.js';
import { probeNativeSshFile, validateNativeSshFile } from './nativeSshFile.js';
import type { NativeRun } from './nativeSystemBackend.js';

const ok = (stdout = '', stderr = ''): MachineSetupNativeCommandResult => ({ code: 0, stdout, stderr });
const roots: string[] = [];
afterEach(async () => {
    await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true, force: true })));
});

const delayTick = () => new Promise<void>(resolve => setTimeout(resolve, 15));

describe('machineSetup pass 3 cost contracts', () => {
    it('parallelizes multi-replica Cloudflare observe, steady-state ensure (no duplicate inspect), and remove stops', async () => {
        const input: NativeCloudflareConnectorInput = {
            tunnelId: '12345678-1234-4234-8234-123456789abc',
            connector: { imageRef: 'docker.io/cloudflare/cloudflared:2025.4.0', version: '2025.4.0' },
            connectorsPerMachine: 4,
            networkName: 'observed-caddy-network',
            grantRef: 'opaque-connector-grant',
        };
        const tokenPath = `/etc/cloudflared/happier-${input.tunnelId}.token`;
        const baseName = `happier-cloudflared-${input.tunnelId}`;
        const replicaNames = [baseName, `${baseName}-2`, `${baseName}-3`, `${baseName}-4`];
        const containers = new Map(replicaNames.map((name, idx) => [name, {
            Id: `cid-${idx + 1}`,
            Name: `/${name}`,
            Config: {
                Image: input.connector.imageRef,
                Entrypoint: ['cloudflared'],
                Cmd: ['tunnel', '--no-autoupdate', '--metrics', '127.0.0.1:20241', 'run', '--token=', '--token-file', tokenPath],
                User: '0:0',
                Labels: { 'dev.happier.machine-setup.recipe': 'cloudflare-connector@1' },
            },
            HostConfig: {
                NetworkMode: input.networkName,
                RestartPolicy: { Name: 'unless-stopped' },
                Binds: null,
                Mounts: [{ Type: 'bind', Source: tokenPath, Target: tokenPath, ReadOnly: true }],
                PortBindings: {},
                Privileged: false,
                ReadonlyRootfs: true,
                PublishAllPorts: false,
                CapAdd: null,
                CapDrop: ['ALL'],
                SecurityOpt: ['no-new-privileges'],
            },
            NetworkSettings: { Networks: { [input.networkName]: {} } },
            State: { Running: true },
            RestartCount: 0,
        }]));

        let inFlight = 0;
        let peakObserve = 0;
        let peakStop = 0;
        let inFlightStop = 0;
        let lsCount = 0;
        let inspectCount = 0;
        let mode: 'observe' | 'ensure' | 'remove' = 'observe';

        const run = async (command: MachineSetupNativeCommand): Promise<MachineSetupNativeCommandResult> => {
            inFlight += 1;
            if (mode === 'observe') peakObserve = Math.max(peakObserve, inFlight);
            const args = command.args;
            try {
                if (args[0] === 'container' && args[1] === 'stop') {
                    inFlightStop += 1;
                    peakStop = Math.max(peakStop, inFlightStop);
                }
                await delayTick();
                if (args[0] === 'container' && args[1] === 'ls') {
                    lsCount += 1;
                    const filter = args[args.indexOf('--filter') + 1]!;
                    const regex = new RegExp(filter.slice('name='.length));
                    const format = args[args.indexOf('--format') + 1]!;
                    return ok([...containers.values()]
                        .filter(c => regex.test(c.Name))
                        .map(c => JSON.stringify(format === '{{json .Names}}' ? c.Name.slice(1) : c.Id))
                        .join('\n'));
                }
                const target = [...containers.values()].find(c => c.Id === args.at(-1));
                if (args[0] === 'container' && args[1] === 'inspect') {
                    inspectCount += 1;
                    return target ? ok(JSON.stringify([target])) : { code: 1, stdout: '', stderr: '' };
                }
                if (args[0] === 'container' && args[1] === 'stop') {
                    if (target) target.State.Running = false;
                    return ok(target?.Id ?? '');
                }
                if (args[0] === 'container' && args[1] === 'rm') {
                    if (target) containers.delete(target.Name.slice(1));
                    return ok();
                }
                if (args[0] === 'exec' && args.at(-1) === '--version') {
                    return ok(`cloudflared version ${input.connector.version} (test)\n`);
                }
                if (args[0] === 'exec' && args.at(-1) === 'ready') {
                    return ok();
                }
                throw new Error(`Unexpected docker args: ${args.join(' ')}`);
            } finally {
                if (args[0] === 'container' && args[1] === 'stop') inFlightStop -= 1;
                inFlight -= 1;
            }
        };

        mode = 'observe';
        const observed = await observeNativeCloudflareConnector(input, { run });
        expect(observed).toEqual({ status: 'ready', containerId: 'cid-1' });
        expect(peakObserve).toBeGreaterThanOrEqual(4);

        // Steady-state ensure: already running & token unchanged must NOT re-inspect each replica twice.
        mode = 'ensure';
        lsCount = 0;
        inspectCount = 0;
        const setupResult: MachineSetupApplyResultV1 = {
            status: 'applied',
            completedStepIds: [],
            daemonRestartRequired: false,
        };
        const ensured = await ensureNativeCloudflareConnector(input, { run, setupResult });
        expect(ensured).toEqual({ status: 'ready', containerId: 'cid-1' });
        // 4 replicas inspect once (4 ls + 4 inspect) + 1 ls in removeReplicas = 5 ls, 4 inspect (old code: 9 ls, 8 inspect).
        expect(inspectCount).toBe(4);
        expect(lsCount).toBe(5);

        mode = 'remove';
        const removed = await removeNativeCloudflareConnector(input, { run });
        expect(removed).toEqual({ status: 'removed' });
        expect(containers.size).toBe(0);
        expect(peakStop).toBeGreaterThanOrEqual(4);
    });

    it('parallelizes fail2ban jail/property/action probes and overlaps auditctl -s and -l', async () => {
        let inFlight = 0;
        let peakFail2ban = 0;
        const jails = Object.fromEntries(Array.from({ length: 4 }, (_, i) => [
            `jail-${i}`,
            { maxRetry: 4, findTimeSeconds: 600, banTimeSeconds: 3600, port: 2222 },
        ]));
        const runFail2ban: NativeRun = async (_executable, args) => {
            inFlight += 1;
            peakFail2ban = Math.max(peakFail2ban, inFlight);
            try {
                await delayTick();
                const [, jail, prop, action] = args;
                if (prop === 'maxretry') return ok('4\n');
                if (prop === 'findtime') return ok('600\n');
                if (prop === 'bantime') return ok('3600\n');
                if (prop === 'actions') return ok(`The jail ${jail} has the following actions:\na1, a2\n`);
                if (prop === 'actionproperties') return ok(`The jail ${jail} action ${action} has the following properties:\nport, actionban\n`);
                if (prop === 'action') return ok('2222\n');
                throw new Error(`Unexpected fail2ban args: ${args.join(' ')}`);
            } finally {
                inFlight -= 1;
            }
        };
        const fail2banResult = await observeNativeFileProbe('f2b', { kind: 'fail2ban', jails }, runFail2ban);
        expect(fail2banResult.status).toBe('satisfied');
        expect(peakFail2ban).toBeGreaterThanOrEqual(4);
        expect(peakFail2ban).toBeLessThanOrEqual(8);

        let auditInFlight = 0;
        let peakAudit = 0;
        const runAudit: NativeRun = async (_executable, args) => {
            auditInFlight += 1;
            peakAudit = Math.max(peakAudit, auditInFlight);
            try {
                await delayTick();
                return args[0] === '-s'
                    ? ok('enabled 1\npid 10\n')
                    : ok('-w /etc/passwd -p wa -k happier-host-security\n');
            } finally {
                auditInFlight -= 1;
            }
        };
        const auditResult = await observeNativeFileProbe(
            'audit',
            { kind: 'audit', rules: ['-w /etc/passwd -p wa -k happier-host-security'] },
            runAudit,
        );
        expect(auditResult.status).toBe('satisfied');
        expect(peakAudit).toBe(2);
    });

    it('parallelizes sshd -T context probes in probeNativeSshFile and validateNativeSshFile', async () => {
        const contexts = Array.from({ length: 6 }, (_, i) => ({
            user: `user-${i}`,
            host: `host-${i}`,
            address: `127.0.0.${i + 1}`,
            expected: { passwordauthentication: 'no' },
        }));
        let probeInFlight = 0;
        let peakProbe = 0;
        const runProbe: NativeRun = async (_executable, args) => {
            if (args.includes('-T')) {
                probeInFlight += 1;
                peakProbe = Math.max(peakProbe, probeInFlight);
            }
            try {
                await delayTick();
                return ok(args.includes('-T') ? 'passwordauthentication no\n' : '');
            } finally {
                if (args.includes('-T')) probeInFlight -= 1;
            }
        };
        const probed = await probeNativeSshFile({ kind: 'sshd', contexts }, runProbe);
        expect(probed).toEqual({ satisfied: true });
        expect(peakProbe).toBeGreaterThanOrEqual(4);
        expect(peakProbe).toBeLessThanOrEqual(8);

        const root = await mkdtemp(join(tmpdir(), 'happier-ssh-perf-'));
        roots.push(root);
        const dropins = join(root, 'sshd_config.d');
        await mkdir(dropins);
        const targetPath = join(dropins, '00-happier.conf');
        const mainPath = join(root, 'sshd_config');
        const candidate = join(root, 'candidate');
        await writeFile(mainPath, `Include "${dropins}/*.conf"\nPasswordAuthentication yes\n`);
        await writeFile(candidate, 'PasswordAuthentication no\n');

        let validateInFlight = 0;
        let peakValidate = 0;
        const runValidate: NativeRun = async (_executable, args) => {
            if (args.includes('-T')) {
                validateInFlight += 1;
                peakValidate = Math.max(peakValidate, validateInFlight);
            }
            try {
                await delayTick();
                return ok(args.includes('-T') ? 'passwordauthentication no\n' : '');
            } finally {
                if (args.includes('-T')) validateInFlight -= 1;
            }
        };
        await validateNativeSshFile({
            path: targetPath,
            candidate,
            mainPath,
            probe: {
                kind: 'sshd',
                contexts: [
                    { user: 'admin1', host: 'h1', address: '127.0.0.1' },
                    { user: 'admin2', host: 'h2', address: '127.0.0.2' },
                    { user: 'u3', host: 'h3', address: '127.0.0.3', expected: { passwordauthentication: 'no' } },
                    { user: 'u4', host: 'h4', address: '127.0.0.4', expected: { passwordauthentication: 'no' } },
                ],
            },
            run: runValidate,
        });
        expect(peakValidate).toBeGreaterThanOrEqual(4);
        expect(peakValidate).toBeLessThanOrEqual(8);
    });

    it('overlaps APT security fact probes and memoizes readTargetFacts per backend instance', async () => {
        let inFlight = 0;
        let peak = 0;
        const counts = new Map<string, number>();
        const run: NativeRun = async (executable, args) => {
            const key = `${executable} ${args[0] ?? ''}`.trim();
            counts.set(key, (counts.get(key) ?? 0) + 1);
            inFlight += 1;
            peak = Math.max(peak, inFlight);
            try {
                await delayTick();
                if (executable === 'apt-get') return ok('apt 2.6.1\n');
                if (executable === 'dpkg-query') return ok('/usr/lib/systemd/system/apt-daily-upgrade.timer\n');
                if (executable === 'cat') return ok('ID=debian\nVERSION_CODENAME=bookworm\n');
                if (executable === 'apt-cache') return ok('Package files:\n    release o=Debian,a=stable-security,n=bookworm-security,l=Debian-Security,c=main\n');
                throw new Error(`Unexpected command: ${executable} ${args.join(' ')}`);
            } finally {
                inFlight -= 1;
            }
        };

        const direct = await readNativeSecurityTargetFacts(run, 'linux');
        expect(direct['os.packageManager']).toBe('apt');
        expect(direct['os.automaticUpdatesTimer']).toBe('apt-daily-upgrade.timer');
        expect(direct['os.securityOrigins']).toContain('bookworm-security');
        expect(peak).toBeGreaterThanOrEqual(2);

        // Backend instance memoization across sequential lazy single-fact demands (4 facts × 2 recipes = 8 calls -> 1 apt-get, 1 dpkg-query, 1 cat, 1 apt-cache).
        counts.clear();
        const backend = createMachineSetupNativeBackend({
            platform: 'linux',
            run: command => run(command.executable, command.args),
        });
        for (let round = 0; round < 2; round++) {
            expect(await backend.readTargetFacts?.(['os.packageManager'])).toEqual({ 'os.packageManager': 'apt' });
            expect(await backend.readTargetFacts?.(['os.automaticUpdatesPackage'])).toEqual({ 'os.automaticUpdatesPackage': 'unattended-upgrades' });
            expect(await backend.readTargetFacts?.(['os.automaticUpdatesTimer'])).toEqual({ 'os.automaticUpdatesTimer': 'apt-daily-upgrade.timer' });
            expect((await backend.readTargetFacts?.(['os.securityOrigins']))?.['os.securityOrigins']).toContain('bookworm-security');
        }
        expect(counts.get('apt-get --version')).toBe(1);
        expect(counts.get('dpkg-query --listfiles')).toBe(1);
        expect(counts.get('cat --')).toBe(1);
        expect(counts.get('apt-cache policy')).toBe(1);
    });
});
