import type { JsonValue } from '@happier-dev/protocol';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { ManagedMachineFullV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { assertManagedPowerIntentConfirmed, executeManagedMachinePowerIntent } from './power.js';
import { settleManagedNativeIntent } from './reconcile.js';
import { installVersionedPayload } from '../../firstPartyRuntime/installVersionedPayload.js';
import { SystemTaskExecutionError } from '../../systemTasks/runSystemTask.js';

const machine = ManagedMachineFullV1Schema.parse({
    id: 'retained', homeId: 'home', custodianAccountId: 'owner',
    launch: { provider: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, name: 'guest', choices: {} },
    resource: { contributionRef: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, value: { id: 'same-native' } },
    allocation: 'bound', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 1,
    retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
});

describe('shared admitted native power', () => {
    it.each<{ desired: 'stop' | 'suspend'; observation: JsonValue; off: boolean }>([
        { desired: 'stop', observation: { observedAt: 5, availability: 'unavailable', reason: 'native_options_changed' }, off: false },
        { desired: 'suspend', observation: { observedAt: 5, availability: 'present', power: 'unknown' }, off: false },
        { desired: 'stop', observation: { observedAt: 5, availability: 'present', power: 'stopped' }, off: true },
        { desired: 'suspend', observation: { observedAt: 5, availability: 'present', power: 'suspended' }, off: true },
        { desired: 'stop', observation: { observedAt: 5, availability: 'absent' }, off: true },
    ])('settles $desired only on definite off evidence ($observation)', async ({ desired, observation, off }) => {
        const target = { ...machine, desired };
        const calls: string[] = [];
        const reports: unknown[] = [];
        const outcome = await settleManagedNativeIntent({
            invoke: () => executeManagedMachinePowerIntent({
                machine: target,
                invoke: async role => {
                    calls.push(role);
                    return role === 'power' ? { kind: 'confirmed' } : observation;
                },
            }),
            report: async report => {
                reports.push(report);
            },
            onReportFailure: error => { throw error; },
        });
        expect(reports).toEqual([{ result: { kind: 'confirmed' }, observation }]);
        const confirm = () => assertManagedPowerIntentConfirmed(target, outcome);
        if (off) expect(confirm).not.toThrow();
        else expect(confirm).toThrow(expect.objectContaining({ code: 'native_intent_unconfirmed' }));
        expect(calls).toEqual(['power', 'inspect']);
    });

    it.each(['start', 'resume'] as const)('observes vendor power before %s and never wakes already running compute', async desired => {
        const calls: string[] = [];
        const observation = { observedAt: 5, availability: 'present' as const, power: 'running' as const, storage: 'retained' as const };
        const value = await executeManagedMachinePowerIntent({ machine: { ...machine, desired,
            observation: { ...observation, observedAt: 1, power: 'stopped' } },
            invoke: async role => { calls.push(role); return role === 'inspect' ? observation : { kind: 'confirmed' }; } });
        expect(value).toEqual({ result: { kind: 'confirmed' }, observation });
        expect(calls).toEqual(['inspect']);
    });

    it.each(['stop', 'start'] as const)('keeps an unfinished creation policy named after %s', async desired => {
        const power = desired === 'start' ? 'running' : 'stopped';
        const value = await executeManagedMachinePowerIntent({ machine: { ...machine, desired, enrolledMachineId: 'guest',
            observation: { observedAt: 1, availability: 'unavailable', reason: 'bootstrap.policy.target_unavailable' } },
            invoke: async (role): Promise<JsonValue> => role === 'inspect' ? { observedAt: 5, availability: 'present', power } : { kind: 'confirmed' } });
        expect(value).toEqual({ result: { kind: 'confirmed' },
            observation: { observedAt: 5, availability: 'present', power, reason: 'bootstrap.policy.target_unavailable' } });
    });

    it('wakes a vendor-stopped Machine despite a stored running observation', async () => {
        const calls: string[] = [];
        let powerApplied = false;
        const value = await executeManagedMachinePowerIntent({ machine: { ...machine,
            observation: { observedAt: 1, availability: 'present', power: 'running', storage: 'retained' } },
            invoke: async (role): Promise<JsonValue> => {
                calls.push(role);
                if (role === 'power') { powerApplied = true; return { kind: 'confirmed' }; }
                return { observedAt: 5, availability: 'present', power: powerApplied ? 'running' : 'stopped', storage: 'retained' };
            } });
        expect(value.observation?.power).toBe('running');
        expect(calls).toEqual(['inspect', 'power', 'inspect']);
    });

    const unavailableInspectResponses: readonly JsonValue[] = [
        { observedAt: 5, availability: 'unavailable' as const, reason: 'transport' },
        { observedAt: 5, availability: 'absent' as const },
        { observedAt: 5, availability: 'present' as const, power: 'unknown' as const },
        { observedAt: 5, availability: 'present' as const, power: 'stopped' as const, storage: 'lost' as const },
    ];
    it.each(unavailableInspectResponses)('retains the native observation when Inspect refuses a wake ($availability)', async observation => {
        const calls: string[] = [];
        await expect(executeManagedMachinePowerIntent({ machine, invoke: async (role): Promise<JsonValue> => {
            calls.push(role);
            return role === 'inspect' ? observation : { kind: 'confirmed' };
        } })).resolves.toEqual({ result: { kind: 'refused', code: 'provider_unavailable' }, observation });
        expect(calls).toEqual(['inspect']);
    });

    it('re-observes an uncertain power effect after transport recovery without sending power again', async () => {
        const roles: string[] = [];
        let waits = 0;
        const value = await executeManagedMachinePowerIntent({ machine: { ...machine, desired: 'stop' },
            waitForObservation: async () => { waits++; },
            invoke: async (role): Promise<JsonValue> => {
                roles.push(role);
                if (role === 'power') return { kind: 'unknown', code: 'transport' };
                return waits ? { observedAt: 2, availability: 'present', power: 'stopped' }
                    : { observedAt: 1, availability: 'unavailable', reason: 'transport' };
            } });
        expect(value).toEqual({ result: { kind: 'unknown', code: 'transport' },
            observation: { observedAt: 2, availability: 'present', power: 'stopped' } });
        expect(roles).toEqual(['power', 'inspect', 'inspect']);
        expect(waits).toBe(1);
    });
    it.each([
        { desired: 'start' as const, initialPower: 'running' as const },
        { desired: 'resume' as const, initialPower: 'running' as const },
        { desired: 'start' as const, initialPower: 'stopped' as const },
        { desired: 'resume' as const, initialPower: 'stopped' as const },
    ])('restores the retained native daemon after $desired from $initialPower without reinstalling or pairing', async ({ desired, initialPower }) => {
        const calls: Array<{ role: string; body: unknown }> = [];
        let powerApplied = false;
        const value = await executeManagedMachinePowerIntent({
            machine: { ...machine, desired, enrolledMachineId: 'same-machine', enrollmentIdentity: { kind: 'guestProcess', role: 'sandbox' } },
            guestStartup: { transport: { kind: 'native', exec: 'exec', putFile: 'put-file' } },
            invoke: async (role, body): Promise<JsonValue> => {
                calls.push({ role, body });
                if (role === 'power') { powerApplied = true; return { kind: 'confirmed' }; }
                if (role === 'inspect') return { observedAt: 1, availability: 'present', power: powerApplied ? 'running' : initialPower, storage: 'retained' };
                if (role === 'bootstrap') return { kind: 'native', transport: { contributionRef: machine.resource!.contributionRef, schemaVersion: 1 },
                    guestHome: { homeDir: '/persistent/home', happyHomeDir: '/persistent/home/.happier', daemonStartup: 'native-process' } };
                if (role === 'exec') return { kind: 'process-configured' };
                throw new Error(`Unexpected guest effect: ${role}`);
            },
        });
        expect(value.result.kind).toBe('confirmed');
        expect(calls.map(call => call.role)).toEqual(initialPower === 'running'
            ? ['inspect', 'bootstrap', 'exec'] : ['inspect', 'power', 'inspect', 'bootstrap', 'exec']);
        expect(calls.at(-1)?.body).toMatchObject({ resource: machine.resource!.value,
            processConfig: { environment: { HOME: '/persistent/home', HAPPIER_HOME_DIR: '/persistent/home/.happier' },
                detachedDaemonStartArgv: ['sh', '-c', expect.stringContaining("'daemon' 'start' '--json'")] } });
        expect(JSON.stringify(calls.at(-1)?.body)).toContain('start-sync');
        expect(JSON.stringify(calls.at(-1)?.body)).not.toContain('auth');
    });

    it('wakes an alpha guest using its installed CLI and process home', async () => {
        const commands: unknown[] = [];
        const outcome = await executeManagedMachinePowerIntent({
            machine: { ...machine, enrolledMachineId: 'same-machine',
                guestCli: { source: 'public-release', line: '0.3', channel: 'alpha' } },
            guestStartup: { transport: { kind: 'native', exec: 'exec', putFile: 'put-file' } },
            invoke: async (role, body): Promise<JsonValue> => {
                if (role === 'inspect') return { observedAt: 1, availability: 'present', power: 'running' };
                if (role === 'bootstrap') return { kind: 'native', transport: { contributionRef: machine.resource!.contributionRef, schemaVersion: 1 },
                    guestHome: { homeDir: '/persistent/home', happyHomeDir: '/persistent/home/.happier', daemonStartup: 'native-process' } };
                if (role !== 'exec') throw new Error(`Unexpected guest effect: ${role}`);
                commands.push(body);
                return { kind: 'process-configured' };
            },
        });
        expect(outcome).toEqual({ result: { kind: 'confirmed' }, observation: { observedAt: 1, availability: 'present', power: 'running' } });
        const binary = '/persistent/home/.happier-alpha/cli-alpha/current/happier';
        expect(commands).toEqual([expect.objectContaining({
            argv: ['sh', '-c', expect.stringContaining(`'${binary}' 'daemon' 'start-sync'`)],
            processConfig: {
                environment: { HOME: '/persistent/home', HAPPIER_HOME_DIR: '/persistent/home/.happier-alpha' },
                detachedDaemonStartArgv: ['sh', '-c', expect.stringContaining(`'${binary}' 'daemon' 'start' '--json'`)],
            },
        })]);
    });

    it.each(['native', 'systemTask'] as const)('keeps confirmed power and safe startup failure facts (%s)', async source => {
        const privateText = 'PRIVATE_NATIVE_STARTUP_OUTPUT';
        const native = Object.assign(new Error(privateText), { code: 'EACCES', status: 403 });
        const details = { kind: 'managedNative', nativeCause: { localCause: 'native_options_changed' } } as const;
        const failure = source === 'native' ? native
            : new SystemTaskExecutionError('provider_unavailable', privateText, { cause: native, details });
        const value = await executeManagedMachinePowerIntent({
            machine: { ...machine, enrolledMachineId: 'same-machine', enrollmentIdentity: { kind: 'guestProcess', role: 'sandbox' } },
            guestStartup: { transport: { kind: 'native', exec: 'exec', putFile: 'put-file' } },
            invoke: async (role): Promise<JsonValue> => {
                if (role === 'power') return { kind: 'confirmed' };
                if (role === 'inspect') return { observedAt: 1, availability: 'present', power: 'running', storage: 'retained' };
                if (role === 'bootstrap') return { kind: 'native', transport: { contributionRef: machine.resource!.contributionRef, schemaVersion: 1 },
                    guestHome: { homeDir: '/root', happyHomeDir: '/root/.happier', daemonStartup: 'native-process' } };
                throw failure;
            },
        });
        expect(value.result).toEqual({ kind: 'confirmed' });
        expect(value.observation).toMatchObject({ power: 'running' });
        expect(value.guestStartupError).toMatchObject({ code: 'native_boot_unconfirmed' });
        const projected = value.guestStartupError?.toActionFailure('machines.managed.power.set');
        expect(projected).toMatchObject({ errorCode: 'native_boot_unconfirmed',
            failureCause: { phase: 'machines.managed.power.set', errorCode: source === 'native' ? 'EACCES' : 'provider_unavailable',
                httpStatus: 403 },
            ...(source === 'systemTask' ? { details } : {}) });
        expect(JSON.stringify(projected)).not.toContain(privateText);
    });

    it.each([
        { enrollmentIdentity: { kind: 'guestProcess' as const, role: 'sandbox' as const } },
        { preset: { id: 'team-preset', revision: 2, contentEncryptionMode: 'e2ee' as const } },
    ])('starts enrolled native guests without a provider-owned persistent home (%j)', async source => {
        let command: unknown;
        let running = false;
        await executeManagedMachinePowerIntent({
            machine: { ...machine, ...source, enrolledMachineId: 'same-machine' },
            guestStartup: { transport: { kind: 'native', exec: 'exec', putFile: 'put-file' } },
            invoke: async (role, body): Promise<JsonValue> => {
                if (role === 'power') {
                    running = true;
                    return { kind: 'confirmed' };
                }
                if (role === 'inspect') return { observedAt: 1, availability: 'present', power: running ? 'running' : 'stopped', storage: 'retained' };
                if (role === 'bootstrap') return { kind: 'native', transport: { contributionRef: machine.resource!.contributionRef, schemaVersion: 1 } };
                command = body;
                return { stdoutBase64: '', stderrBase64: '', stdoutTruncated: false, stderrTruncated: false,
                    termination: { requestedBy: { kind: 'none' }, observed: { kind: 'exit', exitCode: 0 } } };
            },
        });
        expect(command).toMatchObject({ resource: machine.resource!.value, argv: ['sh', '-c', expect.stringContaining("'daemon' 'start' '--json'")] });
        expect(command).not.toHaveProperty('processConfig');
    });

    it.each([
        { serviceFailure: null, channel: undefined },
        { serviceFailure: 'service_start_timeout', channel: undefined },
        { serviceFailure: null, channel: 'alpha' },
    ] as const)('follows the installed guest service owner and carries its failure ($channel, $serviceFailure)', async ({ serviceFailure, channel }) => {
        let startedService = false;
        const commands: string[] = [];
        const value = await executeManagedMachinePowerIntent({
            machine: { ...machine, enrolledMachineId: 'same-machine', enrollmentIdentity: { kind: 'existingUser', role: 'personal' },
                guestCli: channel ? { source: 'public-release', line: '0.3', channel } : undefined },
            guestStartup: { transport: { kind: 'native', exec: 'exec', putFile: 'put-file' } },
            invoke: async (role, body): Promise<JsonValue> => {
                if (role === 'inspect') return { observedAt: 1, availability: 'present', power: 'running', storage: 'retained' };
                if (role === 'bootstrap') return { kind: 'native', transport: { contributionRef: machine.resource!.contributionRef, schemaVersion: 1 } };
                expect(role).toBe('exec');
                const command = (body as { argv: string[] }).argv[2];
                commands.push(command);
                startedService = command.includes("'daemon' 'service' 'start'");
                const error = startedService ? serviceFailure : 'installed_background_service_conflict';
                return { stdoutBase64: encodeBase64(new TextEncoder().encode(JSON.stringify(error
                    ? { ok: false, error, message: 'PRIVATE_GUEST_OUTPUT' } : { ok: true }))),
                    stderrBase64: '', stdoutTruncated: false, stderrTruncated: false,
                    termination: { requestedBy: { kind: 'none' }, observed: { kind: 'exit', exitCode: error ? 1 : 0 } } };
            },
        });
        expect(startedService).toBe(true);
        if (channel === 'alpha') {
            expect(commands).toHaveLength(2);
            for (const command of commands) {
                expect(command).toContain('/opt/happier/bin/halpha');
                expect(command).toContain("HAPPIER_HOME_DIR=\"$HOME\"/'.happier-alpha'");
                expect(command).not.toContain('/opt/happier/bin/happier');
            }
        }
        expect(value.observation).toMatchObject({ power: 'running' });
        const failure = value.guestStartupError?.toActionFailure('machines.managed.power.set');
        if (serviceFailure) {
            expect(failure).toMatchObject({ errorCode: 'native_boot_unconfirmed', failureCause: { errorCode: serviceFailure } });
            expect(JSON.stringify(failure)).not.toContain('PRIVATE_GUEST_OUTPUT');
        } else {
            expect(failure).toBeUndefined();
        }
    });

    it.each([
        { desired: 'stop' as const, enrolledMachineId: 'same-machine', enrollmentIdentity: { kind: 'guestProcess' as const, role: 'sandbox' as const } },
        { desired: 'start' as const },
        { desired: 'start' as const, enrolledMachineId: 'same-machine', enrollmentIdentity: { kind: 'dedicatedDaemonUser' as const,
            username: 'happier' as const, serviceMode: 'user' as const, role: 'server' as const, adminAccessAtCreation: 'preauthorized' as const } },
    ])('leaves unenrolled, stopped and service-managed guests with their existing owner ($desired)', async fields => {
        const roles: string[] = [];
        await executeManagedMachinePowerIntent({ machine: { ...machine, ...fields },
            guestStartup: { transport: { kind: 'native', exec: 'exec', putFile: 'put-file' } },
            invoke: async (role): Promise<JsonValue> => {
                roles.push(role);
                return role === 'power' ? { kind: 'confirmed' } : { observedAt: 1, availability: 'present', power: 'running', storage: 'retained' };
            },
        });
        expect(roles).toEqual(fields.desired === 'stop' ? ['power', 'inspect'] : ['inspect']);
    });

    it('executes the selected role once and keeps native acknowledgement separate from observed power', async () => {
        const calls: Array<{ role: string; body: unknown }> = [];
        const observation = { observedAt: 1, availability: 'present' as const, power: 'stopped' as const };
        const value = await executeManagedMachinePowerIntent({ machine, invoke: async (role, body) => {
            calls.push({ role, body });
            return role === 'power' ? { kind: 'confirmed' } : observation;
        } });
        expect(calls).toEqual([{ role: 'inspect', body: { resource: { id: 'same-native' } } },
            { role: 'power', body: { resource: { id: 'same-native' }, intent: 'start' } },
            { role: 'inspect', body: { resource: { id: 'same-native' } } }]);
        expect(value).toEqual({ result: { kind: 'confirmed' }, observation });
    });
    it.each([
        { desired: 'stop', settledPower: 'stopped' },
        { desired: 'suspend', settledPower: 'suspended' },
    ] as const)('observes asynchronous $desired to completion without sending power twice', async ({ desired, settledPower }) => {
        const roles: string[] = [];
        let observed = false;
        const value = await executeManagedMachinePowerIntent({ machine: { ...machine, desired },
            waitForObservation: async () => { observed = true; },
            invoke: async (role): Promise<JsonValue> => {
                roles.push(role);
                return role === 'power' ? { kind: 'confirmed' } : {
                    observedAt: observed ? 2 : 1, availability: 'present', power: observed ? settledPower : 'running',
                };
            } });
        expect(value.observation?.power).toBe(settledPower);
        expect(roles).toEqual(['power', 'inspect', 'inspect']);
    });

    it('does not inspect a definite Stop refusal and does not retry ambiguous delivery', async () => {
        const roles: string[] = [];
        expect(await executeManagedMachinePowerIntent({ machine: { ...machine, desired: 'stop' }, invoke: async role => {
            roles.push(role); return { kind: 'refused', code: 'provider_unavailable' };
        } })).toEqual({ result: { kind: 'refused', code: 'provider_unavailable' } });
        expect(roles).toEqual(['power']);
        roles.length = 0;
        await expect(executeManagedMachinePowerIntent({ machine: { ...machine, desired: 'stop' }, invoke: async role => {
            roles.push(role); throw new Error('connection lost after dispatch');
        } })).rejects.toThrow('connection lost after dispatch');
        expect(roles).toEqual(['power']);
    });
    it('preserves acknowledgement when observation is unavailable', async () => {
        expect(await executeManagedMachinePowerIntent({ machine: { ...machine, desired: 'stop' }, invoke: async role => {
            if (role === 'inspect') throw new Error('temporarily unavailable');
            return { kind: 'confirmed' };
        } })).toEqual({ result: { kind: 'confirmed' } });
    });
    it('keeps the admitted native observation owner advancing without another power call', async () => {
        const roles: string[] = [];
        let waits = 0;
        const value = await executeManagedMachinePowerIntent({ machine,
            waitForObservation: async () => { waits++; },
            invoke: async (role): Promise<JsonValue> => {
                roles.push(role);
                return role === 'power' ? { kind: 'confirmed' } : { observedAt: waits + 1, availability: 'present',
                    power: waits ? 'running' : 'stopped', storage: 'retained' };
            } });
        expect(value.observation?.power).toBe('running');
        expect(roles).toEqual(['inspect', 'power', 'inspect', 'inspect']);
        expect(waits).toBe(1);
    });

    // The guest is a private directory: its commands run in a real shell with /opt/happier moved below it.
    it.each([
        { install: 'home', channel: 'publicdev', providerStartsHappier: false },
        { install: 'home', channel: 'publicdev', preparedToo: true, providerStartsHappier: false },
        { install: 'home', channel: 'alpha', providerStartsHappier: false },
        { install: 'prepared', channel: 'publicdev', providerStartsHappier: false },
        { install: 'prepared', channel: 'publicdev', providerStartsHappier: true },
    ] as const)('starts the Happier installed in the guest %o', async ({ install, channel, providerStartsHappier, ...guest }) => {
        if (process.platform === 'win32') return;
        const root = await mkdtemp(join(tmpdir(), 'happier-guest-start-'));
        try {
            const homeDir = join(root, 'home');
            const happyHomeDir = join(homeDir, channel === 'alpha' ? '.happier-alpha' : '.happier');
            const installHome = install === 'home' ? happyHomeDir : join(root, 'opt', 'happier');
            await mkdir(homeDir, { recursive: true });
            const binary = '#!/bin/sh\nprintf "%s|%s|%s\\n" "$HAPPIER_FIRST_PARTY_INSTALL_HOME" "$HAPPIER_MANAGED_GUEST_PROCESS" "$*"\n';
            // An update in place leaves the image's own copy where it was.
            for (const target of ['preparedToo' in guest ? join(root, 'opt', 'happier') : undefined, installHome]) {
                if (!target) continue;
                const payloadRoot = await mkdtemp(join(root, 'payload-'));
                await writeFile(join(payloadRoot, 'happier'), binary, { mode: 0o755 });
                await installVersionedPayload({ componentId: 'happier-cli', channel, payloadRoot, payloadRootAlreadyFiltered: true,
                    versionId: '1.2.3', processEnv: { PATH: process.env.PATH, HOME: homeDir, HAPPIER_FIRST_PARTY_INSTALL_HOME: target }, selectAsDefaultReleaseChannel: true });
            }
            const ran: string[] = [];
            const run = async (argv: readonly string[]) => {
                const [file, ...args] = argv.map(value => value.replaceAll('/opt/happier', join(root, 'opt', 'happier')));
                const { stdout, stderr } = await promisify(execFile)(file!, args, { env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: homeDir } });
                ran.push(stdout.trim());
                return { stdout, stderr };
            };
            const value = await executeManagedMachinePowerIntent({
                machine: { ...machine, enrolledMachineId: 'same-machine', enrollmentIdentity: { kind: 'guestProcess', role: 'sandbox' },
                    ...(channel === 'alpha' ? { guestCli: { source: 'public-release', line: '0.3', channel } } : {}) },
                guestStartup: { transport: { kind: 'native', exec: 'exec', putFile: 'put-file' } },
                invoke: async (role, body): Promise<JsonValue> => {
                    if (role === 'inspect') return { observedAt: 1, availability: 'present', power: 'running', storage: 'retained' };
                    if (role === 'bootstrap') return { kind: 'native', transport: { contributionRef: machine.resource!.contributionRef, schemaVersion: 1 },
                        ...(providerStartsHappier ? { guestHome: { homeDir, happyHomeDir, daemonStartup: 'native-process' } } : {}) };
                    const request = body as { argv: string[]; processConfig?: { detachedDaemonStartArgv: string[] } };
                    const { stdout } = await run(request.argv);
                    if (request.processConfig) {
                        await run(request.processConfig.detachedDaemonStartArgv);
                        return { kind: 'process-configured' };
                    }
                    return { stdoutBase64: encodeBase64(new TextEncoder().encode(stdout)), stderrBase64: '', stdoutTruncated: false, stderrTruncated: false,
                        termination: { requestedBy: { kind: 'none' }, observed: { kind: 'exit', exitCode: 0 } } };
                },
            });
            expect(value.guestStartupError).toBeUndefined();
            expect(ran).toEqual([...(providerStartsHappier ? [`${installHome}|1|daemon start-sync`] : []), `${installHome}|1|daemon start --json`]);
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });
});
